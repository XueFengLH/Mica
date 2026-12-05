import fs from 'node:fs'
import path from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import type { DocKind, ExportResult, MicaSidecar } from '../../shared/types'
import type { CachedUrlEntry } from '../runtime/assetProxy'
import {
  buildImportMap,
  buildJsxSandboxHtml,
  collectImportSpecifiers,
  transpileJsxArtifact
} from '../runtime/jsxRuntime'
import { atomicWriteFileSync } from './sidecar'

const MIME_BY_EXT: Record<string, string> = {
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
}

function readUrlIndex(vaultRoot: string): Record<string, CachedUrlEntry> {
  const indexPath = path.join(vaultRoot, '.mica', 'assets', 'url-index.json')
  if (!fs.existsSync(indexPath)) return {}
  try {
    const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as Record<string, CachedUrlEntry>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

interface ResolvedAsset {
  buffer: Buffer
  contentType: string
  contentHash?: string
  matchedUrls: string[]
}

function resolveCachedRemoteAsset(
  vaultRoot: string,
  urlIndex: Record<string, CachedUrlEntry>,
  rawUrl: string
): ResolvedAsset | null {
  let currentUrl: string
  try {
    currentUrl = new URL(rawUrl).toString()
  } catch {
    return null
  }

  const matchedUrls: string[] = []
  for (let hop = 0; hop < 5; hop++) {
    const entry = urlIndex[currentUrl]
    if (!entry) return null
    matchedUrls.push(currentUrl)

    if (entry.status >= 300 && entry.status < 400 && entry.location) {
      try {
        currentUrl = new URL(entry.location, currentUrl).toString()
        continue
      } catch {
        return null
      }
    }

    if (entry.contentHash) {
      const assetPath = path.join(vaultRoot, '.mica', 'assets', entry.contentHash)
      if (!fs.existsSync(assetPath)) return null
      return {
        buffer: fs.readFileSync(assetPath),
        contentType: entry.contentType?.split(';')[0].trim() || 'application/octet-stream',
        contentHash: entry.contentHash,
        matchedUrls
      }
    }
    return null
  }

  return null
}

function resolveLocalRelativeAsset(
  vaultRoot: string,
  docDir: string,
  rawUrl: string
): ResolvedAsset | null {
  if (/^(https?:|data:|blob:|mailto:|#|\/\/)/i.test(rawUrl)) return null
  const cleanPath = rawUrl.split('?')[0].split('#')[0]
  if (!cleanPath) return null

  const resolvedTarget = path.resolve(docDir, cleanPath)
  const resolvedVault = path.resolve(vaultRoot)
  if (
    resolvedTarget !== resolvedVault &&
    !resolvedTarget.startsWith(resolvedVault + path.sep)
  ) {
    return null
  }
  if (!fs.existsSync(resolvedTarget) || !fs.statSync(resolvedTarget).isFile()) {
    return null
  }

  const ext = path.extname(resolvedTarget).toLowerCase()
  return {
    buffer: fs.readFileSync(resolvedTarget),
    contentType: MIME_BY_EXT[ext] ?? 'application/octet-stream',
    matchedUrls: []
  }
}

function resolveAsset(
  vaultRoot: string,
  docDir: string,
  urlIndex: Record<string, CachedUrlEntry>,
  rawUrl: string,
  baseUrl?: string
): ResolvedAsset | null {
  let normalized = rawUrl.trim()
  if (!normalized || normalized.startsWith('data:') || normalized.startsWith('blob:')) {
    return null
  }
  if (normalized.startsWith('//')) {
    normalized = `https:${normalized}`
  }
  if (baseUrl && !/^https?:/i.test(normalized)) {
    try {
      normalized = new URL(normalized, baseUrl).toString()
    } catch {
      // Fallback to local resolution
    }
  }
  if (/^https?:/i.test(normalized)) {
    return resolveCachedRemoteAsset(vaultRoot, urlIndex, normalized)
  }
  return resolveLocalRelativeAsset(vaultRoot, docDir, normalized)
}

function inlineCssUrls(
  cssText: string,
  cssUrl: string,
  vaultRoot: string,
  docDir: string,
  urlIndex: Record<string, CachedUrlEntry>,
  unresolved: Set<string>,
  onInlined: () => void
): string {
  return cssText.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, ref: string) => {
    const trimmed = ref.trim()
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('#')) {
      return full
    }
    const resolved = resolveAsset(vaultRoot, docDir, urlIndex, trimmed, /^https?:/i.test(cssUrl) ? cssUrl : undefined)
    if (!resolved) {
      if (/^https?:/i.test(trimmed)) unresolved.add(trimmed)
      return full
    }
    onInlined()
    const dataUri = `data:${resolved.contentType};base64,${resolved.buffer.toString('base64')}`
    return `url(${quote || '"'}${dataUri}${quote || '"'})`
  })
}

export interface ExportArtifactOptions {
  vaultRoot: string
  absPath: string
  kind: DocKind
  title: string
  sidecar: MicaSidecar | null
  noteContent: string
  outputPath: string
}

export function exportStandaloneHtml(options: ExportArtifactOptions): ExportResult {
  const { vaultRoot, absPath, kind, title, sidecar, noteContent, outputPath } = options
  const docDir = path.dirname(absPath)
  const urlIndex = readUrlIndex(vaultRoot)
  const unresolved = new Set<string>()
  let inlinedCount = 0

  let html = ''
  if (kind === 'jsx') {
    const source = fs.readFileSync(absPath, 'utf-8')
    const transpiled = transpileJsxArtifact(source, path.basename(absPath))
    const importMap = buildImportMap(collectImportSpecifiers(source))
    // Rewrite internal /__mica_entry.mjs reference to inline module data URL for standalone HTML
    const baseShell = buildJsxSandboxHtml({
      title,
      importMap,
      transpileError: transpiled.error
    })
    if (!transpiled.error) {
      const moduleDataUrl = `data:text/javascript;base64,${Buffer.from(transpiled.code, 'utf-8').toString('base64')}`
      html = baseShell.replace("import('/__mica_entry.mjs')", `import('${moduleDataUrl}')`)
      inlinedCount += 1
    } else {
      html = baseShell
    }
  } else {
    html = fs.readFileSync(absPath, 'utf-8')
  }

  // 1. Inline <script src="..."></script>
  html = html.replace(
    /<script\b([^>]*?)\bsrc=(["'])([^"']+)\2([^>]*)><\/script>/gi,
    (full, before: string, _q: string, src: string, after: string) => {
      const resolved = resolveAsset(vaultRoot, docDir, urlIndex, src)
      if (!resolved) {
        if (/^https?:/i.test(src) || src.startsWith('//')) unresolved.add(src)
        return full
      }
      inlinedCount += 1
      const safeJs = resolved.buffer.toString('utf-8').replace(/<\/script/gi, '<\\/script')
      const attrs = `${before} ${after}`.replace(/\s+/g, ' ').trim()
      return `<script${attrs ? ' ' + attrs : ''} data-mica-inlined="${src.replace(/"/g, '&quot;')}">\n${safeJs}\n</script>`
    }
  )

  // 2. Inline <link rel="stylesheet" href="...">
  html = html.replace(
    /<link\b([^>]*?)href=(["'])([^"']+)\2([^>]*)\/?>/gi,
    (full, before: string, _q: string, href: string, after: string) => {
      const combined = `${before} ${after}`
      if (!/\brel=(["'])stylesheet\1/i.test(combined)) {
        return full
      }
      const resolved = resolveAsset(vaultRoot, docDir, urlIndex, href)
      if (!resolved) {
        if (/^https?:/i.test(href) || href.startsWith('//')) unresolved.add(href)
        return full
      }
      inlinedCount += 1
      const cssInlined = inlineCssUrls(
        resolved.buffer.toString('utf-8'),
        href,
        vaultRoot,
        docDir,
        urlIndex,
        unresolved,
        () => {
          inlinedCount += 1
        }
      )
      return `<style data-mica-inlined="${href.replace(/"/g, '&quot;')}">\n${cssInlined}\n</style>`
    }
  )

  // 3. Inline <img src="...">
  html = html.replace(
    /<img\b([^>]*?)\bsrc=(["'])([^"']+)\2([^>]*?)>/gi,
    (full, before: string, _q: string, src: string, after: string) => {
      const resolved = resolveAsset(vaultRoot, docDir, urlIndex, src)
      if (!resolved) {
        if (/^https?:/i.test(src) || src.startsWith('//')) unresolved.add(src)
        return full
      }
      inlinedCount += 1
      const dataUri = `data:${resolved.contentType};base64,${resolved.buffer.toString('base64')}`
      return `<img${before}src="${dataUri}"${after}>`
    }
  )

  // 4. Embed Mica metadata & companion note safely as non-executing JSON script
  const metaJson = JSON.stringify(
    {
      exportedBy: 'Mica (云母)',
      exportedAt: new Date().toISOString(),
      title,
      tags: sidecar?.tags ?? [],
      autoFeatures: sidecar?.autoFeatures ?? [],
      prompt: sidecar?.prompt,
      sourceModel: sidecar?.sourceModel,
      companionNote: noteContent || undefined
    },
    null,
    2
  ).replace(/<\/script/gi, '<\\/script')

  const metaTag = `\n<script type="application/json" id="mica-export-meta">\n${metaJson}\n</script>\n`
  if (/<\/body>/i.test(html)) {
    html = html.replace(/<\/body>/i, `${metaTag}</body>`)
  } else {
    html += metaTag
  }

  atomicWriteFileSync(outputPath, html)
  return {
    outputPath,
    inlinedCount,
    unresolvedUrls: Array.from(unresolved)
  }
}

export function exportOfflineZip(options: ExportArtifactOptions): ExportResult {
  const { vaultRoot, absPath, kind, title, sidecar, noteContent, outputPath } = options
  const parsed = path.parse(absPath)
  const sourceText = fs.readFileSync(absPath, 'utf-8')
  const urlIndex = readUrlIndex(vaultRoot)

  const files: Record<string, Uint8Array> = {}
  files[parsed.base] = strToU8(sourceText)

  if (sidecar) {
    files[`${parsed.name}.mica.json`] = strToU8(JSON.stringify(sidecar, null, 2) + '\n')
  }
  if (noteContent.trim()) {
    files[`${parsed.name}.note.md`] = strToU8(noteContent)
  }

  // Collect all cached remote URLs referenced by the artifact
  const referencedUrls = new Set<string>()
  const urlMatches = sourceText.matchAll(/https?:\/\/[^\s"'`)<>]+/gi)
  for (const match of urlMatches) {
    referencedUrls.add(match[0])
  }

  const subsetUrlIndex: Record<string, CachedUrlEntry> = {}
  for (const rawUrl of referencedUrls) {
    let cur = rawUrl
    for (let hop = 0; hop < 5; hop++) {
      let normalized: string
      try {
        normalized = new URL(cur).toString()
      } catch {
        break
      }
      const entry = urlIndex[normalized]
      if (!entry) break
      subsetUrlIndex[normalized] = entry
      if (entry.status >= 300 && entry.status < 400 && entry.location) {
        try {
          cur = new URL(entry.location, normalized).toString()
          continue
        } catch {
          break
        }
      }
      if (entry.contentHash) {
        const assetPath = path.join(vaultRoot, '.mica', 'assets', entry.contentHash)
        if (fs.existsSync(assetPath)) {
          files[`assets/${entry.contentHash}`] = new Uint8Array(fs.readFileSync(assetPath))
        }
      }
      break
    }
  }

  if (Object.keys(subsetUrlIndex).length > 0) {
    files['assets/url-index.json'] = strToU8(JSON.stringify(subsetUrlIndex, null, 2))
  }

  const readmeLines = [
    `Mica（云母）离线导出归档包`,
    `================================`,
    `文档标题: ${title}`,
    `原始文件: ${parsed.base} (${kind})`,
    `导出时间: ${new Date().toISOString()}`,
    `生成模型: ${sidecar?.sourceModel ?? '未知'}`,
    `标签: ${(sidecar?.tags ?? []).join(', ') || '无'}`,
    sidecar?.prompt ? `\n原始 Prompt:\n${sidecar.prompt}\n` : '',
    `说明: 本归档包保留原始源码、.mica.json Sidecar、伴随笔记及已缓存的离线资源映射。`
  ].filter(Boolean)

  files['README-EXPORT.txt'] = strToU8(readmeLines.join('\n') + '\n')

  const zipped = zipSync(files, { level: 6 })
  atomicWriteFileSync(outputPath, Buffer.from(zipped))

  return {
    outputPath,
    fileCount: Object.keys(files).length
  }
}
