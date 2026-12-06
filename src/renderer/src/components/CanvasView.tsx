import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Atom,
  Columns2,
  ExternalLink,
  FileCode2,
  FileText,
  Link2,
  Plus,
  RotateCcw,
  StickyNote,
  Trash2,
  Workflow,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import type { VaultDocSummary } from '../../../shared/types'
import { useVaultStore, type OpenDocOptions } from '../store/useVaultStore'

type NoteTone = 'amber' | 'emerald' | 'sky' | 'rose' | 'zinc'

interface CanvasCard {
  id: string
  type: 'doc' | 'note'
  docId?: string
  text?: string
  tone?: NoteTone
  x: number
  y: number
  width: number
  height: number
}

interface CanvasEdge {
  id: string
  fromId: string
  toId: string
}

interface CanvasBoardData {
  cards: CanvasCard[]
  edges: CanvasEdge[]
}

const TONE_CLASSES: Record<NoteTone, string> = {
  amber: 'border-amber-400/35 bg-amber-950/35 text-amber-100',
  emerald: 'border-emerald-400/35 bg-emerald-950/35 text-emerald-100',
  sky: 'border-sky-400/35 bg-sky-950/35 text-sky-100',
  rose: 'border-rose-400/35 bg-rose-950/35 text-rose-100',
  zinc: 'border-white/[0.12] bg-[#1c1c21] text-zinc-100'
}

function buildStarterBoard(docs: VaultDocSummary[]): CanvasBoardData {
  const cards: CanvasCard[] = [
    {
      id: 'starter-intro',
      type: 'note',
      text: 'Mica 学习路线图\n拖拽卡片排布顺序，点击右上角连线图标串联知识点；自动保存至 .mica/canvas/roadmap.json',
      tone: 'amber',
      x: 60,
      y: 60,
      width: 240,
      height: 118
    }
  ]
  const edges: CanvasEdge[] = []
  docs.slice(0, 6).forEach((doc, idx) => {
    const col = idx % 3
    const row = Math.floor(idx / 3)
    const cardId = `doc-card-${doc.docId}`
    cards.push({
      id: cardId,
      type: 'doc',
      docId: doc.docId,
      x: 360 + col * 260,
      y: 60 + row * 170,
      width: 224,
      height: 132
    })
    if (idx === 0) {
      edges.push({ id: `edge-starter-${cardId}`, fromId: 'starter-intro', toId: cardId })
    }
  })
  return { cards, edges }
}

