import { transform } from 'sucrase'
import { injectBridgeIntoHtml } from './bridgeScript'

export interface ExtractedJsxSummary {
  title: string
  text: string
  autoFeatures: string[]
}

export interface TranspiledJsxResult {
  code: string
  error: string | null
  externalPackages: string[]
}

const DEFAULT_VENDOR_IMPORTS: Record<string, string> = {
  react: '/__mica_vendor/react.mjs',
  'react/jsx-runtime': '/__mica_vendor/react-jsx-runtime.mjs',
  'react-dom/client': '/__mica_vendor/react-dom-client.mjs',
  'lucide-react': '/__mica_vendor/lucide-react.mjs'
}

export function detectJsxFeatures(source: string): string[] {
  const features = ['React组件']
  if (/(recharts|chart\.js|echarts|plotly|<canvas\b)/i.test(source)) {
    features.push('含图表')
  }
  if (/(katex|mathjax|\\\(|\\\[)/i.test(source)) {
    features.push('数学公式')
  }
  if (
    /(useState|useReducer|onClick|onChange|onInput|<input\b|<select\b|<button\b)/i.test(
      source
    )
  ) {
    features.push('可交互')
  }
  if (/(<svg\b|lucide-react)/i.test(source)) {
    features.push('SVG矢量')
  }
  return features
}

export function extractJsxTitleAndFeatures(
  source: string,
  fallbackName = 'ReactArtifact'
): ExtractedJsxSummary {
  const titleTagMatch = source.match(/@title\s+([^\r\n*]+)/i)
  const h1TextMatch = source.match(/<h1[^>]*>([^<{]+)<\/h1>/i)
  const exportDefaultFnMatch = source.match(
    /export\s+default\s+(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)/
  )
  const exportConstMatch = source.match(
    /(?:export\s+default\s+|export\s+const\s+|const\s+)([A-Z][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:\(|function)/
  )

  const title =
    titleTagMatch?.[1]?.trim() ||
    h1TextMatch?.[1]?.trim() ||
    exportDefaultFnMatch?.[1]?.trim() ||
    exportConstMatch?.[1]?.trim() ||
    fallbackName.replace(/\.(jsx|tsx)$/i, '')

  // Extract readable text: strip import lines and JSX/TS punctuation while keeping strings & Chinese text
  const withoutImports = source.replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?/gm, '')
  const readableText = withoutImports
    .replace(/<\/?[A-Za-z0-9_.-]+[^>]*>/g, ' ')
    .replace(/[{}\[\]();,=<>/*`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  return {
    title,
    text: readableText,
    autoFeatures: detectJsxFeatures(source)
  }
}

export function collectImportSpecifiers(source: string): string[] {
  const specs = new Set<string>()
  const fromRegex = /^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm
  let m: RegExpExecArray | null
  while ((m = fromRegex.exec(source)) !== null) {
    const spec = m[1].trim()
    if (spec && !spec.startsWith('.') && !spec.startsWith('/') && !spec.startsWith('http')) {
      specs.add(spec)
    }
  }
  return Array.from(specs)
}

export function buildImportMap(specifiers: string[]): Record<string, string> {
  const imports: Record<string, string> = {
    ...DEFAULT_VENDOR_IMPORTS
  }
  for (const spec of specifiers) {
    if (imports[spec]) continue
    // Route third-party packages (e.g. recharts, framer-motion, d3) via esm.sh
    // with external=react,react-dom so hooks share our local React singleton.
    imports[spec] = `https://esm.sh/${spec}?external=react,react-dom`
  }
  return imports
}

function hasDefaultReactImport(source: string): boolean {
  return /^\s*import\s+React(?:\s*,|\s+from)/m.test(source) ||
    /^\s*import\s+\*\s+as\s+React\s+from/m.test(source)
}

export function transpileJsxArtifact(
  source: string,
  filename = 'artifact.tsx'
): TranspiledJsxResult {
  try {
    const result = transform(source, {
      transforms: ['typescript', 'jsx'],
      jsxRuntime: 'classic',
      jsxPragma: 'React.createElement',
      jsxFragmentPragma: 'React.Fragment',
      filePath: filename
    })

    let code = result.code
    if (!hasDefaultReactImport(code)) {
      code = `import * as __MicaReactNs from 'react';\nconst React = __MicaReactNs.default || __MicaReactNs;\n${code}`
    }

    const externalPackages = collectImportSpecifiers(source)
    return {
      code,
      error: null,
      externalPackages
    }
  } catch (err) {
    return {
      code: '',
      error: err instanceof Error ? err.message : String(err),
      externalPackages: collectImportSpecifiers(source)
    }
  }
}

export function buildJsxSandboxHtml(options: {
  title: string
  importMap: Record<string, string>
  transpileError?: string | null
  bridgeScriptTag?: string
}): string {
  const escapedTitle = options.title
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

  const importMapJson = JSON.stringify({ imports: options.importMap }, null, 2).replace(
    /<\/script/gi,
    '<\\/script'
  )

  const mountBody = options.transpileError
    ? `<div style="max-width:720px;margin:48px auto;padding:20px;border:1px solid #f43f5e;border-radius:12px;background:#1f1216;color:#fecdd3;font-family:ui-monospace,monospace;">
        <h2 style="margin:0 0 8px;font-size:16px;color:#fda4af;">JSX / TSX 编译错误</h2>
        <pre style="white-space:pre-wrap;font-size:12px;margin:0;">${options.transpileError
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')}</pre>
      </div>`
    : `<div id="root"></div>
      <script type="module">
        import React from 'react';
        import { createRoot } from 'react-dom/client';

        class MicaErrorBoundary extends React.Component {
          constructor(props) {
            super(props);
            this.state = { error: null };
          }
          static getDerivedStateFromError(error) {
            return { error };
          }
          render() {
            if (this.state.error) {
              return React.createElement(
                'div',
                { style: { maxWidth: '720px', margin: '40px auto', padding: '20px', border: '1px solid #f43f5e', borderRadius: '12px', background: '#1f1216', color: '#fecdd3', fontFamily: 'monospace' } },
                React.createElement('h2', { style: { margin: '0 0 8px', fontSize: '15px' } }, 'React 运行时错误'),
                React.createElement('pre', { style: { whiteSpace: 'pre-wrap', fontSize: '12px', margin: 0 } }, String(this.state.error && (this.state.error.stack || this.state.error.message || this.state.error)))
              );
            }
            return this.props.children;
          }
        }

        async function bootstrap() {
          try {
            const mod = await import('/__mica_entry.mjs');
            let Component = mod.default;
            if (!Component) {
              for (const key of Object.keys(mod)) {
                if (typeof mod[key] === 'function') {
                  Component = mod[key];
                  break;
                }
              }
            }
            const rootEl = document.getElementById('root');
            if (!Component) {
              rootEl.innerHTML = '<div style="padding:32px;color:#a1a1aa;font-family:sans-serif;">未找到导出的 React 组件（请使用 export default function ...）</div>';
              return;
            }
            const root = createRoot(rootEl);
            root.render(
              React.createElement(
                MicaErrorBoundary,
                null,
                React.createElement(Component)
              )
            );
          } catch (err) {
            const rootEl = document.getElementById('root');
            rootEl.innerHTML = '<div style="max-width:720px;margin:40px auto;padding:20px;border:1px solid #f43f5e;border-radius:12px;background:#1f1216;color:#fecdd3;font-family:monospace;"><h3>模块加载失败</h3><pre style="white-space:pre-wrap;font-size:12px;">' + String(err && (err.stack || err.message || err)) + '</pre></div>';
          }
        }
        bootstrap();
      </script>`

  const baseHtml = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapedTitle}</title>
    <script type="importmap">
${importMapJson}
    </script>
    <script src="https://cdn.tailwindcss.com"></script>
    <style>
      *, *::before, *::after { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        background: #09090b;
        color: #f4f4f5;
        font-family: "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
      }
    </style>
  </head>
  <body>
    ${mountBody}
  </body>
</html>`

  return options.bridgeScriptTag
    ? injectBridgeIntoHtml(baseHtml, options.bridgeScriptTag)
    : baseHtml
}
