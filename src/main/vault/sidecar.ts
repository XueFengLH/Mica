import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DarkModePreference, MicaSidecar } from '../../shared/types'

export function computeSha256(content: Buffer | string): string {
  return crypto.createHash('sha256').update(content).digest('hex')
}

export function getSidecarPath(htmlPath: string): string {
  const parsed = path.parse(htmlPath)
  return path.join(parsed.dir, `${parsed.name}.mica.json`)
}

export function getCompanionNotePath(htmlPath: string): string {
  const parsed = path.parse(htmlPath)
  return path.join(parsed.dir, `${parsed.name}.note.md`)
}

export function isSidecarFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.mica.json')
}

export function isCompanionNoteFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.note.md')
}

export function isHtmlFile(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  return lower.endsWith('.html') || lower.endsWith('.htm')
}

export function isJsxFile(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  return lower.endsWith('.jsx') || lower.endsWith('.tsx')
}

export function isArtifactFile(filePath: string): boolean {
  return isHtmlFile(filePath) || isJsxFile(filePath)
}

export function atomicWriteFileSync(targetPath: string, data: string | Buffer): void {
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, data)
  try {
    fs.renameSync(tmpPath, targetPath)
  } catch (err) {
    // Fallback on Windows if target is briefly locked
    try {
      fs.copyFileSync(tmpPath, targetPath)
    } finally {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath)
      }
    }
    if (!fs.existsSync(targetPath)) {
      throw err
    }
  }
}

export interface InitialSidecarMeta {
  title?: string
  tags?: string[]
  autoFeatures?: string[]
  prompt?: string
  sourceModel?: string
  sourceUrl?: string
  darkMode?: DarkModePreference
}

export function readSidecarIfExists(htmlPath: string): MicaSidecar | null {
  const sidecarPath = getSidecarPath(htmlPath)
  if (!fs.existsSync(sidecarPath)) return null
  try {
    const raw = fs.readFileSync(sidecarPath, 'utf-8')
    const parsed = JSON.parse(raw) as Partial<MicaSidecar>
    if (!parsed || typeof parsed !== 'object' || !parsed.docId) {
      return null
    }
    return {
      schemaVersion: 1,
      docId: String(parsed.docId).toLowerCase(),
      sha256: parsed.sha256 ?? '',
      title: parsed.title,
      tags: Array.isArray(parsed.tags) ? parsed.tags : [],
      autoFeatures: Array.isArray(parsed.autoFeatures) ? parsed.autoFeatures : [],
      prompt: parsed.prompt,
      sourceModel: parsed.sourceModel,
      sourceUrl: parsed.sourceUrl,
      darkMode: parsed.darkMode ?? 'original',
      state: parsed.state && typeof parsed.state === 'object' ? parsed.state : {},
      annotations: Array.isArray(parsed.annotations) ? parsed.annotations : [],
      createdAt: parsed.createdAt ?? new Date().toISOString(),
      updatedAt: parsed.updatedAt ?? new Date().toISOString()
    }
  } catch {
    return null
  }
}

export function saveSidecar(htmlPath: string, sidecar: MicaSidecar): void {
  const sidecarPath = getSidecarPath(htmlPath)
  const payload: MicaSidecar = {
    ...sidecar,
    schemaVersion: 1,
    docId: sidecar.docId.toLowerCase(),
    updatedAt: new Date().toISOString()
  }
  atomicWriteFileSync(sidecarPath, JSON.stringify(payload, null, 2) + '\n')
}

