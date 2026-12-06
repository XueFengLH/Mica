import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  Atom,
  BookmarkPlus,
  Camera,
  Code2,
  ExternalLink,
  FileCode2,
  Highlighter,
  History,
  ListTree,
  MessageSquarePlus,
  MoreHorizontal,
  RefreshCw,
  ShieldCheck,
  StickyNote,
  Trash2,
  Wifi,
  WifiOff
} from 'lucide-react'
import type {
  AnnotationItem,
  CacheStats,
  DarkModePreference,
  DocDetailResponse,
  DocMetaUpdate,
  DocNetworkStats,
  HeadingItem,
  NetworkMode,
  TextQuoteSelector
} from '../../../shared/types'
import { useVaultStore } from '../store/useVaultStore'
import { ANNOTATION_COLORS, type AnnotationColor } from './AnnotationsPanel'

interface HtmlViewerProps {
  detail: DocDetailResponse
  serverPort: number
  networkMode: NetworkMode
  networkStats: DocNetworkStats
  showOutline: boolean
  showNotePane: boolean
  showAnnotations: boolean
  showSourcePane: boolean
  showVersions: boolean
  annotations: AnnotationItem[]
  reloadTrigger?: number
  onToggleOutline: () => void
  onToggleNotePane: () => void
  onToggleAnnotations: () => void
  onToggleSourcePane: () => void
  onToggleVersions: () => void
  onSetNetworkMode: (mode: NetworkMode) => void
  onUpdateDarkMode: (mode: DarkModePreference) => void
  onUpdateTags: (tags: string[]) => void
  onUpdateMeta: (patch: DocMetaUpdate) => void
  onHeadingsChange: (headings: HeadingItem[]) => void
  onCreateHighlight: (
    selector: TextQuoteSelector,
    color: AnnotationColor,
    options?: { openPanel?: boolean }
  ) => void
  onExcerptQuote: (selector: TextQuoteSelector) => void
  onExportHtml: () => void
  onExportZip: () => void
  scrollTargetRef: React.MutableRefObject<((index: number) => void) | null>
  scrollAnnotationRef: React.MutableRefObject<((id: string) => void) | null>
}

const ZOOM_OPTIONS = [75, 90, 100, 125] as const

const DARK_MODE_SHORT: Record<DarkModePreference, string> = {
  original: '原稿',
  dim: '暗化',
  'smart-dark': '深色'
}

const NETWORK_MODE_LABELS: Record<NetworkMode, string> = {
  'online-cache': '联网并缓存',
  'strict-offline': '严格离线',
  allowlist: '仅白名单'
}

function formatCacheSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export const HtmlViewer: React.FC<HtmlViewerProps> = ({
  detail,
  serverPort,
  networkMode,
  networkStats,
  showOutline,
  showNotePane,
  showAnnotations,
  showSourcePane,
  showVersions,
  annotations,
  reloadTrigger = 0,
  onToggleOutline,
  onToggleNotePane,
  onToggleAnnotations,
  onToggleSourcePane,
  onToggleVersions,
  onSetNetworkMode,
  onUpdateDarkMode,
  onUpdateTags,
  onUpdateMeta,
  onHeadingsChange,
  onCreateHighlight,
  onExcerptQuote,
  onExportHtml,
  onExportZip,
  scrollTargetRef,
  scrollAnnotationRef
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const viewerBoxRef = useRef<HTMLDivElement | null>(null)
  const networkRef = useRef<HTMLDivElement | null>(null)
  const moreRef = useRef<HTMLDivElement | null>(null)
  const thumbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const pendingSearchHighlight = useVaultStore((s) => s.pendingSearchHighlight)
  const setPendingSearchHighlight = useVaultStore((s) => s.setPendingSearchHighlight)
  const setInfoMessage = useVaultStore((s) => s.setInfoMessage)

  const [zoom, setZoom] = useState<number>(100)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [showNetworkPopover, setShowNetworkPopover] = useState(false)
  const [showMoreMenu, setShowMoreMenu] = useState(false)
  const [tagDraft, setTagDraft] = useState('')
  const [promptDraft, setPromptDraft] = useState('')
  const [modelDraft, setModelDraft] = useState('')
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null)
  const [selectionState, setSelectionState] = useState<{
    selector: TextQuoteSelector
    left: number
    top: number
  } | null>(null)

  const doc = detail.doc
  const darkMode = detail.sidecar?.darkMode ?? doc.darkMode ?? 'original'

  useEffect(() => {
    setTagDraft(doc.tags.join(', '))
    setPromptDraft(doc.prompt ?? '')
    setModelDraft(doc.sourceModel ?? '')
  }, [doc.docId, doc.tags, doc.prompt, doc.sourceModel])

  useEffect(() => {
    if (!showNetworkPopover) return
    void window.mica.getCacheStats().then(setCacheStats).catch(() => {})
  }, [showNetworkPopover])

  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (showNetworkPopover && networkRef.current && !networkRef.current.contains(target)) {
        setShowNetworkPopover(false)
      }
      if (showMoreMenu && moreRef.current && !moreRef.current.contains(target)) {
        setShowMoreMenu(false)
      }
    }
    window.addEventListener('mousedown', onDocMouseDown)
    return () => window.removeEventListener('mousedown', onDocMouseDown)
  }, [showNetworkPopover, showMoreMenu])

  const bridgeToken = useMemo(() => {
    return `${doc.docId}-${reloadNonce}-${Math.random().toString(36).slice(2, 10)}`
  }, [doc.docId, reloadNonce])

  const docOrigin = serverPort > 0 ? `http://${doc.docId}.localhost:${serverPort}` : ''
  const iframeSrc = docOrigin
    ? `${docOrigin}/index.html?token=${encodeURIComponent(bridgeToken)}&v=${reloadNonce}`
    : ''

  const postToIframe = (type: string, payload: unknown) => {
    const win = iframeRef.current?.contentWindow
    if (!win || !docOrigin) return
    win.postMessage(
      {
        source: 'mica-host',
        docId: doc.docId,
        token: bridgeToken,
        type,
        payload
      },
      docOrigin
    )
  }

  useEffect(() => {
    setSelectionState(null)
  }, [doc.docId, reloadNonce])

  useEffect(() => {
    if (reloadTrigger > 0) {
      setReloadNonce((n) => n + 1)
    }
  }, [reloadTrigger])

  useEffect(() => {
    scrollTargetRef.current = (index: number) => {
      postToIframe('scroll-to-heading', { index })
    }
    scrollAnnotationRef.current = (id: string) => {
      postToIframe('scroll-to-annotation', { id })
    }
    return () => {
      scrollTargetRef.current = null
      scrollAnnotationRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.docId, bridgeToken])

  useEffect(() => {
    postToIframe('set-zoom', { zoom })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, doc.docId, bridgeToken])

  useEffect(() => {
    postToIframe('set-dark-mode', { darkMode })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [darkMode, doc.docId, bridgeToken])

  useEffect(() => {
    postToIframe('set-annotations', { annotations })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annotations, doc.docId, bridgeToken])

  useEffect(() => {
    if (!pendingSearchHighlight || pendingSearchHighlight.docId !== doc.docId) return
    const query = pendingSearchHighlight.query
    const timer = setTimeout(() => {
      postToIframe('find-and-scroll', { query })
      setPendingSearchHighlight(null)
    }, 260)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSearchHighlight, doc.docId, bridgeToken])

  useEffect(() => {
    return () => {
      if (thumbTimerRef.current) clearTimeout(thumbTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!docOrigin) return
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== docOrigin) return
      const data = event.data
      if (
        !data ||
        data.source !== 'mica-bridge' ||
        data.docId !== doc.docId ||
        data.token !== bridgeToken
      ) {
        return
      }
      if (data.type === 'outline' && data.payload?.headings) {
        onHeadingsChange(data.payload.headings as HeadingItem[])
      } else if (data.type === 'state-change' && data.payload?.state) {
        window.mica.saveDocState(doc.docId, data.payload.state)
      } else if (data.type === 'rendered-text' && typeof data.payload?.text === 'string') {
        window.mica.updateRenderedText(doc.docId, data.payload.text)
      } else if (data.type === 'selection-change' && data.payload?.selector && data.payload?.rect) {
        const boxWidth = viewerBoxRef.current?.clientWidth ?? 800
        const boxHeight = viewerBoxRef.current?.clientHeight ?? 600
        const r = data.payload.rect as {
          left: number
          top: number
          bottom: number
          width: number
        }
        const barWidth = 248
        const centerX = r.left + r.width / 2
        const left = Math.max(12, Math.min(centerX - barWidth / 2, boxWidth - barWidth - 12))
        const top =
          r.top > 54
            ? Math.max(8, r.top - 42)
            : Math.min(boxHeight - 44, Math.max(8, r.bottom + 8))
        setSelectionState({
          selector: data.payload.selector as TextQuoteSelector,
          left,
          top
        })
      } else if (data.type === 'selection-clear') {
        setSelectionState(null)
      } else if (data.type === 'thumbnail-captured' && typeof data.payload?.dataUrl === 'string') {
        void window.mica.saveDocThumbnail(doc.docId, data.payload.dataUrl).catch(() => {})
      }
    }

    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [doc.docId, docOrigin, bridgeToken, onHeadingsChange])

  const handleSaveTags = (e: React.FormEvent) => {
    e.preventDefault()
    const nextTags = tagDraft
      .split(/[,，\s]+/)
      .map((t) => t.trim().replace(/^#/, ''))
      .filter(Boolean)
    onUpdateTags(Array.from(new Set(nextTags)))
  }

  const handleSavePromptMeta = (e: React.FormEvent) => {
    e.preventDefault()
    onUpdateMeta({
      prompt: promptDraft.trim(),
      sourceModel: modelDraft.trim()
    })
    setInfoMessage('已更新来源模型与 Prompt 记录')
  }

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-[#16161a]">
      {/* Minimal 36px Seamless Toolbar (no redundant H1 title, 4 borderless ghost actions) */}
      <div className="relative flex h-9 shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] bg-[#16161a] px-3">
        <div className="flex min-w-0 items-center gap-2">
          {doc.kind === 'jsx' && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
              <Atom className="h-3 w-3" />
              React
            </span>
          )}
          <span className="truncate text-[11.5px] text-zinc-400" title={doc.relPath}>
            {doc.relPath}
          </span>
        </div>

        <div className="flex items-center gap-0.5">
          {/* 1. Network / Offline Cache Indicator */}
          <div ref={networkRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setShowNetworkPopover((v) => !v)
                setShowMoreMenu(false)
              }}
              title="透明离线代理策略与缓存统计"
              className={`flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] transition hover:bg-white/[0.06] ${
                networkMode === 'strict-offline'
                  ? 'text-emerald-300'
                  : networkMode === 'allowlist'
                  ? 'text-sky-300'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {networkMode === 'strict-offline' ? (
                <WifiOff className="h-3.5 w-3.5" />
              ) : networkMode === 'allowlist' ? (
                <ShieldCheck className="h-3.5 w-3.5" />
              ) : (
                <Wifi className="h-3.5 w-3.5 text-amber-400/85" />
              )}
              <span className="hidden sm:inline">{NETWORK_MODE_LABELS[networkMode]}</span>
            </button>

            {showNetworkPopover && (
              <div className="absolute right-0 z-40 mt-1.5 w-80 rounded-xl border border-white/[0.09] bg-[#1c1c21] p-3 shadow-2xl">
                <div className="mb-2 text-xs font-medium text-zinc-100">透明离线代理策略</div>
                <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#121215] p-1">
                  {(Object.keys(NETWORK_MODE_LABELS) as NetworkMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => onSetNetworkMode(mode)}
                      className={`rounded-md py-1 text-[11px] transition ${
                        networkMode === mode
                          ? 'bg-amber-400 font-semibold text-zinc-950'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {NETWORK_MODE_LABELS[mode]}
                    </button>
                  ))}
                </div>
                <div className="mt-2.5 flex items-center justify-between text-[11px] text-zinc-400">
                  <span>
                    命中 {networkStats.cachedHits} · 新存 {networkStats.fetchedAndCached} · 拦截{' '}
                    {networkStats.blocked}
                  </span>
                </div>
                {cacheStats && (
                  <div className="mt-2 flex items-center justify-between rounded-lg bg-[#121215] px-2.5 py-1.5 text-[11px] text-zinc-300">
                    <span>
                      本地资产库：{cacheStats.fileCount} 文件 · {formatCacheSize(cacheStats.totalBytes)}
                    </span>
                    {cacheStats.fileCount > 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          const cleared = await window.mica.clearAssetCache()
                          setCacheStats(cleared)
                          setInfoMessage('已清空本地离线资产缓存')
                        }}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-rose-300 hover:bg-rose-500/15"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>清理</span>
                      </button>
                    )}
                  </div>
                )}
                <div className="mt-1.5 max-h-40 space-y-1 overflow-y-auto">
                  {networkStats.recentEvents.length === 0 ? (
                    <div className="py-2 text-[11px] text-zinc-500">当前文档无外部资源请求</div>
                  ) : (
                    networkStats.recentEvents.slice(0, 10).map((ev, idx) => (
                      <div
                        key={`${ev.url}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded bg-[#121215] px-2 py-1 text-[10px]"
                      >
                        <span className="truncate text-zinc-300" title={ev.url}>
                          {ev.url}
                        </span>
                        <span
                          className={`shrink-0 rounded px-1 py-0.5 ${
                            ev.status === 'hit'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : ev.status === 'fetched'
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-rose-500/20 text-rose-300'
                          }`}
                        >
                          {ev.status}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 2. Outline Toggle */}
          <button
            type="button"
            onClick={onToggleOutline}
            title="页面大纲"
            className={`rounded-md p-1.5 transition hover:bg-white/[0.06] ${
              showOutline ? 'bg-white/[0.08] text-amber-300' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <ListTree className="h-3.5 w-3.5" />
          </button>

          {/* 3. Annotations Toggle */}
          <button
            type="button"
            onClick={onToggleAnnotations}
            title="划词高亮与批注"
            className={`relative flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] transition hover:bg-white/[0.06] ${
              showAnnotations
                ? 'bg-white/[0.08] text-amber-300'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Highlighter className="h-3.5 w-3.5" />
            {annotations.length > 0 && (
              <span className="rounded bg-amber-400/20 px-1 text-[10px] text-amber-300 tabular-nums">
                {annotations.length}
              </span>
            )}
          </button>

          {/* 4. Companion Note Toggle */}
          <button
            type="button"
            onClick={onToggleNotePane}
            title="伴随笔记分屏"
            className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] transition hover:bg-white/[0.06] ${
              showNotePane
                ? 'bg-white/[0.08] text-emerald-300'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <StickyNote className="h-3.5 w-3.5" />
            <span className="hidden md:inline">笔记</span>
          </button>

          {/* 5. Live Source Edit Toggle */}
          <button
            type="button"
            onClick={onToggleSourcePane}
            title="源码热修分屏"
            className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] transition hover:bg-white/[0.06] ${
              showSourcePane
                ? 'bg-white/[0.08] text-sky-300'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">源码</span>
          </button>

          {/* 4. More Menu (Theme, Zoom, Tags, Reload, External, Export) */}
          <div ref={moreRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setShowMoreMenu((v) => !v)
                setShowNetworkPopover(false)
              }}
              title="视图设置与导出"
              className={`rounded-md p-1.5 transition hover:bg-white/[0.06] ${
                showMoreMenu ? 'bg-white/[0.08] text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>

            {showMoreMenu && (
              <div className="absolute right-0 z-40 mt-1.5 w-72 rounded-xl border border-white/[0.09] bg-[#1c1c21] p-3 shadow-2xl">
                {/* Dark Mode Segmented Switch */}
                <div className="mb-3">
                  <div className="mb-1.5 text-[11px] font-medium text-zinc-400">视觉模式</div>
                  <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#121215] p-1">
                    {(Object.keys(DARK_MODE_SHORT) as DarkModePreference[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => onUpdateDarkMode(mode)}
                        className={`rounded-md py-1 text-[11px] transition ${
                          darkMode === mode
                            ? 'bg-white/[0.12] font-medium text-zinc-100'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {DARK_MODE_SHORT[mode]}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Zoom Segmented Switch */}
                <div className="mb-3">
                  <div className="mb-1.5 text-[11px] font-medium text-zinc-400">页面缩放</div>
                  <div className="grid grid-cols-4 gap-1 rounded-lg bg-[#121215] p-1">
                    {ZOOM_OPTIONS.map((z) => (
                      <button
                        key={z}
                        type="button"
                        onClick={() => setZoom(z)}
                        className={`rounded-md py-1 text-[11px] transition ${
                          zoom === z
                            ? 'bg-white/[0.12] font-medium text-zinc-100'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {z}%
                      </button>
                    ))}
                  </div>
                </div>

                {/* Inline Tags Editor */}
                <form onSubmit={handleSaveTags} className="mb-3">
                  <div className="mb-1.5 flex items-center justify-between text-[11px] text-zinc-400">
                    <span className="font-medium">标签</span>
                    {doc.sourceModel && (
                      <span className="text-[10px] text-zinc-500">来源：{doc.sourceModel}</span>
                    )}
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={tagDraft}
                      onChange={(e) => setTagDraft(e.target.value)}
                      placeholder="支持 / 分层，如 AI/Transformer..."
                      className="min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#121215] px-2.5 py-1 text-xs text-zinc-100 placeholder-zinc-600 focus:border-amber-400/60 focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-white/[0.08] px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-white/[0.14]"
                    >
                      保存
                    </button>
                  </div>
                </form>

                {/* Prompt & Model Metadata */}
                <form onSubmit={handleSavePromptMeta} className="mb-3 border-b border-white/[0.06] pb-3">
                  <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                    <span className="font-medium">原始 Prompt & 模型</span>
                    <input
                      type="text"
                      value={modelDraft}
                      onChange={(e) => setModelDraft(e.target.value)}
                      placeholder="模型"
                      className="w-20 rounded border border-white/[0.08] bg-[#121215] px-1.5 py-0.5 text-[10.5px] text-zinc-200 placeholder-zinc-600 focus:border-amber-400/60 focus:outline-none"
                    />
                  </div>
                  <textarea
                    value={promptDraft}
                    onChange={(e) => setPromptDraft(e.target.value)}
                    rows={2}
                    placeholder="记录生成此交互页的 Prompt（自动进入全局搜索）..."
                    className="w-full resize-none rounded-lg border border-white/[0.08] bg-[#121215] p-2 text-[11px] text-zinc-200 placeholder-zinc-600 focus:border-amber-400/60 focus:outline-none"
                  />
                  <div className="mt-1.5 flex justify-end">
                    <button
                      type="submit"
                      className="rounded-lg bg-white/[0.08] px-2.5 py-0.5 text-[11px] text-zinc-200 hover:bg-white/[0.14]"
                    >
                      保存元信息
                    </button>
                  </div>
                </form>

                {/* Auto-detected features */}
                {doc.autoFeatures.length > 0 && (
                  <div className="mb-3 flex flex-wrap gap-1 border-b border-white/[0.06] pb-2.5">
                    {doc.autoFeatures.map((feat) => (
                      <span
                        key={feat}
                        className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-zinc-400"
                      >
                        {feat}
                      </span>
                    ))}
                  </div>
                )}

                {/* Actions & Export */}
                <div className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreMenu(false)
                      onToggleVersions()
                    }}
                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-white/[0.06] ${
                      showVersions ? 'text-amber-300' : 'text-zinc-200'
                    }`}
                  >
                    <History className="h-3.5 w-3.5 text-amber-400" />
                    <span>版本迭代历史 (v1/v2)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreMenu(false)
                      postToIframe('capture-thumbnail', {})
                      setInfoMessage('已刷新画廊首屏缩略图')
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-zinc-300 hover:bg-white/[0.06]"
                  >
                    <Camera className="h-3.5 w-3.5 text-zinc-400" />
                    <span>重新截取画廊缩略图</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreMenu(false)
                      setReloadNonce((n) => n + 1)
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-zinc-300 hover:bg-white/[0.06]"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-zinc-400" />
                    <span>重新加载页面</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreMenu(false)
                      void window.mica.openExternalInBrowser(doc.docId)
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-zinc-300 hover:bg-white/[0.06]"
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-zinc-400" />
                    <span>在默认浏览器中打开原文件</span>
                  </button>
                  <div className="my-1 border-t border-white/[0.06]" />
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreMenu(false)
                      onExportHtml()
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/[0.06]"
                  >
                    <FileCode2 className="h-3.5 w-3.5 text-amber-400" />
                    <span>导出自包含单文件 (.html)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreMenu(false)
                      onExportZip()
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/[0.06]"
                  >
                    <Archive className="h-3.5 w-3.5 text-sky-400" />
                    <span>导出完整离线归档 (.zip)</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Sandboxed HTML / JSX Iframe */}
      <div ref={viewerBoxRef} className="relative min-h-0 flex-1 bg-white">
        {iframeSrc ? (
          <iframe
            key={`${doc.docId}-${reloadNonce}-${serverPort}`}
            ref={iframeRef}
            title={doc.title}
            src={iframeSrc}
            sandbox="allow-scripts allow-forms allow-same-origin allow-downloads"
            onLoad={() => {
              postToIframe('set-zoom', { zoom })
              postToIframe('set-dark-mode', { darkMode })
              postToIframe('set-annotations', { annotations })
              if (pendingSearchHighlight && pendingSearchHighlight.docId === doc.docId) {
                const q = pendingSearchHighlight.query
                setTimeout(() => {
                  postToIframe('find-and-scroll', { query: q })
                  setPendingSearchHighlight(null)
                }, 220)
              }
              if (!doc.thumbnailUrl) {
                if (thumbTimerRef.current) clearTimeout(thumbTimerRef.current)
                thumbTimerRef.current = setTimeout(() => {
                  postToIframe('capture-thumbnail', {})
                }, 900)
              }
            }}
            className="h-full w-full border-0"
          />
        ) : (
          <div className="flex h-full items-center justify-center bg-[#16161a] text-xs text-zinc-500">
            正在连接本地沙箱服务...
          </div>
        )}

        {/* Non-intrusive Selection Highlight Toolbar */}
        {selectionState && (
          <div
            style={{ left: selectionState.left, top: selectionState.top }}
            onMouseDown={(e) => e.preventDefault()}
            className="absolute z-30 flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-[#1c1c21]/95 px-2.5 py-1.5 text-xs text-zinc-200 shadow-2xl backdrop-blur-xs"
          >
            <div className="flex items-center gap-1 pr-1">
              {ANNOTATION_COLORS.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => {
                    onCreateHighlight(selectionState.selector, c.key)
                    setSelectionState(null)
                    postToIframe('clear-selection', {})
                  }}
                  title={`高亮（${c.label}）`}
                  className={`h-3.5 w-3.5 rounded-full ${c.dotClass} transition hover:scale-110`}
                />
              ))}
            </div>
            <span className="h-3.5 w-px bg-white/[0.1]" />
            <button
              type="button"
              onClick={() => {
                onCreateHighlight(selectionState.selector, 'yellow', { openPanel: true })
                setSelectionState(null)
                postToIframe('clear-selection', {})
              }}
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-amber-300 hover:bg-white/[0.08]"
            >
              <MessageSquarePlus className="h-3 w-3" />
              <span>批注</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onExcerptQuote(selectionState.selector)
                setSelectionState(null)
                postToIframe('clear-selection', {})
              }}
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-white/[0.08]"
            >
              <BookmarkPlus className="h-3 w-3" />
              <span>摘录</span>
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