export const CanvasView: React.FC<{
  onSelectDoc: (docId: string, options?: OpenDocOptions) => void
}> = ({ onSelectDoc }) => {
  const snapshot = useVaultStore((s) => s.snapshot)
  const docs = snapshot?.docs ?? []
  const docById = useMemo(() => new Map(docs.map((d) => [d.docId, d])), [docs])

  const [board, setBoard] = useState<CanvasBoardData>({ cards: [], edges: [] })
  const [loaded, setLoaded] = useState(false)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(1)
  const [connectingFromId, setConnectingFromId] = useState<string | null>(null)
  const [selectedDocToAdd, setSelectedDocToAdd] = useState('')
  const [saveLabel, setSaveLabel] = useState<'已保存' | '保存中...'>('已保存')

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dragCardRef = useRef<{
    id: string
    startMouseX: number
    startMouseY: number
    origX: number
    origY: number
  } | null>(null)
  const dragPanRef = useRef<{
    startX: number
    startY: number
    origX: number
    origY: number
  } | null>(null)

  useEffect(() => {
    let cancelled = false
    void window.mica.loadCanvasBoard().then((saved) => {
      if (cancelled) return
      const parsed = saved as Partial<CanvasBoardData> | null
      if (parsed && Array.isArray(parsed.cards) && parsed.cards.length > 0) {
        setBoard({
          cards: parsed.cards,
          edges: Array.isArray(parsed.edges) ? parsed.edges : []
        })
      } else {
        setBoard(buildStarterBoard(docs))
      }
      setLoaded(true)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot?.rootPath])

  useEffect(() => {
    if (!loaded) return
    setSaveLabel('保存中...')
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(() => {
      void window.mica.saveCanvasBoard(board).then(() => setSaveLabel('已保存'))
    }, 450)
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    }
  }, [board, loaded])

  const addNoteCard = () => {
    const id = `note-${Date.now()}`
    setBoard((prev) => ({
      ...prev,
      cards: [
        ...prev.cards,
        {
          id,
          type: 'note',
          text: '双击或直接输入阶段总结 / 学习要点...',
          tone: 'sky',
          x: Math.round((-pan.x + 120 + (prev.cards.length % 4) * 30) / zoom),
          y: Math.round((-pan.y + 100 + (prev.cards.length % 4) * 30) / zoom),
          width: 230,
          height: 120
        }
      ]
    }))
  }

  const addDocCard = () => {
    const targetDoc =
      docs.find((d) => d.docId === selectedDocToAdd) ?? docs[0]
    if (!targetDoc) return
    const id = `doc-${targetDoc.docId}-${Date.now()}`
    setBoard((prev) => ({
      ...prev,
      cards: [
        ...prev.cards,
        {
          id,
          type: 'doc',
          docId: targetDoc.docId,
          x: Math.round((-pan.x + 140 + (prev.cards.length % 5) * 28) / zoom),
          y: Math.round((-pan.y + 110 + (prev.cards.length % 5) * 28) / zoom),
          width: 224,
          height: 132
        }
      ]
    }))
  }

  const removeCard = (cardId: string) => {
    setBoard((prev) => ({
      cards: prev.cards.filter((c) => c.id !== cardId),
      edges: prev.edges.filter((e) => e.fromId !== cardId && e.toId !== cardId)
    }))
  }

  const handleConnectClick = (cardId: string) => {
    if (!connectingFromId) {
      setConnectingFromId(cardId)
      return
    }
    if (connectingFromId === cardId) {
      setConnectingFromId(null)
      return
    }
    setBoard((prev) => {
      const exists = prev.edges.some(
        (e) => e.fromId === connectingFromId && e.toId === cardId
      )
      if (exists) return prev
      return {
        ...prev,
        edges: [
          ...prev.edges,
          { id: `edge-${Date.now()}`, fromId: connectingFromId, toId: cardId }
        ]
      }
    })
    setConnectingFromId(null)
  }

  const cardById = useMemo(
    () => new Map(board.cards.map((c) => [c.id, c])),
    [board.cards]
  )

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#16161a]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-4 py-2">
        <div className="flex items-center gap-2">
          <Workflow className="h-4 w-4 text-amber-400" />
          <span className="text-xs font-semibold text-zinc-100">无限白板路线图</span>
          <span className="text-[11px] text-zinc-500">{saveLabel}</span>
          {connectingFromId && (
            <span className="rounded bg-amber-400/15 px-2 py-0.5 text-[11px] text-amber-300">
              请选择目标卡片完成连线（再次点击源卡片取消）
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {docs.length > 0 && (
            <div className="flex items-center gap-1">
              <select
                value={selectedDocToAdd || docs[0]?.docId || ''}
                onChange={(e) => setSelectedDocToAdd(e.target.value)}
                className="max-w-[170px] rounded-md border border-white/[0.08] bg-[#121215] px-2 py-1 text-[11px] text-zinc-200 focus:border-amber-400/50 focus:outline-none"
              >
                {docs.map((d) => (
                  <option key={d.docId} value={d.docId}>
                    {d.title}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={addDocCard}
                className="inline-flex items-center gap-1 rounded-md bg-white/[0.07] px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-white/[0.12]"
              >
                <Plus className="h-3 w-3 text-amber-400" />
                <span>插入文档卡</span>
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={addNoteCard}
            className="inline-flex items-center gap-1 rounded-md bg-white/[0.07] px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-white/[0.12]"
          >
            <StickyNote className="h-3 w-3 text-sky-400" />
            <span>新建便签</span>
          </button>

          <div className="flex items-center gap-0.5 rounded-md bg-[#121215] p-0.5">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.1).toFixed(2))))}
              className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200"
              title="缩小"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="px-1.5 text-[10.5px] text-zinc-400 tabular-nums">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.0, Number((z + 0.1).toFixed(2))))}
              className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200"
              title="放大"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setPan({ x: 0, y: 0 })
                setZoom(1)
              }}
              className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200"
              title="重置视野"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Infinite Canvas */}
      <div
        className="relative min-h-0 flex-1 overflow-hidden bg-[radial-gradient(#ffffff12_1px,transparent_1px)] [background-size:24px_24px]"
        onWheel={(e) => {
          const delta = e.deltaY > 0 ? -0.08 : 0.08
          setZoom((z) => Math.max(0.4, Math.min(2.0, Number((z + delta).toFixed(2)))))
        }}
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest('[data-canvas-card="true"]')) return
          dragPanRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: pan.x,
            origY: pan.y
          }
        }}
        onMouseMove={(e) => {
          if (dragCardRef.current) {
            const dc = dragCardRef.current
            const nx = Math.round(dc.origX + (e.clientX - dc.startMouseX) / zoom)
            const ny = Math.round(dc.origY + (e.clientY - dc.startMouseY) / zoom)
            setBoard((prev) => ({
              ...prev,
              cards: prev.cards.map((c) =>
                c.id === dc.id ? { ...c, x: nx, y: ny } : c
              )
            }))
          } else if (dragPanRef.current) {
            setPan({
              x: dragPanRef.current.origX + (e.clientX - dragPanRef.current.startX),
              y: dragPanRef.current.origY + (e.clientY - dragPanRef.current.startY)
            })
          }
        }}
        onMouseUp={() => {
          dragCardRef.current = null
          dragPanRef.current = null
        }}
        onMouseLeave={() => {
          dragCardRef.current = null
          dragPanRef.current = null
        }}
      >
        <div
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: '0 0'
          }}
          className="relative h-full w-full"
        >
          {/* Connection SVG layer */}
          <svg
            className="pointer-events-none absolute -top-[4000px] -left-[4000px] h-[8000px] w-[8000px] overflow-visible"
            viewBox="-4000 -4000 8000 8000"
          >
            <defs>
              <marker
                id="canvas-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#fbbf24" />
              </marker>
            </defs>
            {board.edges.map((edge) => {
              const from = cardById.get(edge.fromId)
              const to = cardById.get(edge.toId)
              if (!from || !to) return null
              const x1 = from.x + from.width / 2
              const y1 = from.y + from.height / 2
              const x2 = to.x + to.width / 2
              const y2 = to.y + to.height / 2
              const dx = Math.abs(x2 - x1) * 0.45
              const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
              const mx = (x1 + x2) / 2
              const my = (y1 + y2) / 2

              return (
                <g key={edge.id} className="pointer-events-auto">
                  <path
                    d={d}
                    fill="none"
                    stroke="#fbbf24"
                    strokeOpacity={0.75}
                    strokeWidth={2}
                    markerEnd="url(#canvas-arrow)"
                  />
                  <g
                    transform={`translate(${mx}, ${my})`}
                    style={{ cursor: 'pointer' }}
                    onClick={() =>
                      setBoard((prev) => ({
                        ...prev,
                        edges: prev.edges.filter((item) => item.id !== edge.id)
                      }))
                    }
                  >
                    <circle r={8} fill="#1c1c21" stroke="#52525b" strokeWidth={1} />
                    <text
                      y={3.5}
                      textAnchor="middle"
                      fill="#fda4af"
                      fontSize="11"
                      fontWeight="bold"
                    >
                      ×
                    </text>
                  </g>
                </g>
              )
            })}
          </svg>

          {/* Cards */}
          {board.cards.map((card) => {
            const doc = card.docId ? docById.get(card.docId) : undefined
            const isConnectingSource = connectingFromId === card.id
            const toneClass =
              card.type === 'note'
                ? TONE_CLASSES[card.tone ?? 'zinc']
                : 'border-white/[0.1] bg-[#1c1c21] text-zinc-100'

            return (
              <div
                key={card.id}
                data-canvas-card="true"
                style={{
                  left: card.x,
                  top: card.y,
                  width: card.width,
                  minHeight: card.height
                }}
                className={`absolute flex flex-col overflow-hidden rounded-xl border shadow-2xl transition-shadow ${toneClass} ${
                  isConnectingSource ? 'ring-2 ring-amber-400' : ''
                }`}
              >
                {/* Card drag bar */}
                <div
                  onMouseDown={(e) => {
                    e.stopPropagation()
                    dragCardRef.current = {
                      id: card.id,
                      startMouseX: e.clientX,
                      startMouseY: e.clientY,
                      origX: card.x,
                      origY: card.y
                    }
                  }}
                  className="flex cursor-move items-center justify-between border-b border-white/[0.07] bg-black/20 px-2.5 py-1.5"
                >
                  <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium">
                    {card.type === 'note' ? (
                      <>
                        <StickyNote className="h-3 w-3 shrink-0 text-amber-300" />
                        <span className="truncate">便签卡片</span>
                      </>
                    ) : doc?.kind === 'jsx' ? (
                      <>
                        <Atom className="h-3 w-3 shrink-0 text-indigo-400" />
                        <span className="truncate">React 组件</span>
                      </>
                    ) : doc?.kind === 'markdown' ? (
                      <>
                        <FileText className="h-3 w-3 shrink-0 text-sky-400" />
                        <span className="truncate">Markdown</span>
                      </>
                    ) : (
                      <>
                        <FileCode2 className="h-3 w-3 shrink-0 text-amber-400" />
                        <span className="truncate">交互文档</span>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        handleConnectClick(card.id)
                      }}
                      className={`rounded p-1 transition ${
                        isConnectingSource
                          ? 'bg-amber-400 text-zinc-950'
                          : 'text-zinc-400 hover:bg-white/[0.1] hover:text-amber-300'
                      }`}
                      title={connectingFromId ? '连线到此卡片' : '从这里发起连线'}
                    >
                      <Link2 className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        removeCard(card.id)
                      }}
                      className="rounded p-1 text-zinc-400 hover:bg-rose-500/20 hover:text-rose-300"
                      title="移除卡片"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Card content */}
                {card.type === 'note' ? (
                  <textarea
                    value={card.text ?? ''}
                    onChange={(e) => {
                      const val = e.target.value
                      setBoard((prev) => ({
                        ...prev,
                        cards: prev.cards.map((c) =>
                          c.id === card.id ? { ...c, text: val } : c
                        )
                      }))
                    }}
                    rows={4}
                    className="w-full flex-1 resize-none bg-transparent p-2.5 text-xs leading-relaxed text-zinc-100 placeholder-zinc-500 focus:outline-none"
                  />
                ) : doc ? (
                  <div className="flex flex-1 flex-col justify-between p-2.5">
                    <div>
                      <div className="line-clamp-2 text-xs font-semibold text-zinc-100">
                        {doc.title}
                      </div>
                      <div className="mt-0.5 truncate text-[10px] text-zinc-500">
                        {doc.relPath}
                      </div>
                    </div>
                    <div className="mt-2.5 flex items-center justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => onSelectDoc(doc.docId)}
                        className="inline-flex items-center gap-1 rounded bg-white/[0.08] px-2 py-0.5 text-[10.5px] text-zinc-200 hover:bg-white/[0.15]"
                      >
                        <ExternalLink className="h-2.5 w-2.5" />
                        <span>打开</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectDoc(doc.docId, { splitRight: true })}
                        className="inline-flex items-center gap-1 rounded bg-amber-400/15 px-2 py-0.5 text-[10.5px] text-amber-300 hover:bg-amber-400/25"
                      >
                        <Columns2 className="h-2.5 w-2.5" />
                        <span>分屏</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-3 text-xs text-zinc-500">原文档已移除</div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

export const CanvasTabPane: React.FC = () => {
  const openDoc = useVaultStore((s) => s.openDoc)
  return <CanvasView onSelectDoc={openDoc} />
}
