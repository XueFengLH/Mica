import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Atom, FileCode2, FileText, Network, RotateCcw, Search, ZoomIn, ZoomOut } from 'lucide-react'
import type { GraphEdge, GraphNode, KnowledgeGraph } from '../../../shared/types'
import { useVaultStore, type OpenDocOptions } from '../store/useVaultStore'

type ColorByMode = 'folder' | 'kind' | 'tag'

interface SimNode extends GraphNode {
  x: number
  y: number
  vx: number
  vy: number
}

const PALETTE = [
  '#fbbf24', // amber
  '#38bdf8', // sky
  '#818cf8', // indigo
  '#34d399', // emerald
  '#fb7185', // rose
  '#a78bfa', // violet
  '#f97316', // orange
  '#2dd4bf' // teal
]

function hashColor(key: string): string {
  if (!key) return '#71717a'
  let h = 0
  for (let i = 0; i < key.length; i++) {
    h = (h * 31 + key.charCodeAt(i)) >>> 0
  }
  return PALETTE[h % PALETTE.length]
}

function getNodeColor(node: GraphNode, colorBy: ColorByMode): string {
  if (colorBy === 'kind') {
    if (node.kind === 'jsx') return '#818cf8'
    if (node.kind === 'html') return '#fbbf24'
    return '#38bdf8'
  }
  if (colorBy === 'tag') {
    const topTag = node.tags[0]?.split('/')[0] ?? ''
    return hashColor(topTag)
  }
  return hashColor(node.folder || 'root')
}

