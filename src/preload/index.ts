import { contextBridge, ipcRenderer } from 'electron'
import type {
  BacklinkItem,
  DocDetailResponse,
  DocMetaUpdate,
  DocNetworkStats,
  ExportResult,
  ImportHtmlPayload,
  NetworkMode,
  SearchResultItem,
  VaultSnapshot
} from '../shared/types'

export interface MicaApi {
  openVault: (vaultPath?: string) => Promise<VaultSnapshot>
  selectVaultDialog: () => Promise<VaultSnapshot | null>
  getVaultSnapshot: () => Promise<VaultSnapshot>
  importFilesDialog: (targetDir?: string) => Promise<VaultSnapshot>
  importFilePaths: (filePaths: string[], targetDir?: string) => Promise<VaultSnapshot>
  importHtmlSource: (payload: ImportHtmlPayload) => Promise<{ docId: string; snapshot: VaultSnapshot }>
  getDocDetail: (docId: string) => Promise<DocDetailResponse | null>
  updateDocMeta: (docId: string, patch: DocMetaUpdate) => Promise<DocDetailResponse | null>
  saveDocState: (docId: string, state: Record<string, string>) => Promise<void>
  updateRenderedText: (docId: string, text: string) => Promise<void>
  readNote: (docId: string) => Promise<string>
  writeNote: (docId: string, content: string) => Promise<void>
  search: (query: string) => Promise<SearchResultItem[]>
  getBacklinks: (docId: string) => Promise<BacklinkItem[]>
  getNetworkMode: () => Promise<NetworkMode>
  setNetworkMode: (mode: NetworkMode) => Promise<NetworkMode>
  getNetworkStats: () => Promise<DocNetworkStats>
  openExternalInBrowser: (docId: string) => Promise<void>
  exportStandaloneHtmlDialog: (docId: string) => Promise<ExportResult>
  exportOfflineZipDialog: (docId: string) => Promise<ExportResult>
  loadWorkspaceLayout: () => Promise<unknown | null>
  saveWorkspaceLayout: (layout: unknown) => Promise<void>
  onVaultChanged: (callback: (snapshot: VaultSnapshot) => void) => () => void
  onNetworkStatsChanged: (callback: (stats: DocNetworkStats) => void) => () => void
}

const api: MicaApi = {
  openVault: (vaultPath) => ipcRenderer.invoke('vault:open', vaultPath),
  selectVaultDialog: () => ipcRenderer.invoke('vault:selectDialog'),
  getVaultSnapshot: () => ipcRenderer.invoke('vault:getSnapshot'),
  importFilesDialog: (targetDir) => ipcRenderer.invoke('vault:importFilesDialog', targetDir),
  importFilePaths: (filePaths, targetDir) => ipcRenderer.invoke('vault:importFiles', filePaths, targetDir),
  importHtmlSource: (payload) => ipcRenderer.invoke('vault:importHtml', payload),
  getDocDetail: (docId) => ipcRenderer.invoke('doc:getDetail', docId),
  updateDocMeta: (docId, patch) => ipcRenderer.invoke('doc:updateMeta', docId, patch),
  saveDocState: (docId, state) => ipcRenderer.invoke('doc:saveState', docId, state),
  updateRenderedText: (docId, text) => ipcRenderer.invoke('doc:updateRenderedText', docId, text),
  readNote: (docId) => ipcRenderer.invoke('note:read', docId),
  writeNote: (docId, content) => ipcRenderer.invoke('note:write', docId, content),
  search: (query) => ipcRenderer.invoke('search:query', query),
  getBacklinks: (docId) => ipcRenderer.invoke('links:backlinks', docId),
  getNetworkMode: () => ipcRenderer.invoke('network:getMode'),
  setNetworkMode: (mode) => ipcRenderer.invoke('network:setMode', mode),
  getNetworkStats: () => ipcRenderer.invoke('network:getStats'),
  openExternalInBrowser: (docId) => ipcRenderer.invoke('app:openExternal', docId),
  exportStandaloneHtmlDialog: (docId) => ipcRenderer.invoke('doc:exportHtmlDialog', docId),
  exportOfflineZipDialog: (docId) => ipcRenderer.invoke('doc:exportZipDialog', docId),
  loadWorkspaceLayout: () => ipcRenderer.invoke('workspace:loadLayout'),
  saveWorkspaceLayout: (layout) => ipcRenderer.invoke('workspace:saveLayout', layout),
  onVaultChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: VaultSnapshot) => callback(snapshot)
    ipcRenderer.on('vault:changed', listener)
    return () => ipcRenderer.removeListener('vault:changed', listener)
  },
  onNetworkStatsChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, stats: DocNetworkStats) => callback(stats)
    ipcRenderer.on('network:stats', listener)
    return () => ipcRenderer.removeListener('network:stats', listener)
  }
}

contextBridge.exposeInMainWorld('mica', api)
