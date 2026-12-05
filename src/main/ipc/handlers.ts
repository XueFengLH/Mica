import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import path from 'node:path'
import type {
  DocMetaUpdate,
  ExportResult,
  ImportHtmlPayload,
  NetworkMode
} from '../../shared/types'
import { exportOfflineZip, exportStandaloneHtml } from '../vault/exporter'
import { sanitizeFilename } from '../vault/importer'
import type { VaultManager } from '../vault/vaultManager'

export function registerIpcHandlers(options: {
  vaultManager: VaultManager
  getMainWindow: () => BrowserWindow | null
  saveLastVaultPath: (vaultPath: string) => void
}): void {
  const { vaultManager, getMainWindow, saveLastVaultPath } = options

  ipcMain.handle('vault:open', async (_event, vaultPath?: string) => {
    if (!vaultPath) {
      return vaultManager.getSnapshot()
    }
    const snapshot = await vaultManager.open(vaultPath)
    saveLastVaultPath(snapshot.rootPath)
    return snapshot
  })

  ipcMain.handle('vault:selectDialog', async () => {
    const win = getMainWindow()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      title: '选择或打开 Mica Vault 文件夹',
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || res.filePaths.length === 0) {
      return null
    }
    const snapshot = await vaultManager.open(res.filePaths[0])
    saveLastVaultPath(snapshot.rootPath)
    return snapshot
  })

  ipcMain.handle('vault:getSnapshot', () => {
    return vaultManager.getSnapshot()
  })

  ipcMain.handle('vault:importFilesDialog', async (_event, targetDir?: string) => {
    const win = getMainWindow()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      title: '导入 HTML / Markdown 文件到 Vault',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'HTML, React JSX/TSX & Markdown', extensions: ['html', 'htm', 'jsx', 'tsx', 'md'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    })
    if (res.canceled || res.filePaths.length === 0) {
      return vaultManager.getSnapshot()
    }
    return vaultManager.importFiles(res.filePaths, targetDir)
  })

  ipcMain.handle('vault:importFiles', (_event, filePaths: string[], targetDir?: string) => {
    return vaultManager.importFiles(filePaths, targetDir)
  })

  ipcMain.handle('vault:importHtml', (_event, payload: ImportHtmlPayload) => {
    return vaultManager.importHtml(payload)
  })

  ipcMain.handle('doc:getDetail', (_event, docId: string) => {
    return vaultManager.getDocDetail(docId)
  })

  ipcMain.handle('doc:updateMeta', (_event, docId: string, patch: DocMetaUpdate) => {
    return vaultManager.updateDocMeta(docId, patch)
  })

  ipcMain.handle('doc:saveState', (_event, docId: string, state: Record<string, string>) => {
    vaultManager.saveDocState(docId, state)
  })

  ipcMain.handle('doc:updateRenderedText', (_event, docId: string, text: string) => {
    vaultManager.updateRenderedText(docId, text)
  })

  ipcMain.handle('note:read', (_event, docId: string) => {
    return vaultManager.readNote(docId)
  })

  ipcMain.handle('note:write', (_event, docId: string, content: string) => {
    vaultManager.writeNote(docId, content)
  })

  ipcMain.handle('search:query', (_event, query: string) => {
    return vaultManager.search(query)
  })

  ipcMain.handle('links:backlinks', (_event, docId: string) => {
    return vaultManager.getBacklinks(docId)
  })

  ipcMain.handle('network:getMode', () => {
    return vaultManager.getNetworkMode()
  })

  ipcMain.handle('network:setMode', (_event, mode: NetworkMode) => {
    return vaultManager.setNetworkMode(mode)
  })

  ipcMain.handle('network:getStats', () => {
    return vaultManager.getNetworkStats()
  })

  ipcMain.handle('app:openExternal', async (_event, docId: string) => {
    const rec = vaultManager.resolveDoc(docId)
    if (!rec) return
    await shell.openPath(rec.absPath)
  })

  ipcMain.handle('doc:exportHtmlDialog', async (_event, docId: string): Promise<ExportResult> => {
    const rec = vaultManager.resolveDoc(docId)
    const vaultRoot = vaultManager.getVaultRoot()
    const detail = vaultManager.getDocDetail(docId)
    if (!rec || !vaultRoot || !detail || rec.kind === 'markdown') {
      return { canceled: true }
    }
    const win = getMainWindow()
    const defaultName = `${sanitizeFilename(detail.doc.title)}.standalone.html`
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      title: '导出自包含单文件 HTML',
      defaultPath: path.join(vaultRoot, defaultName),
      filters: [{ name: 'HTML Document', extensions: ['html'] }]
    })
    if (res.canceled || !res.filePath) {
      return { canceled: true }
    }
    return exportStandaloneHtml({
      vaultRoot,
      absPath: rec.absPath,
      kind: rec.kind,
      title: detail.doc.title,
      sidecar: detail.sidecar,
      noteContent: detail.noteContent,
      outputPath: res.filePath
    })
  })

  ipcMain.handle('doc:exportZipDialog', async (_event, docId: string): Promise<ExportResult> => {
    const rec = vaultManager.resolveDoc(docId)
    const vaultRoot = vaultManager.getVaultRoot()
    const detail = vaultManager.getDocDetail(docId)
    if (!rec || !vaultRoot || !detail || rec.kind === 'markdown') {
      return { canceled: true }
    }
    const win = getMainWindow()
    const defaultName = `${sanitizeFilename(detail.doc.title)}.mica-archive.zip`
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      title: '导出完整离线归档包 (.zip)',
      defaultPath: path.join(vaultRoot, defaultName),
      filters: [{ name: 'ZIP Archive', extensions: ['zip'] }]
    })
    if (res.canceled || !res.filePath) {
      return { canceled: true }
    }
    return exportOfflineZip({
      vaultRoot,
      absPath: rec.absPath,
      kind: rec.kind,
      title: detail.doc.title,
      sidecar: detail.sidecar,
      noteContent: detail.noteContent,
      outputPath: res.filePath
    })
  })

  ipcMain.handle('workspace:loadLayout', () => {
    return vaultManager.loadWorkspaceLayout()
  })

  ipcMain.handle('workspace:saveLayout', (_event, layout: unknown) => {
    vaultManager.saveWorkspaceLayout(layout)
  })
}
