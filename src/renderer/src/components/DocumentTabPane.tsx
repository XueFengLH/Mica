import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { IDockviewPanelProps } from 'dockview-react'
import type {
  DarkModePreference,
  DocDetailResponse,
  HeadingItem
} from '../../../shared/types'
import { useVaultStore } from '../store/useVaultStore'
import { CompanionNote } from './CompanionNote'
import { HtmlViewer } from './HtmlViewer'
import { OutlinePanel } from './OutlinePanel'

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
  const setInfoMessage = useVaultStore((s) => s.setInfoMessage)
  const setErrorMessage = useVaultStore((s) => s.setErrorMessage)

  const [detail, setDetail] = useState<DocDetailResponse | null>(null)
  const [headings, setHeadings] = useState<HeadingItem[]>([])
  const [showOutline, setShowOutline] = useState(false)
  const [showNotePane, setShowNotePane] = useState(false)
  const scrollTargetRef = useRef<((index: number) => void) | null>(null)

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

  const handleUpdateMeta = async (patch: { darkMode?: DarkModePreference; tags?: string[] }) => {
    const updated = await window.mica.updateDocMeta(docId, patch)
    if (updated) {
      setDetail(updated)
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
        onToggleOutline={() => setShowOutline((v) => !v)}
        onToggleNotePane={() => setShowNotePane((v) => !v)}
        onSetNetworkMode={(mode) => void setNetworkMode(mode)}
        onUpdateDarkMode={(darkMode) => void handleUpdateMeta({ darkMode })}
        onUpdateTags={(tags) => void handleUpdateMeta({ tags })}
        onHeadingsChange={setHeadings}
        onExportHtml={() => void handleExportHtml()}
        onExportZip={() => void handleExportZip()}
        scrollTargetRef={scrollTargetRef}
      />

      {showOutline && (
        <div className="w-52 shrink-0">
          <OutlinePanel
            headings={headings}
            onSelectHeading={(idx) => scrollTargetRef.current?.(idx)}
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
    </div>
  )
}
