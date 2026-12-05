import { describe, expect, it } from 'vitest'
import {
  buildImportMap,
  buildJsxSandboxHtml,
  collectImportSpecifiers,
  extractJsxTitleAndFeatures,
  transpileJsxArtifact
} from '../src/main/runtime/jsxRuntime'

describe('jsxRuntime', () => {
  it('extracts @title, readable text, and React features from TSX source', () => {
    const src = `
      // @title 傅里叶级数可视化
      import React, { useState } from 'react';
      import { Sparkles } from 'lucide-react';
      export default function FourierDemo() {
        const [n, setN] = useState(3);
        return <div onClick={() => setN(n + 1)}><h1>波形合成</h1><svg /></div>;
      }
    `
    const summary = extractJsxTitleAndFeatures(src, 'fallback')
    expect(summary.title).toBe('傅里叶级数可视化')
    expect(summary.text).toContain('波形合成')
    expect(summary.autoFeatures).toEqual(
      expect.arrayContaining(['React组件', '可交互', 'SVG矢量'])
    )
  })

  it('transpiles TSX with classic JSX and injects React import when omitted', () => {
    const src = `
      import { useState } from 'react';
      interface CounterProps { label?: string }
      export default function Counter({ label = '计数' }: CounterProps) {
        const [count, setCount] = useState<number>(0);
        return <button onClick={() => setCount(count + 1)}>{label}: {count}</button>;
      }
    `
    const res = transpileJsxArtifact(src, 'Counter.tsx')
    expect(res.error).toBeNull()
    expect(res.code).toContain('React.createElement')
    expect(res.code).toContain("import * as __MicaReactNs from 'react'")
    expect(res.code).not.toContain('interface CounterProps')
  })

  it('builds import map mapping core libs to local vendor and 3rd party libs to esm.sh', () => {
    const src = `
      import React from 'react';
      import { Sparkles } from 'lucide-react';
      import { LineChart } from 'recharts';
    `
    const specs = collectImportSpecifiers(src)
    const map = buildImportMap(specs)
    expect(map['react']).toBe('/__mica_vendor/react.mjs')
    expect(map['react-dom/client']).toBe('/__mica_vendor/react-dom-client.mjs')
    expect(map['lucide-react']).toBe('/__mica_vendor/lucide-react.mjs')
    expect(map['recharts']).toBe('https://esm.sh/recharts?external=react,react-dom')
  })

  it('catches syntax errors gracefully and renders error card in sandbox HTML', () => {
    const bad = `export default function Broken() { return <div><span></div> }`
    const res = transpileJsxArtifact(bad, 'Broken.tsx')
    expect(res.error).not.toBeNull()

    const html = buildJsxSandboxHtml({
      title: 'Broken',
      importMap: buildImportMap([]),
      transpileError: res.error
    })
    expect(html).toContain('JSX / TSX 编译错误')
  })
})
