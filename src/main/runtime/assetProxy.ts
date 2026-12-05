import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DocNetworkStats, NetworkEventItem, NetworkMode } from '../../shared/types'
import { atomicWriteFileSync } from '../vault/sidecar'

export interface CachedUrlEntry {
  status: number
  contentHash?: string
  location?: string
  contentType?: string
  corsOrigin?: string
  cachedAt: string
}

export type ProxyFetcher = (request: Request) => Promise<Response>

export const DEFAULT_ALLOWLIST_HOSTS = [
  'cdn.tailwindcss.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'esm.sh',
  'fonts.googleapis.com',
  'fonts.gstatic.com'
]

const STRIPPED_RESPONSE_HEADERS = new Set([
  'content-encoding',
  'content-length',
  'transfer-encoding'
])

const STRIPPED_REQUEST_HEADERS = new Set(['cookie', 'authorization'])

export function sanitizeOutboundRequest(request: Request): Request {
  const headers = new Headers()
  request.headers.forEach((value, key) => {
    if (!STRIPPED_REQUEST_HEADERS.has(key.toLowerCase())) {
      headers.set(key, value)
    }
  })
  return new Request(request.url, {
    method: request.method,
    headers,
    redirect: 'manual'
  })
}

export function buildCleanResponseHeaders(
  sourceHeaders: Headers,
  fallbackContentType?: string,
  fallbackCors?: string
): Headers {
  const headers = new Headers()
  sourceHeaders.forEach((value, key) => {
    if (!STRIPPED_RESPONSE_HEADERS.has(key.toLowerCase())) {
      headers.set(key, value)
    }
  })
  if (fallbackContentType && !headers.has('content-type')) {
    headers.set('content-type', fallbackContentType)
  }
  if (!headers.has('access-control-allow-origin')) {
    headers.set('access-control-allow-origin', fallbackCors || '*')
  }
  return headers
}

export function isLocalDevHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1'
}

export class AssetCacheProxy {
  private assetsDir: string
  private indexPath: string
  private urlIndex: Record<string, CachedUrlEntry> = {}
  private mode: NetworkMode
  private allowlist: Set<string>
  private fetcher: ProxyFetcher
  private flushTimer: NodeJS.Timeout | null = null
  private stats: DocNetworkStats = {
    cachedHits: 0,
    fetchedAndCached: 0,
    blocked: 0,
    recentEvents: []
  }

  constructor(options: {
    vaultRoot: string
    mode?: NetworkMode
    allowlist?: string[]
    fetcher: ProxyFetcher
  }) {
    this.assetsDir = path.join(options.vaultRoot, '.mica', 'assets')
    this.indexPath = path.join(this.assetsDir, 'url-index.json')
    this.mode = options.mode ?? 'online-cache'
    this.allowlist = new Set((options.allowlist ?? DEFAULT_ALLOWLIST_HOSTS).map((h) => h.toLowerCase()))
    this.fetcher = options.fetcher
    fs.mkdirSync(this.assetsDir, { recursive: true })
    this.loadIndex()
  }

