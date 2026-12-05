import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  Atom,
  Download,
  ExternalLink,
  FileCode2,
  ListTree,
  Moon,
  RefreshCw,
  ShieldCheck,
  StickyNote,
  Tag,
  Wifi,
  WifiOff,
  ZoomIn
} from 'lucide-react'
import type {
  DarkModePreference,
  DocDetailResponse,
  DocNetworkStats,
  HeadingItem,
  NetworkMode
} from '../../../shared/types'

interface HtmlViewerProps {
  detail: DocDetailResponse
  serverPort: number
  networkMode: NetworkMode
  networkStats: DocNetworkStats
  showOutline: boolean
  showNotePane: boolean
  onToggleOutline: () => void
  onToggleNotePane: () => void
  onSetNetworkMode: (mode: NetworkMode) => void
  onUpdateDarkMode: (mode: DarkModePreference) => void
  onUpdateTags: (tags: string[]) => void
  onHeadingsChange: (headings: HeadingItem[]) => void
  onExportHtml: () => void
  onExportZip: () => void
  scrollTargetRef: React.MutableRefObject<((index: number) => void) | null>
}

const ZOOM_OPTIONS = [75, 90, 100, 125] as const

const DARK_MODE_LABELS: Record<DarkModePreference, string> = {
  original: '原稿样式',
  dim: '柔和暗化',
  'smart-dark': '智能深色'
}

const NETWORK_MODE_LABELS: Record<NetworkMode, string> = {
  'online-cache': '联网并缓存',
  'strict-offline': '严格离线',
  allowlist: '仅白名单'
}

