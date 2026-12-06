import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import {
  DockviewReact,
  themeDark,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelProps,
  type SerializedDockview
} from 'dockview-react'
import { AlertCircle, CheckCircle2, FileCode2, Sparkles } from 'lucide-react'
import type { VaultDocSummary, VaultSnapshot } from '../../shared/types'
import { useVaultStore, type OpenDocOptions } from './store/useVaultStore'
import { collectFolderPaths } from './utils/hierarchy'
import { TitleBar } from './components/TitleBar'
import { Sidebar } from './components/Sidebar'
import { GalleryTabPane } from './components/GalleryView'
import { DocumentTabPane } from './components/DocumentTabPane'
import { SearchModal } from './components/SearchModal'
import { PasteImportModal } from './components/PasteImportModal'

const LazyGraphTabPane = React.lazy(() =>
  import('./components/GraphView').then((m) => ({ default: m.GraphTabPane }))
)
const LazyCanvasTabPane = React.lazy(() =>
  import('./components/CanvasView').then((m) => ({ default: m.CanvasTabPane }))
)
const LazySettingsModal = React.lazy(() => import('./components/SettingsModal'))

const GraphPaneWrapper: React.FC<IDockviewPanelProps> = () => (
  <React.Suspense
    fallback={
      <div className="flex h-full items-center justify-center bg-[#16161a] text-xs text-zinc-500">
        正在加载知识图谱...
      </div>
    }
  >
    <LazyGraphTabPane />
  </React.Suspense>
)

const CanvasPaneWrapper: React.FC<IDockviewPanelProps> = () => (
  <React.Suspense
    fallback={
      <div className="flex h-full items-center justify-center bg-[#16161a] text-xs text-zinc-500">
        正在加载无限白板...
      </div>
    }
  >
    <LazyCanvasTabPane />
  </React.Suspense>
)

function findInitialDoc(docs: VaultDocSummary[]): VaultDocSummary | undefined {
  return docs.find((d) => d.kind === 'html' || d.kind === 'jsx') ?? docs[0]
}

const WatermarkPane: React.FC = () => {
  const setShowPasteModal = useVaultStore((s) => s.setShowPasteModal)
  const openGallery = useVaultStore((s) => s.openGallery)
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[#16161a] p-8 text-center">
      <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-amber-500/12 text-amber-400 ring-1 ring-amber-500/25">
        <Sparkles className="h-5 w-5" />
      </div>
      <h2 className="text-sm font-semibold text-zinc-100">欢迎使用 Mica（云母）</h2>
      <p className="max-w-md text-xs leading-relaxed text-zinc-400">
        从左侧选择 HTML / React TSX 交互文档或 Markdown 笔记，支持拖拽标签页自由分屏，或直接拖放本地文件入库。
      </p>
      <div className="mt-1 flex items-center gap-2">
        <button
          type="button"
          onClick={() => setShowPasteModal(true)}
          className="rounded-lg bg-amber-400 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300"
        >
          粘贴源码入库
        </button>
        <button
          type="button"
          onClick={() => openGallery()}
          className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-3.5 py-1.5 text-xs text-zinc-200 transition hover:bg-white/[0.08]"
        >
          浏览画廊
        </button>
      </div>
    </div>
  )
}

