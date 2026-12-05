import React, { useEffect, useRef, useState } from 'react'
import { AlertCircle, FileCode2, Sparkles } from 'lucide-react'
import { useVaultStore } from './store/useVaultStore'
import { Sidebar } from './components/Sidebar'
import { GalleryView } from './components/GalleryView'
import { HtmlViewer } from './components/HtmlViewer'
import { CompanionNote } from './components/CompanionNote'
import { OutlinePanel } from './components/OutlinePanel'
import { SearchModal } from './components/SearchModal'
import { PasteImportModal } from './components/PasteImportModal'

export const App: React.FC = () => {
  const {
    snapshot,
    activeDocId,
    activeDocDetail,
    viewMode,
    selectedTag,
    showOutline,
    showNotePane,
    showSearchModal,
    showPasteModal,
    headings,
    networkStats,
    isLoading,
    errorMessage,
    init,
    refreshSnapshot,
    openDoc,
    openDocByTarget,
    selectVaultDialog,
    importFilesDialog,
    importFilePaths,
    importHtmlSource,
    updateDocMeta,
    saveNote,
    setNetworkMode,
    setNetworkStats,
    setViewMode,
    setSelectedTag,
    setShowOutline,
    setShowNotePane,
    setShowSearchModal,
    setShowPasteModal,
    setHeadings,
    clearError
  } = useVaultStore()

  const scrollTargetRef = useRef<((index: number) => void) | null>(null)
  const [isDraggingFiles, setIsDraggingFiles] = useState(false)

  useEffect(() => {
    void init()
    const unsubVault = window.mica.onVaultChanged((nextSnap) => {
      void refreshSnapshot(nextSnap)
    })
    const unsubStats = window.mica.onNetworkStatsChanged((stats) => {
      setNetworkStats(stats)
    })
    return () => {
      unsubVault()
      unsubStats()
    }
  }, [init, refreshSnapshot, setNetworkStats])

  // Global keyboard shortcuts: Ctrl+K / Ctrl+P
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'p')) {
        e.preventDefault()
        setShowSearchModal(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [setShowSearchModal])

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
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
      className="relative flex h-screen w-screen overflow-hidden bg-zinc-950 text-zinc-100"
      onDragOver={(e) => {
        e.preventDefault()
        setIsDraggingFiles(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingFiles(false)
      }}
      onDrop={handleDrop}
    >
      <Sidebar
        vaultName={snapshot?.name ?? 'Mica Vault'}
        tree={snapshot?.tree ?? []}
        docs={snapshot?.docs ?? []}
        activeDocId={activeDocId}
        viewMode={viewMode}
        selectedTag={selectedTag}
        onSelectDoc={(docId) => void openDoc(docId)}
        onChangeViewMode={setViewMode}
        onSelectTag={setSelectedTag}
        onOpenVaultDialog={() => void selectVaultDialog()}
        onImportFilesDialog={() => void importFilesDialog()}
        onOpenPasteModal={() => setShowPasteModal(true)}
        onOpenSearchModal={() => setShowSearchModal(true)}
      />

      <main className="flex min-w-0 flex-1 overflow-hidden">
        {isLoading ? (
          <div className="flex flex-1 items-center justify-center text-xs text-zinc-400">
            正在索引本地知识库...
          </div>
        ) : viewMode === 'gallery' ? (
          <div className="flex-1 overflow-hidden">
            <GalleryView
              docs={snapshot?.docs ?? []}
              selectedTag={selectedTag}
              onSelectDoc={(docId) => void openDoc(docId)}
              onOpenPasteModal={() => setShowPasteModal(true)}
            />
          </div>
        ) : !activeDocDetail ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/30">
              <Sparkles className="h-6 w-6" />
            </div>
            <h2 className="text-base font-semibold text-zinc-100">欢迎使用 Mica（云母）</h2>
            <p className="max-w-md text-xs leading-relaxed text-zinc-400">
              从左侧选择 HTML 交互文档或 Markdown 笔记，或直接拖拽本地文件、粘贴 AI 生成的 HTML 源码入库。
            </p>
            <button
              type="button"
              onClick={() => setShowPasteModal(true)}
              className="mt-1 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400"
            >
              粘贴 HTML 源码入库
            </button>
          </div>
        ) : activeDocDetail.doc.kind === 'markdown' ? (
          <div className="flex-1 overflow-hidden">
            <CompanionNote
              docId={activeDocDetail.doc.docId}
              title={activeDocDetail.doc.title}
              initialContent={activeDocDetail.markdownContent ?? ''}
              backlinks={activeDocDetail.backlinks}
              isStandaloneMarkdown
              onSave={saveNote}
              onNavigateWikilink={(target) => void openDocByTarget(target)}
              onNavigateDocId={(docId) => void openDoc(docId)}
            />
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 overflow-hidden">
            <HtmlViewer
              detail={activeDocDetail}
              networkMode={snapshot?.networkMode ?? 'online-cache'}
              networkStats={networkStats}
              showOutline={showOutline}
              showNotePane={showNotePane}
              onToggleOutline={() => setShowOutline(!showOutline)}
              onToggleNotePane={() => setShowNotePane(!showNotePane)}
              onSetNetworkMode={(mode) => void setNetworkMode(mode)}
              onUpdateDarkMode={(darkMode) =>
                void updateDocMeta(activeDocDetail.doc.docId, { darkMode })
              }
              onUpdateTags={(tags) =>
                void updateDocMeta(activeDocDetail.doc.docId, { tags })
              }
              onHeadingsChange={setHeadings}
              scrollTargetRef={scrollTargetRef}
            />

            {showOutline && (
              <div className="w-56 shrink-0">
                <OutlinePanel
                  headings={headings}
                  onSelectHeading={(idx) => scrollTargetRef.current?.(idx)}
                />
              </div>
            )}

            {showNotePane && (
              <div className="w-80 shrink-0 lg:w-96">
                <CompanionNote
                  docId={activeDocDetail.doc.docId}
                  title={activeDocDetail.doc.title}
                  initialContent={activeDocDetail.noteContent}
                  backlinks={activeDocDetail.backlinks}
                  onSave={saveNote}
                  onNavigateWikilink={(target) => void openDocByTarget(target)}
                  onNavigateDocId={(docId) => void openDoc(docId)}
                />
              </div>
            )}
          </div>
        )}
      </main>

      {/* Drag & drop overlay */}
      {isDraggingFiles && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-zinc-950/80 backdrop-blur-xs">
          <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-amber-400 bg-zinc-900/90 px-10 py-8">
            <FileCode2 className="h-8 w-8 text-amber-400" />
            <div className="text-sm font-semibold text-zinc-100">松开以导入到 Mica Vault</div>
            <div className="text-xs text-zinc-400">支持 .html / .htm / .md 文件</div>
          </div>
        </div>
      )}

      {/* Error toast */}
      {errorMessage && (
        <div className="fixed right-4 bottom-4 z-50 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-zinc-900 px-3.5 py-2 text-xs text-rose-300 shadow-xl">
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
        onSelectDoc={(docId) => void openDoc(docId)}
      />

      <PasteImportModal
        open={showPasteModal}
        onClose={() => setShowPasteModal(false)}
        onImport={importHtmlSource}
      />
    </div>
  )
}

export default App
