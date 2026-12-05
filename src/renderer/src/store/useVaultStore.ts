import { create } from 'zustand'
import type {
  DocDetailResponse,
  DocMetaUpdate,
  DocNetworkStats,
  HeadingItem,
  ImportHtmlPayload,
  NetworkMode,
  VaultDocSummary,
  VaultSnapshot
} from '../../../shared/types'

interface VaultStoreState {
  snapshot: VaultSnapshot | null
  activeDocId: string | null
  activeDocDetail: DocDetailResponse | null
  viewMode: 'reader' | 'gallery'
  selectedTag: string | null
  showOutline: boolean
  showNotePane: boolean
  showSearchModal: boolean
  showPasteModal: boolean
  headings: HeadingItem[]
  networkStats: DocNetworkStats
  isLoading: boolean
  errorMessage: string | null

  init: () => Promise<void>
  refreshSnapshot: (snapshot: VaultSnapshot) => Promise<void>
  openDoc: (docId: string) => Promise<void>
  openDocByTarget: (target: string) => Promise<void>
  selectVaultDialog: () => Promise<void>
  importFilesDialog: () => Promise<void>
  importFilePaths: (paths: string[]) => Promise<void>
  importHtmlSource: (payload: ImportHtmlPayload) => Promise<void>
  updateDocMeta: (docId: string, patch: DocMetaUpdate) => Promise<void>
  saveNote: (docId: string, content: string) => Promise<void>
  setNetworkMode: (mode: NetworkMode) => Promise<void>
  setNetworkStats: (stats: DocNetworkStats) => void
  setViewMode: (mode: 'reader' | 'gallery') => void
  setSelectedTag: (tag: string | null) => void
  setShowOutline: (show: boolean) => void
  setShowNotePane: (show: boolean) => void
  setShowSearchModal: (show: boolean) => void
  setShowPasteModal: (show: boolean) => void
  setHeadings: (headings: HeadingItem[]) => void
  clearError: () => void
}

function findBestFirstDoc(docs: VaultDocSummary[]): VaultDocSummary | undefined {
  return docs.find((d) => d.kind === 'html') ?? docs[0]
}

function stripExt(name: string): string {
  return name.replace(/\.(html?|md)$/i, '')
}

export const useVaultStore = create<VaultStoreState>((set, get) => ({
  snapshot: null,
  activeDocId: null,
  activeDocDetail: null,
  viewMode: 'reader',
  selectedTag: null,
  showOutline: true,
  showNotePane: true,
  showSearchModal: false,
  showPasteModal: false,
  headings: [],
  networkStats: {
    cachedHits: 0,
    fetchedAndCached: 0,
    blocked: 0,
    recentEvents: []
  },
  isLoading: true,
  errorMessage: null,

  init: async () => {
    set({ isLoading: true, errorMessage: null })
    try {
      const [snapshot, stats] = await Promise.all([
        window.mica.getVaultSnapshot(),
        window.mica.getNetworkStats()
      ])
      set({ snapshot, networkStats: stats, isLoading: false })
      const firstDoc = findBestFirstDoc(snapshot.docs)
      if (firstDoc) {
        await get().openDoc(firstDoc.docId)
      }
    } catch (err) {
      set({
        isLoading: false,
        errorMessage: err instanceof Error ? err.message : '初始化 Vault 失败'
      })
    }
  },

  refreshSnapshot: async (snapshot) => {
    const { activeDocId } = get()
    set({ snapshot })
    if (activeDocId) {
      const stillExists = snapshot.docs.some((d) => d.docId === activeDocId)
      if (stillExists) {
        const detail = await window.mica.getDocDetail(activeDocId)
        set({ activeDocDetail: detail })
      } else {
        const nextDoc = findBestFirstDoc(snapshot.docs)
        if (nextDoc) {
          await get().openDoc(nextDoc.docId)
        } else {
          set({ activeDocId: null, activeDocDetail: null, headings: [] })
        }
      }
    }
  },

  openDoc: async (docId) => {
    set({ activeDocId: docId, viewMode: 'reader', headings: [] })
    const detail = await window.mica.getDocDetail(docId)
    if (get().activeDocId === docId) {
      set({ activeDocDetail: detail })
    }
  },

  openDocByTarget: async (rawTarget) => {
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
      await get().openDoc(match.docId)
    } else {
      set({ errorMessage: `未找到双链目标文档: [[${cleanTarget}]]` })
    }
  },

  selectVaultDialog: async () => {
    const snapshot = await window.mica.selectVaultDialog()
    if (!snapshot) return
    set({ snapshot, selectedTag: null, activeDocId: null, activeDocDetail: null, headings: [] })
    const firstDoc = findBestFirstDoc(snapshot.docs)
    if (firstDoc) {
      await get().openDoc(firstDoc.docId)
    }
  },

  importFilesDialog: async () => {
    const snapshot = await window.mica.importFilesDialog()
    set({ snapshot })
  },

  importFilePaths: async (paths) => {
    if (paths.length === 0) return
    const snapshot = await window.mica.importFilePaths(paths)
    set({ snapshot })
  },

  importHtmlSource: async (payload) => {
    const { docId, snapshot } = await window.mica.importHtmlSource(payload)
    set({ snapshot, showPasteModal: false })
    await get().openDoc(docId)
  },

  updateDocMeta: async (docId, patch) => {
    const updated = await window.mica.updateDocMeta(docId, patch)
    if (updated && get().activeDocId === docId) {
      set({ activeDocDetail: updated })
    }
  },

  saveNote: async (docId, content) => {
    await window.mica.writeNote(docId, content)
    const detail = await window.mica.getDocDetail(docId)
    if (get().activeDocId === docId && detail) {
      set({ activeDocDetail: detail })
    }
  },

  setNetworkMode: async (mode) => {
    const applied = await window.mica.setNetworkMode(mode)
    const snap = get().snapshot
    if (snap) {
      set({ snapshot: { ...snap, networkMode: applied } })
    }
  },

  setNetworkStats: (stats) => set({ networkStats: stats }),
  setViewMode: (viewMode) => set({ viewMode }),
  setSelectedTag: (selectedTag) => set({ selectedTag }),
  setShowOutline: (showOutline) => set({ showOutline }),
  setShowNotePane: (showNotePane) => set({ showNotePane }),
  setShowSearchModal: (showSearchModal) => set({ showSearchModal }),
  setShowPasteModal: (showPasteModal) => set({ showPasteModal }),
  setHeadings: (headings) => set({ headings }),
  clearError: () => set({ errorMessage: null })
}))
