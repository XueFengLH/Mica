import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { open, save } from '@tauri-apps/plugin-dialog'
import { openPath, openUrl } from '@tauri-apps/plugin-opener'
import type {
  AnnotationItem,
  BacklinkItem,
  CacheStats,
  ClipperInfo,
  DocDetailResponse,
  DocMetaUpdate,
  DocNetworkStats,
  DocVersionItem,
  ExportResult,
  ImportHtmlPayload,
  KnowledgeGraph,
  NetworkMode,
  SearchResultItem,
  UpdateCheckResult,
  VaultSnapshot
} from '../../../shared/types'

export interface MicaApi {
  getServerPort: () => Promise<number>
  openVault: (vaultPath?: string) => Promise<VaultSnapshot>
  selectVaultDialog: () => Promise<VaultSnapshot | null>
  getVaultSnapshot: () => Promise<VaultSnapshot>
  importFilesDialog: (targetDir?: string) => Promise<VaultSnapshot>
  importFilePaths: (filePaths: string[], targetDir?: string) => Promise<VaultSnapshot>
  importHtmlSource: (
    payload: ImportHtmlPayload
  ) => Promise<{ docId: string; snapshot: VaultSnapshot }>
  createFolder: (parentRelPath: string | undefined, name: string) => Promise<VaultSnapshot>
  createMarkdownNote: (
    parentRelPath: string | undefined,
    name: string
  ) => Promise<{ docId: string; snapshot: VaultSnapshot }>
  renameItem: (relPath: string, newName: string) => Promise<VaultSnapshot>
  moveItem: (sourceRelPath: string, targetDirRelPath?: string) => Promise<VaultSnapshot>
  deleteItem: (relPath: string) => Promise<VaultSnapshot>
  getDocDetail: (docId: string) => Promise<DocDetailResponse | null>
  updateDocMeta: (docId: string, patch: DocMetaUpdate) => Promise<DocDetailResponse | null>
  saveDocState: (docId: string, state: Record<string, string>) => Promise<void>
  saveDocAnnotations: (
    docId: string,
    annotations: AnnotationItem[]
  ) => Promise<DocDetailResponse | null>
  readDocSource: (docId: string) => Promise<string>
  writeDocSource: (docId: string, content: string) => Promise<DocDetailResponse | null>
  saveDocThumbnail: (docId: string, dataUrl: string) => Promise<VaultSnapshot>
  listDocVersions: (docId: string) => Promise<DocVersionItem[]>
  readDocVersionSource: (docId: string, version: number) => Promise<string>
  importNewVersion: (
    docId: string,
    newSource: string,
    note?: string
  ) => Promise<DocDetailResponse | null>
  restoreDocVersion: (docId: string, version: number) => Promise<DocDetailResponse | null>
  getCacheStats: () => Promise<CacheStats>
  clearAssetCache: () => Promise<CacheStats>
  revealInExplorer: (relPath: string) => Promise<void>
  getKnowledgeGraph: () => Promise<KnowledgeGraph>
  loadCanvasBoard: () => Promise<unknown | null>
  saveCanvasBoard: (board: unknown) => Promise<void>
  getClipperInfo: () => Promise<ClipperInfo>
  checkLatestRelease: () => Promise<UpdateCheckResult>
  openExternalUrl: (url: string) => Promise<void>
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

function sanitizeExportName(raw: string): string {
  return (
    raw
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'artifact'
  )
}

function createListenerBridge<T>(eventName: string, callback: (payload: T) => void): () => void {
  let unlistenFn: (() => void) | null = null
  let cancelled = false

  void listen<T>(eventName, (event) => {
    if (!cancelled) {
      callback(event.payload)
    }
  }).then((unlisten) => {
    if (cancelled) {
      unlisten()
    } else {
      unlistenFn = unlisten
    }
  })

  return () => {
    cancelled = true
    if (unlistenFn) {
      unlistenFn()
      unlistenFn = null
    }
  }
}

export function initMicaApi(): void {
  const api: MicaApi = {
    getServerPort: () => invoke<number>('get_server_port'),
    openVault: (vaultPath) => invoke<VaultSnapshot>('open_vault', { vaultPath }),
    selectVaultDialog: async () => {
      const selected = await open({
        directory: true,
        multiple: false,
        title: '选择或打开 Mica Vault 文件夹'
      })
      if (!selected || Array.isArray(selected)) return null
      return invoke<VaultSnapshot>('open_vault', { vaultPath: selected })
    },
    getVaultSnapshot: () => invoke<VaultSnapshot>('get_vault_snapshot'),
    importFilesDialog: async (targetDir) => {
      const selected = await open({
        directory: false,
        multiple: true,
        title: '导入 HTML / React JSX / Markdown 文件到 Vault',
        filters: [
          {
            name: 'HTML, React JSX/TSX & Markdown',
            extensions: ['html', 'htm', 'jsx', 'tsx', 'md']
          }
        ]
      })
      if (!selected) return invoke<VaultSnapshot>('get_vault_snapshot')
      const filePaths = Array.isArray(selected) ? selected : [selected]
      if (filePaths.length === 0) return invoke<VaultSnapshot>('get_vault_snapshot')
      return invoke<VaultSnapshot>('import_file_paths', { filePaths, targetDir })
    },
    importFilePaths: (filePaths, targetDir) =>
      invoke<VaultSnapshot>('import_file_paths', { filePaths, targetDir }),
    importHtmlSource: (payload) =>
      invoke<{ docId: string; snapshot: VaultSnapshot }>('import_html_source', { payload }),
    createFolder: (parentRelPath, name) =>
      invoke<VaultSnapshot>('create_folder', { parentRelPath: parentRelPath || null, name }),
    createMarkdownNote: (parentRelPath, name) =>
      invoke<{ docId: string; snapshot: VaultSnapshot }>('create_markdown_note', {
        parentRelPath: parentRelPath || null,
        name
      }),
    renameItem: (relPath, newName) =>
      invoke<VaultSnapshot>('rename_item', { relPath, newName }),
    moveItem: (sourceRelPath, targetDirRelPath) =>
      invoke<VaultSnapshot>('move_item', {
        sourceRelPath,
        targetDirRelPath: targetDirRelPath || null
      }),
    deleteItem: (relPath) => invoke<VaultSnapshot>('delete_item', { relPath }),
    getDocDetail: (docId) => invoke<DocDetailResponse | null>('get_doc_detail', { docId }),
    updateDocMeta: (docId, patch) =>
      invoke<DocDetailResponse | null>('update_doc_meta', { docId, patch }),
    saveDocState: (docId, docState) =>
      invoke<void>('save_doc_state', { docId, docState }),
    saveDocAnnotations: (docId, annotations) =>
      invoke<DocDetailResponse | null>('save_doc_annotations', { docId, annotations }),
    readDocSource: (docId) => invoke<string>('read_doc_source', { docId }),
    writeDocSource: (docId, content) =>
      invoke<DocDetailResponse | null>('write_doc_source', { docId, content }),
    saveDocThumbnail: (docId, dataUrl) =>
      invoke<VaultSnapshot>('save_doc_thumbnail', { docId, dataUrl }),
    listDocVersions: (docId) => invoke<DocVersionItem[]>('list_doc_versions', { docId }),
    readDocVersionSource: (docId, version) =>
      invoke<string>('read_doc_version_source', { docId, version }),
    importNewVersion: (docId, newSource, note) =>
      invoke<DocDetailResponse | null>('import_new_version', {
        docId,
        newSource,
        note: note || null
      }),
    restoreDocVersion: (docId, version) =>
      invoke<DocDetailResponse | null>('restore_doc_version', { docId, version }),
    getCacheStats: () => invoke<CacheStats>('get_cache_stats'),
    clearAssetCache: () => invoke<CacheStats>('clear_asset_cache'),
    revealInExplorer: (relPath) => invoke<void>('reveal_in_explorer', { relPath }),
    getKnowledgeGraph: () => invoke<KnowledgeGraph>('get_knowledge_graph'),
    loadCanvasBoard: () => invoke<unknown | null>('load_canvas_board'),
    saveCanvasBoard: (board) => invoke<void>('save_canvas_board', { board }),
    getClipperInfo: () => invoke<ClipperInfo>('get_clipper_info'),
    checkLatestRelease: () => invoke<UpdateCheckResult>('check_latest_release'),
    openExternalUrl: (url) => openUrl(url),
    updateRenderedText: (docId, text) =>
      invoke<void>('update_rendered_text', { docId, text }),
    readNote: (docId) => invoke<string>('read_note', { docId }),
    writeNote: (docId, content) => invoke<void>('write_note', { docId, content }),
    search: (query) => invoke<SearchResultItem[]>('search_docs', { query }),
    getBacklinks: (docId) => invoke<BacklinkItem[]>('get_backlinks', { docId }),
    getNetworkMode: () => invoke<NetworkMode>('get_network_mode'),
    setNetworkMode: (mode) => invoke<NetworkMode>('set_network_mode', { mode }),
    getNetworkStats: () => invoke<DocNetworkStats>('get_network_stats'),
    openExternalInBrowser: async (docId) => {
      const absPath = await invoke<string | null>('get_doc_abs_path', { docId })
      if (absPath) {
        await openPath(absPath)
      }
    },
    exportStandaloneHtmlDialog: async (docId) => {
      const detail = await invoke<DocDetailResponse | null>('get_doc_detail', { docId })
      if (!detail || detail.doc.kind === 'markdown') return { canceled: true }
      const defaultName = `${sanitizeExportName(detail.doc.title)}.standalone.html`
      const outputPath = await save({
        title: '导出自包含单文件 HTML',
        defaultPath: defaultName,
        filters: [{ name: 'HTML Document', extensions: ['html'] }]
      })
      if (!outputPath) return { canceled: true }
      return invoke<ExportResult>('export_standalone_html_cmd', { docId, outputPath })
    },
    exportOfflineZipDialog: async (docId) => {
      const detail = await invoke<DocDetailResponse | null>('get_doc_detail', { docId })
      if (!detail || detail.doc.kind === 'markdown') return { canceled: true }
      const defaultName = `${sanitizeExportName(detail.doc.title)}.mica-archive.zip`
      const outputPath = await save({
        title: '导出完整离线归档包 (.zip)',
        defaultPath: defaultName,
        filters: [{ name: 'ZIP Archive', extensions: ['zip'] }]
      })
      if (!outputPath) return { canceled: true }
      return invoke<ExportResult>('export_offline_zip_cmd', { docId, outputPath })
    },
    loadWorkspaceLayout: () => invoke<unknown | null>('load_workspace_layout'),
    saveWorkspaceLayout: (layout) => invoke<void>('save_workspace_layout', { layout }),
    onVaultChanged: (callback) => createListenerBridge<VaultSnapshot>('vault:changed', callback),
    onNetworkStatsChanged: (callback) =>
      createListenerBridge<DocNetworkStats>('network:stats', callback)
  }

  window.mica = api
}
