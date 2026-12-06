import React, { useEffect, useMemo, useRef, useState } from 'react'
import { EditorState, Prec } from '@codemirror/state'
import { EditorView, keymap, placeholder as cmPlaceholder } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { oneDark } from '@codemirror/theme-one-dark'
import {
  ArrowUpRight,
  Columns2,
  Eye,
  FileCode2,
  Link2,
  Pencil,
  StickyNote
} from 'lucide-react'
import type { BacklinkItem, VaultDocSummary } from '../../../shared/types'
import { useVaultStore } from '../store/useVaultStore'
import { MarkdownPreview } from './MarkdownPreview'

interface CompanionNoteProps {
  docId: string
  title: string
  initialContent: string
  backlinks: BacklinkItem[]
  isStandaloneMarkdown?: boolean
  onSave: (docId: string, content: string) => Promise<void>
  onNavigateWikilink: (target: string) => void
  onNavigateDocId: (docId: string) => void
}

type NoteViewMode = 'edit' | 'split' | 'preview'

interface WikiSuggestState {
  from: number
  to: number
  query: string
  top: number
  left: number
}

function extractWikilinks(text: string): string[] {
  const matches = text.matchAll(/\[\[([^\]]+)\]\]/g)
  const set = new Set<string>()
  for (const m of matches) {
    const raw = m[1].split('|')[0].split('#')[0].trim()
    if (raw) set.add(raw)
  }
  return Array.from(set)
}

function stripExt(name: string): string {
  return name.replace(/\.(html?|jsx|tsx|md)$/i, '')
}

