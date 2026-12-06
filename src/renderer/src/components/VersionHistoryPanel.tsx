import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, GitCompare, History, RotateCcw, Upload, X } from 'lucide-react'
import type { DocVersionItem } from '../../../shared/types'

interface VersionHistoryPanelProps {
  docId: string
  onVersionApplied: (msg: string) => void
  onClose: () => void
  onError: (msg: string) => void
}

interface DiffLine {
  kind: 'same' | 'add' | 'del'
  text: string
}

function computeSimpleLineDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = oldText.replace(/\r\n/g, '\n').split('\n')
  const newLines = newText.replace(/\r\n/g, '\n').split('\n')
  const oldSet = new Set(oldLines)
  const newSet = new Set(newLines)
  const result: DiffLine[] = []

  let i = 0
  let j = 0
  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
      result.push({ kind: 'same', text: oldLines[i] })
      i += 1
      j += 1
    } else if (i < oldLines.length && !newSet.has(oldLines[i])) {
      result.push({ kind: 'del', text: oldLines[i] })
      i += 1
    } else if (j < newLines.length && !oldSet.has(newLines[j])) {
      result.push({ kind: 'add', text: newLines[j] })
      j += 1
    } else if (i < oldLines.length) {
      result.push({ kind: 'del', text: oldLines[i] })
      i += 1
    } else if (j < newLines.length) {
      result.push({ kind: 'add', text: newLines[j] })
      j += 1
    }
    if (result.length > 400) break
  }
  return result
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export const VersionHistoryPanel: React.FC<VersionHistoryPanelProps> = ({
  docId,
  onVersionApplied,
  onClose,
  onError
}) => {
  const [versions, setVersions] = useState<DocVersionItem[]>([])
  const [loading, setLoading] = useState(true)
  const [showImportBox, setShowImportBox] = useState(false)
  const [newSource, setNewSource] = useState('')
  const [versionNote, setVersionNote] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const [diffVersion, setDiffVersion] = useState<number | null>(null)
  const [diffOldSource, setDiffOldSource] = useState('')
  const [currentSource, setCurrentSource] = useState('')

  const loadVersions = useCallback(async () => {
    setLoading(true)
    try {
      const list = await window.mica.listDocVersions(docId)
      setVersions(list)
    } catch (err) {
      onError(err instanceof Error ? err.message : '读取版本历史失败')
    } finally {
      setLoading(false)
    }
  }, [docId, onError])

  useEffect(() => {
    void loadVersions()
    setDiffVersion(null)
  }, [loadVersions])

  const handleToggleDiff = async (version: number) => {
    if (diffVersion === version) {
      setDiffVersion(null)
      return
    }
    try {
      const [oldSrc, curSrc] = await Promise.all([
        window.mica.readDocVersionSource(docId, version),
        window.mica.readDocSource(docId)
      ])
      setDiffOldSource(oldSrc)
      setCurrentSource(curSrc)
      setDiffVersion(version)
    } catch (err) {
      onError(err instanceof Error ? err.message : '读取版本对比失败')
    }
  }

  const diffLines = useMemo(() => {
    if (diffVersion === null) return []
    return computeSimpleLineDiff(diffOldSource, currentSource)
  }, [diffVersion, diffOldSource, currentSource])

  const handleImportNew = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newSource.trim()) return
    setSubmitting(true)
    try {
      await window.mica.importNewVersion(
        docId,
        newSource,
        versionNote.trim() || undefined
      )
      setNewSource('')
      setVersionNote('')
      setShowImportBox(false)
      await loadVersions()
      onVersionApplied('已归档旧版本并覆盖更新')
    } catch (err) {
      onError(err instanceof Error ? err.message : '覆盖更新失败')
    } finally {
      setSubmitting(false)
    }
  }

  const handleRestore = async (version: number) => {
    setSubmitting(true)
    try {
      await window.mica.restoreDocVersion(docId, version)
      await loadVersions()
      onVersionApplied(`已回滚至历史版本 v${version}`)
    } catch (err) {
      onError(err instanceof Error ? err.message : '回滚版本失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex h-full flex-col border-l border-white/[0.06] bg-[#121215]">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.06] px-3">
        <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
          <History className="h-3.5 w-3.5 text-amber-400" />
          <span>版本迭代历史</span>
          <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400 tabular-nums">
            {versions.length}
          </span>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200"
          title="关闭"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Import new iteration */}
      <div className="border-b border-white/[0.06] p-2.5">
        <button
          type="button"
          onClick={() => setShowImportBox((v) => !v)}
          className="flex w-full items-center justify-between rounded-lg border border-white/[0.08] bg-[#16161a] px-2.5 py-1.5 text-xs text-zinc-200 transition hover:border-amber-400/40"
        >
          <span className="inline-flex items-center gap-1.5">
            <Upload className="h-3.5 w-3.5 text-amber-400" />
            <span>覆盖导入新版本</span>
          </span>
          {showImportBox ? (
            <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
          )}
        </button>

        {showImportBox && (
          <form onSubmit={handleImportNew} className="mt-2 space-y-2">
            <textarea
              value={newSource}
              onChange={(e) => setNewSource(e.target.value)}
              rows={5}
              placeholder="粘贴 AI 重新生成的完整 HTML / TSX 源码（原版本自动归档保留，标签与批注不丢失）..."
              className="w-full rounded-lg border border-white/[0.08] bg-[#16161a] p-2 font-mono text-[11px] text-zinc-100 placeholder-zinc-600 focus:border-amber-400/50 focus:outline-none"
            />
            <input
              type="text"
              value={versionNote}
              onChange={(e) => setVersionNote(e.target.value)}
              placeholder="版本备注（可选，例如：修复图表溢出）"
              className="w-full rounded-lg border border-white/[0.08] bg-[#16161a] px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 focus:border-amber-400/50 focus:outline-none"
            />
            <button
              type="submit"
              disabled={submitting || !newSource.trim()}
              className="w-full rounded-lg bg-amber-400 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:opacity-50"
            >
              {submitting ? '正在归档并更新...' : '归档旧版并更新预览'}
            </button>
          </form>
        )}
      </div>

      {/* History timeline */}
      <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
        {loading ? (
          <div className="py-8 text-center text-xs text-zinc-500">正在加载版本历史...</div>
        ) : versions.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs leading-relaxed text-zinc-500">
            尚无历史归档。使用「源码热修」修改保存或上方「覆盖导入新版本」时，旧版本会自动沉淀至此并保留全部批注。
          </div>
        ) : (
          versions.map((ver) => {
            const isDiffOpen = diffVersion === ver.version
            return (
              <div
                key={ver.version}
                className="rounded-lg border border-white/[0.06] bg-[#16161a] p-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-300">
                      v{ver.version}
                    </span>
                    <span className="text-[11px] text-zinc-400">{formatBytes(ver.byteLen)}</span>
                    <span className="font-mono text-[10px] text-zinc-600">
                      {ver.sha256.slice(0, 7)}
                    </span>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleToggleDiff(ver.version)}
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition ${
                        isDiffOpen
                          ? 'bg-sky-500/20 text-sky-300'
                          : 'text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-200'
                      }`}
                      title="对比此版本与当前版本的差异"
                    >
                      <GitCompare className="h-3 w-3" />
                      <span>对比</span>
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleRestore(ver.version)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-amber-300 hover:bg-amber-400/15 disabled:opacity-50"
                      title="回滚恢复到此版本（当前版本会先备份）"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>恢复</span>
                    </button>
                  </div>
                </div>

                {ver.note && (
                  <div className="mt-1.5 text-[11px] text-zinc-300">{ver.note}</div>
                )}
                <div className="mt-1 text-[10px] text-zinc-500">
                  {new Date(ver.createdAt).toLocaleString()}
                </div>

                {isDiffOpen && (
                  <div className="mt-2 max-h-56 overflow-auto rounded-md border border-white/[0.06] bg-[#121215] p-1.5 font-mono text-[10.5px] leading-relaxed">
                    {diffLines.every((l) => l.kind === 'same') ? (
                      <div className="p-2 text-center text-zinc-500">与当前版本内容完全一致</div>
                    ) : (
                      diffLines
                        .filter((l) => l.kind !== 'same')
                        .slice(0, 160)
                        .map((line, idx) => (
                          <div
                            key={idx}
                            className={`whitespace-pre-wrap break-all px-1 ${
                              line.kind === 'add'
                                ? 'bg-emerald-500/12 text-emerald-300'
                                : 'bg-rose-500/12 text-rose-300'
                            }`}
                          >
                            {line.kind === 'add' ? '+ ' : '- '}
                            {line.text || ' '}
                          </div>
                        ))
                    )}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
