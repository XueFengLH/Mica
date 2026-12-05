import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import type {
  DocMetaUpdate,
  ImportHtmlPayload,
  NetworkMode
} from '../../shared/types'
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
        { name: 'HTML & Markdown', extensions: ['html', 'htm', 'md'] },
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
}
