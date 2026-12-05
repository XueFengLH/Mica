import React, { useMemo, useState } from 'react'
import {
  Atom,
  ChevronDown,
  ChevronRight,
  Columns2,
  FileCode2,
  FileText,
  Folder
} from 'lucide-react'
import type { VaultDocSummary, VaultFileNode } from '../../../shared/types'
import type { OpenDocOptions } from '../store/useVaultStore'

interface SidebarProps {
  tree: VaultFileNode[]
  docs: VaultDocSummary[]
  activeDocId: string | null
  selectedTags: string[]
  onSelectDoc: (docId: string, options?: OpenDocOptions) => void
  onToggleTag: (tag: string) => void
  onClearTags: () => void
}

const DocIcon: React.FC<{ kind: 'html' | 'jsx' | 'markdown'; active: boolean }> = ({
  kind,
  active
}) => {
  if (kind === 'jsx') {
    return (
      <Atom
        className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-indigo-300' : 'text-indigo-400/75'}`}
      />
    )
  }
  if (kind === 'html') {
    return (
      <FileCode2
        className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-amber-300' : 'text-amber-400/75'}`}
      />
    )
  }
  return (
    <FileText
      className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-sky-300' : 'text-sky-400/75'}`}
    />
  )
}

const TreeItem: React.FC<{
  node: VaultFileNode
  depth: number
  activeDocId: string | null
  onSelectDoc: (docId: string, options?: OpenDocOptions) => void
}> = ({ node, depth, activeDocId, onSelectDoc }) => {
  const [expanded, setExpanded] = useState(true)

  if (node.type === 'dir') {
    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{ paddingLeft: `${8 + depth * 12}px` }}
          className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs text-zinc-400 transition hover:bg-white/[0.04] hover:text-zinc-200"
        >
          {expanded ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
          )}
          <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          <span className="truncate">{node.name}</span>
        </button>
        {expanded && node.children && (
          <div>
            {node.children.map((child) => (
              <TreeItem
                key={child.id}
                node={child}
                depth={depth + 1}
                activeDocId={activeDocId}
                onSelectDoc={onSelectDoc}
              />
            ))}
          </div>
        )}
      </div>
    )
  }

  const isActive = node.docId === activeDocId

  return (
    <div
      style={{ paddingLeft: `${8 + depth * 12}px` }}
      className={`group relative flex w-full items-center gap-1.5 rounded-md pr-1.5 text-xs transition ${
        isActive
          ? 'bg-white/[0.08] font-medium text-zinc-100'
          : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
      }`}
    >
      {isActive && (
        <span className="absolute top-1.5 bottom-1.5 left-0 w-0.5 rounded-full bg-amber-400" />
      )}
      <button
        type="button"
        onClick={(e) =>
          node.docId &&
          onSelectDoc(node.docId, { splitRight: e.ctrlKey || e.metaKey })
        }
        className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-1 text-left"
        title={`${node.relPath}（Ctrl+点击在右侧分屏）`}
      >
        <DocIcon kind={node.type} active={isActive} />
        <span className="flex-1 truncate">{node.title || node.name}</span>
      </button>
      {node.hasNote && (
        <span
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400/75"
          title="包含伴随笔记"
        />
      )}
      {node.docId && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onSelectDoc(node.docId!, { splitRight: true })
          }}
          className="hidden shrink-0 rounded p-0.5 text-zinc-400 hover:bg-white/[0.08] hover:text-amber-300 group-hover:block"
          title="在右侧分屏打开"
        >
          <Columns2 className="h-3 w-3" />
        </button>
      )}
    </div>
  )
}

export const Sidebar: React.FC<SidebarProps> = ({
  tree,
  docs,
  activeDocId,
  selectedTags,
  onSelectDoc,
  onToggleTag,
  onClearTags
}) => {
  const allTags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const doc of docs) {
      for (const tag of doc.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])
  }, [docs])

  const filteredDocs = useMemo(() => {
    if (selectedTags.length === 0) return []
    return docs.filter((d) => selectedTags.every((t) => d.tags.includes(t)))
  }, [docs, selectedTags])

  return (
    <aside className="flex h-full w-56 shrink-0 flex-col border-r border-white/[0.06] bg-[#121215]">
      {/* Subtle Tag Filter Strip (only shown when tags exist) */}
      {allTags.length > 0 && (
        <div className="border-b border-white/[0.05] px-3 py-2">
          <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-medium tracking-wide text-zinc-500">
            <span>标签</span>
            {selectedTags.length > 0 && (
              <button
                type="button"
                onClick={onClearTags}
                className="text-amber-400/90 hover:text-amber-300"
              >
                清除 ({selectedTags.length})
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            {allTags.slice(0, 12).map(([tag, count]) => {
              const active = selectedTags.includes(tag)
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => onToggleTag(tag)}
                  className={`rounded px-1.5 py-0.5 text-[11px] transition ${
                    active
                      ? 'bg-amber-400/90 font-medium text-zinc-950'
                      : 'bg-white/[0.04] text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200'
                  }`}
                >
                  #{tag} <span className="opacity-55">{count}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Quiet Section Label */}
      <div className="flex items-center justify-between px-3 pt-2.5 pb-1 text-[10.5px] font-medium tracking-wide text-zinc-500">
        <span>{selectedTags.length > 0 ? '筛选结果' : '文档'}</span>
        <span>{selectedTags.length > 0 ? filteredDocs.length : docs.length}</span>
      </div>

      {/* File Tree or Tag Filtered List */}
      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {selectedTags.length > 0 ? (
          <div className="space-y-0.5">
            {filteredDocs.map((doc) => {
              const active = doc.docId === activeDocId
              return (
                <div
                  key={doc.docId}
                  className={`group relative flex w-full items-center gap-1.5 rounded-md px-2 text-xs transition ${
                    active
                      ? 'bg-white/[0.08] font-medium text-zinc-100'
                      : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                  }`}
                >
                  {active && (
                    <span className="absolute top-1.5 bottom-1.5 left-0 w-0.5 rounded-full bg-amber-400" />
                  )}
                  <button
                    type="button"
                    onClick={(e) =>
                      onSelectDoc(doc.docId, { splitRight: e.ctrlKey || e.metaKey })
                    }
                    className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left"
                  >
                    <DocIcon kind={doc.kind} active={active} />
                    <span className="truncate">{doc.title}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectDoc(doc.docId, { splitRight: true })}
                    className="hidden shrink-0 rounded p-0.5 text-zinc-400 hover:bg-white/[0.08] hover:text-amber-300 group-hover:block"
                    title="在右侧分屏打开"
                  >
                    <Columns2 className="h-3 w-3" />
                  </button>
                </div>
              )
            })}
          </div>
        ) : tree.length === 0 ? (
          <div className="px-3 py-10 text-center text-xs text-zinc-500">
            Vault 为空，拖拽或点击右上角「导入」
          </div>
        ) : (
          <div className="space-y-0.5">
            {tree.map((node) => (
              <TreeItem
                key={node.id}
                node={node}
                depth={0}
                activeDocId={activeDocId}
                onSelectDoc={onSelectDoc}
              />
            ))}
          </div>
        )}
      </div>

      {/* Minimal Footer */}
      <div className="border-t border-white/[0.05] px-3 py-1.5 text-[10.5px] text-zinc-500">
        {docs.length} 篇资料 · 拖放文件入库
      </div>
    </aside>
  )
}
