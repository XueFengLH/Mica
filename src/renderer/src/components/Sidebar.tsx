import React, { useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Code2,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  LayoutGrid,
  List,
  Plus,
  Search,
  Sparkles,
  Tag
} from 'lucide-react'
import type { VaultDocSummary, VaultFileNode } from '../../../shared/types'

interface SidebarProps {
  vaultName: string
  tree: VaultFileNode[]
  docs: VaultDocSummary[]
  activeDocId: string | null
  viewMode: 'reader' | 'gallery'
  selectedTag: string | null
  onSelectDoc: (docId: string) => void
  onChangeViewMode: (mode: 'reader' | 'gallery') => void
  onSelectTag: (tag: string | null) => void
  onOpenVaultDialog: () => void
  onImportFilesDialog: () => void
  onOpenPasteModal: () => void
  onOpenSearchModal: () => void
}

const TreeItem: React.FC<{
  node: VaultFileNode
  depth: number
  activeDocId: string | null
  onSelectDoc: (docId: string) => void
}> = ({ node, depth, activeDocId, onSelectDoc }) => {
  const [expanded, setExpanded] = useState(true)

  if (node.type === 'dir') {
    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{ paddingLeft: `${8 + depth * 12}px` }}
          className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-xs text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          )}
          <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/70" />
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
  const isHtml = node.type === 'html'

  return (
    <button
      type="button"
      onClick={() => node.docId && onSelectDoc(node.docId)}
      style={{ paddingLeft: `${10 + depth * 12}px` }}
      className={`group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition ${
        isActive
          ? 'bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/30'
          : 'text-zinc-300 hover:bg-zinc-800/70 hover:text-zinc-100'
      }`}
      title={node.relPath}
    >
      {isHtml ? (
        <FileCode2
          className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-amber-400' : 'text-amber-400/80'}`}
        />
      ) : (
        <FileText
          className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-sky-300' : 'text-sky-400/80'}`}
        />
      )}
      <span className="flex-1 truncate">{node.title || node.name}</span>
      {node.hasNote && (
        <span
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400/80"
          title="包含伴随笔记"
        />
      )}
    </button>
  )
}

export const Sidebar: React.FC<SidebarProps> = ({
  vaultName,
  tree,
  docs,
  activeDocId,
  viewMode,
  selectedTag,
  onSelectDoc,
  onChangeViewMode,
  onSelectTag,
  onOpenVaultDialog,
  onImportFilesDialog,
  onOpenPasteModal,
  onOpenSearchModal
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
    if (!selectedTag) return []
    return docs.filter((d) => d.tags.includes(selectedTag))
  }, [docs, selectedTag])

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950">
      {/* Brand & Vault Switcher */}
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-amber-400 to-orange-500 text-zinc-950 shadow-sm">
            <Sparkles className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-zinc-100">{vaultName}</div>
            <div className="text-[10px] text-zinc-500">Mica · 云母知识库</div>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenVaultDialog}
          title="切换或打开本地 Vault 文件夹"
          className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <FolderOpen className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Quick Actions */}
      <div className="space-y-1.5 border-b border-zinc-800/80 p-2.5">
        <button
          type="button"
          onClick={onOpenSearchModal}
          className="flex w-full items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/80 px-2.5 py-1.5 text-xs text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
        >
          <Search className="h-3.5 w-3.5 text-zinc-500" />
          <span className="flex-1 text-left">全局检索...</span>
          <kbd className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-500">
            Ctrl+K
          </kbd>
        </button>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onOpenPasteModal}
            className="flex items-center justify-center gap-1.5 rounded-lg bg-amber-500/15 px-2 py-1.5 text-xs font-medium text-amber-300 ring-1 ring-amber-500/30 transition hover:bg-amber-500/25"
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>粘贴 HTML</span>
          </button>
          <button
            type="button"
            onClick={onImportFilesDialog}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-300 transition hover:bg-zinc-800"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>导入文件</span>
          </button>
        </div>

        {/* View Mode Switch */}
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-zinc-900 p-0.5">
          <button
            type="button"
            onClick={() => onChangeViewMode('reader')}
            className={`flex items-center justify-center gap-1.5 rounded-md py-1 text-xs transition ${
              viewMode === 'reader'
                ? 'bg-zinc-800 font-medium text-zinc-100 shadow-xs'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <List className="h-3.5 w-3.5" />
            <span>阅读视图</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeViewMode('gallery')}
            className={`flex items-center justify-center gap-1.5 rounded-md py-1 text-xs transition ${
              viewMode === 'gallery'
                ? 'bg-zinc-800 font-medium text-zinc-100 shadow-xs'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            <span>画廊视图</span>
          </button>
        </div>
      </div>

      {/* Tag filter strip */}
      {allTags.length > 0 && (
        <div className="border-b border-zinc-800/80 px-2.5 py-2">
          <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-zinc-500">
            <span className="flex items-center gap-1">
              <Tag className="h-3 w-3" />
              标签过滤
            </span>
            {selectedTag && (
              <button
                type="button"
                onClick={() => onSelectTag(null)}
                className="text-amber-400 hover:underline"
              >
                清除
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            {allTags.slice(0, 12).map(([tag, count]) => (
              <button
                key={tag}
                type="button"
                onClick={() => onSelectTag(selectedTag === tag ? null : tag)}
                className={`rounded px-1.5 py-0.5 text-[11px] transition ${
                  selectedTag === tag
                    ? 'bg-amber-500 text-zinc-950 font-medium'
                    : 'bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
                }`}
              >
                #{tag} <span className="opacity-60">{count}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* File Tree or Tag Filtered List */}
      <div className="flex-1 overflow-y-auto p-2">
        {selectedTag ? (
          <div className="space-y-0.5">
            <div className="px-2 py-1 text-[11px] text-zinc-500">
              标签 #{selectedTag} ({filteredDocs.length})
            </div>
            {filteredDocs.map((doc) => (
              <button
                key={doc.docId}
                type="button"
                onClick={() => onSelectDoc(doc.docId)}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition ${
                  doc.docId === activeDocId
                    ? 'bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/30'
                    : 'text-zinc-300 hover:bg-zinc-800/70'
                }`}
              >
                {doc.kind === 'html' ? (
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                ) : (
                  <FileText className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                )}
                <span className="truncate">{doc.title}</span>
              </button>
            ))}
          </div>
        ) : tree.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-zinc-500">
            Vault 为空，拖拽或粘贴 HTML 即可入库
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

      {/* Footer count */}
      <div className="border-t border-zinc-800/80 px-3 py-1.5 text-[11px] text-zinc-500">
        共 {docs.length} 篇资料 · 拖拽 .html / .md 到窗口导入
      </div>
    </aside>
  )
}
