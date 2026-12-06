import React, { useEffect, useMemo, useRef, useState } from 'react'
import { BookmarkPlus, Highlighter, LocateFixed, Trash2 } from 'lucide-react'
import type { AnnotationItem } from '../../../shared/types'

export type AnnotationColor = 'yellow' | 'green' | 'blue' | 'rose'

export const ANNOTATION_COLORS: {
  key: AnnotationColor
  label: string
  dotClass: string
  barClass: string
}[] = [
  {
    key: 'yellow',
    label: '荧光黄',
    dotClass: 'bg-amber-400',
    barClass: 'border-l-amber-400'
  },
  {
    key: 'green',
    label: '薄荷绿',
    dotClass: 'bg-emerald-400',
    barClass: 'border-l-emerald-400'
  },
  {
    key: 'blue',
    label: '晴空蓝',
    dotClass: 'bg-sky-400',
    barClass: 'border-l-sky-400'
  },
  {
    key: 'rose',
    label: '珊瑚红',
    dotClass: 'bg-rose-400',
    barClass: 'border-l-rose-400'
  }
]

interface AnnotationsPanelProps {
  annotations: AnnotationItem[]
  focusAnnotationId: string | null
  onClearFocusId: () => void
  onUpdateAnnotation: (
    id: string,
    patch: Partial<Pick<AnnotationItem, 'color' | 'note'>>
  ) => void
  onDeleteAnnotation: (id: string) => void
  onScrollToAnnotation: (id: string) => void
  onExcerptToNote: (ann: AnnotationItem) => void
  onExcerptAllToNote: () => void
}

const AnnotationCard: React.FC<{
  ann: AnnotationItem
  autoFocusNote: boolean
  onClearFocusId: () => void
  onUpdateAnnotation: (
    id: string,
    patch: Partial<Pick<AnnotationItem, 'color' | 'note'>>
  ) => void
  onDeleteAnnotation: (id: string) => void
  onScrollToAnnotation: (id: string) => void
  onExcerptToNote: (ann: AnnotationItem) => void
}> = ({
  ann,
  autoFocusNote,
  onClearFocusId,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onScrollToAnnotation,
  onExcerptToNote
}) => {
  const [noteDraft, setNoteDraft] = useState(ann.note ?? '')
  const inputRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    setNoteDraft(ann.note ?? '')
  }, [ann.id, ann.note])

  useEffect(() => {
    if (autoFocusNote) {
      inputRef.current?.focus()
      onClearFocusId()
    }
  }, [autoFocusNote, onClearFocusId])

  const colorMeta =
    ANNOTATION_COLORS.find((c) => c.key === ann.color) ?? ANNOTATION_COLORS[0]

  const commitNote = () => {
    const trimmed = noteDraft.trim()
    const current = (ann.note ?? '').trim()
    if (trimmed !== current) {
      onUpdateAnnotation(ann.id, { note: trimmed || undefined })
    }
  }

  return (
    <div
      className={`rounded-lg border border-white/[0.06] border-l-2 ${colorMeta.barClass} bg-[#16161a] p-2.5 transition hover:border-white/[0.12]`}
    >
      <button
        type="button"
        onClick={() => onScrollToAnnotation(ann.id)}
        className="group flex w-full items-start gap-1.5 text-left"
        title="点击定位并闪烁高亮"
      >
        <LocateFixed className="mt-0.5 h-3 w-3 shrink-0 text-zinc-500 transition group-hover:text-amber-300" />
        <p className="line-clamp-3 text-xs leading-relaxed text-zinc-200 group-hover:text-amber-100">
          “{ann.selector.exact}”
        </p>
      </button>

      <textarea
        ref={inputRef}
        value={noteDraft}
        onChange={(e) => setNoteDraft(e.target.value)}
        onBlur={commitNote}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault()
            commitNote()
            inputRef.current?.blur()
          }
        }}
        rows={2}
        placeholder="添加批注笔记（失焦或 Ctrl+Enter 保存）..."
        className="mt-2 w-full resize-none rounded-md border border-white/[0.06] bg-[#121215] px-2 py-1.5 text-[11.5px] leading-relaxed text-zinc-200 placeholder-zinc-600 focus:border-amber-400/50 focus:outline-none"
      />

      <div className="mt-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {ANNOTATION_COLORS.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => onUpdateAnnotation(ann.id, { color: c.key })}
              title={c.label}
              className={`h-3 w-3 rounded-full ${c.dotClass} transition ${
                ann.color === c.key
                  ? 'ring-2 ring-zinc-100 ring-offset-1 ring-offset-[#16161a]'
                  : 'opacity-55 hover:opacity-100'
              }`}
            />
          ))}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onExcerptToNote(ann)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-white/[0.07] hover:text-emerald-300"
            title="摘录此条到伴随笔记"
          >
            <BookmarkPlus className="h-3 w-3" />
            <span>摘录</span>
          </button>
          <button
            type="button"
            onClick={() => onDeleteAnnotation(ann.id)}
            className="rounded p-1 text-zinc-500 hover:bg-rose-500/15 hover:text-rose-300"
            title="删除高亮批注"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>
    </div>
  )
}