export const GraphView: React.FC<{
  onSelectDoc: (docId: string, options?: OpenDocOptions) => void
}> = ({ onSelectDoc }) => {
  const snapshot = useVaultStore((s) => s.snapshot)
  const [graph, setGraph] = useState<KnowledgeGraph>({ nodes: [], edges: [] })
  const [simNodes, setSimNodes] = useState<SimNode[]>([])
  const [colorBy, setColorBy] = useState<ColorByMode>('folder')
  const [showSharedTags, setShowSharedTags] = useState(true)
  const [keyword, setKeyword] = useState('')
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(1)

  const svgRef = useRef<SVGSVGElement | null>(null)
  const nodesRef = useRef<SimNode[]>([])
  const dragNodeRef = useRef<{ id: string; moved: boolean } | null>(null)
  const dragPanRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null)

  const loadGraph = useCallback(async () => {
    try {
      const data = await window.mica.getKnowledgeGraph()
      setGraph(data)
    } catch {
      // ignore if vault not open yet
    }
  }, [])

  useEffect(() => {
    void loadGraph()
  }, [loadGraph, snapshot])

  const visibleEdges = useMemo<GraphEdge[]>(() => {
    return showSharedTags
      ? graph.edges
      : graph.edges.filter((e) => e.kind === 'wikilink')
  }, [graph.edges, showSharedTags])

  // Initialize positions + lightweight spring force layout
  useEffect(() => {
    const prevPos = new Map(nodesRef.current.map((n) => [n.id, { x: n.x, y: n.y }]))
    const count = Math.max(1, graph.nodes.length)
    const radius = Math.min(240, 80 + count * 18)

    const initial: SimNode[] = graph.nodes.map((node, i) => {
      const existing = prevPos.get(node.id)
      const angle = (i / count) * Math.PI * 2
      return {
        ...node,
        x: existing ? existing.x : Math.cos(angle) * radius,
        y: existing ? existing.y : Math.sin(angle) * radius,
        vx: 0,
        vy: 0
      }
    })
    nodesRef.current = initial
    setSimNodes(initial)

    let frame = 0
    let rafId = 0
    const maxFrames = 140

    const step = () => {
      const arr = nodesRef.current
      if (arr.length === 0) return
      const idxMap = new Map(arr.map((n, idx) => [n.id, idx]))

      // Center gravity + pairwise repulsion
      for (let i = 0; i < arr.length; i++) {
        const a = arr[i]
        a.vx += -a.x * 0.0045
        a.vy += -a.y * 0.0045
        for (let j = i + 1; j < arr.length; j++) {
          const b = arr[j]
          const dx = b.x - a.x
          const dy = b.y - a.y
          const distSq = dx * dx + dy * dy + 1
          const dist = Math.sqrt(distSq)
          const force = 3200 / distSq
          const fx = (dx / dist) * force
          const fy = (dy / dist) * force
          a.vx -= fx
          a.vy -= fy
          b.vx += fx
          b.vy += fy
        }
      }

      // Edge springs
      for (const edge of visibleEdges) {
        const ai = idxMap.get(edge.source)
        const bi = idxMap.get(edge.target)
        if (ai === undefined || bi === undefined) continue
        const a = arr[ai]
        const b = arr[bi]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const dist = Math.sqrt(dx * dx + dy * dy) || 1
        const ideal = edge.kind === 'wikilink' ? 140 : 185
        const k = edge.kind === 'wikilink' ? 0.032 : 0.014
        const pull = (dist - ideal) * k
        const fx = (dx / dist) * pull
        const fy = (dy / dist) * pull
        a.vx += fx
        a.vy += fy
        b.vx -= fx
        b.vy -= fy
      }

      for (const n of arr) {
        if (dragNodeRef.current?.id === n.id) {
          n.vx = 0
          n.vy = 0
          continue
        }
        n.vx *= 0.82
        n.vy *= 0.82
        n.x += n.vx
        n.y += n.vy
      }

      setSimNodes(arr.map((n) => ({ ...n })))
      frame += 1
      if (frame < maxFrames) {
        rafId = requestAnimationFrame(step)
      }
    }

    rafId = requestAnimationFrame(step)
    return () => cancelAnimationFrame(rafId)
  }, [graph.nodes, visibleEdges])

  const nodeMap = useMemo(() => new Map(simNodes.map((n) => [n.id, n])), [simNodes])
  const hoveredNode = hoveredId ? nodeMap.get(hoveredId) ?? null : null

  const connectedIds = useMemo(() => {
    if (!hoveredId) return null
    const set = new Set<string>([hoveredId])
    for (const e of visibleEdges) {
      if (e.source === hoveredId) set.add(e.target)
      if (e.target === hoveredId) set.add(e.source)
    }
    return set
  }, [hoveredId, visibleEdges])

  const kw = keyword.trim().toLowerCase()

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#16161a]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#16161a] px-4 py-2">
        <div className="flex items-center gap-2">
          <Network className="h-4 w-4 text-amber-400" />
          <span className="text-xs font-semibold text-zinc-100">知识图谱</span>
          <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400 tabular-nums">
            {simNodes.length} 节点 · {visibleEdges.length} 连线
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="高亮节点或标签..."
              className="w-36 rounded-md border border-white/[0.08] bg-[#121215] py-1 pr-2 pl-6.5 text-[11px] text-zinc-200 placeholder-zinc-600 focus:border-amber-400/50 focus:outline-none"
            />
          </div>

          <div className="flex rounded-md bg-[#121215] p-0.5 text-[11px]">
            {(
              [
                ['folder', '按目录'],
                ['tag', '按标签'],
                ['kind', '按类型']
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setColorBy(mode)}
                className={`rounded px-2 py-0.5 transition ${
                  colorBy === mode ? 'bg-white/[0.1] font-medium text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowSharedTags((v) => !v)}
            className={`rounded-md border px-2 py-1 text-[11px] transition ${
              showSharedTags
                ? 'border-amber-400/35 bg-amber-400/10 text-amber-300'
                : 'border-white/[0.08] text-zinc-400 hover:text-zinc-200'
            }`}
          >
            共享标签线
          </button>

          <div className="flex items-center gap-0.5 rounded-md bg-[#121215] p-0.5">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))}
              className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200"
              title="缩小"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.15).toFixed(2))))}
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

      {/* Interactive SVG Canvas */}
      <div className="relative min-h-0 flex-1 overflow-hidden bg-[radial-gradient(#ffffff0d_1px,transparent_1px)] [background-size:22px_22px]">
        {simNodes.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-zinc-500">
            Vault 暂无文档，导入资料并在笔记中使用 [[双链]] 后即可形成知识图谱
          </div>
        ) : (
          <svg
            ref={svgRef}
            className="h-full w-full cursor-grab active:cursor-grabbing"
            onWheel={(e) => {
              const delta = e.deltaY > 0 ? -0.1 : 0.1
              setZoom((z) => Math.max(0.35, Math.min(2.5, Number((z + delta).toFixed(2)))))
            }}
            onMouseDown={(e) => {
              if ((e.target as HTMLElement).closest('[data-graph-node="true"]')) return
              dragPanRef.current = {
                startX: e.clientX,
                startY: e.clientY,
                origX: pan.x,
                origY: pan.y
              }
            }}
            onMouseMove={(e) => {
              if (dragNodeRef.current && svgRef.current) {
                const rect = svgRef.current.getBoundingClientRect()
                const cx = rect.width / 2
                const cy = rect.height / 2
                const wx = (e.clientX - rect.left - cx - pan.x) / zoom
                const wy = (e.clientY - rect.top - cy - pan.y) / zoom
                dragNodeRef.current.moved = true
                const targetId = dragNodeRef.current.id
                nodesRef.current = nodesRef.current.map((n) =>
                  n.id === targetId ? { ...n, x: wx, y: wy } : n
                )
                setSimNodes(nodesRef.current)
              } else if (dragPanRef.current) {
                setPan({
                  x: dragPanRef.current.origX + (e.clientX - dragPanRef.current.startX),
                  y: dragPanRef.current.origY + (e.clientY - dragPanRef.current.startY)
                })
              }
            }}
            onMouseUp={() => {
              dragNodeRef.current = null
              dragPanRef.current = null
            }}
            onMouseLeave={() => {
              dragNodeRef.current = null
              dragPanRef.current = null
            }}
          >
            <defs>
              <marker
                id="mica-arrow"
                viewBox="0 0 10 10"
                refX="18"
                refY="5"
                markerWidth="5"
                markerHeight="5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#fbbf24" opacity="0.7" />
              </marker>
            </defs>

            <g
              transform={`translate(${(svgRef.current?.clientWidth ?? 800) / 2 + pan.x}, ${
                (svgRef.current?.clientHeight ?? 520) / 2 + pan.y
              }) scale(${zoom})`}
            >
              {/* Edges */}
              {visibleEdges.map((edge, idx) => {
                const src = nodeMap.get(edge.source)
                const dst = nodeMap.get(edge.target)
                if (!src || !dst) return null
                const isDimmed =
                  connectedIds !== null &&
                  !(connectedIds.has(src.id) && connectedIds.has(dst.id))
                const isWiki = edge.kind === 'wikilink'
                return (
                  <line
                    key={`${edge.source}-${edge.target}-${idx}`}
                    x1={src.x}
                    y1={src.y}
                    x2={dst.x}
                    y2={dst.y}
                    stroke={isWiki ? '#fbbf24' : '#71717a'}
                    strokeWidth={isWiki ? 1.8 : 1}
                    strokeDasharray={isWiki ? undefined : '4 4'}
                    strokeOpacity={isDimmed ? 0.08 : isWiki ? 0.55 : 0.25}
                    markerEnd={isWiki ? 'url(#mica-arrow)' : undefined}
                  />
                )
              })}

              {/* Nodes */}
              {simNodes.map((node) => {
                const radius = 8 + Math.min(10, node.degree * 2)
                const color = getNodeColor(node, colorBy)
                const matchesSearch =
                  !kw ||
                  node.title.toLowerCase().includes(kw) ||
                  node.relPath.toLowerCase().includes(kw) ||
                  node.tags.some((t) => t.toLowerCase().includes(kw))
                const isDimmed =
                  !matchesSearch || (connectedIds !== null && !connectedIds.has(node.id))

                return (
                  <g
                    key={node.id}
                    data-graph-node="true"
                    transform={`translate(${node.x}, ${node.y})`}
                    style={{ opacity: isDimmed ? 0.22 : 1, cursor: 'pointer' }}
                    onMouseEnter={() => setHoveredId(node.id)}
                    onMouseLeave={() => setHoveredId((prev) => (prev === node.id ? null : prev))}
                    onMouseDown={(e) => {
                      e.stopPropagation()
                      dragNodeRef.current = { id: node.id, moved: false }
                    }}
                    onClick={(e) => {
                      if (dragNodeRef.current?.moved) return
                      onSelectDoc(node.id, { splitRight: e.ctrlKey || e.metaKey })
                    }}
                  >
                    <circle
                      r={radius + 4}
                      fill={color}
                      fillOpacity={hoveredId === node.id ? 0.24 : 0}
                    />
                    <circle
                      r={radius}
                      fill={color}
                      stroke="#121215"
                      strokeWidth={2}
                    />
                    <text
                      y={radius + 14}
                      textAnchor="middle"
                      fill={hoveredId === node.id ? '#fef3c7' : '#d4d4d8'}
                      fontSize="11"
                      fontWeight={hoveredId === node.id ? '600' : '400'}
                      style={{ pointerEvents: 'none', userSelect: 'none' }}
                    >
                      {node.title.length > 18 ? `${node.title.slice(0, 18)}...` : node.title}
                    </text>
                  </g>
                )
              })}
            </g>
          </svg>
        )}

        {/* Legend & Tip */}
        <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-3 rounded-lg border border-white/[0.06] bg-[#121215]/90 px-3 py-1.5 text-[10.5px] text-zinc-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-4 bg-amber-400" />
            <span>[[双链]] 引用</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 border-t border-dashed border-zinc-500" />
            <span>共享标签</span>
          </span>
          <span className="text-zinc-500">点击打开 · Ctrl+点击分屏</span>
        </div>

        {/* Hover Preview Card */}
        {hoveredNode && (
          <div className="pointer-events-none absolute top-3 right-3 z-20 w-64 overflow-hidden rounded-xl border border-white/[0.1] bg-[#1c1c21]/95 shadow-2xl">
            {hoveredNode.thumbnailUrl ? (
              <img
                src={hoveredNode.thumbnailUrl}
                alt={hoveredNode.title}
                className="h-28 w-full border-b border-white/[0.06] object-cover object-top"
              />
            ) : (
              <div className="flex h-14 items-center gap-2 border-b border-white/[0.06] bg-[#121215] px-3">
                {hoveredNode.kind === 'jsx' ? (
                  <Atom className="h-4 w-4 text-indigo-400" />
                ) : hoveredNode.kind === 'html' ? (
                  <FileCode2 className="h-4 w-4 text-amber-400" />
                ) : (
                  <FileText className="h-4 w-4 text-sky-400" />
                )}
                <span className="text-[11px] text-zinc-400">
                  {hoveredNode.kind.toUpperCase()} · {hoveredNode.degree} 条关联
                </span>
              </div>
            )}
            <div className="p-3">
              <div className="truncate text-xs font-semibold text-zinc-100">
                {hoveredNode.title}
              </div>
              <div className="mt-0.5 truncate text-[10.5px] text-zinc-500">
                {hoveredNode.relPath}
              </div>
              {hoveredNode.tags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {hoveredNode.tags.slice(0, 5).map((tag) => (
                    <span
                      key={tag}
                      className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-amber-300/90"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export const GraphTabPane: React.FC = () => {
  const openDoc = useVaultStore((s) => s.openDoc)
  return <GraphView onSelectDoc={openDoc} />
}
