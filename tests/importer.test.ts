import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  extractTitleAndFeatures,
  importFilesFromPaths,
  importHtmlSource,
  sanitizeFilename
} from '../src/main/vault/importer'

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

describe('importer', () => {
  it('extracts title, strips script/style noise, and detects interactive features', () => {
    const html = `<!doctype html>
      <html>
        <head>
          <title>神经网络反向传播</title>
          <style>.hidden-css { color: red; }</style>
          <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
          <script>const secretScriptVar = 123;</script>
        </head>
        <body>
          <h1>梯度下降</h1>
          <p>支持 \\(L = \\frac{1}{2}(y - \\hat{y})^2\\) 损失函数演示。</p>
          <canvas id="c"></canvas>
          <svg width="10" height="10"></svg>
          <button onclick="run()">运行</button>
        </body>
      </html>`

    const summary = extractTitleAndFeatures(html)
    expect(summary.title).toBe('神经网络反向传播')
    expect(summary.text).toContain('梯度下降')
    expect(summary.text).not.toContain('secretScriptVar')
    expect(summary.text).not.toContain('.hidden-css')
    expect(summary.autoFeatures).toEqual(
      expect.arrayContaining(['含图表', '数学公式', '可交互', 'SVG矢量'])
    )
  })

  it('sanitizes Windows invalid characters, reserved names, and resolves duplicate names', () => {
    expect(sanitizeFilename('A<B>:C/D\\E|F?G*H')).toBe('A B C D E F G H')
    expect(sanitizeFilename('CON')).toBe('untitled-artifact')
    expect(sanitizeFilename('x'.repeat(120)).length).toBeLessThanOrEqual(80)

    const vault = makeTempDir('mica-import-vault-')
    const sampleHtml = '<html><head><title>测试标题</title></head><body>Hello</body></html>'
    const first = importHtmlSource(vault, { html: sampleHtml, tags: ['测试'] })
    const second = importHtmlSource(vault, { html: sampleHtml })

    expect(first.relPath).toBe('测试标题.html')
    expect(second.relPath).toBe('测试标题-2.html')
    expect(first.docId).not.toBe(second.docId)
  })

  it('imports external .html, .tsx, and .md files into vault and auto-detects TSX paste', () => {
    const srcDir = makeTempDir('mica-import-src-')
    const vault = makeTempDir('mica-import-dest-')
    const srcHtml = path.join(srcDir, 'external.html')
    const srcTsx = path.join(srcDir, 'widget.tsx')
    const srcMd = path.join(srcDir, 'notes.md')

    fs.writeFileSync(srcHtml, '<html><head><title>External Page</title></head><body>Body</body></html>')
    fs.writeFileSync(
      srcTsx,
      `// @title 交互组件\nimport React, { useState } from 'react';\nexport default function Widget() { const [v] = useState(1); return <div>{v}</div>; }`
    )
    fs.writeFileSync(srcMd, '# Markdown Note\n\n[[External Page]]')

    const imported = importFilesFromPaths(vault, [srcHtml, srcTsx, srcMd])
    expect(imported).toHaveLength(3)
    expect(fs.existsSync(path.join(vault, 'external.html'))).toBe(true)
    expect(fs.existsSync(path.join(vault, 'external.mica.json'))).toBe(true)
    expect(fs.existsSync(path.join(vault, 'widget.tsx'))).toBe(true)
    expect(fs.existsSync(path.join(vault, 'widget.mica.json'))).toBe(true)
    expect(fs.existsSync(path.join(vault, 'notes.md'))).toBe(true)

    const pastedTsx = importHtmlSource(vault, {
      html: `import { useState } from 'react';\nexport default function QuickPlot() { const [x] = useState(0); return <button>{x}</button>; }`
    })
    expect(pastedTsx.kind).toBe('jsx')
    expect(pastedTsx.relPath).toBe('QuickPlot.tsx')
  })
})
