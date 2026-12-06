import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownAZ,
  ArrowUpDown,
  Atom,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  Columns2,
  CornerLeftUp,
  FileCode2,
  FilePlus,
  FileText,
  Filter,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  Hash,
  MoreHorizontal,
  Pencil,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import type { VaultDocSummary, VaultFileNode } from '../../../shared/types'
import type { OpenDocOptions } from '../store/useVaultStore'
import {
  buildTagTree,
  collectFolderPaths,
  countFolderDocs,
  filterTagTreeNodes,
  filterTreeNodes,
  getParentRelPath,
  matchesAllSelectedTags,
  sortTreeNodes,
  type SortMode,
  type TagTreeNode
} from '../utils/hierarchy'

interface SidebarProps {
  tree: VaultFileNode[]
  docs: VaultDocSummary[]
  activeDocId: string | null
  selectedTags: string[]
  onSelectDoc: (docId: string, options?: OpenDocOptions) => void
  onToggleTag: (tag: string) => void
  onClearTags: () => void
  onCreateFolder: (parentRelPath: string | undefined, name: string) => Promise<boolean>
  onCreateMarkdownNote: (parentRelPath: string | undefined, name: string) => Promise<boolean>
  onRenameItem: (relPath: string, newName: string) => Promise<boolean>
  onMoveItem: (sourceRelPath: string, targetDirRelPath?: string) => Promise<boolean>
  onDeleteItem: (relPath: string) => Promise<boolean>
  onOpenPasteModal: (targetDir?: string) => void
  onImportFilesDialog: (targetDir?: string) => void
}

type SidebarTab = 'folders' | 'tags'

type InlineDraft =
  | { mode: 'new-folder'; parentRelPath: string; value: string }
  | { mode: 'new-note'; parentRelPath: string; value: string }
  | { mode: 'rename'; relPath: string; value: string }

interface ContextMenuState {
  x: number
  y: number
  node: VaultFileNode | null
}

interface ConfirmDeleteState {
  relPath: string
  name: string
  isDir: boolean
}

interface DragPayload {
  relPath: string
  isDir: boolean
}

const EXPANDED_DIRS_STORAGE_KEY = 'mica.expandedDirs.v1'
const SORT_BY_STORAGE_KEY = 'mica.sortBy.v1'
const SIDEBAR_WIDTH_STORAGE_KEY = 'mica.sidebarWidth.v1'

function loadSidebarWidth(): number {
  try {
    const raw = Number(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY))
    if (Number.isFinite(raw) && raw >= 180 && raw <= 420) return raw
  } catch {
    // ignore storage errors
  }
  return 240
}

