import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Atom, Clock, Columns2, FileCode2, FileText, Search, X } from 'lucide-react'
import type { DocKind, SearchResultItem } from '../../../shared/types'
import { useVaultStore, type OpenDocOptions } from '../store/useVaultStore'
import { matchesTagPrefix } from '../utils/hierarchy'

interface SearchModalProps {
  open: boolean
  onClose: () => void
  onSelectDoc: (
    docId: string,
    options?: OpenDocOptions & { highlightQuery?: string }
  ) => void
}

interface ParsedQuery {
  textQuery: string
  tagFilters: string[]
  dirFilters: string[]
  kindFilter: DocKind | null
}

function parseSearchQuery(raw: string): ParsedQuery {
  const tokens = raw.trim().split(/\s+/).filter(Boolean)
  const tagFilters: string[] = []
  const dirFilters: string[] = []
  let kindFilter: DocKind | null = null
  const textParts: string[] = []

  for (const tok of tokens) {
    const lower = tok.toLowerCase()
    if (lower.startsWith('tag:') && tok.length > 4) {
      tagFilters.push(tok.slice(4).replace(/^#/, '').toLowerCase())
    } else if (lower.startsWith('dir:') && tok.length > 4) {
      dirFilters.push(tok.slice(4).replace(/^\/+/, '').toLowerCase())
    } else if (lower.startsWith('kind:') && tok.length > 5) {
      const val = lower.slice(5)
      if (val === 'html' || val === 'htm') kindFilter = 'html'
      else if (val === 'jsx' || val === 'tsx' || val === 'react') kindFilter = 'jsx'
      else if (val === 'md' || val === 'markdown') kindFilter = 'markdown'
    } else {
      textParts.push(tok)
    }
  }

  return {
    textQuery: textParts.join(' '),
    tagFilters,
    dirFilters,
    kindFilter
  }
}

export const SearchModal: React.FC<SearchModalProps> = ({ open, onClose, onSelectDoc }) => {
  const snapshot = useVaultStore((s) => s.snapshot)
  const recentDocIds = useVaultStore((s) => s.recentDocIds)

  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResultItem[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [searching, setSearching] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const parsed = useMemo(() => parseSearchQuery(query), [query])
  const hasFilters =
    parsed.tagFilters.length > 0 || parsed.dirFilters.length > 0 || parsed.kindFilter !== null

  const recentItems = useMemo<SearchResultItem[]>(() => {
    const docs = snapshot?.docs ?? []
    const docById = new Map(docs.map((d) => [d.docId, d]))
    const picked = recentDocIds
      .map((id) => docById.get(id))
      .filter((d): d is NonNullable<typeof d> => Boolean(d))
    const list = picked.length > 0 ? picked : docs.slice(0, 6)
    return list.map((d) => ({
      docId: d.docId,
      relPath: d.relPath,
      title: d.title,
      kind: d.kind,
      snippet: d.prompt || (d.hasNote ? '包含伴随笔记' : ''),
      tags: d.tags,
      score: 0
    }))
  }, [snapshot?.docs, recentDocIds])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setResults([])
    setSelectedIndex(0)
    setTimeout(() => inputRef.current?.focus(), 20)
  }, [open])

  useEffect(() => {
    if (!open) return
    const trimmed = query.trim()
    if (!trimmed) {
      setResults([])
      setSearching(false)
      return
    }

    const matchesStructuredFilters = (item: {
      relPath: string
      kind: DocKind
      tags: string[]
    }) => {
      if (parsed.kindFilter && item.kind !== parsed.kindFilter) return false
      if (
        parsed.dirFilters.length > 0 &&
        !parsed.dirFilters.every((dir) => item.relPath.toLowerCase().includes(dir))
      ) {
        return false
      }
      if (
        parsed.tagFilters.length > 0 &&
        !parsed.tagFilters.every((tf) =>
          matchesTagPrefix(
            item.tags.map((t) => t.toLowerCase()),
            tf
          )
        )
      ) {
        return false
      }
      return true
    }

    if (!parsed.textQuery && hasFilters) {
      const docs = snapshot?.docs ?? []
      const filtered: SearchResultItem[] = docs
        .filter(matchesStructuredFilters)
        .slice(0, 30)
        .map((d) => ({
          docId: d.docId,
          relPath: d.relPath,
          title: d.title,
          kind: d.kind,
          snippet: d.prompt || '',
          tags: d.tags,
          score: 0
        }))
      setResults(filtered)
      setSelectedIndex(0)
      setSearching(false)
      return
    }

    let cancelled = false
    setSearching(true)
    const timer = setTimeout(async () => {
      try {
        const items = await window.mica.search(parsed.textQuery)
        if (!cancelled) {
          setResults(hasFilters ? items.filter(matchesStructuredFilters) : items)
          setSelectedIndex(0)
          setSearching(false)
        }
      } catch {
        if (!cancelled) setSearching(false)
      }
    }, 120)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, parsed, hasFilters, open, snapshot?.docs])

  if (!open) return null

  const activeList = query.trim() ? results : recentItems

  const triggerSelect = (item: SearchResultItem, splitRight: boolean) => {
    onSelectDoc(item.docId, {
      splitRight,
      highlightQuery: parsed.textQuery || undefined
    })
    onClose()
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedIndex((prev) =>
        activeList.length > 0 ? (prev + 1) % activeList.length : 0
      )
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedIndex((prev) =>
        activeList.length > 0 ? (prev - 1 + activeList.length) % activeList.length : 0
      )
    } else if (e.key === 'Enter' && activeList[selectedIndex]) {
      e.preventDefault()
      triggerSelect(activeList[selectedIndex], e.ctrlKey || e.metaKey)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 pt-20 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl overflow-hidden rounded-xl border border-white/[0.1] bg-[#1c1c21] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-3 border-b border-white/[0.07] px-4 py-3">
          <Search className="h-4 w-4 text-amber-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="检索正文、批注、笔记与 Prompt（支持 tag:AI dir:算法 kind:jsx）..."
            className="flex-1 bg-transparent text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Syntax helper strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.05] bg-[#16161a]/70 px-4 py-1.5 text-[10.5px] text-zinc-500">
          <div className="flex items-center gap-2">
            <span>过滤语法：</span>
            <code className="rounded bg-white/[0.05] px-1 text-zinc-300">tag:AI</code>
            <code className="rounded bg-white/[0.05] px-1 text-zinc-300">dir:算法</code>
            <code className="rounded bg-white/[0.05] px-1 text-zinc-300">kind:jsx</code>
          </div>
          <span>Enter 打开 · Ctrl+Enter 右侧分屏</span>
        </div>

        <div className="max-h-96 overflow-y-auto p-2">
          {!query.trim() ? (
            recentItems.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-zinc-500">
                输入关键词检索 Vault，使用 ↑ ↓ 选择，Enter 直达文档，Esc 关闭
              </div>
            ) : (
              <div>
                <div className="mb-1 flex items-center gap-1.5 px-2.5 pt-1 text-[10.5px] font-medium text-zinc-500">
                  <Clock className="h-3 w-3" />
                  <span>{recentDocIds.length > 0 ? '最近打开' : '快速跳转'}</span>
                </div>
                <ul className="space-y-1">
                  {recentItems.map((item, idx) => {
                    const active = idx === selectedIndex
                    return (
                      <li key={item.docId}>
                        <div
                          className={`group flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition ${
                            active
                              ? 'bg-amber-500/15 ring-1 ring-amber-500/40'
                              : 'hover:bg-zinc-800/80'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={(e) => triggerSelect(item, e.ctrlKey || e.metaKey)}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            {item.kind === 'jsx' ? (
                              <Atom className="h-4 w-4 shrink-0 text-indigo-400" />
                            ) : item.kind === 'html' ? (
                              <FileCode2 className="h-4 w-4 shrink-0 text-amber-400" />
                            ) : (
                              <FileText className="h-4 w-4 shrink-0 text-sky-400" />
                            )}
                            <span className="truncate text-xs font-medium text-zinc-100">
                              {item.title}
                            </span>
                            <span className="ml-auto truncate text-[11px] text-zinc-500">
                              {item.relPath}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => triggerSelect(item, true)}
                            className="hidden rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-amber-300 group-hover:block"
                            title="在右侧分屏打开"
                          >
                            <Columns2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )
          ) : searching ? (
            <div className="px-4 py-8 text-center text-xs text-zinc-400">正在检索...</div>
          ) : results.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-zinc-500">
              未找到匹配「{query}」的资料
            </div>
          ) : (
            <ul className="space-y-1">
              {results.map((item, idx) => {
                const active = idx === selectedIndex
                return (
                  <li key={item.docId}>
                    <div
                      className={`group flex w-full items-start gap-2 rounded-lg px-3 py-2.5 text-left transition ${
                        active ? 'bg-amber-500/15 ring-1 ring-amber-500/40' : 'hover:bg-zinc-800/80'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={(e) => triggerSelect(item, e.ctrlKey || e.metaKey)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-2">
                          {item.kind === 'jsx' ? (
                            <Atom className="h-4 w-4 shrink-0 text-indigo-400" />
                          ) : item.kind === 'html' ? (
                            <FileCode2 className="h-4 w-4 shrink-0 text-amber-400" />
                          ) : (
                            <FileText className="h-4 w-4 shrink-0 text-sky-400" />
                          )}
                          <span className="truncate text-sm font-medium text-zinc-100">
                            {item.title}
                          </span>
                          <span className="ml-auto truncate text-[11px] text-zinc-500">
                            {item.relPath}
                          </span>
                        </div>
                        {item.snippet && (
                          <p className="mt-1 line-clamp-2 text-xs text-zinc-400">
                            {item.snippet}
                          </p>
                        )}
                        {item.tags.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {item.tags.map((tag) => (
                              <span
                                key={tag}
                                className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => triggerSelect(item, true)}
                        className="mt-0.5 hidden shrink-0 rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-amber-300 group-hover:block"
                        title="在右侧分屏打开"
                      >
                        <Columns2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
