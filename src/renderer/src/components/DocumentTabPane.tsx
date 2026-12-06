import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { IDockviewPanelProps } from 'dockview-react'
import type {
  AnnotationItem,
  DocDetailResponse,
  DocMetaUpdate,
  HeadingItem,
  TextQuoteSelector
} from '../../../shared/types'
import { useVaultStore } from '../store/useVaultStore'
import { AnnotationsPanel, type AnnotationColor } from './AnnotationsPanel'
import { CompanionNote } from './CompanionNote'
import { HtmlViewer } from './HtmlViewer'
import { OutlinePanel } from './OutlinePanel'
import { SourceEditorPanel } from './SourceEditorPanel'
import { VersionHistoryPanel } from './VersionHistoryPanel'

export interface DocumentTabParams {
  docId: string
}

export const DocumentTabPane: React.FC<IDockviewPanelProps<DocumentTabParams>> = ({
  params,
  api
}) => {
  const docId = params.docId
  const snapshot = useVaultStore((s) => s.snapshot)
  const serverPort = useVaultStore((s) => s.serverPort)
  const networkStats = useVaultStore((s) => s.networkStats)
  const setNetworkMode = useVaultStore((s) => s.setNetworkMode)
  const openDoc = useVaultStore((s) => s.openDoc)
  const openDocByTarget = useVaultStore((s) => s.openDocByTarget)
  const saveNote = useVaultStore((s) => s.saveNote)
  const appendQuoteToNote = useVaultStore((s) => s.appendQuoteToNote)
  const setInfoMessage = useVaultStore((s) => s.setInfoMessage)
  const setErrorMessage = useVaultStore((s) => s.setErrorMessage)

  const [detail, setDetail] = useState<DocDetailResponse | null>(null)
  const [headings, setHeadings] = useState<HeadingItem[]>([])
  const [showOutline, setShowOutline] = useState(false)
  const [showNotePane, setShowNotePane] = useState(false)
  const [showAnnotations, setShowAnnotations] = useState(false)
  const [showSourcePane, setShowSourcePane] = useState(false)
  const [showVersions, setShowVersions] = useState(false)
  const [sourceReloadNonce, setSourceReloadNonce] = useState(0)
  const [focusAnnotationId, setFocusAnnotationId] = useState<string | null>(null)
  const scrollTargetRef = useRef<((index: number) => void) | null>(null)
  const scrollAnnotationRef = useRef<((id: string) => void) | null>(null)

  const loadDetail = useCallback(async () => {
    const next = await window.mica.getDocDetail(docId)
    setDetail(next)
    if (next) {
      api.setTitle(next.doc.title)
    }
  }, [docId, api])

  useEffect(() => {
    void loadDetail()
  }, [loadDetail, snapshot])

  const handleUpdateMeta = async (patch: DocMetaUpdate) => {
    const updated = await window.mica.updateDocMeta(docId, patch)
    if (updated) {
      setDetail(updated)
    }
  }

  const persistAnnotations = async (nextList: AnnotationItem[]) => {
    try {
      const updated = await window.mica.saveDocAnnotations(docId, nextList)
      if (updated) {
        setDetail(updated)
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '保存批注失败')
    }
  }

  const annotations = detail?.sidecar?.annotations ?? []

  const handleCreateHighlight = (
    selector: TextQuoteSelector,
    color: AnnotationColor,
    options?: { openPanel?: boolean }
  ) => {
    const now = new Date().toISOString()
    const id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `ann-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const nextItem: AnnotationItem = {
      id,
      color,
      selector,
      createdAt: now,
      updatedAt: now
    }
    const nextList = [...annotations, nextItem]
    void persistAnnotations(nextList)
    if (options?.openPanel) {
      setShowAnnotations(true)
      setShowSourcePane(false)
      setFocusAnnotationId(id)
    }
  }

  const handleUpdateAnnotation = (
    id: string,
    patch: Partial<Pick<AnnotationItem, 'color' | 'note'>>
  ) => {
    const now = new Date().toISOString()
    const nextList = annotations.map((a) =>
      a.id === id ? { ...a, ...patch, updatedAt: now } : a
    )
    void persistAnnotations(nextList)
  }

  const handleDeleteAnnotation = (id: string) => {
    const nextList = annotations.filter((a) => a.id !== id)
    void persistAnnotations(nextList)
  }

  const handleExcerptQuote = async (selector: TextQuoteSelector) => {
    try {
      await appendQuoteToNote(docId, selector.exact)
      await loadDetail()
      setShowNotePane(true)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '摘录到笔记失败')
    }
  }

  const handleExcerptAnnotation = async (ann: AnnotationItem) => {
    try {
      await appendQuoteToNote(docId, ann.selector.exact, ann.note)
      await loadDetail()
      setShowNotePane(true)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '摘录批注失败')
    }
  }

  const handleExcerptAllAnnotations = async () => {
    if (annotations.length === 0) return
    try {
      const combined = annotations
        .map((ann) => {
          const quote = ann.selector.exact.replace(/\r?\n/g, '\n> ').trim()
          const noteLine = ann.note?.trim() ? `\n- **批注**：${ann.note.trim()}` : ''
          return `> ${quote}${noteLine}`
        })
        .join('\n\n')
      const existing = await window.mica.readNote(docId)
      const sep = existing.trim().length > 0 ? '\n\n' : ''
      await window.mica.writeNote(docId, `${existing}${sep}## 高亮摘录汇总\n\n${combined}\n`)
      await loadDetail()
      setShowNotePane(true)
      setInfoMessage(`已将 ${annotations.length} 条高亮批注汇总到伴随笔记`)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '批量摘录失败')
    }
  }

  const handleExportHtml = async () => {
    try {
      const res = await window.mica.exportStandaloneHtmlDialog(docId)
      if (res.canceled) return
      const unresolvedMsg =
        res.unresolvedUrls && res.unresolvedUrls.length > 0
          ? `（另有 ${res.unresolvedUrls.length} 个未离线外链保持原地址）`
          : ''
      setInfoMessage(`已导出自包含 HTML：内联 ${res.inlinedCount ?? 0} 个资源${unresolvedMsg}`)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '导出 HTML 失败')
    }
  }

  const handleExportZip = async () => {
    try {
      const res = await window.mica.exportOfflineZipDialog(docId)
      if (res.canceled) return
      setInfoMessage(`已导出离线归档包：共打包 ${res.fileCount ?? 0} 个文件`)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '导出 ZIP 失败')
    }
  }

  if (!detail) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#16161a] text-xs text-zinc-500">
        正在加载文档...
      </div>
    )
  }

  if (detail.doc.kind === 'markdown') {
    return (
      <div className="h-full w-full overflow-hidden bg-[#16161a]">
        <CompanionNote
          docId={detail.doc.docId}
          title={detail.doc.title}
          initialContent={detail.markdownContent ?? ''}
          backlinks={detail.backlinks}
          isStandaloneMarkdown
          onSave={saveNote}
          onNavigateWikilink={(target) => openDocByTarget(target)}
          onNavigateDocId={(id) => openDoc(id)}
        />
      </div>
    )
  }

  return (
    <div className="flex h-full w-full min-w-0 overflow-hidden bg-[#16161a]">
      <HtmlViewer
        detail={detail}
        serverPort={serverPort}
        networkMode={snapshot?.networkMode ?? 'online-cache'}
        networkStats={networkStats}
        showOutline={showOutline}
        showNotePane={showNotePane}
        showAnnotations={showAnnotations}
        showSourcePane={showSourcePane}
        showVersions={showVersions}
        annotations={annotations}
        reloadTrigger={sourceReloadNonce}
        onToggleOutline={() => setShowOutline((v) => !v)}
        onToggleAnnotations={() => setShowAnnotations((v) => !v)}
        onToggleNotePane={() => setShowNotePane((v) => !v)}
        onToggleSourcePane={() => {
          setShowSourcePane((v) => {
            const next = !v
            if (next) {
              setShowOutline(false)
              setShowVersions(false)
            }
            return next
          })
        }}
        onToggleVersions={() => {
          setShowVersions((v) => {
            const next = !v
            if (next) {
              setShowOutline(false)
              setShowSourcePane(false)
            }
            return next
          })
        }}
        onSetNetworkMode={(mode) => void setNetworkMode(mode)}
        onUpdateDarkMode={(darkMode) => void handleUpdateMeta({ darkMode })}
        onUpdateTags={(tags) => void handleUpdateMeta({ tags })}
        onUpdateMeta={(patch) => void handleUpdateMeta(patch)}
        onHeadingsChange={setHeadings}
        onCreateHighlight={handleCreateHighlight}
        onExcerptQuote={(sel) => void handleExcerptQuote(sel)}
        onExportHtml={() => void handleExportHtml()}
        onExportZip={() => void handleExportZip()}
        scrollTargetRef={scrollTargetRef}
        scrollAnnotationRef={scrollAnnotationRef}
      />

      {showOutline && (
        <div className="w-52 shrink-0">
          <OutlinePanel
            headings={headings}
            onSelectHeading={(idx) => scrollTargetRef.current?.(idx)}
          />
        </div>
      )}

      {showAnnotations && (
        <div className="w-72 shrink-0">
          <AnnotationsPanel
            annotations={annotations}
            focusAnnotationId={focusAnnotationId}
            onClearFocusId={() => setFocusAnnotationId(null)}
            onUpdateAnnotation={handleUpdateAnnotation}
            onDeleteAnnotation={handleDeleteAnnotation}
            onScrollToAnnotation={(id) => scrollAnnotationRef.current?.(id)}
            onExcerptToNote={(ann) => void handleExcerptAnnotation(ann)}
            onExcerptAllToNote={() => void handleExcerptAllAnnotations()}
          />
        </div>
      )}

      {showNotePane && (
        <div className="w-80 shrink-0">
          <CompanionNote
            docId={detail.doc.docId}
            title={detail.doc.title}
            initialContent={detail.noteContent}
            backlinks={detail.backlinks}
            onSave={saveNote}
            onNavigateWikilink={(target) => openDocByTarget(target)}
            onNavigateDocId={(id) => openDoc(id)}
          />
        </div>
      )}

      {showSourcePane && (
        <div className="w-[42%] max-w-[540px] min-w-[300px] shrink-0">
          <SourceEditorPanel
            docId={detail.doc.docId}
            relPath={detail.doc.relPath}
            onSaved={() => {
              setSourceReloadNonce((n) => n + 1)
              setInfoMessage('源码已保存并热重载预览')
            }}
            onClose={() => setShowSourcePane(false)}
            onError={setErrorMessage}
          />
        </div>
      )}

      {showVersions && (
        <div className="w-80 shrink-0">
          <VersionHistoryPanel
            docId={detail.doc.docId}
            onVersionApplied={(msg) => {
              setSourceReloadNonce((n) => n + 1)
              setInfoMessage(msg)
            }}
            onClose={() => setShowVersions(false)}
            onError={setErrorMessage}
          />
        </div>
      )}
    </div>
  )
}