export function loadOrCreateSidecar(
  htmlPath: string,
  initialMeta?: InitialSidecarMeta
): MicaSidecar {
  const htmlBuffer = fs.readFileSync(htmlPath)
  const sha256 = computeSha256(htmlBuffer)
  const existing = readSidecarIfExists(htmlPath)

  if (existing) {
    let changed = false
    if (existing.sha256 !== sha256) {
      existing.sha256 = sha256
      changed = true
    }
    if (initialMeta?.autoFeatures && initialMeta.autoFeatures.length > 0) {
      const merged = Array.from(new Set([...existing.autoFeatures, ...initialMeta.autoFeatures]))
      if (merged.length !== existing.autoFeatures.length) {
        existing.autoFeatures = merged
        changed = true
      }
    }
    if (initialMeta?.title && !existing.title) {
      existing.title = initialMeta.title
      changed = true
    }
    if (changed) {
      saveSidecar(htmlPath, existing)
    }
    return existing
  }

  const now = new Date().toISOString()
  const sidecar: MicaSidecar = {
    schemaVersion: 1,
    docId: crypto.randomUUID().toLowerCase(),
    sha256,
    title: initialMeta?.title,
    tags: initialMeta?.tags ?? [],
    autoFeatures: initialMeta?.autoFeatures ?? [],
    prompt: initialMeta?.prompt,
    sourceModel: initialMeta?.sourceModel,
    sourceUrl: initialMeta?.sourceUrl,
    darkMode: initialMeta?.darkMode ?? 'original',
    state: {},
    annotations: [],
    createdAt: now,
    updatedAt: now
  }
  saveSidecar(htmlPath, sidecar)
  return sidecar
}

export function readCompanionNote(htmlPath: string): string {
  const notePath = getCompanionNotePath(htmlPath)
  if (!fs.existsSync(notePath)) return ''
  return fs.readFileSync(notePath, 'utf-8')
}

export function writeCompanionNote(htmlPath: string, content: string): void {
  const notePath = getCompanionNotePath(htmlPath)
  if (content.trim().length === 0 && !fs.existsSync(notePath)) {
    // Avoid creating empty .note.md clutter
    return
  }
  atomicWriteFileSync(notePath, content)
}

function walkSidecarFiles(dir: string, out: string[]): void {
  if (!fs.existsSync(dir)) return
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name === '.mica' || entry.name === '.git' || entry.name === 'node_modules') {
      continue
    }
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walkSidecarFiles(full, out)
    } else if (entry.isFile() && isSidecarFile(entry.name)) {
      out.push(full)
    }
  }
}

function findCorrespondingArtifact(sidecarPath: string): string | null {
  const base = sidecarPath.slice(0, -'.mica.json'.length)
  for (const ext of ['.html', '.htm', '.jsx', '.tsx', '.HTML', '.HTM', '.JSX', '.TSX']) {
    const candidate = `${base}${ext}`
    if (fs.existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

/**
 * Self-healing reconciliation: when a user renames or moves an .html/.jsx/.tsx file in
 * OS file explorer, locate any orphaned .mica.json with matching sha256 and
 * migrate both the sidecar and .note.md to follow the new artifact path.
 */
export function reconcileRenamedHtml(
  vaultRoot: string,
  newHtmlPath: string,
  sha256: string
): MicaSidecar | null {
  const targetSidecarPath = getSidecarPath(newHtmlPath)
  if (fs.existsSync(targetSidecarPath)) {
    return readSidecarIfExists(newHtmlPath)
  }

  const allSidecars: string[] = []
  walkSidecarFiles(vaultRoot, allSidecars)

  for (const orphanSidecarPath of allSidecars) {
    if (findCorrespondingArtifact(orphanSidecarPath)) continue
    try {
      const raw = fs.readFileSync(orphanSidecarPath, 'utf-8')
      const parsed = JSON.parse(raw) as MicaSidecar
      if (parsed && parsed.sha256 === sha256 && parsed.docId) {
        fs.mkdirSync(path.dirname(targetSidecarPath), { recursive: true })
        fs.renameSync(orphanSidecarPath, targetSidecarPath)

        const orphanBase = orphanSidecarPath.slice(0, -'.mica.json'.length)
        const orphanNotePath = `${orphanBase}.note.md`
        const targetNotePath = getCompanionNotePath(newHtmlPath)
        if (fs.existsSync(orphanNotePath) && !fs.existsSync(targetNotePath)) {
          fs.renameSync(orphanNotePath, targetNotePath)
        }
        return readSidecarIfExists(newHtmlPath)
      }
    } catch {
      // Ignore malformed orphan sidecars
    }
  }

  return null
}
