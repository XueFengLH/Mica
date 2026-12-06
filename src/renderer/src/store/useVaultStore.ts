import { create } from 'zustand'
import type {
  DocMetaUpdate,
  DocNetworkStats,
  ImportHtmlPayload,
  NetworkMode,
  VaultDocSummary,
  VaultSnapshot
} from '../../../shared/types'

export interface OpenDocOptions {
  splitRight?: boolean
}

interface WorkspaceBridge {
  openDoc: (doc: VaultDocSummary, options?: OpenDocOptions) => void
  openGallery: (options?: OpenDocOptions) => void
  openGraph: (options?: OpenDocOptions) => void
  openCanvas: (options?: OpenDocOptions) => void
  closeActivePanel: () => void
  resetWorkspaceForVault: (snapshot: VaultSnapshot) => void
}

interface VaultStoreState {
  snapshot: VaultSnapshot | null
  serverPort: number
  activeDocId: string | null
  recentDocIds: string[]
  pendingSearchHighlight: { docId: string; query: string } | null
  selectedTags: string[]
  sidebarVisible: boolean
  showSearchModal: boolean
  showPasteModal: boolean
  showSettingsModal: boolean
  pasteTargetDir?: string
  networkStats: DocNetworkStats
  isLoading: boolean
  errorMessage: string | null
  infoMessage: string | null
  workspaceBridge: WorkspaceBridge | null

  registerWorkspaceBridge: (bridge: WorkspaceBridge | null) => void
  init: () => Promise<void>
  refreshSnapshot: (snapshot: VaultSnapshot) => void
  setActiveDocId: (docId: string | null) => void
  openDoc: (docId: string, options?: OpenDocOptions) => void
  openDocByTarget: (target: string, options?: OpenDocOptions) => void
  openGallery: (options?: OpenDocOptions) => void
  openGraph: (options?: OpenDocOptions) => void
  openCanvas: (options?: OpenDocOptions) => void
  closeActivePanel: () => void
  selectVaultDialog: () => Promise<void>
  importFilesDialog: (targetDir?: string) => Promise<void>
  importFilePaths: (paths: string[], targetDir?: string) => Promise<void>
  importHtmlSource: (payload: ImportHtmlPayload) => Promise<void>
  createFolder: (parentRelPath: string | undefined, name: string) => Promise<boolean>
  createMarkdownNote: (parentRelPath: string | undefined, name: string) => Promise<boolean>
  renameItem: (relPath: string, newName: string) => Promise<boolean>
  moveItem: (sourceRelPath: string, targetDirRelPath?: string) => Promise<boolean>
  deleteItem: (relPath: string) => Promise<boolean>
  updateDocMeta: (docId: string, patch: DocMetaUpdate) => Promise<void>
  saveNote: (docId: string, content: string) => Promise<void>
  appendQuoteToNote: (docId: string, quote: string, note?: string) => Promise<void>
  setNetworkMode: (mode: NetworkMode) => Promise<void>
  setNetworkStats: (stats: DocNetworkStats) => void
  toggleTagFilter: (tag: string) => void
  clearTagFilters: () => void
  setSidebarVisible: (visible: boolean) => void
  setShowSearchModal: (show: boolean) => void
  setShowPasteModal: (show: boolean) => void
  setShowSettingsModal: (show: boolean) => void
  openPasteModal: (targetDir?: string) => void
  setPendingSearchHighlight: (val: { docId: string; query: string } | null) => void
  setInfoMessage: (msg: string | null) => void
  setErrorMessage: (msg: string | null) => void
  clearError: () => void
}

const RECENT_DOCS_STORAGE_KEY = 'mica.recentDocs.v1'

function loadRecentDocIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_DOCS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function saveRecentDocIds(ids: string[]): void {
  try {
    localStorage.setItem(RECENT_DOCS_STORAGE_KEY, JSON.stringify(ids))
  } catch {
    // ignore storage quota errors
  }
}

function stripExt(name: string): string {
  return name.replace(/\.(html?|jsx|tsx|md)$/i, '')
}

