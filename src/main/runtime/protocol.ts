import fs from 'node:fs'
import path from 'node:path'
import { net, protocol, session } from 'electron'
import type { VaultManager } from '../vault/vaultManager'
import { buildBridgeScript, injectBridgeIntoHtml } from './bridgeScript'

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

      if (!record || !vaultRoot || record.kind !== 'html') {
        return new Response('Document not found', { status: 404 })
      }

      const rawPath = decodeURIComponent(url.pathname || '/')
      const isEntryHtml = rawPath === '/' || rawPath === '/index.html' || rawPath === ''

      if (isEntryHtml) {
        if (!fs.existsSync(record.absPath)) {
          return new Response('Source HTML missing', { status: 404 })
        }
        const rawHtml = fs.readFileSync(record.absPath, 'utf-8')
        const token = url.searchParams.get('token') ?? ''
        const detail = vaultManager.getDocDetail(docId)
        const bridgeTag = buildBridgeScript({
          docId,
          token,
          initialState: detail?.sidecar?.state ?? {},
          darkMode: detail?.sidecar?.darkMode ?? 'original'
        })
        const injected = injectBridgeIntoHtml(rawHtml, bridgeTag)
        return new Response(injected, {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store'
          }
        })
      }

      // Relative local assets next to the HTML file, confined strictly inside vaultRoot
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
