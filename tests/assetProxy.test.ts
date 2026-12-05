import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AssetCacheProxy } from '../src/main/runtime/assetProxy'

const tempDirs: string[] = []

function makeTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mica-proxy-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('AssetCacheProxy', () => {
  it('deduplicates identical asset bytes across different URLs and strips transport headers', async () => {
    const vault = makeTempVault()
    let fetchCount = 0
    let seenCookie: string | null = 'unset'

    const proxy = new AssetCacheProxy({
      vaultRoot: vault,
      mode: 'online-cache',
      fetcher: async (req) => {
        fetchCount += 1
        seenCookie = req.headers.get('cookie')
        return new Response('console.log("shared-lib");', {
          status: 200,
          headers: {
            'content-type': 'application/javascript; charset=utf-8',
            'content-encoding': 'gzip',
            'content-length': '999',
            'transfer-encoding': 'chunked'
          }
        })
      }
    })

    const req1 = new Request('https://cdn.jsdelivr.net/npm/lib@1.0.0/index.js', {
      headers: { cookie: 'secret=123' }
    })
    const res1 = await proxy.handleRequest(req1)
    expect(res1.status).toBe(200)
    expect(seenCookie).toBeNull()
    expect(res1.headers.get('content-encoding')).toBeNull()
    expect(res1.headers.get('content-length')).toBeNull()
    expect(res1.headers.get('transfer-encoding')).toBeNull()
    expect(await res1.text()).toBe('console.log("shared-lib");')

    // Second URL returning identical bytes should reuse the same SHA-256 asset file
    const res2 = await proxy.handleRequest(new Request('https://unpkg.com/lib@1.0.0/index.js'))
    expect(res2.status).toBe(200)
    expect(fetchCount).toBe(2)

    proxy.flushIndexSync()
    const assetsFiles = fs
      .readdirSync(path.join(vault, '.mica', 'assets'))
      .filter((f) => f !== 'url-index.json')
    expect(assetsFiles).toHaveLength(1)

    // Subsequent fetch hits local disk without touching fetcher
    proxy.setMode('strict-offline')
    const cachedHit = await proxy.handleRequest(
      new Request('https://cdn.jsdelivr.net/npm/lib@1.0.0/index.js')
    )
    expect(cachedHit.status).toBe(200)
    expect(await cachedHit.text()).toBe('console.log("shared-lib");')
    expect(fetchCount).toBe(2)

    // Uncached URL in strict-offline is blocked
    const blocked = await proxy.handleRequest(new Request('https://example.com/uncached.js'))
    expect(blocked.status).toBe(503)
  })

  it('caches 302 redirects and enforces allowlist mode', async () => {
    const vault = makeTempVault()
    let calls = 0
    const proxy = new AssetCacheProxy({
      vaultRoot: vault,
      mode: 'allowlist',
      fetcher: async (req) => {
        calls += 1
        if (req.url === 'https://esm.sh/react') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://esm.sh/react@19.0.0/es2022/react.mjs' }
          })
        }
        return new Response('export default {}', {
          status: 200,
          headers: { 'content-type': 'application/javascript' }
        })
      }
    })

    const blocked = await proxy.handleRequest(new Request('https://tracker.evil.example/a.js'))
    expect(blocked.status).toBe(403)
    expect(calls).toBe(0)

    const redirectRes = await proxy.handleRequest(new Request('https://esm.sh/react'))
    expect(redirectRes.status).toBe(302)
    expect(redirectRes.headers.get('location')).toBe(
      'https://esm.sh/react@19.0.0/es2022/react.mjs'
    )
    expect(calls).toBe(1)

    // Subsequent request for redirect serves cached 302
    proxy.setMode('strict-offline')
    const cachedRedirect = await proxy.handleRequest(new Request('https://esm.sh/react'))
    expect(cachedRedirect.status).toBe(302)
    expect(calls).toBe(1)
  })
})