export const useVaultStore = create<VaultStoreState>((set, get) => ({
  snapshot: null,
  serverPort: 0,
  activeDocId: null,
  recentDocIds: loadRecentDocIds(),
  pendingSearchHighlight: null,
  selectedTags: [],
  sidebarVisible: true,
  showSearchModal: false,
  showPasteModal: false,
  showSettingsModal: false,
  pasteTargetDir: undefined,
  networkStats: {
    cachedHits: 0,
    fetchedAndCached: 0,
    blocked: 0,
    recentEvents: []
  },
  isLoading: true,
  errorMessage: null,
  infoMessage: null,
  workspaceBridge: null,

  registerWorkspaceBridge: (workspaceBridge) => set({ workspaceBridge }),

  init: async () => {
    set({ isLoading: true, errorMessage: null })
    try {
      const [snapshot, stats, serverPort] = await Promise.all([
        window.mica.getVaultSnapshot(),
        window.mica.getNetworkStats(),
        window.mica.getServerPort()
      ])
      set({ snapshot, networkStats: stats, serverPort, isLoading: false })
    } catch (err) {
      set({
        isLoading: false,
        errorMessage: err instanceof Error ? err.message : '初始化 Vault 失败'
      })
    }
  },

  refreshSnapshot: (snapshot) => {
    set({ snapshot })
  },

  setActiveDocId: (activeDocId) => set({ activeDocId }),

  openDoc: (docId, options) => {
    const doc = get().snapshot?.docs.find((d) => d.docId === docId)
    if (!doc) return
    const nextRecent = [doc.docId, ...get().recentDocIds.filter((id) => id !== doc.docId)].slice(
      0,
      12
    )
    saveRecentDocIds(nextRecent)
    set({ activeDocId: doc.docId, recentDocIds: nextRecent })
    get().workspaceBridge?.openDoc(doc, options)
  },

  openDocByTarget: (rawTarget, options) => {
    const docs = get().snapshot?.docs ?? []
    const cleanTarget = rawTarget.split('#')[0].split('|')[0].trim()
    if (!cleanTarget) return
    const targetLower = stripExt(cleanTarget).toLowerCase()

    const match = docs.find((d) => {
      const relNoExt = stripExt(d.relPath).toLowerCase()
      const nameNoExt = stripExt(d.name).toLowerCase()
      return (
        d.relPath.toLowerCase() === cleanTarget.toLowerCase() ||
        relNoExt === targetLower ||
        nameNoExt === targetLower ||
        d.title.toLowerCase() === cleanTarget.toLowerCase()
      )
    })

    if (match) {
      get().openDoc(match.docId, options)
    } else {
      set({ errorMessage: `未找到双链目标文档: [[${cleanTarget}]]` })
    }
  },

  openGallery: (options) => {
    get().workspaceBridge?.openGallery(options)
  },

  openGraph: (options) => {
    get().workspaceBridge?.openGraph(options)
  },

  openCanvas: (options) => {
    get().workspaceBridge?.openCanvas(options)
  },

  closeActivePanel: () => {
    get().workspaceBridge?.closeActivePanel()
  },

  selectVaultDialog: async () => {
    const snapshot = await window.mica.selectVaultDialog()
    if (!snapshot) return
    set({ snapshot, selectedTags: [], activeDocId: null })
    get().workspaceBridge?.resetWorkspaceForVault(snapshot)
  },

  importFilesDialog: async (targetDir) => {
    const snapshot = await window.mica.importFilesDialog(targetDir)
    set({ snapshot })
  },

  importFilePaths: async (paths, targetDir) => {
    if (paths.length === 0) return
    const snapshot = await window.mica.importFilePaths(paths, targetDir)
    set({ snapshot })
  },

  importHtmlSource: async (payload) => {
    const { docId, snapshot } = await window.mica.importHtmlSource(payload)
    set({ snapshot, showPasteModal: false, pasteTargetDir: undefined })
    get().openDoc(docId)
  },

  createFolder: async (parentRelPath, name) => {
    try {
      const snapshot = await window.mica.createFolder(parentRelPath, name)
      set({ snapshot })
      return true
    } catch (err) {
      set({ errorMessage: err instanceof Error ? err.message : String(err) })
      return false
    }
  },

  createMarkdownNote: async (parentRelPath, name) => {
    try {
      const { docId, snapshot } = await window.mica.createMarkdownNote(parentRelPath, name)
      set({ snapshot })
      get().openDoc(docId)
      return true
    } catch (err) {
      set({ errorMessage: err instanceof Error ? err.message : String(err) })
      return false
    }
  },

  renameItem: async (relPath, newName) => {
    try {
      const snapshot = await window.mica.renameItem(relPath, newName)
      set({ snapshot })
      return true
    } catch (err) {
      set({ errorMessage: err instanceof Error ? err.message : String(err) })
      return false
    }
  },

  moveItem: async (sourceRelPath, targetDirRelPath) => {
    try {
      const snapshot = await window.mica.moveItem(sourceRelPath, targetDirRelPath)
      set({
        snapshot,
        infoMessage: targetDirRelPath ? `已移动至 ${targetDirRelPath}` : '已移动至根目录'
      })
      return true
    } catch (err) {
      set({ errorMessage: err instanceof Error ? err.message : String(err) })
      return false
    }
  },

  deleteItem: async (relPath) => {
    try {
      const snapshot = await window.mica.deleteItem(relPath)
      set({ snapshot, infoMessage: `已删除 ${relPath}` })
      return true
    } catch (err) {
      set({ errorMessage: err instanceof Error ? err.message : String(err) })
      return false
    }
  },

  updateDocMeta: async (docId, patch) => {
    await window.mica.updateDocMeta(docId, patch)
  },

  saveNote: async (docId, content) => {
    await window.mica.writeNote(docId, content)
  },

  appendQuoteToNote: async (docId, quote, note) => {
    const cleanQuote = quote.replace(/\r?\n/g, '\n> ').trim()
    if (!cleanQuote) return
    const existing = await window.mica.readNote(docId)
    const parts = [`> ${cleanQuote}`]
    if (note && note.trim()) {
      parts.push(`\n- **批注**：${note.trim()}`)
    }
    const block = parts.join('\n')
    const separator = existing.trim().length > 0 ? (existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n') : ''
    const next = `${existing}${separator}${block}\n`
    await window.mica.writeNote(docId, next)
    set({ infoMessage: '已摘录到伴随笔记' })
  },

  setNetworkMode: async (mode) => {
    const applied = await window.mica.setNetworkMode(mode)
    const snap = get().snapshot
    if (snap) {
      set({ snapshot: { ...snap, networkMode: applied } })
    }
  },

  setNetworkStats: (networkStats) => set({ networkStats }),

  toggleTagFilter: (tag) => {
    const current = get().selectedTags
    if (current.includes(tag)) {
      set({ selectedTags: current.filter((t) => t !== tag) })
    } else {
      set({ selectedTags: [...current, tag] })
    }
  },

  clearTagFilters: () => set({ selectedTags: [] }),
  setSidebarVisible: (sidebarVisible) => set({ sidebarVisible }),
  setShowSearchModal: (showSearchModal) => set({ showSearchModal }),
  setShowPasteModal: (showPasteModal) =>
    set((s) => ({
      showPasteModal,
      pasteTargetDir: showPasteModal ? s.pasteTargetDir : undefined
    })),
  setShowSettingsModal: (showSettingsModal) => set({ showSettingsModal }),
  openPasteModal: (targetDir) =>
    set({ showPasteModal: true, pasteTargetDir: targetDir || undefined }),
  setPendingSearchHighlight: (pendingSearchHighlight) => set({ pendingSearchHighlight }),
  setInfoMessage: (infoMessage) => set({ infoMessage }),
  setErrorMessage: (errorMessage) => set({ errorMessage }),
  clearError: () => set({ errorMessage: null })
}))