export const AnnotationsPanel: React.FC<AnnotationsPanelProps> = ({
  annotations,
  focusAnnotationId,
  onClearFocusId,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onScrollToAnnotation,
  onExcerptToNote,
  onExcerptAllToNote
}) => {
  const [filterColor, setFilterColor] = useState<'all' | AnnotationColor>('all')

  const visibleAnnotations = useMemo(() => {
    if (filterColor === 'all') return annotations
    return annotations.filter((a) => a.color === filterColor)
  }, [annotations, filterColor])

  return (
    <div className="flex h-full flex-col border-l border-white/[0.06] bg-[#121215]">
      <div className="flex h-9 items-center justify-between border-b border-white/[0.06] px-3">
        <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-300">
          <Highlighter className="h-3.5 w-3.5 text-amber-400" />
          <span>高亮批注</span>
          <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400 tabular-nums">
            {annotations.length}
          </span>
        </div>

        {annotations.length > 0 && (
          <button
            type="button"
            onClick={onExcerptAllToNote}
            className="rounded px-1.5 py-0.5 text-[11px] text-emerald-300/90 hover:bg-emerald-500/10"
            title="将全部高亮与批注汇总摘录到伴随笔记"
          >
            全部摘录
          </button>
        )}
      </div>

      {annotations.length > 0 && (
        <div className="flex items-center gap-1.5 border-b border-white/[0.05] px-3 py-1.5 text-[11px]">
          <button
            type="button"
            onClick={() => setFilterColor('all')}
            className={`rounded px-1.5 py-0.5 transition ${
              filterColor === 'all'
                ? 'bg-white/[0.1] text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            全部
          </button>
          {ANNOTATION_COLORS.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => setFilterColor(filterColor === c.key ? 'all' : c.key)}
              title={`仅看${c.label}`}
              className={`flex h-4 w-4 items-center justify-center rounded-full transition ${
                filterColor === c.key ? 'bg-white/[0.12] ring-1 ring-white/30' : 'opacity-65 hover:opacity-100'
              }`}
            >
              <span className={`h-2.5 w-2.5 rounded-full ${c.dotClass}`} />
            </button>
          ))}
        </div>
      )}

      <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
        {annotations.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs leading-relaxed text-zinc-500">
            在左侧交互页面中<span className="text-zinc-300">划选文字</span>，即可弹出悬浮工具条进行多色高亮、添加批注或摘录到伴随笔记。
          </div>
        ) : visibleAnnotations.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-zinc-500">
            当前颜色下暂无批注
          </div>
        ) : (
          visibleAnnotations.map((ann) => (
            <AnnotationCard
              key={ann.id}
              ann={ann}
              autoFocusNote={focusAnnotationId === ann.id}
              onClearFocusId={onClearFocusId}
              onUpdateAnnotation={onUpdateAnnotation}
              onDeleteAnnotation={onDeleteAnnotation}
              onScrollToAnnotation={onScrollToAnnotation}
              onExcerptToNote={onExcerptToNote}
            />
          ))
        )}
      </div>
    </div>
  )
}