export const CompanionNote: React.FC<CompanionNoteProps> = ({
  docId,
  title,
  initialContent,
  backlinks,
  isStandaloneMarkdown = false,
  onSave,
  onNavigateWikilink,
  onNavigateDocId
}) => {
  const editorHostRef = useRef<HTMLDivElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latestDocIdRef = useRef(docId)
  const latestOnSaveRef = useRef(onSave)
  const lastSavedTextRef = useRef(initialContent)

  const vaultDocs = useVaultStore((s) => s.snapshot?.docs ?? [])

  const [viewMode, setViewMode] = useState<NoteViewMode>(
    isStandaloneMarkdown ? 'split' : 'edit'
  )
  const [content, setContent] = useState(initialContent)
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving'>('saved')
  const [suggest, setSuggest] = useState<WikiSuggestState | null>(null)
  const [suggestIndex, setSuggestIndex] = useState(0)

  latestDocIdRef.current = docId
  latestOnSaveRef.current = onSave

  const suggestMatches = useMemo<VaultDocSummary[]>(() => {
    if (!suggest) return []
    const q = suggest.query.trim().toLowerCase()
    const filtered = vaultDocs.filter((d) => {
      if (d.docId === docId) return false
      if (!q) return true
      return (
        d.title.toLowerCase().includes(q) ||
        d.name.toLowerCase().includes(q) ||
        d.relPath.toLowerCase().includes(q)
      )
    })
    return filtered.slice(0, 8)
  }, [suggest, vaultDocs, docId])

  const suggestRef = useRef<WikiSuggestState | null>(null)
  const suggestMatchesRef = useRef<VaultDocSummary[]>([])
  const suggestIndexRef = useRef(0)
  suggestRef.current = suggest
  suggestMatchesRef.current = suggestMatches
  suggestIndexRef.current = suggestIndex

  const applyWikiSuggestion = (doc: VaultDocSummary) => {
    const view = viewRef.current
    const activeSuggest = suggestRef.current
    if (!view || !activeSuggest) return
    const targetName = stripExt(doc.name) || doc.title
    const hasClosingBrackets =
      view.state.doc.sliceString(activeSuggest.to, activeSuggest.to + 2) === ']]'
    const insertText = hasClosingBrackets ? targetName : `${targetName}]]`
    view.dispatch({
      changes: {
        from: activeSuggest.from,
        to: activeSuggest.to,
        insert: insertText
      },
      selection: {
        anchor: activeSuggest.from + insertText.length
      }
    })
    setSuggest(null)
    view.focus()
  }

  const applySuggestRef = useRef(applyWikiSuggestion)
  applySuggestRef.current = applyWikiSuggestion

  useEffect(() => {
    setContent(initialContent)
    lastSavedTextRef.current = initialContent
    setSaveStatus('saved')
  }, [docId])

  // Sync external updates (e.g. excerpting highlights from HtmlViewer) without rebuilding editor
  useEffect(() => {
    if (initialContent === lastSavedTextRef.current) return
    lastSavedTextRef.current = initialContent
    setContent(initialContent)
    const view = viewRef.current
    if (view && view.state.doc.toString() !== initialContent) {
      view.dispatch({
        changes: {
          from: 0,
          to: view.state.doc.length,
          insert: initialContent
        }
      })
    }
  }, [initialContent])

  useEffect(() => {
    if (!containerRef.current) return

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const nextText = update.state.doc.toString()
        lastSavedTextRef.current = nextText
        setContent(nextText)
        setSaveStatus('saving')

        if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
        const targetDocId = latestDocIdRef.current
        saveTimerRef.current = setTimeout(async () => {
          try {
            await latestOnSaveRef.current(targetDocId, nextText)
            setSaveStatus('saved')
          } catch {
            setSaveStatus('saved')
          }
        }, 450)
      }

      if (update.docChanged || update.selectionSet) {
        const head = update.state.selection.main.head
        const line = update.state.doc.lineAt(head)
        const before = line.text.slice(0, head - line.from)
        const wikiMatch = before.match(/\[\[([^\[\]\r\n]*)$/)
        if (wikiMatch) {
          const coords = update.view.coordsAtPos(head)
          const hostRect = editorHostRef.current?.getBoundingClientRect()
          if (coords && hostRect) {
            setSuggest({
              from: head - wikiMatch[1].length,
              to: head,
              query: wikiMatch[1],
              top: Math.max(8, Math.min(coords.bottom - hostRect.top + 6, hostRect.height - 180)),
              left: Math.max(8, Math.min(coords.left - hostRect.left, hostRect.width - 230))
            })
            setSuggestIndex(0)
            return
          }
        }
        if (suggestRef.current) {
          setSuggest(null)
        }
      }
    })

    const autocompleteKeys = Prec.highest(
      keymap.of([
        {
          key: 'ArrowDown',
          run: () => {
            if (!suggestRef.current || suggestMatchesRef.current.length === 0) return false
            setSuggestIndex((i) => (i + 1) % suggestMatchesRef.current.length)
            return true
          }
        },
        {
          key: 'ArrowUp',
          run: () => {
            if (!suggestRef.current || suggestMatchesRef.current.length === 0) return false
            setSuggestIndex(
              (i) =>
                (i - 1 + suggestMatchesRef.current.length) %
                suggestMatchesRef.current.length
            )
            return true
          }
        },
        {
          key: 'Enter',
          run: () => {
            if (!suggestRef.current || suggestMatchesRef.current.length === 0) return false
            const picked = suggestMatchesRef.current[suggestIndexRef.current]
            if (picked) {
              applySuggestRef.current(picked)
              return true
            }
            return false
          }
        },
        {
          key: 'Tab',
          run: () => {
            if (!suggestRef.current || suggestMatchesRef.current.length === 0) return false
            const picked = suggestMatchesRef.current[suggestIndexRef.current]
            if (picked) {
              applySuggestRef.current(picked)
              return true
            }
            return false
          }
        },
        {
          key: 'Escape',
          run: () => {
            if (!suggestRef.current) return false
            setSuggest(null)
            return true
          }
        }
      ])
    )

    const state = EditorState.create({
      doc: content,
      extensions: [
        autocompleteKeys,
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        markdown(),
        oneDark,
        EditorView.lineWrapping,
        cmPlaceholder(
          isStandaloneMarkdown
            ? '在此编写 Markdown 笔记，输入 [[ 自动补全双链...'
            : '为当前交互教程记伴随笔记（输入 [[ 自动补全双链，自动保存至 .note.md）...'
        ),
        updateListener
      ]
    })

    const view = new EditorView({
      state,
      parent: containerRef.current
    })
    viewRef.current = view

    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      view.destroy()
      viewRef.current = null
      setSuggest(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId])

  const outgoingLinks = useMemo(() => extractWikilinks(content), [content])

  return (
    <div className="flex h-full flex-col border-l border-white/[0.06] bg-[#16161a]">
      {/* Header */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-3">
        <div className="flex min-w-0 items-center gap-2">
          <StickyNote className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span className="truncate text-xs font-medium text-zinc-200">
            {isStandaloneMarkdown ? title : `伴随笔记 · ${title}`}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div className="flex items-center rounded-md bg-white/[0.04] p-0.5 text-[10.5px]">
            <button
              type="button"
              onClick={() => setViewMode('edit')}
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition ${
                viewMode === 'edit'
                  ? 'bg-white/[0.1] font-medium text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
              title="纯编辑模式"
            >
              <Pencil className="h-2.5 w-2.5" />
              <span>编辑</span>
            </button>
            {isStandaloneMarkdown && (
              <button
                type="button"
                onClick={() => setViewMode('split')}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition ${
                  viewMode === 'split'
                    ? 'bg-white/[0.1] font-medium text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
                title="左右分屏实时预览"
              >
                <Columns2 className="h-2.5 w-2.5" />
                <span>分屏</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setViewMode('preview')}
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition ${
                viewMode === 'preview'
                  ? 'bg-white/[0.1] font-medium text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
              title="阅读渲染模式"
            >
              <Eye className="h-2.5 w-2.5" />
              <span>预览</span>
            </button>
          </div>

          <span className="text-[11px] text-zinc-500">
            {saveStatus === 'saving' ? '保存中...' : '已同步'}
          </span>
        </div>
      </div>

      {/* Editor + Optional Preview Split */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={editorHostRef}
          className={`relative min-h-0 flex-1 overflow-hidden ${
            viewMode === 'preview' ? 'hidden' : 'block'
          } ${viewMode === 'split' ? 'border-r border-white/[0.06]' : ''}`}
        >
          <div ref={containerRef} className="h-full w-full overflow-hidden" />

          {/* [[ Wikilink Autocomplete Popover */}
          {suggest && suggestMatches.length > 0 && (
            <div
              style={{ top: suggest.top, left: suggest.left }}
              className="absolute z-40 w-60 overflow-hidden rounded-lg border border-white/[0.1] bg-[#1c1c21] p-1 shadow-2xl"
            >
              <div className="px-2 py-1 text-[10px] text-zinc-500">
                插入双链（↑↓ 选择，Enter 插入）
              </div>
              {suggestMatches.map((item, idx) => (
                <button
                  key={item.docId}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault()
                    applyWikiSuggestion(item)
                  }}
                  className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition ${
                    idx === suggestIndex
                      ? 'bg-amber-400/15 text-amber-200'
                      : 'text-zinc-300 hover:bg-white/[0.06]'
                  }`}
                >
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-amber-400/75" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{item.title}</div>
                    <div className="truncate text-[10px] text-zinc-500">{item.relPath}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {(viewMode === 'preview' || viewMode === 'split') && (
          <div className="min-h-0 flex-1 overflow-hidden">
            <MarkdownPreview
              content={content}
              onNavigateWikilink={onNavigateWikilink}
            />
          </div>
        )}
      </div>

      {/* Outgoing Wikilinks + Backlinks */}
      {(outgoingLinks.length > 0 || backlinks.length > 0) && (
        <div className="max-h-44 space-y-2.5 overflow-y-auto border-t border-white/[0.06] bg-[#121215]/70 p-3 text-xs">
          {outgoingLinks.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                <Link2 className="h-3 w-3 text-amber-400" />
                <span>出链 ({outgoingLinks.length})</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {outgoingLinks.map((target) => (
                  <button
                    key={target}
                    type="button"
                    onClick={() => onNavigateWikilink(target)}
                    className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-300 ring-1 ring-amber-500/30 transition hover:bg-amber-500/25"
                  >
                    <span>[[{target}]]</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {backlinks.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                <Link2 className="h-3 w-3 text-sky-400" />
                <span>反向链接 ({backlinks.length})</span>
              </div>
              <div className="space-y-1">
                {backlinks.map((bl) => (
                  <button
                    key={bl.docId}
                    type="button"
                    onClick={() => onNavigateDocId(bl.docId)}
                    className="flex w-full items-center justify-between rounded px-2 py-1 text-left text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-sky-300"
                  >
                    <span className="truncate">{bl.title}</span>
                    <span className="ml-2 truncate text-[10px] text-zinc-500">{bl.relPath}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
