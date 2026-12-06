import React, { useEffect, useRef, useState } from 'react'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { oneDark } from '@codemirror/theme-one-dark'
import { Code2, RefreshCw, Save, X } from 'lucide-react'

interface SourceEditorPanelProps {
  docId: string
  relPath: string
  onSaved: () => void
  onClose: () => void
  onError: (msg: string) => void
}

export const SourceEditorPanel: React.FC<SourceEditorPanelProps> = ({
  docId,
  relPath,
  onSaved,
  onClose,
  onError
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const [loading, setLoading] = useState(true)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  const handleSaveRef = useRef<() => Promise<void>>(async () => {})

  handleSaveRef.current = async () => {
    const view = viewRef.current
    if (!view || saving) return
    setSaving(true)
    try {
      const nextCode = view.state.doc.toString()
      await window.mica.writeDocSource(docId, nextCode)
      setDirty(false)
      onSaved()
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存源码失败')
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setDirty(false)

    void window.mica
      .readDocSource(docId)
      .then((source) => {
        if (cancelled || !containerRef.current) return

        if (viewRef.current) {
          viewRef.current.destroy()
          viewRef.current = null
        }

        const updateListener = EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            setDirty(true)
          }
        })

        const saveBinding = keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              void handleSaveRef.current()
              return true
            }
          }
        ])

        const state = EditorState.create({
          doc: source,
          extensions: [
            saveBinding,
            history(),
            keymap.of([...defaultKeymap, ...historyKeymap]),
            oneDark,
            EditorView.lineWrapping,
            updateListener
          ]
        })

        viewRef.current = new EditorView({
          state,
          parent: containerRef.current
        })
        setLoading(false)
      })
      .catch((err) => {
        if (!cancelled) {
          setLoading(false)
          onError(err instanceof Error ? err.message : '读取源码失败')
        }
      })

    return () => {
      cancelled = true
      if (viewRef.current) {
        viewRef.current.destroy()
        viewRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId])

  const ext = relPath.split('.').pop()?.toUpperCase() ?? 'CODE'

  return (
    <div className="flex h-full flex-col border-l border-white/[0.06] bg-[#16161a]">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.06] px-3">
        <div className="flex min-w-0 items-center gap-2">
          <Code2 className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span className="text-xs font-medium text-zinc-200">源码热修</span>
          <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400">
            {ext}
          </span>
          {dirty && (
            <span
              className="h-1.5 w-1.5 rounded-full bg-amber-400"
              title="有未保存更改（Ctrl+S 保存并刷新）"
            />
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={saving || loading}
            onClick={() => void handleSaveRef.current()}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
              dirty
                ? 'bg-amber-400 text-zinc-950 hover:bg-amber-300'
                : 'bg-white/[0.06] text-zinc-300 hover:bg-white/[0.12]'
            } disabled:opacity-50`}
            title="保存源码并立即热重载左侧预览 (Ctrl+S)"
          >
            {saving ? (
              <RefreshCw className="h-3 w-3 animate-spin" />
            ) : (
              <Save className="h-3 w-3" />
            )}
            <span>{saving ? '刷新中' : '保存并刷新'}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200"
            title="关闭源码分屏"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#16161a] text-xs text-zinc-500">
            正在读取源文件...
          </div>
        )}
        <div ref={containerRef} className="h-full w-full overflow-hidden" />
      </div>
    </div>
  )
}
