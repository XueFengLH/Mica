import React, { useEffect, useMemo, useRef, useState } from 'react'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap, placeholder as cmPlaceholder } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { oneDark } from '@codemirror/theme-one-dark'
import { ArrowUpRight, Link2, StickyNote } from 'lucide-react'
import type { BacklinkItem } from '../../../shared/types'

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

function extractWikilinks(text: string): string[] {
  const matches = text.matchAll(/\[\[([^\]]+)\]\]/g)
  const set = new Set<string>()
  for (const m of matches) {
    const raw = m[1].split('|')[0].split('#')[0].trim()
    if (raw) set.add(raw)
  }
  return Array.from(set)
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
  const containerRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latestDocIdRef = useRef(docId)
  const latestOnSaveRef = useRef(onSave)

  const [content, setContent] = useState(initialContent)
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving'>('saved')

  latestDocIdRef.current = docId
  latestOnSaveRef.current = onSave

  useEffect(() => {
    setContent(initialContent)
    setSaveStatus('saved')
  }, [docId, initialContent])

  useEffect(() => {
    if (!containerRef.current) return

    const updateListener = EditorView.updateListener.of((update) => {
      if (!update.docChanged) return
      const nextText = update.state.doc.toString()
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
    })

    const state = EditorState.create({
      doc: initialContent,
      extensions: [
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        markdown(),
        oneDark,
        EditorView.lineWrapping,
        cmPlaceholder(
          isStandaloneMarkdown
            ? '在此编写 Markdown 笔记，支持 [[双链]]...'
            : '为当前交互教程记伴随笔记（自动保存至 .note.md，支持 [[双链]]）...'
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
    }
    // Re-initialize CodeMirror cleanly when switching active docId
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId])

  const outgoingLinks = useMemo(() => extractWikilinks(content), [content])

  return (
    <div className="flex h-full flex-col border-l border-white/[0.06] bg-[#16161a]">
      {/* Header */}
      <div className="flex h-9 items-center justify-between border-b border-white/[0.06] px-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <StickyNote className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span className="truncate text-xs font-medium text-zinc-200">
            {isStandaloneMarkdown ? title : `伴随笔记 · ${title}`}
          </span>
        </div>
        <span className="text-[11px] text-zinc-500">
          {saveStatus === 'saving' ? '保存中...' : '已同步'}
        </span>
      </div>

      {/* Editor */}
      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden" />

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