export const App: React.FC = () => {
  const {
    snapshot,
    activeDocId,
    selectedTags,
    sidebarVisible,
    showSearchModal,
    showPasteModal,
    showSettingsModal,
    pasteTargetDir,
    isLoading,
    errorMessage,
    infoMessage,
    init,
    refreshSnapshot,
    setActiveDocId,
    openDoc,
    openGallery,
    openGraph,
    openCanvas,
    closeActivePanel,
    selectVaultDialog,
    importFilesDialog,
    importFilePaths,
    importHtmlSource,
    createFolder,
    createMarkdownNote,
    renameItem,
    moveItem,
    deleteItem,
    setNetworkStats,
    toggleTagFilter,
    clearTagFilters,
    setSidebarVisible,
    setShowSearchModal,
    setShowPasteModal,
    setShowSettingsModal,
    openPasteModal,
    setPendingSearchHighlight,
    setInfoMessage,
    clearError,
    registerWorkspaceBridge
  } = useVaultStore()

  const folders = useMemo(() => collectFolderPaths(snapshot?.tree ?? []), [snapshot?.tree])

  const dockApiRef = useRef<DockviewApi | null>(null)
  const layoutSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [isDraggingFiles, setIsDraggingFiles] = useState(false)

  const components = useMemo(
    () => ({
      document: DocumentTabPane as React.FunctionComponent<IDockviewPanelProps>,
      gallery: GalleryTabPane as React.FunctionComponent<IDockviewPanelProps>,
      graph: GraphPaneWrapper,
      canvas: CanvasPaneWrapper
    }),
    []
  )

  const openDocInDockview = useCallback(
    (doc: VaultDocSummary, options?: OpenDocOptions) => {
      const api = dockApiRef.current
      if (!api) return

      const panelId = `doc:${doc.docId}`
      const existing = api.getPanel(panelId)
      if (existing) {
        if (options?.splitRight && api.activeGroup && existing.group !== api.activeGroup) {
          existing.api.moveTo({ group: api.activeGroup, position: 'right' })
        }
        existing.api.setActive()
        setActiveDocId(doc.docId)
        return
      }

      const activeGroup = api.activeGroup
      api.addPanel({
        id: panelId,
        component: 'document',
        title: doc.title,
        params: { docId: doc.docId },
        ...(options?.splitRight && activeGroup
          ? { position: { referenceGroup: activeGroup, direction: 'right' } }
          : {})
      })
      setActiveDocId(doc.docId)
    },
    [setActiveDocId]
  )

  const openGalleryInDockview = useCallback((options?: OpenDocOptions) => {
    const api = dockApiRef.current
    if (!api) return
    const existing = api.getPanel('gallery')
    if (existing) {
      existing.api.setActive()
      return
    }
    const activeGroup = api.activeGroup
    api.addPanel({
      id: 'gallery',
      component: 'gallery',
      title: '知识库画廊',
      ...(options?.splitRight && activeGroup
        ? { position: { referenceGroup: activeGroup, direction: 'right' } }
        : {})
    })
  }, [])

  const openGraphInDockview = useCallback((options?: OpenDocOptions) => {
    const api = dockApiRef.current
    if (!api) return
    const existing = api.getPanel('graph')
    if (existing) {
      existing.api.setActive()
      return
    }
    const activeGroup = api.activeGroup
    api.addPanel({
      id: 'graph',
      component: 'graph',
      title: '知识图谱',
      ...(options?.splitRight && activeGroup
        ? { position: { referenceGroup: activeGroup, direction: 'right' } }
        : {})
    })
  }, [])

  const openCanvasInDockview = useCallback((options?: OpenDocOptions) => {
    const api = dockApiRef.current
    if (!api) return
    const existing = api.getPanel('canvas')
    if (existing) {
      existing.api.setActive()
      return
    }
    const activeGroup = api.activeGroup
    api.addPanel({
      id: 'canvas',
      component: 'canvas',
      title: '学习路线图',
      ...(options?.splitRight && activeGroup
        ? { position: { referenceGroup: activeGroup, direction: 'right' } }
        : {})
    })
  }, [])

  const closeActiveDockviewPanel = useCallback(() => {
    const api = dockApiRef.current
    if (!api) return
    api.activePanel?.api.close()
  }, [])

  const resetWorkspaceForVault = useCallback(
    (nextSnap: VaultSnapshot) => {
      const api = dockApiRef.current
      if (!api) return
      api.clear()
      const firstDoc = findInitialDoc(nextSnap.docs)
      if (firstDoc) {
        openDocInDockview(firstDoc)
      }
    },
    [openDocInDockview]
  )

  useEffect(() => {
    registerWorkspaceBridge({
      openDoc: openDocInDockview,
      openGallery: openGalleryInDockview,
      openGraph: openGraphInDockview,
      openCanvas: openCanvasInDockview,
      closeActivePanel: closeActiveDockviewPanel,
      resetWorkspaceForVault
    })
    return () => registerWorkspaceBridge(null)
  }, [
    registerWorkspaceBridge,
    openDocInDockview,
    openGalleryInDockview,
    openGraphInDockview,
    openCanvasInDockview,
    closeActiveDockviewPanel,
    resetWorkspaceForVault
  ])

  useEffect(() => {
    void init()
    const unsubVault = window.mica.onVaultChanged((nextSnap) => {
      refreshSnapshot(nextSnap)
      const api = dockApiRef.current
      if (api) {
        const docById = new Map(nextSnap.docs.map((d) => [d.docId, d]))
        for (const panel of [...api.panels]) {
          if (panel.id.startsWith('doc:')) {
            const pDocId = panel.id.slice(4)
            const matchedDoc = docById.get(pDocId)
            if (!matchedDoc) {
              panel.api.close()
            } else if (panel.title !== matchedDoc.title) {
              panel.api.setTitle(matchedDoc.title)
            }
          }
        }
      }
    })
    const unsubStats = window.mica.onNetworkStatsChanged((stats) => {
      setNetworkStats(stats)
    })

    let unlistenDragDrop: (() => void) | null = null
    let cancelled = false
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === 'enter' || event.payload.type === 'over') {
          setIsDraggingFiles(true)
        } else if (event.payload.type === 'drop') {
          setIsDraggingFiles(false)
          if (event.payload.paths.length > 0) {
            void importFilePaths(event.payload.paths)
          }
        } else {
          setIsDraggingFiles(false)
        }
      })
      .then((unlisten) => {
        if (cancelled) {
          unlisten()
        } else {
          unlistenDragDrop = unlisten
        }
      })
      .catch(() => {})

    return () => {
      cancelled = true
      unsubVault()
      unsubStats()
      if (unlistenDragDrop) unlistenDragDrop()
    }
  }, [init, refreshSnapshot, setNetworkStats, importFilePaths])

  useEffect(() => {
    if (!infoMessage) return
    const t = setTimeout(() => setInfoMessage(null), 4500)
    return () => clearTimeout(t)
  }, [infoMessage, setInfoMessage])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (!mod) return
      const key = e.key.toLowerCase()

      if (key === 'k' || key === 'p') {
        e.preventDefault()
        setShowSearchModal(true)
      } else if (e.shiftKey && key === 'v') {
        e.preventDefault()
        setShowPasteModal(true)
      } else if (key === 'g') {
        e.preventDefault()
        openGallery()
      } else if (key === 'b') {
        e.preventDefault()
        setSidebarVisible(!useVaultStore.getState().sidebarVisible)
      } else if (key === 'w') {
        e.preventDefault()
        closeActivePanel()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [setShowSearchModal, setShowPasteModal, openGallery, setSidebarVisible, closeActivePanel])

  useEffect(() => {
    const enableResizing = () => document.body.classList.add('mica-resizing')
    const disableResizing = () => document.body.classList.remove('mica-resizing')

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null
      if (target && target.closest('.dv-sash, .dv-tab')) {
        enableResizing()
      }
    }

    window.addEventListener('dragstart', enableResizing, true)
    window.addEventListener('dragend', disableResizing, true)
    window.addEventListener('drop', disableResizing, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('pointerup', disableResizing, true)
    window.addEventListener('pointercancel', disableResizing, true)
    return () => {
      window.removeEventListener('dragstart', enableResizing, true)
      window.removeEventListener('dragend', disableResizing, true)
      window.removeEventListener('drop', disableResizing, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointerup', disableResizing, true)
      window.removeEventListener('pointercancel', disableResizing, true)
      disableResizing()
    }
  }, [])

  const handleDockviewReady = async (event: DockviewReadyEvent) => {
    const api = event.api
    dockApiRef.current = api

    api.onDidActivePanelChange((ev) => {
      const panel = ev.panel
      if (panel && panel.id.startsWith('doc:')) {
        setActiveDocId(panel.id.slice(4))
      } else if (!panel) {
        setActiveDocId(null)
      }
    })

    api.onDidLayoutChange(() => {
      if (layoutSaveTimerRef.current) clearTimeout(layoutSaveTimerRef.current)
      layoutSaveTimerRef.current = setTimeout(() => {
        void window.mica.saveWorkspaceLayout(api.toJSON())
      }, 500)
    })

    const currentSnap = useVaultStore.getState().snapshot
    const validDocIds = new Set((currentSnap?.docs ?? []).map((d) => d.docId))
    let restored = false

    try {
      const saved = (await window.mica.loadWorkspaceLayout()) as SerializedDockview | null
      if (saved && saved.panels && Object.keys(saved.panels).length > 0) {
        const hasAnyValid = Object.keys(saved.panels).some((id) => {
          if (id === 'gallery' || id === 'graph' || id === 'canvas') return true
          if (id.startsWith('doc:')) return validDocIds.has(id.slice(4))
          return false
        })
        if (hasAnyValid) {
          api.fromJSON(saved)
          for (const panel of [...api.panels]) {
            if (panel.id.startsWith('doc:') && !validDocIds.has(panel.id.slice(4))) {
              panel.api.close()
            }
          }
          restored = api.panels.length > 0
        }
      }
    } catch {
      restored = false
    }

    if (!restored && currentSnap) {
      const firstDoc = findInitialDoc(currentSnap.docs)
      if (firstDoc) {
        openDocInDockview(firstDoc)
      }
    }
  }

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    const hasFiles = Array.from(e.dataTransfer.types).includes('Files')
    if (!hasFiles) return
    e.preventDefault()
    setIsDraggingFiles(false)
    const files = Array.from(e.dataTransfer.files)
    const paths = files
      .map((f) => (f as File & { path?: string }).path)
      .filter((p): p is string => Boolean(p))
    if (paths.length > 0) {
      await importFilePaths(paths)
    }
  }

  return (
    <div
      className="relative flex h-screen w-screen flex-col overflow-hidden bg-[#121215] text-zinc-100"
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer.types).includes('Files')) return
        e.preventDefault()
        setIsDraggingFiles(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingFiles(false)
      }}
      onDrop={handleDrop}
    >
      {/* Seamless Custom Frameless TitleBar */}
      <TitleBar
        vaultName={snapshot?.name ?? 'Mica Vault'}
        sidebarVisible={sidebarVisible}
        onToggleSidebar={() => setSidebarVisible(!sidebarVisible)}
        onOpenVaultDialog={() => void selectVaultDialog()}
        onOpenGallery={() => openGallery()}
        onOpenGraph={() => openGraph()}
        onOpenCanvas={() => openCanvas()}
        onOpenSearchModal={() => setShowSearchModal(true)}
        onOpenPasteModal={() => setShowPasteModal(true)}
        onImportFilesDialog={() => void importFilesDialog()}
        onOpenSettingsModal={() => setShowSettingsModal(true)}
      />

      {/* Main Workspace Area */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebarVisible && (
          <Sidebar
            tree={snapshot?.tree ?? []}
            docs={snapshot?.docs ?? []}
            activeDocId={activeDocId}
            selectedTags={selectedTags}
            onSelectDoc={(docId, opts) => openDoc(docId, opts)}
            onToggleTag={toggleTagFilter}
            onClearTags={clearTagFilters}
            onCreateFolder={createFolder}
            onCreateMarkdownNote={createMarkdownNote}
            onRenameItem={renameItem}
            onMoveItem={moveItem}
            onDeleteItem={deleteItem}
            onOpenPasteModal={(targetDir) => openPasteModal(targetDir)}
            onImportFilesDialog={(targetDir) => void importFilesDialog(targetDir)}
          />
        )}

        <main className="relative flex min-w-0 flex-1 overflow-hidden bg-[#16161a]">
          {isLoading ? (
            <div className="flex flex-1 items-center justify-center text-xs text-zinc-500">
              正在索引本地知识库...
            </div>
          ) : (
            <div className="h-full w-full overflow-hidden">
              <DockviewReact
                theme={themeDark}
                components={components}
                watermarkComponent={WatermarkPane}
                onReady={(e) => void handleDockviewReady(e)}
              />
            </div>
          )}
        </main>
      </div>

      {/* Drag & drop overlay */}
      {isDraggingFiles && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-black/65 backdrop-blur-xs">
          <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-amber-400/70 bg-[#1c1c21] px-10 py-8 shadow-2xl">
            <FileCode2 className="h-7 w-7 text-amber-400" />
            <div className="text-sm font-medium text-zinc-100">松开以导入到 Mica</div>
            <div className="text-xs text-zinc-400">支持 .html / .htm / .jsx / .tsx / .md</div>
          </div>
        </div>
      )}

      {/* Info toast */}
      {infoMessage && (
        <div className="fixed right-4 bottom-4 z-50 flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-[#1c1c21] px-3.5 py-2 text-xs text-emerald-300 shadow-2xl">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{infoMessage}</span>
          <button
            type="button"
            onClick={() => setInfoMessage(null)}
            className="ml-2 text-zinc-400 hover:text-zinc-200"
          >
            关闭
          </button>
        </div>
      )}

      {/* Error toast */}
      {errorMessage && (
        <div className="fixed right-4 bottom-4 z-50 flex items-center gap-2 rounded-lg border border-rose-500/30 bg-[#1c1c21] px-3.5 py-2 text-xs text-rose-300 shadow-2xl">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={clearError}
            className="ml-2 text-zinc-400 hover:text-zinc-200"
          >
            关闭
          </button>
        </div>
      )}

      <SearchModal
        open={showSearchModal}
        onClose={() => setShowSearchModal(false)}
        onSelectDoc={(docId, opts) => {
          if (opts?.highlightQuery) {
            setPendingSearchHighlight({ docId, query: opts.highlightQuery })
          }
          openDoc(docId, { splitRight: opts?.splitRight })
        }}
      />

      <PasteImportModal
        open={showPasteModal}
        folders={folders}
        defaultTargetDir={pasteTargetDir}
        onClose={() => setShowPasteModal(false)}
        onImport={importHtmlSource}
      />

      {showSettingsModal && (
        <React.Suspense fallback={null}>
          <LazySettingsModal
            open={showSettingsModal}
            onClose={() => setShowSettingsModal(false)}
          />
        </React.Suspense>
      )}
    </div>
  )
}

export default App
