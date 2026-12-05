import fs from 'node:fs'
import path from 'node:path'
import * as parse5 from 'parse5'
import type { DocKind, HeadingItem } from '../../shared/types'
import { extractJsxTitleAndFeatures } from '../runtime/jsxRuntime'
import { loadOrCreateSidecar } from './sidecar'

export interface ExtractedHtmlSummary {
  title: string
  text: string
  headings: HeadingItem[]
  autoFeatures: string[]
}

const SKIP_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template'])
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

type Parse5Node = {
  nodeName: string
  tagName?: string
  value?: string
  childNodes?: Parse5Node[]
}

function collectText(node: Parse5Node, parts: string[]): void {
  if (node.nodeName === '#text' && node.value) {
    const cleaned = node.value.replace(/\s+/g, ' ').trim()
    if (cleaned) parts.push(cleaned)
    return
  }
  if (node.tagName && SKIP_TEXT_TAGS.has(node.tagName.toLowerCase())) {
    return
  }
  if (node.childNodes) {
    for (const child of node.childNodes) {
      collectText(child, parts)
    }
  }
}

function walkDom(
  node: Parse5Node,
  state: { titleTag: string; headings: HeadingItem[]; textParts: string[] }
): void {
  const tag = node.tagName?.toLowerCase()
  if (tag === 'title' && !state.titleTag) {
    const parts: string[] = []
    collectText(node, parts)
    state.titleTag = parts.join(' ').trim()
    return
  }

  if (tag && SKIP_TEXT_TAGS.has(tag)) {
    return
  }

  if (tag && HEADING_TAGS.has(tag)) {
    const parts: string[] = []
    collectText(node, parts)
    const headingText = parts.join(' ').trim()
    if (headingText) {
      state.headings.push({
        level: Number(tag.slice(1)),
        text: headingText,
        index: state.headings.length
      })
    }
  }

  if (node.nodeName === '#text' && node.value) {
    const cleaned = node.value.replace(/\s+/g, ' ').trim()
    if (cleaned) state.textParts.push(cleaned)
  }

  if (node.childNodes) {
    for (const child of node.childNodes) {
      walkDom(child, state)
    }
  }
}

