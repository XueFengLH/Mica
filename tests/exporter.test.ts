import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { exportOfflineZip, exportStandaloneHtml } from '../src/main/vault/exporter'
import { loadOrCreateSidecar, writeCompanionNote } from '../src/main/vault/sidecar'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function seedCachedAsset(
  vaultRoot: string,
  url: string,
  body: string | Buffer,
  contentType: string
): string {
  const assetsDir = path.join(vaultRoot, '.mica', 'assets')
  fs.mkdirSync(assetsDir, { recursive: true })
  const buf = typeof body === 'string' ? Buffer.from(body, 'utf-8') : body
  const hash = crypto.createHash('sha256').update(buf).digest('hex')
  fs.writeFileSync(path.join(assetsDir, hash), buf)

  const indexPath = path.join(assetsDir, 'url-index.json')
  const index = fs.existsSync(indexPath)
    ? (JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as Record<string, unknown>)
    : {}
  index[new URL(url).toString()] = {
    status: 200,
    contentHash: hash,
    contentType,
    cachedAt: new Date().toISOString()
  }
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2))
  return hash
}

describe('exporter (standalone HTML + offline ZIP)', () => {
  it('inlines cached scripts, CSS with url() fonts, redirects, images, and metadata into standalone HTML', () => {
    const vault = makeTempDir('mica-export-html-')
    const outDir = makeTempDir('mica-export-out-')

    // Seed redirect + CSS + font + JS + image
    const assetsDir = path.join(vault, '.mica', 'assets')
    fs.mkdirSync(assetsDir, { recursive: true })
    const scriptUrl = 'https://cdn.example.com/app.js'
    const redirectUrl = 'https://esm.sh/pkg'
    const finalPkgUrl = 'https://esm.sh/pkg@1.0.0/index.mjs'
    const cssUrl = 'https://fonts.example.com/style.css'
    const fontUrl = 'https://fonts.example.com/font.woff2'

    seedCachedAsset(vault, scriptUrl, 'console.log("ok</script>");', 'application/javascript')
    seedCachedAsset(vault, finalPkgUrl, 'export const x = 1;', 'application/javascript')
    seedCachedAsset(vault, fontUrl, Buffer.from([1, 2, 3, 4]), 'font/woff2')
    seedCachedAsset(vault, cssUrl, "@font-face{src:url('https://fonts.example.com/font.woff2')}", 'text/css')

    // Add 302 redirect entry in url-index.json
    const indexPath = path.join(assetsDir, 'url-index.json')
    const urlIndex = JSON.parse(fs.readFileSync(indexPath, 'utf-8'))
    urlIndex[new URL(redirectUrl).toString()] = {
      status: 302,
      location: finalPkgUrl,
      cachedAt: new Date().toISOString()
    }
    fs.writeFileSync(indexPath, JSON.stringify(urlIndex, null, 2))

    // Local relative image
    fs.writeFileSync(path.join(vault, 'logo.png'), Buffer.from([137, 80, 78, 71]))

    const htmlPath = path.join(vault, 'lesson.html')
    fs.writeFileSync(
      htmlPath,
      `<!doctype html><html><head>
        <title>Export Test</title>
        <link rel="stylesheet" href="${cssUrl}" />
        <script src="${scriptUrl}"></script>
        <script src="${redirectUrl}"></script>
        <script src="https://uncached.example.com/miss.js"></script>
      </head><body><img src="logo.png" /></body></html>`
    )

    const sidecar = loadOrCreateSidecar(htmlPath, { title: 'Export Test', tags: ['导出'] })
    writeCompanionNote(htmlPath, '这是伴随笔记内容')

    const outHtml = path.join(outDir, 'lesson.standalone.html')
    const result = exportStandaloneHtml({
      vaultRoot: vault,
      absPath: htmlPath,
      kind: 'html',
      title: 'Export Test',
      sidecar,
      noteContent: '这是伴随笔记内容',
      outputPath: outHtml
    })

    expect(result.inlinedCount).toBeGreaterThanOrEqual(5)
    expect(result.unresolvedUrls).toEqual(['https://uncached.example.com/miss.js'])

    const written = fs.readFileSync(outHtml, 'utf-8')
    expect(written).toContain('data:font/woff2;base64,')
    expect(written).toContain('data:image/png;base64,')
    expect(written).toContain('ok<\\/script>')
    expect(written).toContain('export const x = 1;')
    expect(written).toContain('这是伴随笔记内容')
  })

  it('bundles source, sidecar, companion note, and cached assets into a valid ZIP archive', () => {
    const vault = makeTempDir('mica-export-zip-')
    const outDir = makeTempDir('mica-export-zip-out-')

    const jsUrl = 'https://cdn.example.com/chart.js'
    const hash = seedCachedAsset(vault, jsUrl, 'window.Chart = {};', 'application/javascript')

    const htmlPath = path.join(vault, 'chart-demo.html')
    fs.writeFileSync(htmlPath, `<html><head><script src="${jsUrl}"></script></head><body>Hi</body></html>`)
    const sidecar = loadOrCreateSidecar(htmlPath, {
      title: 'Chart Demo',
      prompt: '画一个折线图',
      sourceModel: 'Claude'
    })
    writeCompanionNote(htmlPath, '重点图表笔记')

    const zipPath = path.join(outDir, 'chart-demo.zip')
    const result = exportOfflineZip({
      vaultRoot: vault,
      absPath: htmlPath,
      kind: 'html',
      title: 'Chart Demo',
      sidecar,
      noteContent: '重点图表笔记',
      outputPath: zipPath
    })

    expect(result.fileCount).toBeGreaterThanOrEqual(6)
    const entries = unzipSync(new Uint8Array(fs.readFileSync(zipPath)))
    expect(entries['chart-demo.html']).toBeDefined()
    expect(entries['chart-demo.mica.json']).toBeDefined()
    expect(entries['chart-demo.note.md']).toBeDefined()
    expect(entries[`assets/${hash}`]).toBeDefined()
    expect(entries['assets/url-index.json']).toBeDefined()
    expect(strFromU8(entries['README-EXPORT.txt'])).toContain('画一个折线图')
  })
})
