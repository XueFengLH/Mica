import React, { useMemo, useState } from 'react'
import {
  Atom,
  Columns2,
  FileCode2,
  FileText,
  Filter,
  Search,
  Sparkles,
  StickyNote
} from 'lucide-react'
import type { DocKind, VaultDocSummary } from '../../../shared/types'
import { useVaultStore, type OpenDocOptions } from '../store/useVaultStore'
import { matchesAllSelectedTags } from '../utils/hierarchy'

interface GalleryViewProps {
  docs: VaultDocSummary[]
  selectedTags: string[]
  onSelectDoc: (docId: string, options?: OpenDocOptions) => void
  onOpenPasteModal: () => void
}

export const GalleryView: React.FC<GalleryViewProps> = ({
  docs,
  selectedTags,
  onSelectDoc,
  onOpenPasteModal
}) => {
  const [filterKind, setFilterKind] = useState<'all' | DocKind>('all')
  const [filterFeature, setFilterFeature] = useState<string | null>(null)
  const [keyword, setKeyword] = useState('')

  const allFeatures = useMemo(() => {
    const set = new Set<string>()
    for (const d of docs) {
      for (const f of d.autoFeatures) set.add(f)
    }
    return Array.from(set)
  }, [docs])

  const visibleDocs = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    return docs.filter((d) => {
      if (selectedTags.length > 0 && !matchesAllSelectedTags(d.tags, selectedTags)) {
        return false
      }
      if (filterKind !== 'all' && d.kind !== filterKind) return false
      if (filterFeature && !d.autoFeatures.includes(filterFeature)) return false
      if (kw) {
        const haystack = `${d.title} ${d.relPath} ${d.tags.join(' ')} ${d.sourceModel ?? ''}`.toLowerCase()
        if (!haystack.includes(kw)) return false
      }
      return true
    })
  }, [docs, selectedTags, filterKind, filterFeature, keyword])

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#16161a]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-6 py-3">
        <div>
          <h1 className="text-sm font-semibold text-zinc-100">知识库画廊</h1>
          <p className="text-xs text-zinc-500">
            {selectedTags.length > 0 ? `标签 ${selectedTags.map((t) => `#${t}`).join(' + ')} · ` : ''}
            共 {visibleDocs.length} 个交互资料与笔记（Ctrl+点击可右侧分屏）
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="页内筛选标题 / 标签..."
              className="w-44 rounded-lg border border-zinc-800 bg-zinc-900 py-1 pr-2.5 pl-8 text-xs text-zinc-100 placeholder-zinc-500 focus:border-amber-500 focus:outline-none"
            />
          </div>

          <div className="flex rounded-lg bg-zinc-900 p-0.5 text-xs">
            {(
              [
                ['all', '全部'],
                ['html', 'HTML'],
                ['jsx', 'React JSX'],
                ['markdown', 'Markdown']
              ] as const
            ).map(([kind, label]) => (
              <button
                key={kind}
                type="button"
                onClick={() => setFilterKind(kind)}
                className={`rounded-md px-2.5 py-1 transition ${
                  filterKind === kind
                    ? 'bg-zinc-800 font-medium text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onOpenPasteModal}
            className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400"
          >
            + 粘贴入库
          </button>
        </div>
      </div>

      {/* Feature filter chips */}
      {allFeatures.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-white/[0.05] bg-[#16161a] px-6 py-2">
          <span className="flex items-center gap-1 text-[11px] text-zinc-500">
            <Filter className="h-3 w-3" />
            特征：
          </span>
          <button
            type="button"
            onClick={() => setFilterFeature(null)}
            className={`rounded px-2 py-0.5 text-[11px] transition ${
              filterFeature === null
                ? 'bg-zinc-800 font-medium text-zinc-100'
                : 'text-zinc-400 hover:bg-zinc-900'
            }`}
          >
            不限
          </button>
          {allFeatures.map((feat) => (
            <button
              key={feat}
              type="button"
              onClick={() => setFilterFeature(filterFeature === feat ? null : feat)}
              className={`rounded px-2 py-0.5 text-[11px] transition ${
                filterFeature === feat
                  ? 'bg-amber-500/20 font-medium text-amber-300 ring-1 ring-amber-500/40'
                  : 'bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
              }`}
            >
              {feat}
            </button>
          ))}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-6">
        {visibleDocs.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 text-zinc-500">
            <Sparkles className="mb-2 h-6 w-6 text-amber-400/60" />
            <p className="text-sm">暂无符合条件的文档</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {visibleDocs.map((doc) => (
              <div
                key={doc.docId}
                onClick={(e) =>
                  onSelectDoc(doc.docId, { splitRight: e.ctrlKey || e.metaKey })
                }
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onSelectDoc(doc.docId)
                }}
                className="group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border border-white/[0.07] bg-[#1c1c21]/70 text-left transition hover:border-amber-400/45 hover:bg-[#1c1c21]"
              >
                {/* Thumbnail or stylized fallback */}
                <div className="relative aspect-[16/10] w-full overflow-hidden border-b border-white/[0.06] bg-[#121215]">
                  {doc.thumbnailUrl ? (
                    <img
                      src={doc.thumbnailUrl}
                      alt={doc.title}
                      className="h-full w-full object-cover object-top transition duration-300 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-zinc-900 via-zinc-950 to-amber-950/30 p-4">
                      {doc.kind === 'jsx' ? (
                        <Atom className="mb-2 h-8 w-8 text-indigo-400/80" />
                      ) : doc.kind === 'html' ? (
                        <FileCode2 className="mb-2 h-8 w-8 text-amber-400/70" />
                      ) : (
                        <FileText className="mb-2 h-8 w-8 text-sky-400/70" />
                      )}
                      <span className="line-clamp-2 text-center text-xs font-medium text-zinc-400">
                        {doc.title}
                      </span>
                    </div>
                  )}
                  <div className="absolute top-2 left-2 flex items-center gap-1">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium backdrop-blur-xs ${
                        doc.kind === 'jsx'
                          ? 'bg-indigo-500/25 text-indigo-200 ring-1 ring-indigo-500/40'
                          : doc.kind === 'html'
                          ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/30'
                          : 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/30'
                      }`}
                    >
                      {doc.kind === 'jsx' ? 'React' : doc.kind === 'html' ? 'HTML' : 'MD'}
                    </span>
                    {doc.sourceModel && (
                      <span className="rounded bg-zinc-950/80 px-1.5 py-0.5 text-[10px] text-zinc-300">
                        {doc.sourceModel}
                      </span>
                    )}
                  </div>

                  <div className="absolute top-2 right-2 flex items-center gap-1">
                    {doc.hasNote && (
                      <span
                        className="flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-300 ring-1 ring-emerald-500/30"
                        title="已关联伴随笔记"
                      >
                        <StickyNote className="h-2.5 w-2.5" />
                        笔记
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onSelectDoc(doc.docId, { splitRight: true })
                      }}
                      className="hidden rounded bg-zinc-950/85 p-1 text-zinc-300 ring-1 ring-zinc-700 hover:text-amber-300 group-hover:block"
                      title="在右侧分屏打开"
                    >
                      <Columns2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Card body */}
                <div className="flex flex-1 flex-col p-3.5">
                  <h3 className="line-clamp-1 text-sm font-medium text-zinc-100 group-hover:text-amber-300">
                    {doc.title}
                  </h3>
                  <p className="mt-0.5 truncate text-[11px] text-zinc-500">{doc.relPath}</p>

                  <div className="mt-2.5 flex flex-wrap gap-1">
                    {doc.autoFeatures.map((feat) => (
                      <span
                        key={feat}
                        className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-amber-300/90"
                      >
                        {feat}
                      </span>
                    ))}
                    {doc.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded bg-zinc-800/70 px-1.5 py-0.5 text-[10px] text-zinc-300"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export const GalleryTabPane: React.FC = () => {
  const snapshot = useVaultStore((s) => s.snapshot)
  const selectedTags = useVaultStore((s) => s.selectedTags)
  const openDoc = useVaultStore((s) => s.openDoc)
  const setShowPasteModal = useVaultStore((s) => s.setShowPasteModal)

  return (
    <GalleryView
      docs={snapshot?.docs ?? []}
      selectedTags={selectedTags}
      onSelectDoc={openDoc}
      onOpenPasteModal={() => setShowPasteModal(true)}
    />
  )
}