export function detectHtmlFeatures(html: string): string[] {
  const features: string[] = []
  if (/(chart\.js|echarts|plotly|recharts|<canvas\b)/i.test(html)) {
    features.push('含图表')
  }
  if (/(katex|mathjax|\\\(|\\\[)/i.test(html)) {
    features.push('数学公式')
  }
  if (/(<input\b|<select\b|<button\b|addEventListener|onclick=)/i.test(html)) {
    features.push('可交互')
  }
  if (/<svg\b/i.test(html)) {
    features.push('SVG矢量')
  }
  return features
}

export function extractTitleAndFeatures(html: string, fallbackTitle = ''): ExtractedHtmlSummary {
  const doc = parse5.parse(html) as unknown as Parse5Node
  const state = {
    titleTag: '',
    headings: [] as HeadingItem[],
    textParts: [] as string[]
  }
  walkDom(doc, state)

  const h1 = state.headings.find((h) => h.level === 1)?.text
  const title = state.titleTag || h1 || fallbackTitle || 'Untitled Artifact'
  const text = state.textParts.join(' ').replace(/\s+/g, ' ').trim()
  const autoFeatures = detectHtmlFeatures(html)

  return {
    title,
    text,
    headings: state.headings,
    autoFeatures
  }
}

const INVALID_WIN_CHARS = /[<>:"/\\|?*\x00-\x1f]/g
const RESERVED_WIN_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

export function sanitizeFilename(raw: string, fallback = 'untitled-artifact'): string {
  let cleaned = raw
    .replace(INVALID_WIN_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')

  if (!cleaned || RESERVED_WIN_NAMES.test(cleaned)) {
    cleaned = fallback
  }

  if (cleaned.length > 80) {
    cleaned = cleaned.slice(0, 80).trim().replace(/[. ]+$/, '')
  }

  return cleaned || fallback
}

export function resolveUniqueFilePath(dir: string, baseName: string, ext: string): string {
  const normalizedExt = ext.startsWith('.') ? ext : `.${ext}`
  let candidate = path.join(dir, `${baseName}${normalizedExt}`)
  let counter = 2
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${baseName}-${counter}${normalizedExt}`)
    counter += 1
  }
  return candidate
}

function resolveTargetDirInsideVault(vaultRoot: string, targetDir?: string): string {
  const rootResolved = path.resolve(vaultRoot)
  if (!targetDir) return rootResolved
  const resolved = path.resolve(rootResolved, targetDir)
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
    throw new Error('Target directory escapes vault root')
  }
  fs.mkdirSync(resolved, { recursive: true })
  return resolved
}

export interface ImportHtmlInput {
  html: string
  filename?: string
  targetDir?: string
  prompt?: string
  sourceModel?: string
  tags?: string[]
  format?: 'html' | 'jsx' | 'tsx'
}

export function detectCodeFormat(source: string): 'html' | 'tsx' {
  const trimmed = source.trim()
  if (/^\s*(<!doctype|<html\b)/i.test(trimmed)) {
    return 'html'
  }
  if (
    /(^\s*import\s+[\s\S]*?\s+from\s+['"]react['"]|export\s+default\s+(?:function|const|class)|return\s*\(\s*<)/m.test(
      trimmed
    ) &&
    !(/<body\b/i.test(trimmed))
  ) {
    return 'tsx'
  }
  return 'html'
}

export function importHtmlSource(
  vaultRoot: string,
  input: ImportHtmlInput
): { absPath: string; relPath: string; docId: string; kind: DocKind } {
  const destDir = resolveTargetDirInsideVault(vaultRoot, input.targetDir)
  const format = input.format ?? detectCodeFormat(input.html)
  const isJsx = format === 'jsx' || format === 'tsx'
  const ext = format === 'jsx' ? '.jsx' : format === 'tsx' ? '.tsx' : '.html'

  const extracted = isJsx
    ? extractJsxTitleAndFeatures(
        input.html,
        input.filename ? path.parse(input.filename).name : 'ReactArtifact'
      )
    : extractTitleAndFeatures(input.html)

  const rawBase = input.filename
    ? path.parse(input.filename).name
    : extracted.title
  const safeBase = sanitizeFilename(rawBase)
  const absPath = resolveUniqueFilePath(destDir, safeBase, ext)

  fs.writeFileSync(absPath, input.html, 'utf-8')

  const sidecar = loadOrCreateSidecar(absPath, {
    title: extracted.title,
    autoFeatures: extracted.autoFeatures,
    prompt: input.prompt?.trim() || undefined,
    sourceModel: input.sourceModel?.trim() || undefined,
    tags: input.tags?.filter(Boolean) ?? []
  })

  return {
    absPath,
    relPath: path.relative(vaultRoot, absPath).replace(/\\/g, '/'),
    docId: sidecar.docId,
    kind: isJsx ? 'jsx' : 'html'
  }
}

export function importFilesFromPaths(
  vaultRoot: string,
  filePaths: string[],
  targetDir?: string
): Array<{ absPath: string; relPath: string; kind: DocKind }> {
  const destDir = resolveTargetDirInsideVault(vaultRoot, targetDir)
  const imported: Array<{ absPath: string; relPath: string; kind: DocKind }> = []

  for (const srcPath of filePaths) {
    if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) continue
    const parsed = path.parse(srcPath)
    const lowerExt = parsed.ext.toLowerCase()

    if (lowerExt === '.html' || lowerExt === '.htm') {
      const html = fs.readFileSync(srcPath, 'utf-8')
      const safeBase = sanitizeFilename(parsed.name)
      const destPath = resolveUniqueFilePath(destDir, safeBase, '.html')
      fs.writeFileSync(destPath, html, 'utf-8')
      const extracted = extractTitleAndFeatures(html, parsed.name)
      loadOrCreateSidecar(destPath, {
        title: extracted.title,
        autoFeatures: extracted.autoFeatures
      })
      imported.push({
        absPath: destPath,
        relPath: path.relative(vaultRoot, destPath).replace(/\\/g, '/'),
        kind: 'html'
      })
    } else if (lowerExt === '.jsx' || lowerExt === '.tsx') {
      const source = fs.readFileSync(srcPath, 'utf-8')
      const safeBase = sanitizeFilename(parsed.name)
      const destPath = resolveUniqueFilePath(destDir, safeBase, lowerExt)
      fs.writeFileSync(destPath, source, 'utf-8')
      const extracted = extractJsxTitleAndFeatures(source, parsed.name)
      loadOrCreateSidecar(destPath, {
        title: extracted.title,
        autoFeatures: extracted.autoFeatures
      })
      imported.push({
        absPath: destPath,
        relPath: path.relative(vaultRoot, destPath).replace(/\\/g, '/'),
        kind: 'jsx'
      })
    } else if (lowerExt === '.md') {
      const safeBase = sanitizeFilename(parsed.name)
      const destPath = resolveUniqueFilePath(destDir, safeBase, '.md')
      fs.copyFileSync(srcPath, destPath)
      imported.push({
        absPath: destPath,
        relPath: path.relative(vaultRoot, destPath).replace(/\\/g, '/'),
        kind: 'markdown'
      })
    }
  }

  return imported
}
