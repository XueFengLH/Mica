import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  computeSha256,
  getCompanionNotePath,
  getSidecarPath,
  loadOrCreateSidecar,
  readCompanionNote,
  readSidecarIfExists,
  reconcileRenamedHtml,
  saveSidecar,
  writeCompanionNote
} from '../src/main/vault/sidecar'

const tempDirs: string[] = []

function makeTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mica-sidecar-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('sidecar & self-healing reconciliation', () => {
  it('creates and reloads .mica.json with lowercase UUID and sha256 fingerprint', () => {
    const vault = makeTempVault()
    const htmlPath = path.join(vault, 'demo.html')
    const html = '<!doctype html><html><head><title>Demo</title></head><body>Hi</body></html>'
    fs.writeFileSync(htmlPath, html, 'utf-8')

    const sidecar = loadOrCreateSidecar(htmlPath, {
      title: 'Demo',
      tags: ['AI', 'Demo'],
      autoFeatures: ['可交互']
    })

    expect(sidecar.docId).toBe(sidecar.docId.toLowerCase())
    expect(sidecar.sha256).toBe(computeSha256(html))
    expect(fs.existsSync(getSidecarPath(htmlPath))).toBe(true)

    sidecar.state = { quiz_1: 'passed' }
    saveSidecar(htmlPath, sidecar)

    const reloaded = readSidecarIfExists(htmlPath)
    expect(reloaded?.state.quiz_1).toBe('passed')
    expect(reloaded?.tags).toEqual(['AI', 'Demo'])
  })

  it('migrates orphaned .mica.json and .note.md when html is renamed externally', () => {
    const vault = makeTempVault()
    const oldHtml = path.join(vault, 'old-name.html')
    const htmlContent = '<html><body><h1>Immutable Artifact</h1></body></html>'
    fs.writeFileSync(oldHtml, htmlContent, 'utf-8')

    const original = loadOrCreateSidecar(oldHtml, {
      title: 'Immutable Artifact',
      tags: ['算法']
    })
    original.state = { slider: '42' }
    saveSidecar(oldHtml, original)
    writeCompanionNote(oldHtml, '关联 [[总纲]] 的学习笔记')

    // Simulate OS file explorer rename: move html to nested folder & new name
    const subDir = path.join(vault, 'Algorithms')
    fs.mkdirSync(subDir, { recursive: true })
    const newHtml = path.join(subDir, 'renamed-name.html')
    fs.renameSync(oldHtml, newHtml)

    const migrated = reconcileRenamedHtml(vault, newHtml, computeSha256(htmlContent))
    expect(migrated).not.toBeNull()
    expect(migrated?.docId).toBe(original.docId)
    expect(migrated?.tags).toEqual(['算法'])
    expect(migrated?.state.slider).toBe('42')

    expect(fs.existsSync(getSidecarPath(oldHtml))).toBe(false)
    expect(fs.existsSync(getCompanionNotePath(oldHtml))).toBe(false)
    expect(fs.existsSync(getSidecarPath(newHtml))).toBe(true)
    expect(readCompanionNote(newHtml)).toBe('关联 [[总纲]] 的学习笔记')
  })
})
