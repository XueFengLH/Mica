import fs from 'node:fs'
import path from 'node:path'
import { app, net, protocol, session } from 'electron'
import type { VaultManager } from '../vault/vaultManager'
import { buildBridgeScript, injectBridgeIntoHtml } from './bridgeScript'
import {
  buildImportMap,
  buildJsxSandboxHtml,
  collectImportSpecifiers,
  transpileJsxArtifact
} from './jsxRuntime'

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.pdf': 'application/pdf'
}

function resolveJsxVendorDir(): string | null {
  const candidates = [
    path.join(app.getAppPath(), 'resources', 'jsx-vendor'),
    path.join(process.cwd(), 'resources', 'jsx-vendor'),
    path.join(process.resourcesPath ?? '', 'jsx-vendor')
  ]
  for (const dir of candidates) {
    if (dir && fs.existsSync(dir)) {
      return dir
    }
  }
  return null
}

export function registerMicaPrivilegedSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'mica-doc',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true
      }
    },
    {
      scheme: 'mica-asset',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true
      }
    }
  ])
}

export function registerMicaProtocolHandlers(vaultManager: VaultManager): void {
  const defaultSession = session.defaultSession

  // 1. Custom document protocol: mica-doc://<docId>/<subpath>
  defaultSession.protocol.handle('mica-doc', async (request) => {
    try {
      const url = new URL(request.url)
      const docId = url.hostname.toLowerCase()
      const record = vaultManager.resolveDoc(docId)
      const vaultRoot = vaultManager.getVaultRoot()

      if (!record || !vaultRoot || record.kind === 'markdown') {
        return new Response('Document not found', { status: 404 })
      }

      const rawPath = decodeURIComponent(url.pathname || '/')

      // Serve local ESM vendor bundles for React JSX/TSX artifacts
      if (rawPath.startsWith('/__mica_vendor/')) {
        const vendorDir = resolveJsxVendorDir()
        const fileName = path.basename(rawPath)
        if (!vendorDir || !fileName.endsWith('.mjs')) {
          return new Response('Vendor bundle not found', { status: 404 })
        }
        const target = path.resolve(vendorDir, fileName)
        if (!target.startsWith(path.resolve(vendorDir) + path.sep) || !fs.existsSync(target)) {
          return new Response('Vendor bundle missing', { status: 404 })
        }
        return new Response(fs.readFileSync(target), {
          status: 200,
          headers: {
            'content-type': 'application/javascript; charset=utf-8',
            'cache-control': 'no-store'
          }
        })
      }

      // Transpile JSX/TSX entrypoint on demand without modifying original file
      if (rawPath === '/__mica_entry.mjs' && record.kind === 'jsx') {
        if (!fs.existsSync(record.absPath)) {
          return new Response('Source JSX missing', { status: 404 })
        }
        const source = fs.readFileSync(record.absPath, 'utf-8')
        const transpiled = transpileJsxArtifact(source, path.basename(record.absPath))
        if (transpiled.error) {
          return new Response(`throw new Error(${JSON.stringify(transpiled.error)});`, {
            status: 200,
            headers: {
              'content-type': 'application/javascript; charset=utf-8',
              'cache-control': 'no-store'
            }
          })
        }
        return new Response(transpiled.code, {
          status: 200,
          headers: {
            'content-type': 'application/javascript; charset=utf-8',
            'cache-control': 'no-store'
          }
        })
      }

      const isEntryHtml = rawPath === '/' || rawPath === '/index.html' || rawPath === ''

      if (isEntryHtml) {
        if (!fs.existsSync(record.absPath)) {
          return new Response('Source artifact missing', { status: 404 })
        }
        const token = url.searchParams.get('token') ?? ''
        const detail = vaultManager.getDocDetail(docId)
        const bridgeTag = buildBridgeScript({
          docId,
          token,
          initialState: detail?.sidecar?.state ?? {},
          darkMode: detail?.sidecar?.darkMode ?? 'original'
        })

        if (record.kind === 'jsx') {
          const source = fs.readFileSync(record.absPath, 'utf-8')
          const transpiled = transpileJsxArtifact(source, path.basename(record.absPath))
          const importMap = buildImportMap(collectImportSpecifiers(source))
          const html = buildJsxSandboxHtml({
            title: record.summary.title,
            importMap,
            transpileError: transpiled.error,
            bridgeScriptTag: bridgeTag
          })
          return new Response(html, {
            status: 200,
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'cache-control': 'no-store'
            }
          })
        }

        const rawHtml = fs.readFileSync(record.absPath, 'utf-8')
        const injected = injectBridgeIntoHtml(rawHtml, bridgeTag)
        return new Response(injected, {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store'
          }
        })
      }

      // Relative local assets next to the artifact file, confined strictly inside vaultRoot
      const docDir = path.dirname(record.absPath)
      const cleanSubpath = rawPath.replace(/^\/+/, '')
      const resolvedTarget = path.resolve(docDir, cleanSubpath)
      const resolvedVaultRoot = path.resolve(vaultRoot)

      if (
        resolvedTarget !== resolvedVaultRoot &&
        !resolvedTarget.startsWith(resolvedVaultRoot + path.sep)
      ) {
        return new Response('Forbidden path traversal', { status: 403 })
      }

      if (!fs.existsSync(resolvedTarget) || !fs.statSync(resolvedTarget).isFile()) {
        return new Response('Asset not found', { status: 404 })
      }

      const ext = path.extname(resolvedTarget).toLowerCase()
      const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream'
      const content = fs.readFileSync(resolvedTarget)
      return new Response(content, {
        status: 200,
        headers: { 'content-type': mime }
      })
    } catch {
      return new Response('Internal protocol error', { status: 500 })
    }
  })

  // 2. Thumbnail & local asset protocol: mica-asset://thumbnail/<docId>.png
  defaultSession.protocol.handle('mica-asset', async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname === 'thumbnail') {
        const filename = path.basename(url.pathname)
        const docId = filename.replace(/\.png$/i, '')
        const thumbPath = vaultManager.getThumbnailPath(docId)
        if (!thumbPath || !fs.existsSync(thumbPath)) {
          return new Response('Thumbnail not found', { status: 404 })
        }
        const buf = fs.readFileSync(thumbPath)
        return new Response(buf, {
          status: 200,
          headers: { 'content-type': 'image/png' }
        })
      }
      return new Response('Not found', { status: 404 })
    } catch {
      return new Response('Error reading asset', { status: 500 })
    }
  })

  // 3. Transparent cache proxy for https & http (bypassing localhost dev server)
  const handleExternal = async (request: Request): Promise<Response> => {
    const proxy = vaultManager.getProxy()
    if (!proxy) {
      return net.fetch(request, { bypassCustomProtocolHandlers: true })
    }
    return proxy.handleRequest(request)
  }

  defaultSession.protocol.handle('https', handleExternal)
  defaultSession.protocol.handle('http', handleExternal)
}
