import React, { useMemo, useState } from 'react'
import {
  Atom,
  ChevronDown,
  ChevronRight,
  Code2,
  Columns2,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  LayoutGrid,
  Plus,
  Search,
  Sparkles,
  Tag
} from 'lucide-react'
import type { VaultDocSummary, VaultFileNode } from '../../../shared/types'
import type { OpenDocOptions } from '../store/useVaultStore'

interface SidebarProps {
  vaultName: string
  tree: VaultFileNode[]
  docs: VaultDocSummary[]
  activeDocId: string | null
  selectedTags: string[]
  onSelectDoc: (docId: string, options?: OpenDocOptions) => void
  onOpenGallery: () => void
  onToggleTag: (tag: string) => void
  onClearTags: () => void
  onOpenVaultDialog: () => void
  onImportFilesDialog: () => void
  onOpenPasteModal: () => void
  onOpenSearchModal: () => void
}

const DocIcon: React.FC<{ kind: 'html' | 'jsx' | 'markdown'; active: boolean }> = ({
  kind,
  active
}) => {
  if (kind === 'jsx') {
    return (
      <Atom
        className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-indigo-300' : 'text-indigo-400/90'}`}
      />
    )
  }
  if (kind === 'html') {
    return (
      <FileCode2
        className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-amber-300' : 'text-amber-400/80'}`}
      />
    )
  }
  return (
    <FileText
      className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-sky-300' : 'text-sky-400/80'}`}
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

  return (
    <div
      style={{ paddingLeft: `${10 + depth * 12}px` }}
      className={`group flex w-full items-center gap-1.5 rounded-md pr-1.5 text-xs transition ${
        isActive
          ? 'bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/30'
          : 'text-zinc-300 hover:bg-zinc-800/70 hover:text-zinc-100'
      }`}
    >
      <button
        type="button"
        onClick={(e) =>
          node.docId &&
          onSelectDoc(node.docId, { splitRight: e.ctrlKey || e.metaKey })
        }
        className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left"
        title={`${node.relPath}（Ctrl+点击 在右侧分屏打开）`}
      >
        <DocIcon kind={node.type} active={isActive} />
        <span className="flex-1 truncate">{node.title || node.name}</span>
      </button>
      {node.hasNote && (
        <span
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400/80"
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
          className="hidden shrink-0 rounded p-0.5 text-zinc-400 hover:bg-zinc-700 hover:text-amber-300 group-hover:block"
          title="在右侧分屏打开"
        >
          <Columns2 className="h-3 w-3" />
        </button>
      )}
    </div>
  )
}

export const Sidebar: React.FC<SidebarProps> = ({
  vaultName,
  tree,
  docs,
  activeDocId,
  selectedTags,
  onSelectDoc,
  onOpenGallery,
  onToggleTag,
  onClearTags,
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
    if (selectedTags.length === 0) return []
    return docs.filter((d) => selectedTags.every((t) => d.tags.includes(t)))
  }, [docs, selectedTags])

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
            title="粘贴 HTML 或 React JSX/TSX 源码 (Ctrl+Shift+V)"
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>粘贴源码</span>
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

        <button
          type="button"
          onClick={onOpenGallery}
          className="flex w-full items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900/70 px-2.5 py-1.5 text-xs text-zinc-300 transition hover:border-amber-500/40 hover:bg-zinc-900"
        >
          <span className="flex items-center gap-1.5">
            <LayoutGrid className="h-3.5 w-3.5 text-amber-400" />
            <span>打开知识库画廊</span>
          </span>
          <kbd className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-500">
            Ctrl+G
          </kbd>
        </button>
      </div>

      {/* Multi-Tag Filter Strip */}
      {allTags.length > 0 && (
        <div className="border-b border-zinc-800/80 px-2.5 py-2">
          <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-zinc-500">
            <span className="flex items-center gap-1">
              <Tag className="h-3 w-3" />
              标签过滤（支持多选）
            </span>
            {selectedTags.length > 0 && (
              <button
                type="button"
                onClick={onClearTags}
                className="text-amber-400 hover:underline"
              >
                清除 ({selectedTags.length})
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            {allTags.slice(0, 14).map(([tag, count]) => {
              const active = selectedTags.includes(tag)
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => onToggleTag(tag)}
                  className={`rounded px-1.5 py-0.5 text-[11px] transition ${
                    active
                      ? 'bg-amber-500 font-medium text-zinc-950'
                      : 'bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
                  }`}
                >
                  #{tag} <span className="opacity-60">{count}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* File Tree or Tag Filtered List */}
      <div className="flex-1 overflow-y-auto p-2">
        {selectedTags.length > 0 ? (
          <div className="space-y-0.5">
            <div className="px-2 py-1 text-[11px] text-zinc-500">
              交集匹配 ({filteredDocs.length})
            </div>
            {filteredDocs.map((doc) => {
              const active = doc.docId === activeDocId
              return (
                <div
                  key={doc.docId}
                  className={`group flex w-full items-center gap-1.5 rounded-md px-2 text-xs transition ${
                    active
                      ? 'bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/30'
                      : 'text-zinc-300 hover:bg-zinc-800/70'
                  }`}
                >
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
                    className="hidden shrink-0 rounded p-0.5 text-zinc-400 hover:bg-zinc-700 hover:text-amber-300 group-hover:block"
                    title="在右侧分屏打开"
                  >
                    <Columns2 className="h-3 w-3" />
                  </button>
                </div>
              )
            })}
          </div>
        ) : tree.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-zinc-500">
            Vault 为空，拖拽或粘贴 HTML / JSX 即可入库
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

      {/* Footer shortcuts hint */}
      <div className="border-t border-zinc-800/80 px-3 py-1.5 text-[10px] text-zinc-500">
        共 {docs.length} 篇资料 · Ctrl+B 折叠 · 拖放入库
      </div>
    </aside>
  )
}