function loadExpandedDirs(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(EXPANDED_DIRS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function loadSortBy(): SortMode {
  try {
    return localStorage.getItem(SORT_BY_STORAGE_KEY) === 'updatedAt' ? 'updatedAt' : 'name'
  } catch {
    return 'name'
  }
}

function canDropOnDir(drag: DragPayload | null, targetDirRelPath: string): boolean {
  if (!drag) return false
  if (getParentRelPath(drag.relPath) === targetDirRelPath) return false
  if (!targetDirRelPath) return true
  if (drag.relPath === targetDirRelPath) return false
  if (drag.isDir && targetDirRelPath.startsWith(`${drag.relPath}/`)) return false
  return true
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

const InlineInputRow: React.FC<{
  kind: 'folder' | 'note' | 'rename'
  initialValue: string
  depth: number
  onSubmit: (value: string) => Promise<void> | void
  onCancel: () => void
}> = ({ kind, initialValue, depth, onSubmit, onCancel }) => {
  const [val, setVal] = useState(initialValue)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const doneRef = useRef(false)

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    if (initialValue) {
      const dotIdx = initialValue.lastIndexOf('.')
      if (dotIdx > 0) {
        el.setSelectionRange(0, dotIdx)
      } else {
        el.select()
      }
    }
  }, [initialValue])

  const commit = async () => {
    if (doneRef.current) return
    doneRef.current = true
    const trimmed = val.trim()
    if (!trimmed) {
      onCancel()
      return
    }
    await onSubmit(trimmed)
  }

  return (
    <div
      style={{ paddingLeft: `${8 + depth * 12}px` }}
      className="flex items-center gap-1.5 rounded-md bg-white/[0.06] py-1 pr-1.5 ring-1 ring-amber-400/50"
    >
      {kind === 'folder' ? (
        <Folder className="h-3.5 w-3.5 shrink-0 text-amber-300/80" />
      ) : kind === 'note' ? (
        <FileText className="h-3.5 w-3.5 shrink-0 text-sky-300/80" />
      ) : (
        <Pencil className="h-3 w-3 shrink-0 text-amber-300/80" />
      )}
      <input
        ref={inputRef}
        type="text"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        placeholder={
          kind === 'folder'
            ? '文件夹名称...'
            : kind === 'note'
            ? '笔记标题...'
            : '输入新名称...'
        }
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void commit()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            doneRef.current = true
            onCancel()
          }
        }}
        onBlur={() => {
          void commit()
        }}
        className="min-w-0 flex-1 bg-transparent text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none"
      />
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
  onClearTags,
  onCreateFolder,
  onCreateMarkdownNote,
  onRenameItem,
  onMoveItem,
  onDeleteItem,
  onOpenPasteModal,
  onImportFilesDialog
}) => {
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('folders')
  const [sidebarWidth, setSidebarWidth] = useState<number>(loadSidebarWidth)
  const [filterText, setFilterText] = useState('')
  const [sortBy, setSortBy] = useState<SortMode>(loadSortBy)
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>(loadExpandedDirs)
  const [expandedTags, setExpandedTags] = useState<Record<string, boolean>>({})
  const [selectedNode, setSelectedNode] = useState<VaultFileNode | null>(null)
  const [inlineDraft, setInlineDraft] = useState<InlineDraft | null>(null)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<ConfirmDeleteState | null>(null)
  const [draggingItem, setDraggingItem] = useState<DragPayload | null>(null)
  const [dropTargetDir, setDropTargetDir] = useState<string | null>(null)
  const draggingRef = useRef<DragPayload | null>(null)
  const sidebarWidthRef = useRef(sidebarWidth)
  sidebarWidthRef.current = sidebarWidth

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth))
    } catch {
      // ignore storage quota error
    }
  }, [sidebarWidth])

  const startResizeDrag = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = sidebarWidthRef.current
    document.body.classList.add('mica-resizing')

    const onMouseMove = (ev: MouseEvent) => {
      const next = Math.max(180, Math.min(420, startW + (ev.clientX - startX)))
      setSidebarWidth(next)
    }

    const onMouseUp = () => {
      document.body.classList.remove('mica-resizing')
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }

    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
  }

  useEffect(() => {
    try {
      localStorage.setItem(EXPANDED_DIRS_STORAGE_KEY, JSON.stringify(expandedDirs))
    } catch {
      // ignore storage quota error
    }
  }, [expandedDirs])

  useEffect(() => {
    try {
      localStorage.setItem(SORT_BY_STORAGE_KEY, sortBy)
    } catch {
      // ignore storage quota error
    }
  }, [sortBy])

  useEffect(() => {
    if (!contextMenu) return
    const closeMenu = () => setContextMenu(null)
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu()
    }
    window.addEventListener('mousedown', closeMenu)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', closeMenu)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [contextMenu])

  const sortedTree = useMemo(() => sortTreeNodes(tree, sortBy), [tree, sortBy])
  const visibleTree = useMemo(
    () => filterTreeNodes(sortedTree, filterText),
    [sortedTree, filterText]
  )
  const allFolderPaths = useMemo(() => collectFolderPaths(sortedTree), [sortedTree])
  const tagTree = useMemo(() => buildTagTree(docs), [docs])
  const visibleTagTree = useMemo(
    () => filterTagTreeNodes(tagTree, filterText),
    [tagTree, filterText]
  )

  const allDirsCollapsed = useMemo(() => {
    if (allFolderPaths.length === 0) return false
    return allFolderPaths.every((p) => expandedDirs[p] === false)
  }, [allFolderPaths, expandedDirs])

  const allTagPaths = useMemo(() => {
    const out: string[] = []
    const walk = (nodes: TagTreeNode[]) => {
      for (const n of nodes) {
        if (n.children.length > 0) {
          out.push(n.fullPath)
          walk(n.children)
        }
      }
    }
    walk(tagTree)
    return out
  }, [tagTree])

  const allTagsCollapsed = useMemo(() => {
    if (allTagPaths.length === 0) return false
    return allTagPaths.every((p) => expandedTags[p] === false)
  }, [allTagPaths, expandedTags])

  const filteredDocs = useMemo(() => {
    if (selectedTags.length === 0) return []
    return docs.filter((d) => matchesAllSelectedTags(d.tags, selectedTags))
  }, [docs, selectedTags])

  const isFiltering = filterText.trim().length > 0
  const isDirExpanded = (relPath: string) => isFiltering || (expandedDirs[relPath] ?? true)
  const isTagExpanded = (fullPath: string) => isFiltering || (expandedTags[fullPath] ?? true)

  const toggleDir = (relPath: string) => {
    setExpandedDirs((prev) => ({
      ...prev,
      [relPath]: !(prev[relPath] ?? true)
    }))
  }

  const toggleTagExpand = (fullPath: string) => {
    setExpandedTags((prev) => ({
      ...prev,
      [fullPath]: !(prev[fullPath] ?? true)
    }))
  }

  const handleToggleAllDirs = () => {
    if (allFolderPaths.length === 0) return
    const nextVal = allDirsCollapsed
    const nextMap: Record<string, boolean> = {}
    for (const p of allFolderPaths) nextMap[p] = nextVal
    setExpandedDirs(nextMap)
  }

  const handleToggleAllTags = () => {
    if (allTagPaths.length === 0) return
    const nextVal = allTagsCollapsed
    const nextMap: Record<string, boolean> = {}
    for (const p of allTagPaths) nextMap[p] = nextVal
    setExpandedTags(nextMap)
  }

  const startNewFolder = (parentRelPath = '') => {
    setSidebarTab('folders')
    if (parentRelPath) {
      setExpandedDirs((prev) => ({ ...prev, [parentRelPath]: true }))
    }
    setInlineDraft({ mode: 'new-folder', parentRelPath, value: '' })
  }

  const startNewNote = (parentRelPath = '') => {
    setSidebarTab('folders')
    if (parentRelPath) {
      setExpandedDirs((prev) => ({ ...prev, [parentRelPath]: true }))
    }
    setInlineDraft({ mode: 'new-note', parentRelPath, value: '' })
  }

  const startRename = (node: VaultFileNode) => {
    setInlineDraft({
      mode: 'rename',
      relPath: node.relPath,
      value: node.name
    })
  }

  const openContextMenuAt = (x: number, y: number, node: VaultFileNode | null) => {
    const clampedX = Math.min(x, window.innerWidth - 196)
    const clampedY = Math.min(y, window.innerHeight - 290)
    setContextMenu({
      x: Math.max(8, clampedX),
      y: Math.max(8, clampedY),
      node
    })
  }

  const clearDragState = () => {
    draggingRef.current = null
    setDraggingItem(null)
    setDropTargetDir(null)
  }

  const renderTreeNodes = (nodes: VaultFileNode[], depth: number): React.ReactNode => {
    return nodes.map((node) => {
      if (inlineDraft?.mode === 'rename' && inlineDraft.relPath === node.relPath) {
        return (
          <InlineInputRow
            key={`rename:${node.relPath}`}
            kind="rename"
            initialValue={inlineDraft.value}
            depth={depth}
            onCancel={() => setInlineDraft(null)}
            onSubmit={async (nextName) => {
              await onRenameItem(node.relPath, nextName)
              setInlineDraft(null)
            }}
          />
        )
      }

      if (node.type === 'dir') {
        const expanded = isDirExpanded(node.relPath)
        const docCount = countFolderDocs(node)
        const isDropHover = dropTargetDir === node.relPath
        const showInlineChild =
          inlineDraft &&
          (inlineDraft.mode === 'new-folder' || inlineDraft.mode === 'new-note') &&
          inlineDraft.parentRelPath === node.relPath

        return (
          <div key={node.id}>
            <div
              draggable
              onDragStart={(e) => {
                e.stopPropagation()
                e.dataTransfer.setData('application/x-mica-node', node.relPath)
                e.dataTransfer.effectAllowed = 'move'
                const payload: DragPayload = { relPath: node.relPath, isDir: true }
                draggingRef.current = payload
                requestAnimationFrame(() => setDraggingItem(payload))
              }}
              onDragEnd={() => clearDragState()}
              onDragOver={(e) => {
                if (canDropOnDir(draggingRef.current, node.relPath)) {
                  e.preventDefault()
                  e.stopPropagation()
                  e.dataTransfer.dropEffect = 'move'
                  if (dropTargetDir !== node.relPath) setDropTargetDir(node.relPath)
                }
              }}
              onDragLeave={(e) => {
                if (dropTargetDir === node.relPath && !e.currentTarget.contains(e.relatedTarget as Node)) {
                  setDropTargetDir(null)
                }
              }}
              onDrop={(e) => {
                const drag = draggingRef.current
                const src = drag?.relPath || e.dataTransfer.getData('application/x-mica-node')
                if (src && canDropOnDir({ relPath: src, isDir: drag?.isDir ?? true }, node.relPath)) {
                  e.preventDefault()
                  e.stopPropagation()
                  clearDragState()
                  void onMoveItem(src, node.relPath)
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                openContextMenuAt(e.clientX, e.clientY, node)
              }}
              style={{ paddingLeft: `${6 + depth * 12}px` }}
              className={`group flex h-7 w-full items-center gap-1 rounded-md pr-1 text-xs transition-colors ${
                isDropHover
                  ? 'bg-amber-400/15 text-amber-200 ring-1 ring-amber-400/45'
                  : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  setSelectedNode(node)
                  toggleDir(node.relPath)
                }}
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left"
                title={node.relPath}
              >
                {expanded ? (
                  <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
                ) : (
                  <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
                )}
                {expanded ? (
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400/70" />
                ) : (
                  <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                )}
                <span className="truncate font-medium text-zinc-300/90">{node.name}</span>
              </button>
              <div className="relative flex h-5 w-5 shrink-0 items-center justify-center">
                <span className="pointer-events-none text-[10px] text-zinc-600 tabular-nums transition-opacity group-hover:opacity-0">
                  {docCount}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    const rect = e.currentTarget.getBoundingClientRect()
                    openContextMenuAt(rect.right - 4, rect.bottom + 4, node)
                  }}
                  className="pointer-events-none absolute inset-0 flex items-center justify-center rounded text-zinc-500 opacity-0 transition-opacity hover:bg-white/[0.08] hover:text-zinc-200 group-hover:pointer-events-auto group-hover:opacity-100"
                  title="目录操作"
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {expanded && (
              <div
                style={{ marginLeft: `${12 + depth * 12}px` }}
                className="border-l border-white/[0.06] pl-1"
              >
                {showInlineChild && (
                  <div className="my-0.5">
                    <InlineInputRow
                      kind={inlineDraft.mode === 'new-folder' ? 'folder' : 'note'}
                      initialValue={inlineDraft.value}
                      depth={0}
                      onCancel={() => setInlineDraft(null)}
                      onSubmit={async (name) => {
                        if (inlineDraft.mode === 'new-folder') {
                          await onCreateFolder(inlineDraft.parentRelPath, name)
                        } else {
                          await onCreateMarkdownNote(inlineDraft.parentRelPath, name)
                        }
                        setInlineDraft(null)
                      }}
                    />
                  </div>
                )}
                {node.children && node.children.length > 0 ? (
                  renderTreeNodes(node.children, 0)
                ) : !showInlineChild ? (
                  <div className="px-3 py-1 text-[11px] text-zinc-600 italic">空文件夹</div>
                ) : null}
              </div>
            )}
          </div>
        )
      }

      const isActive = node.docId === activeDocId

      return (
        <div
          key={node.id}
          draggable
          onDragStart={(e) => {
            e.stopPropagation()
            e.dataTransfer.setData('application/x-mica-node', node.relPath)
            e.dataTransfer.effectAllowed = 'move'
            const payload: DragPayload = { relPath: node.relPath, isDir: false }
            draggingRef.current = payload
            requestAnimationFrame(() => setDraggingItem(payload))
          }}
          onDragEnd={() => clearDragState()}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            openContextMenuAt(e.clientX, e.clientY, node)
          }}
          style={{ paddingLeft: `${8 + depth * 12}px` }}
          className={`group relative flex h-7 w-full items-center gap-1 rounded-md pr-1 text-xs transition-colors ${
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
            onClick={(e) => {
              setSelectedNode(node)
              if (node.docId) {
                onSelectDoc(node.docId, { splitRight: e.ctrlKey || e.metaKey })
              }
            }}
            onDoubleClick={(e) => {
              e.stopPropagation()
              startRename(node)
            }}
            className="flex h-full min-w-0 flex-1 items-center gap-2 pl-1 text-left"
            title={`${node.relPath}（拖拽可移动 · Ctrl+点击右侧分屏）`}
          >
            <DocIcon kind={node.type} active={isActive} />
            <span className="flex-1 truncate">{node.title || node.name}</span>
          </button>
          {node.hasNote && (
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400/75 transition-opacity group-hover:opacity-0"
              title="包含伴随笔记"
            />
          )}
          <div className="pointer-events-none flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100">
            {node.docId && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onSelectDoc(node.docId!, { splitRight: true })
                }}
                className="rounded p-0.5 text-zinc-400 hover:bg-white/[0.08] hover:text-amber-300"
                title="在右侧分屏打开"
              >
                <Columns2 className="h-3 w-3" />
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                const rect = e.currentTarget.getBoundingClientRect()
                openContextMenuAt(rect.right - 4, rect.bottom + 4, node)
              }}
              className="rounded p-0.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200"
              title="更多操作"
            >
              <MoreHorizontal className="h-3 w-3" />
            </button>
          </div>
        </div>
      )
    })
  }

  const renderTagTreeNodes = (nodes: TagTreeNode[], depth: number): React.ReactNode => {
    return nodes.map((node) => {
      const hasChildren = node.children.length > 0
      const expanded = isTagExpanded(node.fullPath)
      const active = selectedTags.includes(node.fullPath)

      return (
        <div key={node.fullPath}>
          <div
            style={{ paddingLeft: `${6 + depth * 12}px` }}
            className={`group flex h-7 w-full items-center gap-1 rounded-md pr-1.5 text-xs transition-colors ${
              active
                ? 'bg-amber-400/15 font-medium text-amber-200 ring-1 ring-amber-400/35'
                : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
            }`}
          >
            {hasChildren ? (
              <button
                type="button"
                onClick={() => toggleTagExpand(node.fullPath)}
                className="rounded p-0.5 text-zinc-500 hover:text-zinc-200"
                title={expanded ? '折叠子标签' : '展开子标签'}
              >
                {expanded ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
              </button>
            ) : (
              <span className="w-4 shrink-0" />
            )}

            <button
              type="button"
              onClick={() => onToggleTag(node.fullPath)}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              title={`#${node.fullPath}（点击筛选）`}
            >
              <Hash
                className={`h-3 w-3 shrink-0 ${
                  active ? 'text-amber-300' : 'text-zinc-500 group-hover:text-zinc-300'
                }`}
              />
              <span className="truncate">{node.segment}</span>
            </button>

            <span
              className={`rounded px-1 text-[10px] tabular-nums ${
                active ? 'text-amber-300' : 'text-zinc-600'
              }`}
            >
              {node.docCount}
            </span>
          </div>

          {hasChildren && expanded && (
            <div
              style={{ marginLeft: `${13 + depth * 12}px` }}
              className="border-l border-white/[0.06] pl-1"
            >
              {renderTagTreeNodes(node.children, 0)}
            </div>
          )}
        </div>
      )
    })
  }

  return (
    <aside
      tabIndex={0}
      style={{ width: sidebarWidth }}
      onKeyDown={(e) => {
        const target = e.target as HTMLElement | null
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
        if (inlineDraft || confirmDelete) return
        if (!selectedNode) return
        if (e.key === 'F2') {
          e.preventDefault()
          startRename(selectedNode)
        } else if (e.key === 'Delete') {
          e.preventDefault()
          setConfirmDelete({
            relPath: selectedNode.relPath,
            name: selectedNode.title || selectedNode.name,
            isDir: selectedNode.type === 'dir'
          })
        }
      }}
      className="relative flex h-full shrink-0 flex-col border-r border-white/[0.06] bg-[#121215] focus:outline-none"
    >
      {/* Compact Header: Mode Switch + Actions */}
      <div className="flex h-9 items-center justify-between border-b border-white/[0.06] px-2">
        <div className="flex items-center rounded-md bg-white/[0.04] p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setSidebarTab('folders')}
            className={`rounded px-2 py-0.5 transition ${
              sidebarTab === 'folders'
                ? 'bg-white/[0.1] font-medium text-zinc-100'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            目录
          </button>
          <button
            type="button"
            onClick={() => setSidebarTab('tags')}
            className={`rounded px-2 py-0.5 transition ${
              sidebarTab === 'tags'
                ? 'bg-white/[0.1] font-medium text-zinc-100'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            标签
          </button>
        </div>

        {sidebarTab === 'folders' ? (
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => startNewFolder('')}
              className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
              title="新建文件夹"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => startNewNote('')}
              className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
              title="新建 Markdown 笔记"
            >
              <FilePlus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setSortBy((s) => (s === 'name' ? 'updatedAt' : 'name'))}
              className={`flex h-6 w-6 items-center justify-center rounded transition hover:bg-white/[0.06] ${
                sortBy === 'updatedAt'
                  ? 'text-amber-300'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
              title={sortBy === 'name' ? '当前：按名称排序（点击切换为修改时间）' : '当前：按最近修改排序（点击切换为名称）'}
            >
              {sortBy === 'name' ? (
                <ArrowDownAZ className="h-3.5 w-3.5" />
              ) : (
                <Clock className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={handleToggleAllDirs}
              className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
              title={allDirsCollapsed ? '全部展开' : '全部折叠'}
            >
              {allDirsCollapsed ? (
                <ChevronsUpDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronsDownUp className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            {selectedTags.length > 0 && (
              <button
                type="button"
                onClick={onClearTags}
                className="rounded px-1.5 py-0.5 text-[11px] text-amber-400/90 hover:bg-amber-400/10 hover:text-amber-300"
              >
                清除 ({selectedTags.length})
              </button>
            )}
            <button
              type="button"
              onClick={handleToggleAllTags}
              className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
              title={allTagsCollapsed ? '展开全部标签' : '折叠全部标签'}
            >
              {allTagsCollapsed ? (
                <ChevronsUpDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronsDownUp className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        )}
      </div>

      {/* Compact Quick Filter Strip */}
      <div className="border-b border-white/[0.05] px-2 py-1.5">
        <div className="relative flex items-center">
          <Filter className="pointer-events-none absolute left-2 h-3 w-3 text-zinc-500" />
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={sidebarTab === 'folders' ? '快速过滤目录或文件...' : '快速过滤嵌套标签...'}
            className="w-full rounded-md border border-white/[0.06] bg-[#16161a] py-1 pr-6 pl-6.5 text-[11.5px] text-zinc-200 placeholder-zinc-600 focus:border-amber-400/50 focus:outline-none"
          />
          {filterText && (
            <button
              type="button"
              onClick={() => setFilterText('')}
              className="absolute right-1.5 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
              title="清除过滤"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      <div
        className="flex flex-1 flex-col overflow-y-auto px-2 py-2"
        onContextMenu={(e) => {
          if (sidebarTab === 'folders') {
            e.preventDefault()
            openContextMenuAt(e.clientX, e.clientY, null)
          }
        }}
      >
        {sidebarTab === 'folders' ? (
          <>
            {inlineDraft &&
              (inlineDraft.mode === 'new-folder' || inlineDraft.mode === 'new-note') &&
              inlineDraft.parentRelPath === '' && (
                <div className="mb-1">
                  <InlineInputRow
                    kind={inlineDraft.mode === 'new-folder' ? 'folder' : 'note'}
                    initialValue={inlineDraft.value}
                    depth={0}
                    onCancel={() => setInlineDraft(null)}
                    onSubmit={async (name) => {
                      if (inlineDraft.mode === 'new-folder') {
                        await onCreateFolder(undefined, name)
                      } else {
                        await onCreateMarkdownNote(undefined, name)
                      }
                      setInlineDraft(null)
                    }}
                  />
                </div>
              )}

            {visibleTree.length === 0 ? (
              <div className="px-3 py-10 text-center text-xs text-zinc-500">
                {isFiltering ? '未找到匹配的文件或目录' : 'Vault 为空，新建目录、笔记或拖放文件入库'}
              </div>
            ) : (
              <div className="space-y-0.5">{renderTreeNodes(visibleTree, 0)}</div>
            )}

            {/* Root Dropzone when dragging nested items */}
            {draggingItem && getParentRelPath(draggingItem.relPath) !== '' && (
              <div
                onDragOver={(e) => {
                  if (canDropOnDir(draggingRef.current, '')) {
                    e.preventDefault()
                    e.stopPropagation()
                    e.dataTransfer.dropEffect = 'move'
                    if (dropTargetDir !== '__ROOT__') setDropTargetDir('__ROOT__')
                  }
                }}
                onDragLeave={() => {
                  if (dropTargetDir === '__ROOT__') setDropTargetDir(null)
                }}
                onDrop={(e) => {
                  const drag = draggingRef.current
                  const src = drag?.relPath || e.dataTransfer.getData('application/x-mica-node')
                  if (src && canDropOnDir({ relPath: src, isDir: drag?.isDir ?? false }, '')) {
                    e.preventDefault()
                    e.stopPropagation()
                    clearDragState()
                    void onMoveItem(src, undefined)
                  }
                }}
                className={`mt-3 flex items-center justify-center gap-1.5 rounded-lg border border-dashed py-2.5 text-[11px] transition ${
                  dropTargetDir === '__ROOT__'
                    ? 'border-amber-400/70 bg-amber-400/12 text-amber-200'
                    : 'border-white/[0.12] text-zinc-500'
                }`}
              >
                <CornerLeftUp className="h-3.5 w-3.5" />
                <span>拖至此处移回根目录</span>
              </div>
            )}
          </>
        ) : (
          <div className="flex flex-1 flex-col">
            {tagTree.length === 0 ? (
              <div className="px-3 py-10 text-center text-xs leading-relaxed text-zinc-500">
                暂无标签。可在文档工具栏的「标签」中设置，或在 Markdown 笔记中写入{' '}
                <code className="rounded bg-white/[0.06] px-1 py-0.5 text-[11px] text-amber-300">
                  #AI/Transformer
                </code>{' '}
                创建多级嵌套标签。
              </div>
            ) : (
              <>
                <div className="space-y-0.5">
                  {visibleTagTree.length === 0 ? (
                    <div className="px-3 py-6 text-center text-xs text-zinc-500">
                      未找到匹配的标签
                    </div>
                  ) : (
                    renderTagTreeNodes(visibleTagTree, 0)
                  )}
                </div>

                {selectedTags.length > 0 && (
                  <div className="mt-3 border-t border-white/[0.06] pt-2.5">
                    <div className="mb-1.5 flex items-center justify-between px-1.5 text-[10.5px] font-medium tracking-wide text-zinc-500">
                      <span>匹配文档 ({filteredDocs.length})</span>
                      <span className="truncate text-amber-400/80">
                        {selectedTags.map((t) => `#${t}`).join(' + ')}
                      </span>
                    </div>
                    {filteredDocs.length === 0 ? (
                      <div className="px-2 py-3 text-center text-[11px] text-zinc-600">
                        无同时满足所选标签的文档
                      </div>
                    ) : (
                      <div className="space-y-0.5">
                        {filteredDocs.map((doc) => {
                          const active = doc.docId === activeDocId
                          return (
                            <div
                              key={doc.docId}
                              className={`group relative flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-xs transition-colors ${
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
                                className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
                                title={doc.relPath}
                              >
                                <DocIcon kind={doc.kind} active={active} />
                                <span className="truncate">{doc.title}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => onSelectDoc(doc.docId, { splitRight: true })}
                                className="pointer-events-none shrink-0 rounded p-0.5 text-zinc-400 opacity-0 transition-opacity hover:bg-white/[0.08] hover:text-amber-300 group-hover:pointer-events-auto group-hover:opacity-100"
                                title="在右侧分屏打开"
                              >
                                <Columns2 className="h-3 w-3" />
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Minimal Footer */}
      <div className="flex items-center justify-between border-t border-white/[0.05] px-3 py-1.5 text-[10.5px] text-zinc-500">
        <span>
          {docs.length} 篇资料 · {allFolderPaths.length} 个目录
        </span>
        <span className="inline-flex items-center gap-1 text-zinc-600" title="切换排序">
          <ArrowUpDown className="h-2.5 w-2.5" />
          {sortBy === 'name' ? '名称' : '时间'}
        </span>
      </div>

      {/* Context Menu */}
      {contextMenu && (
        <div
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-50 w-44 rounded-lg border border-white/[0.1] bg-[#1c1c21] p-1 text-xs text-zinc-200 shadow-2xl"
        >
          {contextMenu.node === null ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null)
                  startNewFolder('')
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
              >
                <FolderPlus className="h-3.5 w-3.5 text-amber-300/80" />
                <span>新建文件夹</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null)
                  startNewNote('')
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
              >
                <FilePlus className="h-3.5 w-3.5 text-sky-300/80" />
                <span>新建 Markdown 笔记</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null)
                  onOpenPasteModal(undefined)
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
              >
                <FileCode2 className="h-3.5 w-3.5 text-zinc-400" />
                <span>粘贴源码入库</span>
              </button>
            </>
          ) : contextMenu.node.type === 'dir' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.node!
                  setContextMenu(null)
                  startNewFolder(target.relPath)
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
              >
                <FolderPlus className="h-3.5 w-3.5 text-amber-300/80" />
                <span>新建子文件夹</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.node!
                  setContextMenu(null)
                  startNewNote(target.relPath)
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
              >
                <FilePlus className="h-3.5 w-3.5 text-sky-300/80" />
                <span>在此新建笔记</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.node!
                  setContextMenu(null)
                  onOpenPasteModal(target.relPath)
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
              >
                <FileCode2 className="h-3.5 w-3.5 text-zinc-400" />
                <span>粘贴源码到此目录</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.node!
                  setContextMenu(null)
                  onImportFilesDialog(target.relPath)
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
              >
                <Upload className="h-3.5 w-3.5 text-zinc-400" />
                <span>导入文件到此目录</span>
              </button>
              <div className="my-1 border-t border-white/[0.06]" />
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.node!
                  setContextMenu(null)
                  void window.mica.revealInExplorer(target.relPath)
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
              >
                <FolderSearch className="h-3.5 w-3.5 text-zinc-400" />
                <span>在资源管理器中显示</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.node!
                  setContextMenu(null)
                  startRename(target)
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
              >
                <Pencil className="h-3.5 w-3.5 text-zinc-400" />
                <span>重命名</span>
              </button>
              {getParentRelPath(contextMenu.node.relPath) !== '' && (
                <button
                  type="button"
                  onClick={() => {
                    const target = contextMenu.node!
                    setContextMenu(null)
                    void onMoveItem(target.relPath, undefined)
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
                >
                  <CornerLeftUp className="h-3.5 w-3.5 text-zinc-400" />
                  <span>移动到根目录</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.node!
                  setContextMenu(null)
                  setConfirmDelete({
                    relPath: target.relPath,
                    name: target.name,
                    isDir: true
                  })
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-rose-300 hover:bg-rose-500/15"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除文件夹</span>
              </button>
            </>
          ) : (
            <>
              {contextMenu.node.docId && (
                <button
                  type="button"
                  onClick={() => {
                    const docId = contextMenu.node!.docId!
                    setContextMenu(null)
                    onSelectDoc(docId, { splitRight: true })
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
                >
                  <Columns2 className="h-3.5 w-3.5 text-zinc-400" />
                  <span>在右侧分屏打开</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.node!
                  setContextMenu(null)
                  void window.mica.revealInExplorer(target.relPath)
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
              >
                <FolderSearch className="h-3.5 w-3.5 text-zinc-400" />
                <span>在资源管理器中显示</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.node!
                  setContextMenu(null)
                  startRename(target)
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
              >
                <Pencil className="h-3.5 w-3.5 text-zinc-400" />
                <span>重命名</span>
              </button>
              {getParentRelPath(contextMenu.node.relPath) !== '' && (
                <button
                  type="button"
                  onClick={() => {
                    const target = contextMenu.node!
                    setContextMenu(null)
                    void onMoveItem(target.relPath, undefined)
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-white/[0.07]"
                >
                  <CornerLeftUp className="h-3.5 w-3.5 text-zinc-400" />
                  <span>移动到根目录</span>
                </button>
              )}
              <div className="my-1 border-t border-white/[0.06]" />
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.node!
                  setContextMenu(null)
                  setConfirmDelete({
                    relPath: target.relPath,
                    name: target.title || target.name,
                    isDir: false
                  })
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-rose-300 hover:bg-rose-500/15"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除文档</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Confirm Delete Modal */}
      {confirmDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={() => setConfirmDelete(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-xl border border-white/[0.1] bg-[#1c1c21] p-5 shadow-2xl"
          >
            <h3 className="text-sm font-semibold text-zinc-100">
              {confirmDelete.isDir ? '删除文件夹？' : '删除文档？'}
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-zinc-400">
              确定要永久删除{' '}
              <span className="font-medium text-zinc-200">{confirmDelete.name}</span> 吗？
              {confirmDelete.isDir
                ? '该文件夹及内部所有文件和关联伴随数据都将被删除且无法撤销。'
                : '对应的交互文档及伴随元数据（.mica.json / .note.md）将一并移除。'}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="rounded-lg px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/[0.06]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={async () => {
                  const path = confirmDelete.relPath
                  setConfirmDelete(null)
                  await onDeleteItem(path)
                }}
                className="rounded-lg bg-rose-500 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-rose-400"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Drag-to-resize right edge handle */}
      <div
        onMouseDown={startResizeDrag}
        className="absolute top-0 right-0 bottom-0 z-20 w-1 cursor-col-resize bg-transparent transition hover:bg-amber-400/40"
        title="拖拽调整侧边栏宽度"
      />
    </aside>
  )
}
