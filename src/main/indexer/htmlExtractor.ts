import fs from 'node:fs'
import path from 'node:path'
import { BrowserWindow } from 'electron'
import { extractTitleAndFeatures } from '../vault/importer'

export interface OffscreenExtractionResult {
  docId: string
  renderedText: string
  thumbnailSaved: boolean
}

export function extractStaticHtmlText(html: string, fallbackTitle = '') {
  return extractTitleAndFeatures(html, fallbackTitle)
}

/**
 * Stage 2 background three-in-one offscreen pipeline:
 * Loads mica-doc://<docId>/index.html in a hidden sandboxed BrowserWindow to:
 * 1. Trigger transparent asset proxy for dynamic ESM/font slices
 * 2. Extract post-render innerText (for React/Vue single-file artifacts)
 * 3. Capture the first-screen thumbnail to .mica/cache/thumbnails/<docId>.png
 */
export class OffscreenHtmlExtractor {
  private queue: Array<{ docId: string; thumbnailPath: string }> = []
  private queuedIds = new Set<string>()
  private running = false
  private destroyed = false
  private onExtracted: (result: OffscreenExtractionResult) => void

  constructor(onExtracted: (result: OffscreenExtractionResult) => void) {
    this.onExtracted = onExtracted
  }

  public enqueue(docId: string, thumbnailPath: string): void {
    if (this.destroyed || this.queuedIds.has(docId)) return
    this.queuedIds.add(docId)
    this.queue.push({ docId, thumbnailPath })
    void this.processNext()
  }

  public dispose(): void {
    this.destroyed = true
    this.queue = []
    this.queuedIds.clear()
  }

  private async processNext(): Promise<void> {
    if (this.running || this.destroyed) return
    const next = this.queue.shift()
    if (!next) return

    this.running = true
    this.queuedIds.delete(next.docId)

    let win: BrowserWindow | null = null
    try {
      win = new BrowserWindow({
        width: 1200,
        height: 750,
        show: false,
        webPreferences: {
          offscreen: true,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false
        }
      })

      const url = `mica-doc://${next.docId}/index.html?bg=1`
      await new Promise<void>((resolve) => {
        if (!win || win.isDestroyed()) {
          resolve()
          return
        }
        const timeout = setTimeout(() => resolve(), 4000)
        win.webContents.once('did-finish-load', () => {
          setTimeout(() => {
            clearTimeout(timeout)
            resolve()
          }, 500)
        })
        win.webContents.once('did-fail-load', () => {
          clearTimeout(timeout)
          resolve()
        })
        void win.loadURL(url).catch(() => {
          clearTimeout(timeout)
          resolve()
        })
      })

      if (this.destroyed || !win || win.isDestroyed()) return

      const renderedText = (await win.webContents
        .executeJavaScript(
          'document.body ? (document.body.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 300000) : ""',
          true
        )
        .catch(() => '')) as string

      let thumbnailSaved = false
      try {
        const image = await win.webContents.capturePage()
        if (!image.isEmpty()) {
          const resized = image.resize({ width: 640 })
          fs.mkdirSync(path.dirname(next.thumbnailPath), { recursive: true })
          fs.writeFileSync(next.thumbnailPath, resized.toPNG())
          thumbnailSaved = true
        }
      } catch {
        thumbnailSaved = false
      }

      this.onExtracted({
        docId: next.docId,
        renderedText: renderedText || '',
        thumbnailSaved
      })
    } catch {
      // Ignore background extraction errors to never disrupt foreground UX
    } finally {
      if (win && !win.isDestroyed()) {
        win.destroy()
      }
      this.running = false
      if (!this.destroyed && this.queue.length > 0) {
        void this.processNext()
      }
    }
  }
}
