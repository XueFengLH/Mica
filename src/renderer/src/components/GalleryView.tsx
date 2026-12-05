import React, { useMemo, useState } from 'react'
import { FileCode2, FileText, Sparkles, StickyNote } from 'lucide-react'
import type { VaultDocSummary } from '../../../shared/types'

interface GalleryViewProps {
  docs: VaultDocSummary[]
  selectedTag: string | null
  onSelectDoc: (docId: string) => void
  onOpenPasteModal: () => void
}

export const GalleryView: React.FC<GalleryViewProps> = ({
  docs,
  selectedTag,
  onSelectDoc,
  onOpenPasteModal
}) => {
  const [filterKind, setFilterKind] = useState<'all' | 'html' | 'markdown'>('all')

  const visibleDocs = useMemo(() => {
    return docs.filter((d) => {
      if (selectedTag && !d.tags.includes(selectedTag)) return false
      if (filterKind !== 'all' && d.kind !== filterKind) return false
      return true
    })
  }, [docs, selectedTag, filterKind])

  return (
    <div className="flex h-full flex-col overflow-hidden bg-zinc-950">
      <div className="flex items-center justify-between border-b border-zinc-800 px-6 py-3">
        <div>
          <h1 className="text-sm font-semibold text-zinc-100">知识库画廊</h1>
          <p className="text-xs text-zinc-500">
            {selectedTag ? `已按标签 #${selectedTag} 筛选 · ` : ''}
            共 {visibleDocs.length} 个交互资料与笔记
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg bg-zinc-900 p-0.5 text-xs">
            {(['all', 'html', 'markdown'] as const).map((kind) => (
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
                {kind === 'all' ? '全部' : kind === 'html' ? 'HTML 交互页' : 'Markdown'}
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

      <div className="flex-1 overflow-y-auto p-6">
        {visibleDocs.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 text-zinc-500">
            <Sparkles className="mb-2 h-6 w-6 text-amber-400/60" />
            <p className="text-sm">暂无符合条件的文档</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {visibleDocs.map((doc) => (
              <button
                key={doc.docId}
                type="button"
                onClick={() => onSelectDoc(doc.docId)}
                className="group flex flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/60 text-left transition hover:border-amber-500/50 hover:bg-zinc-900"
              >
                {/* Thumbnail or stylized fallback */}
                <div className="relative aspect-[16/10] w-full overflow-hidden border-b border-zinc-800/80 bg-zinc-950">
                  {doc.thumbnailUrl ? (
                    <img
                      src={doc.thumbnailUrl}
                      alt={doc.title}
                      className="h-full w-full object-cover object-top transition duration-300 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-zinc-900 via-zinc-950 to-amber-950/30 p-4">
                      {doc.kind === 'html' ? (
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
                        doc.kind === 'html'
                          ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/30'
                          : 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/30'
                      }`}
                    >
                      {doc.kind === 'html' ? 'HTML' : 'MD'}
                    </span>
                    {doc.sourceModel && (
                      <span className="rounded bg-zinc-950/80 px-1.5 py-0.5 text-[10px] text-zinc-300">
                        {doc.sourceModel}
                      </span>
                    )}
                  </div>
                  {doc.hasNote && (
                    <span
                      className="absolute top-2 right-2 flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-300 ring-1 ring-emerald-500/30"
                      title="已关联伴随笔记"
                    >
                      <StickyNote className="h-2.5 w-2.5" />
                      笔记
                    </span>
                  )}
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
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