  private loadIndex(): void {
    if (!fs.existsSync(this.indexPath)) {
      this.urlIndex = {}
      return
    }
    try {
      const raw = fs.readFileSync(this.indexPath, 'utf-8')
      const parsed = JSON.parse(raw) as Record<string, CachedUrlEntry>
      this.urlIndex = parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      this.urlIndex = {}
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = setTimeout(() => {
      this.flushIndexSync()
    }, 250)
  }

  public flushIndexSync(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    atomicWriteFileSync(this.indexPath, JSON.stringify(this.urlIndex, null, 2))
  }

  public setMode(mode: NetworkMode): void {
    this.mode = mode
  }

  public getMode(): NetworkMode {
    return this.mode
  }

  public getStats(): DocNetworkStats {
    return {
      cachedHits: this.stats.cachedHits,
      fetchedAndCached: this.stats.fetchedAndCached,
      blocked: this.stats.blocked,
      recentEvents: [...this.stats.recentEvents]
    }
  }

  public resetStats(): void {
    this.stats = {
      cachedHits: 0,
      fetchedAndCached: 0,
      blocked: 0,
      recentEvents: []
    }
  }

  private recordEvent(url: string, status: NetworkEventItem['status']): void {
    if (status === 'hit') this.stats.cachedHits += 1
    if (status === 'fetched') this.stats.fetchedAndCached += 1
    if (status === 'blocked') this.stats.blocked += 1

    this.stats.recentEvents.unshift({
      url,
      status,
      timestamp: Date.now()
    })
    if (this.stats.recentEvents.length > 30) {
      this.stats.recentEvents.length = 30
    }
  }

  public isHostAllowed(hostname: string): boolean {
    const lower = hostname.toLowerCase()
    if (this.allowlist.has(lower)) return true
    for (const allowed of this.allowlist) {
      if (lower.endsWith('.' + allowed)) return true
    }
    return false
  }

  public getCachedAssetPath(contentHash: string): string {
    return path.join(this.assetsDir, contentHash)
  }

  public async handleRequest(request: Request): Promise<Response> {
    const parsedUrl = new URL(request.url)

    // Never interfere with local Vite dev server or loopback requests
    if (isLocalDevHost(parsedUrl.hostname)) {
      return this.fetcher(request)
    }

    const method = request.method.toUpperCase()
    if (method !== 'GET') {
      if (this.mode === 'strict-offline') {
        this.recordEvent(request.url, 'blocked')
        return new Response('Blocked by Mica strict-offline mode', { status: 503 })
      }
      if (this.mode === 'allowlist' && !this.isHostAllowed(parsedUrl.hostname)) {
        this.recordEvent(request.url, 'blocked')
        return new Response('Blocked by Mica allowlist mode', { status: 403 })
      }
      try {
        return await this.fetcher(sanitizeOutboundRequest(request))
      } catch {
        this.recordEvent(request.url, 'error')
        return new Response('Network request failed', { status: 502 })
      }
    }

    const normalizedUrl = parsedUrl.toString()
    const cached = this.urlIndex[normalizedUrl]

    if (cached) {
      if (
        cached.status >= 300 &&
        cached.status < 400 &&
        cached.location
      ) {
        this.recordEvent(normalizedUrl, 'hit')
        return new Response(null, {
          status: cached.status,
          headers: {
            Location: cached.location,
            'Access-Control-Allow-Origin': cached.corsOrigin || '*'
          }
        })
      }

      if (cached.contentHash) {
        const assetPath = this.getCachedAssetPath(cached.contentHash)
        if (fs.existsSync(assetPath)) {
          const buf = fs.readFileSync(assetPath)
          const headers = new Headers()
          if (cached.contentType) {
            headers.set('content-type', cached.contentType)
          }
          headers.set('access-control-allow-origin', cached.corsOrigin || '*')
          this.recordEvent(normalizedUrl, 'hit')
          return new Response(buf, { status: 200, headers })
        }
      }
    }

    // Cache miss — enforce policy
    if (this.mode === 'strict-offline') {
      this.recordEvent(normalizedUrl, 'blocked')
      return new Response('Resource unavailable in strict-offline mode', { status: 503 })
    }

    if (this.mode === 'allowlist' && !this.isHostAllowed(parsedUrl.hostname)) {
      this.recordEvent(normalizedUrl, 'blocked')
      return new Response('Host not in Mica allowlist', { status: 403 })
    }

    try {
      const outbound = sanitizeOutboundRequest(request)
      const response = await this.fetcher(outbound)

      // Preserve redirects so ESM relative imports resolve against final URL
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (location) {
          this.urlIndex[normalizedUrl] = {
            status: response.status,
            location,
            corsOrigin: response.headers.get('access-control-allow-origin') ?? '*',
            cachedAt: new Date().toISOString()
          }
          this.scheduleFlush()
          this.recordEvent(normalizedUrl, 'fetched')
        }
        return response
      }

      if (response.status === 200) {
        const arrayBuf = await response.arrayBuffer()
        const bodyBuf = Buffer.from(arrayBuf)
        const contentHash = crypto.createHash('sha256').update(bodyBuf).digest('hex')
        const assetPath = this.getCachedAssetPath(contentHash)

        if (!fs.existsSync(assetPath)) {
          atomicWriteFileSync(assetPath, bodyBuf)
        }

        const contentType = response.headers.get('content-type') ?? undefined
        const corsOrigin = response.headers.get('access-control-allow-origin') ?? '*'

        this.urlIndex[normalizedUrl] = {
          status: 200,
          contentHash,
          contentType,
          corsOrigin,
          cachedAt: new Date().toISOString()
        }
        this.scheduleFlush()
        this.recordEvent(normalizedUrl, 'fetched')

        const cleanHeaders = buildCleanResponseHeaders(
          response.headers,
          contentType,
          corsOrigin
        )
        return new Response(bodyBuf, {
          status: 200,
          headers: cleanHeaders
        })
      }

      return response
    } catch {
      this.recordEvent(normalizedUrl, 'error')
      return new Response('Failed to fetch remote asset', { status: 502 })
    }
  }
}