export const HtmlViewer: React.FC<HtmlViewerProps> = ({
  detail,
  serverPort,
  networkMode,
  networkStats,
  showOutline,
  showNotePane,
  onToggleOutline,
  onToggleNotePane,
  onSetNetworkMode,
  onUpdateDarkMode,
  onUpdateTags,
  onHeadingsChange,
  onExportHtml,
  onExportZip,
  scrollTargetRef
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [zoom, setZoom] = useState<number>(100)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [showNetworkPopover, setShowNetworkPopover] = useState(false)
  const [showTagEditor, setShowTagEditor] = useState(false)
  const [showExportMenu, setShowExportMenu] = useState(false)
  const [tagDraft, setTagDraft] = useState('')

  const doc = detail.doc
  const darkMode = detail.sidecar?.darkMode ?? doc.darkMode ?? 'original'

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
    scrollTargetRef.current = (index: number) => {
      postToIframe('scroll-to-heading', { index })
    }
    return () => {
      scrollTargetRef.current = null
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
    setShowTagEditor(false)
  }

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-zinc-950">
      {/* Document Toolbar */}
      <div className="relative flex flex-wrap items-center gap-1.5 border-b border-zinc-800 bg-zinc-950 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {doc.kind === 'jsx' && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300 ring-1 ring-indigo-500/30">
                <Atom className="h-3 w-3" />
                React
              </span>
            )}
            <h1 className="truncate text-sm font-semibold text-zinc-100">{doc.title}</h1>
            {doc.autoFeatures
              .filter((f) => f !== 'React组件')
              .slice(0, 3)
              .map((feat) => (
                <span
                  key={feat}
                  className="hidden rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-amber-300/90 xl:inline-block"
                >
                  {feat}
                </span>
              ))}
          </div>
          <div className="flex items-center gap-2 text-[11px] text-zinc-500">
            <span className="truncate">{doc.relPath}</span>
            {doc.sourceModel && <span>· {doc.sourceModel}</span>}
          </div>
        </div>

        {/* Zoom Selector */}
        <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-300">
          <ZoomIn className="h-3.5 w-3.5 text-zinc-400" />
          <select
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
            className="bg-transparent text-xs text-zinc-200 focus:outline-none"
            title="页面缩放"
          >
            {ZOOM_OPTIONS.map((z) => (
              <option key={z} value={z} className="bg-zinc-900">
                {z}%
              </option>
            ))}
          </select>
        </div>

        {/* Dark Mode 3-tier Toggle */}
        <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-300">
          <Moon className="h-3.5 w-3.5 text-amber-400" />
          <select
            value={darkMode}
            onChange={(e) => onUpdateDarkMode(e.target.value as DarkModePreference)}
            className="bg-transparent text-xs text-zinc-200 focus:outline-none"
            title="视觉深色模式"
          >
            {(Object.keys(DARK_MODE_LABELS) as DarkModePreference[]).map((mode) => (
              <option key={mode} value={mode} className="bg-zinc-900">
                {DARK_MODE_LABELS[mode]}
              </option>
            ))}
          </select>
        </div>

        {/* Network Mode & Offline Cache Status Badge */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setShowNetworkPopover((v) => !v)
              setShowExportMenu(false)
              setShowTagEditor(false)
            }}
            className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs transition ${
              networkMode === 'strict-offline'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : networkMode === 'allowlist'
                ? 'border-sky-500/40 bg-sky-500/10 text-sky-300'
                : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
            }`}
            title="查看离线固化统计与网络策略"
          >
            {networkMode === 'strict-offline' ? (
              <WifiOff className="h-3.5 w-3.5" />
            ) : networkMode === 'allowlist' ? (
              <ShieldCheck className="h-3.5 w-3.5" />
            ) : (
              <Wifi className="h-3.5 w-3.5 text-amber-400" />
            )}
            <span className="hidden sm:inline">{NETWORK_MODE_LABELS[networkMode]}</span>
            <span className="rounded bg-black/30 px-1 text-[10px]">
              {networkStats.cachedHits}/{networkStats.fetchedAndCached}
              {networkStats.blocked > 0 ? ` · 拦截${networkStats.blocked}` : ''}
            </span>
          </button>

          {showNetworkPopover && (
            <div className="absolute right-0 z-30 mt-2 w-80 rounded-xl border border-zinc-700 bg-zinc-900 p-3 shadow-2xl">
              <div className="mb-2 text-xs font-semibold text-zinc-100">透明离线代理策略</div>
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-zinc-950 p-1">
                {(Object.keys(NETWORK_MODE_LABELS) as NetworkMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => onSetNetworkMode(mode)}
                    className={`rounded-md py-1 text-[11px] transition ${
                      networkMode === mode
                        ? 'bg-amber-500 font-semibold text-zinc-950'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {NETWORK_MODE_LABELS[mode]}
                  </button>
                ))}
              </div>
              <div className="mt-2.5 text-[11px] text-zinc-400">
                缓存命中 {networkStats.cachedHits} · 新缓存 {networkStats.fetchedAndCached} · 拦截{' '}
                {networkStats.blocked}
              </div>
              <div className="mt-1.5 max-h-40 space-y-1 overflow-y-auto">
                {networkStats.recentEvents.length === 0 ? (
                  <div className="py-2 text-[11px] text-zinc-500">当前文档无外部资源请求</div>
                ) : (
                  networkStats.recentEvents.slice(0, 10).map((ev, idx) => (
                    <div
                      key={`${ev.url}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded bg-zinc-950 px-2 py-1 text-[10px]"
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

        {/* Tags Editor Toggle */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setTagDraft(doc.tags.join(', '))
              setShowTagEditor((v) => !v)
              setShowNetworkPopover(false)
              setShowExportMenu(false)
            }}
            className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
            title="编辑标签"
          >
            <Tag className="h-3.5 w-3.5 text-zinc-400" />
            <span>{doc.tags.length > 0 ? `${doc.tags.length}` : '标签'}</span>
          </button>

          {showTagEditor && (
            <form
              onSubmit={handleSaveTags}
              className="absolute right-0 z-30 mt-2 w-64 rounded-xl border border-zinc-700 bg-zinc-900 p-3 shadow-2xl"
            >
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                文档标签（逗号分隔）
              </label>
              <input
                type="text"
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                autoFocus
                placeholder="Transformer, 交互演示"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
              />
              <div className="mt-2 flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowTagEditor(false)}
                  className="rounded px-2 py-1 text-[11px] text-zinc-400 hover:bg-zinc-800"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="rounded bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950"
                >
                  保存
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Export Menu */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setShowExportMenu((v) => !v)
              setShowNetworkPopover(false)
              setShowTagEditor(false)
            }}
            className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
            title="分级离线导出"
          >
            <Download className="h-3.5 w-3.5 text-amber-400" />
            <span className="hidden md:inline">导出</span>
          </button>

          {showExportMenu && (
            <div className="absolute right-0 z-30 mt-2 w-56 rounded-xl border border-zinc-700 bg-zinc-900 p-1.5 shadow-2xl">
              <button
                type="button"
                onClick={() => {
                  setShowExportMenu(false)
                  onExportHtml()
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-zinc-200 hover:bg-zinc-800"
              >
                <FileCode2 className="h-3.5 w-3.5 text-amber-400" />
                <div>
                  <div className="font-medium">自包含单文件 (.html)</div>
                  <div className="text-[10px] text-zinc-400">内联已缓存脚本/样式/图片</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowExportMenu(false)
                  onExportZip()
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-zinc-200 hover:bg-zinc-800"
              >
                <Archive className="h-3.5 w-3.5 text-sky-400" />
                <div>
                  <div className="font-medium">完整离线归档 (.zip)</div>
                  <div className="text-[10px] text-zinc-400">含原件、Sidecar、笔记与资产</div>
                </div>
              </button>
            </div>
          )}
        </div>

        {/* Panel Toggles & Actions */}
        <button
          type="button"
          onClick={onToggleOutline}
          className={`rounded-lg border px-2 py-1 text-xs transition ${
            showOutline
              ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
              : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
          }`}
          title="切换大纲面板"
        >
          <ListTree className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onToggleNotePane}
          className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-xs transition ${
            showNotePane
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
              : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
          }`}
          title="切换伴随笔记分屏"
        >
          <StickyNote className="h-3.5 w-3.5" />
          <span className="hidden lg:inline">笔记</span>
        </button>

        <button
          type="button"
          onClick={() => setReloadNonce((n) => n + 1)}
          className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          title="重新加载页面"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => window.mica.openExternalInBrowser(doc.docId)}
          className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          title="在系统默认应用中打开原始文件"
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Sandboxed HTML / JSX Iframe */}
      <div className="relative min-h-0 flex-1 bg-white">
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
            }}
            className="h-full w-full border-0"
          />
        ) : (
          <div className="flex h-full items-center justify-center bg-zinc-950 text-xs text-zinc-500">
            正在连接本地沙箱服务...
          </div>
        )}
      </div>
    </div>
  )
}
