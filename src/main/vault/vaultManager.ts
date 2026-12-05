import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import chokidar, { type FSWatcher } from 'chokidar'
import type {
  BacklinkItem,
  DocDetailResponse,
  DocKind,
  DocMetaUpdate,
  DocNetworkStats,
  ImportHtmlPayload,
  MicaSidecar,
  NetworkMode,
  SearchResultItem,
  VaultDocSummary,
  VaultFileNode,
  VaultSnapshot
} from '../../shared/types'
import { OffscreenHtmlExtractor } from '../indexer/htmlExtractor'
import { SearchIndex } from '../indexer/searchIndex'
import { AssetCacheProxy, type ProxyFetcher } from '../runtime/assetProxy'
import { extractJsxTitleAndFeatures } from '../runtime/jsxRuntime'
import { importFilesFromPaths, importHtmlSource, extractTitleAndFeatures } from './importer'
import {
  atomicWriteFileSync,
  computeSha256,
  getCompanionNotePath,
  isArtifactFile,
  isCompanionNoteFile,
  isJsxFile,
  isSidecarFile,
  loadOrCreateSidecar,
  readCompanionNote,
  readSidecarIfExists,
  reconcileRenamedHtml,
  saveSidecar,
  writeCompanionNote
} from './sidecar'

interface IndexedDocRecord {
  docId: string
  absPath: string
  relPath: string
  kind: DocKind
  summary: VaultDocSummary
  sidecar: MicaSidecar | null
}

function makeMarkdownDocId(relPath: string): string {
  const hash = crypto.createHash('sha256').update(relPath.toLowerCase()).digest('hex').slice(0, 24)
  return `md-${hash}`
}

