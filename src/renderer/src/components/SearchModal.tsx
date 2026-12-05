import React, { useEffect, useRef, useState } from 'react'
import { Atom, FileCode2, FileText, Search, X } from 'lucide-react'
import type { SearchResultItem } from '../../../shared/types'

interface SearchModalProps {
  open: boolean
  onClose: () => void
  onSelectDoc: (docId: string) => void
}

export const SearchModal: React.FC<SearchModalProps> = ({ open, onClose, onSelectDoc }) => {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResultItem[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [searching, setSearching] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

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
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = setTimeout(async () => {
      try {
        const items = await window.mica.search(trimmed)
        if (!cancelled) {
          setResults(items)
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
  }, [query, open])

  if (!open) return null

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedIndex((prev) => (results.length > 0 ? (prev + 1) % results.length : 0))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedIndex((prev) => (results.length > 0 ? (prev - 1 + results.length) % results.length : 0))
    } else if (e.key === 'Enter' && results[selectedIndex]) {
      e.preventDefault()
      onSelectDoc(results[selectedIndex].docId)
      onClose()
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
            placeholder="全文搜索 HTML 正文、伴随笔记、标签与 Prompt（支持中英文分词）..."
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

        <div className="max-h-96 overflow-y-auto p-2">
          {!query.trim() ? (
            <div className="px-4 py-8 text-center text-xs text-zinc-500">
              输入关键词检索 Vault，使用 ↑ ↓ 选择，Enter 直达文档，Esc 关闭
            </div>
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
                    <button
                      type="button"
                      onClick={() => {
                        onSelectDoc(item.docId)
                        onClose()
                      }}
                      className={`w-full rounded-lg px-3 py-2.5 text-left transition ${
                        active ? 'bg-amber-500/15 ring-1 ring-amber-500/40' : 'hover:bg-zinc-800/80'
                      }`}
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
