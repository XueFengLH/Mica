import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const outDir = path.join(rootDir, 'resources', 'jsx-vendor')
const require = createRequire(import.meta.url)

fs.mkdirSync(outDir, { recursive: true })

// Dynamically collect all exports (including React 19 internal shared symbols)
const reactKeys = Object.keys(require('react')).filter((k) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))

/**
 * Maps CJS/ESM imports of 'react' and 'react/jsx-runtime' to top-level ESM
 * imports of './react.mjs' / './react-jsx-runtime.mjs' so esbuild never emits
 * dynamic require("./react.mjs") inside CJS wrappers.
 */
const externalReactPlugin = {
  name: 'external-react-singleton',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^react$/ }, () => ({
      path: 'react-singleton-shim',
      namespace: 'mica-shim'
    }))
    pluginBuild.onLoad({ filter: /^react-singleton-shim$/, namespace: 'mica-shim' }, () => ({
      contents: `import React from './react.mjs'; export * from './react.mjs'; export default React;`,
      loader: 'js',
      resolveDir: outDir
    }))

    pluginBuild.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
      path: 'react-jsx-runtime-shim',
      namespace: 'mica-shim'
    }))
    pluginBuild.onLoad({ filter: /^react-jsx-runtime-shim$/, namespace: 'mica-shim' }, () => ({
      contents: `import * as J from './react-jsx-runtime.mjs'; export * from './react-jsx-runtime.mjs'; export default J;`,
      loader: 'js',
      resolveDir: outDir
    }))

    pluginBuild.onResolve({ filter: /^\.\/react(-jsx-runtime)?\.mjs$/ }, (args) => ({
      path: args.path,
      external: true
    }))
  }
}

const commonConfig = {
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome126'],
  minify: true,
  define: {
    'process.env.NODE_ENV': '"production"'
  }
}

// 1. React singleton (all named + default exports)
await build({
  ...commonConfig,
  stdin: {
    contents: `
      import React from 'react';
      export default React;
      export const { ${reactKeys.join(', ')} } = React;
    `,
    resolveDir: rootDir,
    loader: 'js'
  },
  outfile: path.join(outDir, 'react.mjs')
})

// 2. React JSX runtime sharing the same ./react.mjs singleton
await build({
  ...commonConfig,
  stdin: {
    contents: `
      import * as jsxRuntime from 'react/jsx-runtime';
      export const Fragment = jsxRuntime.Fragment;
      export const jsx = jsxRuntime.jsx;
      export const jsxs = jsxRuntime.jsxs;
      export default jsxRuntime;
    `,
    resolveDir: rootDir,
    loader: 'js'
  },
  plugins: [externalReactPlugin],
  outfile: path.join(outDir, 'react-jsx-runtime.mjs')
})

// 3. react-dom/client sharing the same ./react.mjs singleton
await build({
  ...commonConfig,
  stdin: {
    contents: `
      import * as ReactDomClient from 'react-dom/client';
      export default ReactDomClient;
      export const { createRoot, hydrateRoot } = ReactDomClient;
    `,
    resolveDir: rootDir,
    loader: 'js'
  },
  plugins: [externalReactPlugin],
  outfile: path.join(outDir, 'react-dom-client.mjs')
})

// 4. lucide-react sharing the same ./react.mjs singleton
await build({
  ...commonConfig,
  stdin: {
    contents: `export * from 'lucide-react';`,
    resolveDir: rootDir,
    loader: 'js'
  },
  plugins: [externalReactPlugin],
  outfile: path.join(outDir, 'lucide-react.mjs')
})

// 5. sucrase browser ESM compiler for offline .jsx/.tsx transpilation inside sandbox
await build({
  ...commonConfig,
  stdin: {
    contents: `import { transform } from 'sucrase'; export { transform };`,
    resolveDir: rootDir,
    loader: 'js'
  },
  outfile: path.join(outDir, 'sucrase.mjs')
})

console.log('[build-jsx-vendor] Built ESM vendor bundles into', outDir)