function extractMarkdownTitle(content: string, fallbackName: string): string {
  const match = content.match(/^#\s+(.+)$/m)
  if (match && match[1].trim()) return match[1].trim()
  return fallbackName.replace(/\.md$/i, '')
}

function shouldIgnorePath(vaultRoot: string, targetPath: string): boolean {
  const rel = path.relative(vaultRoot, targetPath).replace(/\\/g, '/')
  if (!rel || rel === '.') return false
  const parts = rel.split('/')
  return parts.some((p) => p === '.mica' || p === '.git' || p === 'node_modules')
}

export class VaultManager {
  private vaultRoot: string | null = null
  private index: SearchIndex | null = null
  private proxy: AssetCacheProxy | null = null
  private watcher: FSWatcher | null = null
  private extractor: OffscreenHtmlExtractor | null = null
  private fetcher: ProxyFetcher
  private enableOffscreenExtraction: boolean
  private docsById = new Map<string, IndexedDocRecord>()
  private idByAbsPath = new Map<string, string>()
  private renderedTextCache = new Map<string, string>()
  private onSnapshotChanged?: (snapshot: VaultSnapshot) => void
  private onStatsChanged?: (stats: DocNetworkStats) => void
  private broadcastTimer: NodeJS.Timeout | null = null

  constructor(options: {
    fetcher: ProxyFetcher
    enableOffscreenExtraction?: boolean
    onSnapshotChanged?: (snapshot: VaultSnapshot) => void
    onStatsChanged?: (stats: DocNetworkStats) => void
  }) {
    this.fetcher = options.fetcher
    this.enableOffscreenExtraction = options.enableOffscreenExtraction ?? false
    this.onSnapshotChanged = options.onSnapshotChanged
    this.onStatsChanged = options.onStatsChanged
  }

  public async open(vaultRoot: string): Promise<VaultSnapshot> {
    await this.close()

    const resolvedRoot = path.resolve(vaultRoot)
    fs.mkdirSync(resolvedRoot, { recursive: true })
    fs.mkdirSync(path.join(resolvedRoot, '.mica', 'cache', 'thumbnails'), { recursive: true })
    fs.mkdirSync(path.join(resolvedRoot, '.mica', 'assets'), { recursive: true })
    fs.mkdirSync(path.join(resolvedRoot, '.mica', 'history'), { recursive: true })

    this.vaultRoot = resolvedRoot
    this.index = new SearchIndex(path.join(resolvedRoot, '.mica', 'cache', 'index.db'))
    this.proxy = new AssetCacheProxy({
      vaultRoot: resolvedRoot,
      mode: 'online-cache',
      fetcher: async (req) => {
        const res = await this.fetcher(req)
        if (this.proxy && this.onStatsChanged) {
          this.onStatsChanged(this.proxy.getStats())
        }
        return res
      }
    })

    if (this.enableOffscreenExtraction) {
      this.extractor = new OffscreenHtmlExtractor((result) => {
        if (!this.vaultRoot || !this.index) return
        if (result.renderedText) {
          this.renderedTextCache.set(result.docId, result.renderedText)
          this.reindexHtmlById(result.docId)
        }
        if (result.thumbnailSaved) {
          this.refreshRecordThumbnail(result.docId)
          this.scheduleSnapshotBroadcast()
        }
      })
    }

    this.scanAndIndexAll()
    this.startWatcher()

    return this.getSnapshot()
  }

  public async close(): Promise<void> {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer)
      this.broadcastTimer = null
    }
    if (this.extractor) {
      this.extractor.dispose()
      this.extractor = null
    }
    if (this.watcher) {
      await this.watcher.close()
      this.watcher = null
    }
    if (this.proxy) {
      this.proxy.flushIndexSync()
      this.proxy = null
    }
    if (this.index) {
      this.index.close()
      this.index = null
    }
    this.docsById.clear()
    this.idByAbsPath.clear()
    this.renderedTextCache.clear()
    this.vaultRoot = null
  }

  public getVaultRoot(): string | null {
    return this.vaultRoot
  }

  public getProxy(): AssetCacheProxy | null {
    return this.proxy
  }

  public resolveDoc(docId: string): IndexedDocRecord | null {
    return this.docsById.get(docId.toLowerCase()) ?? null
  }

  public getThumbnailPath(docId: string): string | null {
    if (!this.vaultRoot) return null
    const safeId = docId.toLowerCase().replace(/[^a-z0-9-]/g, '')
    if (!safeId) return null
    return path.join(this.vaultRoot, '.mica', 'cache', 'thumbnails', `${safeId}.png`)
  }

  private getThumbnailUrlIfExists(docId: string): string | undefined {
    const thumbPath = this.getThumbnailPath(docId)
    if (thumbPath && fs.existsSync(thumbPath)) {
      return `mica-asset://thumbnail/${docId}.png?t=${Math.floor(fs.statSync(thumbPath).mtimeMs)}`
    }
    return undefined
  }

  private refreshRecordThumbnail(docId: string): void {
    const rec = this.docsById.get(docId)
    if (!rec) return
    rec.summary.thumbnailUrl = this.getThumbnailUrlIfExists(docId)
  }

  private scanAndIndexAll(): void {
    if (!this.vaultRoot || !this.index) return
    this.index.clearAll()
    this.docsById.clear()
    this.idByAbsPath.clear()

    const walk = (dir: string) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true })
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name)
        if (shouldIgnorePath(this.vaultRoot!, fullPath)) continue
        if (entry.isDirectory()) {
          walk(fullPath)
        } else if (entry.isFile()) {
          this.indexFile(fullPath)
        }
      }
    }

    walk(this.vaultRoot)
  }

  private indexFile(absPath: string): void {
    if (!this.vaultRoot || !this.index || !fs.existsSync(absPath)) return
    if (shouldIgnorePath(this.vaultRoot, absPath)) return

    if (isSidecarFile(absPath)) {
      const base = absPath.slice(0, -'.mica.json'.length)
      for (const ext of ['.html', '.htm', '.jsx', '.tsx']) {
        if (fs.existsSync(base + ext)) {
          this.indexArtifactFile(base + ext)
          break
        }
      }
      return
    }

    if (isCompanionNoteFile(absPath)) {
      const base = absPath.slice(0, -'.note.md'.length)
      for (const ext of ['.html', '.htm', '.jsx', '.tsx']) {
        if (fs.existsSync(base + ext)) {
          this.indexArtifactFile(base + ext)
          break
        }
      }
      return
    }

    if (isArtifactFile(absPath)) {
      this.indexArtifactFile(absPath)
    } else if (absPath.toLowerCase().endsWith('.md')) {
      this.indexMarkdownFile(absPath)
    }
  }

  private indexArtifactFile(absPath: string): void {
    if (!this.vaultRoot || !this.index || !fs.existsSync(absPath)) return
    const relPath = path.relative(this.vaultRoot, absPath).replace(/\\/g, '/')
    const name = path.basename(absPath)
    const fileBuf = fs.readFileSync(absPath)
    const fileStr = fileBuf.toString('utf-8')
    const sha256 = computeSha256(fileBuf)
    const kind: DocKind = isJsxFile(absPath) ? 'jsx' : 'html'
    const extracted =
      kind === 'jsx'
        ? extractJsxTitleAndFeatures(fileStr, path.parse(absPath).name)
        : extractTitleAndFeatures(fileStr, path.parse(absPath).name)

    let sidecar = readSidecarIfExists(absPath)
    if (!sidecar) {
      sidecar = reconcileRenamedHtml(this.vaultRoot, absPath, sha256)
    }
    if (!sidecar) {
      sidecar = loadOrCreateSidecar(absPath, {
        title: extracted.title,
        autoFeatures: extracted.autoFeatures
      })
    } else {
      let modified = false
      if (sidecar.sha256 !== sha256) {
        sidecar.sha256 = sha256
        modified = true
      }
      const mergedFeatures = Array.from(new Set([...sidecar.autoFeatures, ...extracted.autoFeatures]))
      if (mergedFeatures.length !== sidecar.autoFeatures.length) {
        sidecar.autoFeatures = mergedFeatures
        modified = true
      }
      if (!sidecar.title && extracted.title) {
        sidecar.title = extracted.title
        modified = true
      }
      if (modified) {
        saveSidecar(absPath, sidecar)
      }
    }

    const noteText = readCompanionNote(absPath)
    const hasNote = fs.existsSync(getCompanionNotePath(absPath)) && noteText.trim().length > 0
    const renderedOverride = this.renderedTextCache.get(sidecar.docId)
    const bodyText = renderedOverride && renderedOverride.length > extracted.text.length
      ? renderedOverride
      : extracted.text
    const title = sidecar.title || extracted.title
    const mtimeIso = fs.statSync(absPath).mtime.toISOString()

    this.index.upsertDocument({
      docId: sidecar.docId,
      relPath,
      kind,
      title,
      tags: sidecar.tags,
      prompt: sidecar.prompt,
      bodyText,
      noteText,
      sha256,
      updatedAt: mtimeIso
    })

    const summary: VaultDocSummary = {
      docId: sidecar.docId,
      relPath,
      name,
      kind,
      title,
      tags: sidecar.tags,
      autoFeatures: sidecar.autoFeatures,
      prompt: sidecar.prompt,
      sourceModel: sidecar.sourceModel,
      darkMode: sidecar.darkMode,
      hasNote,
      thumbnailUrl: this.getThumbnailUrlIfExists(sidecar.docId),
      updatedAt: mtimeIso
    }

    this.docsById.set(sidecar.docId, {
      docId: sidecar.docId,
      absPath,
      relPath,
      kind,
      summary,
      sidecar
    })
    this.idByAbsPath.set(path.normalize(absPath), sidecar.docId)

    const thumbPath = this.getThumbnailPath(sidecar.docId)
    if (this.extractor && thumbPath && !fs.existsSync(thumbPath)) {
      this.extractor.enqueue(sidecar.docId, thumbPath)
    }
  }

  private reindexHtmlById(docId: string): void {
    const rec = this.docsById.get(docId)
    if (!rec || rec.kind === 'markdown') return
    this.indexArtifactFile(rec.absPath)
  }

  private indexMarkdownFile(absPath: string): void {
    if (!this.vaultRoot || !this.index || !fs.existsSync(absPath)) return
    const relPath = path.relative(this.vaultRoot, absPath).replace(/\\/g, '/')
    const name = path.basename(absPath)
    const docId = makeMarkdownDocId(relPath)
    const content = fs.readFileSync(absPath, 'utf-8')
    const sha256 = computeSha256(content)
    const title = extractMarkdownTitle(content, name)
    const mtimeIso = fs.statSync(absPath).mtime.toISOString()

    // Extract #tags from markdown content
    const tagMatches = content.matchAll(/(?:^|\s)#([A-Za-z0-9_\u4e00-\u9fff-]+)/g)
    const tags = Array.from(new Set(Array.from(tagMatches, (m) => m[1])))

    this.index.upsertDocument({
      docId,
      relPath,
      kind: 'markdown',
      title,
      tags,
      bodyText: content,
      noteText: '',
      sha256,
      updatedAt: mtimeIso
    })

    const summary: VaultDocSummary = {
      docId,
      relPath,
      name,
      kind: 'markdown',
      title,
      tags,
      autoFeatures: [],
      darkMode: 'original',
      hasNote: false,
      updatedAt: mtimeIso
    }

    this.docsById.set(docId, {
      docId,
      absPath,
      relPath,
      kind: 'markdown',
      summary,
      sidecar: null
    })
    this.idByAbsPath.set(path.normalize(absPath), docId)
  }

  private handleUnlink(absPath: string): void {
    const norm = path.normalize(absPath)
    const docId = this.idByAbsPath.get(norm)
    if (docId) {
      this.idByAbsPath.delete(norm)
      this.docsById.delete(docId)
      this.renderedTextCache.delete(docId)
      this.index?.removeDocument(docId)
    } else if (isCompanionNoteFile(absPath)) {
      const base = absPath.slice(0, -'.note.md'.length)
      for (const ext of ['.html', '.htm', '.jsx', '.tsx']) {
        if (fs.existsSync(base + ext)) {
          this.indexArtifactFile(base + ext)
          break
        }
      }
    }
  }

  private startWatcher(): void {
    if (!this.vaultRoot) return
    this.watcher = chokidar.watch(this.vaultRoot, {
      ignoreInitial: true,
      ignored: (targetPath: string) => {
        if (!this.vaultRoot) return false
        return shouldIgnorePath(this.vaultRoot, targetPath)
      },
      awaitWriteFinish: {
        stabilityThreshold: 250,
        pollInterval: 80
      }
    })

    this.watcher.on('add', (p) => {
      this.indexFile(p)
      this.scheduleSnapshotBroadcast()
    })
    this.watcher.on('change', (p) => {
      this.indexFile(p)
      this.scheduleSnapshotBroadcast()
    })
    this.watcher.on('unlink', (p) => {
      this.handleUnlink(p)
      this.scheduleSnapshotBroadcast()
    })
  }

  private scheduleSnapshotBroadcast(): void {
    if (!this.onSnapshotChanged) return
    if (this.broadcastTimer) clearTimeout(this.broadcastTimer)
    this.broadcastTimer = setTimeout(() => {
      if (this.vaultRoot && this.onSnapshotChanged) {
        this.onSnapshotChanged(this.getSnapshot())
      }
    }, 200)
  }

  public getSnapshot(): VaultSnapshot {
    if (!this.vaultRoot) {
      throw new Error('No Vault is currently open')
    }

    const buildTree = (dir: string): VaultFileNode[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true })
      const dirs: VaultFileNode[] = []
      const files: VaultFileNode[] = []

      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (shouldIgnorePath(this.vaultRoot!, full)) continue
        const rel = path.relative(this.vaultRoot!, full).replace(/\\/g, '/')

        if (entry.isDirectory()) {
          const children = buildTree(full)
          if (children.length > 0) {
            dirs.push({
              id: `dir:${rel}`,
              name: entry.name,
              relPath: rel,
              type: 'dir',
              children
            })
          }
        } else if (entry.isFile()) {
          const docId = this.idByAbsPath.get(path.normalize(full))
          if (!docId) continue
          const rec = this.docsById.get(docId)
          if (!rec) continue
          files.push({
            id: rec.docId,
            name: entry.name,
            relPath: rec.relPath,
            type: rec.kind,
            docId: rec.docId,
            title: rec.summary.title,
            tags: rec.summary.tags,
            autoFeatures: rec.summary.autoFeatures,
            hasNote: rec.summary.hasNote,
            thumbnailUrl: rec.summary.thumbnailUrl,
            updatedAt: rec.summary.updatedAt
          })
        }
      }

      dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
      files.sort((a, b) => (a.title ?? a.name).localeCompare(b.title ?? b.name, 'zh-CN'))
      return [...dirs, ...files]
    }

    const docs = Array.from(this.docsById.values())
      .map((r) => r.summary)
      .sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))

    return {
      rootPath: this.vaultRoot,
      name: path.basename(this.vaultRoot),
      tree: buildTree(this.vaultRoot),
      docs,
      networkMode: this.proxy?.getMode() ?? 'online-cache'
    }
  }

  public getDocDetail(docId: string): DocDetailResponse | null {
    const rec = this.resolveDoc(docId)
    if (!rec) return null
    const backlinks = this.getBacklinks(docId)

    if (rec.kind === 'markdown') {
      const markdownContent = fs.existsSync(rec.absPath)
        ? fs.readFileSync(rec.absPath, 'utf-8')
        : ''
      return {
        doc: rec.summary,
        sidecar: null,
        markdownContent,
        noteContent: '',
        backlinks
      }
    }

    const sidecar = readSidecarIfExists(rec.absPath) ?? rec.sidecar
    const noteContent = readCompanionNote(rec.absPath)
    return {
      doc: rec.summary,
      sidecar,
      noteContent,
      backlinks
    }
  }

  public updateDocMeta(docId: string, patch: DocMetaUpdate): DocDetailResponse | null {
    const rec = this.resolveDoc(docId)
    if (!rec || rec.kind === 'markdown') return null
    const current = loadOrCreateSidecar(rec.absPath)
    const next: MicaSidecar = {
      ...current,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
      ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
      ...(patch.sourceModel !== undefined ? { sourceModel: patch.sourceModel } : {}),
      ...(patch.sourceUrl !== undefined ? { sourceUrl: patch.sourceUrl } : {}),
      ...(patch.darkMode !== undefined ? { darkMode: patch.darkMode } : {})
    }
    saveSidecar(rec.absPath, next)
    this.indexArtifactFile(rec.absPath)
    this.scheduleSnapshotBroadcast()
    return this.getDocDetail(docId)
  }

  public saveDocState(docId: string, state: Record<string, string>): void {
    const rec = this.resolveDoc(docId)
    if (!rec || rec.kind === 'markdown') return
    const current = loadOrCreateSidecar(rec.absPath)
    current.state = state
    saveSidecar(rec.absPath, current)
    rec.sidecar = current
  }

  public updateRenderedText(docId: string, text: string): void {
    const rec = this.resolveDoc(docId)
    if (!rec || rec.kind === 'markdown') return
    const cleaned = text.replace(/\s+/g, ' ').trim()
    if (!cleaned) return
    const prev = this.renderedTextCache.get(rec.docId)
    if (prev === cleaned) return
    this.renderedTextCache.set(rec.docId, cleaned)
    this.indexArtifactFile(rec.absPath)
  }

  public readNote(docId: string): string {
    const rec = this.resolveDoc(docId)
    if (!rec) return ''
    if (rec.kind === 'markdown') {
      return fs.existsSync(rec.absPath) ? fs.readFileSync(rec.absPath, 'utf-8') : ''
    }
    return readCompanionNote(rec.absPath)
  }

  public writeNote(docId: string, content: string): void {
    const rec = this.resolveDoc(docId)
    if (!rec) return
    if (rec.kind === 'markdown') {
      atomicWriteFileSync(rec.absPath, content)
      this.indexMarkdownFile(rec.absPath)
    } else {
      writeCompanionNote(rec.absPath, content)
      this.indexArtifactFile(rec.absPath)
    }
    this.scheduleSnapshotBroadcast()
  }

  public importFiles(filePaths: string[], targetDir?: string): VaultSnapshot {
    if (!this.vaultRoot) throw new Error('No Vault open')
    const imported = importFilesFromPaths(this.vaultRoot, filePaths, targetDir)
    for (const item of imported) {
      this.indexFile(item.absPath)
    }
    const snap = this.getSnapshot()
    this.scheduleSnapshotBroadcast()
    return snap
  }

  public importHtml(payload: ImportHtmlPayload): { docId: string; snapshot: VaultSnapshot } {
    if (!this.vaultRoot) throw new Error('No Vault open')
    const res = importHtmlSource(this.vaultRoot, payload)
    this.indexFile(res.absPath)
    const snapshot = this.getSnapshot()
    this.scheduleSnapshotBroadcast()
    return { docId: res.docId, snapshot }
  }

  public search(query: string): SearchResultItem[] {
    if (!this.index) return []
    return this.index.search(query)
  }

  public getBacklinks(docId: string): BacklinkItem[] {
    if (!this.index) return []
    const rec = this.resolveDoc(docId)
    if (!rec) return []
    const parsed = path.parse(rec.relPath)
    const relNoExt = rec.relPath.replace(/\.(html?|jsx|tsx|md)$/i, '')
    const candidates = [rec.summary.title, parsed.name, relNoExt, rec.relPath]
    return this.index.getBacklinks(candidates, rec.docId)
  }

  public loadWorkspaceLayout(): unknown | null {
    if (!this.vaultRoot) return null
    const layoutPath = path.join(this.vaultRoot, '.mica', 'cache', 'workspace-layout.json')
    if (!fs.existsSync(layoutPath)) return null
    try {
      return JSON.parse(fs.readFileSync(layoutPath, 'utf-8')) as unknown
    } catch {
      return null
    }
  }

  public saveWorkspaceLayout(layout: unknown): void {
    if (!this.vaultRoot) return
    const layoutPath = path.join(this.vaultRoot, '.mica', 'cache', 'workspace-layout.json')
    atomicWriteFileSync(layoutPath, JSON.stringify(layout, null, 2))
  }

  public getNetworkMode(): NetworkMode {
    return this.proxy?.getMode() ?? 'online-cache'
  }

  public setNetworkMode(mode: NetworkMode): NetworkMode {
    if (!this.proxy) return mode
    this.proxy.setMode(mode)
    this.scheduleSnapshotBroadcast()
    return this.proxy.getMode()
  }

  public getNetworkStats(): DocNetworkStats {
    return (
      this.proxy?.getStats() ?? {
        cachedHits: 0,
        fetchedAndCached: 0,
        blocked: 0,
        recentEvents: []
      }
    )
  }
}
