import React, { useEffect, useMemo, useState } from 'react'
import { Atom, Code2, Sparkles, X } from 'lucide-react'
import type { ImportHtmlPayload } from '../../../shared/types'

interface PasteImportModalProps {
  open: boolean
  folders: string[]
  defaultTargetDir?: string
  onClose: () => void
  onImport: (payload: ImportHtmlPayload) => Promise<void>
}

type FormatChoice = 'auto' | 'html' | 'tsx' | 'jsx'

function detectSourceKind(code: string): 'html' | 'tsx' {
  const trimmed = code.trim()
  if (/^\s*(<!doctype|<html\b)/i.test(trimmed)) return 'html'
  if (
    /(^\s*import\s+[\s\S]*?\s+from\s+['"]react['"]|export\s+default\s+(?:function|const|class)|return\s*\(\s*<)/m.test(
      trimmed
    ) &&
    !/<body\b/i.test(trimmed)
  ) {
    return 'tsx'
  }
  return 'html'
}

function previewTitle(code: string, isJsx: boolean): string {
  if (isJsx) {
    const titleTag = code.match(/@title\s+([^\r\n*]+)/i)
    if (titleTag?.[1].trim()) return titleTag[1].trim()
    const fnMatch = code.match(/export\s+default\s+(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)/)
    if (fnMatch?.[1]) return fnMatch[1]
    const constMatch = code.match(/(?:export\s+const|const)\s+([A-Z][A-Za-z0-9_$]*)\s*=/)
    if (constMatch?.[1]) return constMatch[1]
  }
  const titleMatch = code.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  if (titleMatch && titleMatch[1].trim()) return titleMatch[1].trim()
  const h1Match = code.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)
  if (h1Match) return h1Match[1].replace(/<[^>]+>/g, '').trim()
  return ''
}

function previewFeatures(code: string, isJsx: boolean): string[] {
  const features: string[] = isJsx ? ['React组件'] : []
  if (/(recharts|chart\.js|echarts|plotly|<canvas\b)/i.test(code)) features.push('含图表')
  if (/(katex|mathjax|\\\(|\\\[)/i.test(code)) features.push('数学公式')
  if (/(useState|useReducer|<input\b|<select\b|<button\b|addEventListener|onclick=|onClick)/i.test(code)) {
    features.push('可交互')
  }
  if (/(<svg\b|lucide-react)/i.test(code)) features.push('SVG矢量')
  return features
}

export const PasteImportModal: React.FC<PasteImportModalProps> = ({
  open,
  folders,
  defaultTargetDir,
  onClose,
  onImport
}) => {
  const [html, setHtml] = useState('')
  const [formatChoice, setFormatChoice] = useState<FormatChoice>('auto')
  const [filename, setFilename] = useState('')
  const [targetDir, setTargetDir] = useState(defaultTargetDir ?? '')
  const [sourceModel, setSourceModel] = useState('Claude')
  const [tagsInput, setTagsInput] = useState('')
  const [prompt, setPrompt] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setTargetDir(defaultTargetDir ?? '')
    }
  }, [open, defaultTargetDir])

  const resolvedFormat = useMemo<'html' | 'jsx' | 'tsx'>(() => {
    if (formatChoice !== 'auto') return formatChoice
    return detectSourceKind(html)
  }, [formatChoice, html])

  const isJsx = resolvedFormat === 'jsx' || resolvedFormat === 'tsx'
  const detectedTitle = useMemo(() => previewTitle(html, isJsx), [html, isJsx])
  const detectedFeatures = useMemo(() => previewFeatures(html, isJsx), [html, isJsx])

  if (!open) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!html.trim()) {
      setError('请粘贴 AI 生成的 HTML 或 React JSX/TSX 源码')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const tags = tagsInput
        .split(/[,，\s]+/)
        .map((t) => t.trim().replace(/^#/, ''))
        .filter(Boolean)

      await onImport({
        html,
        filename: filename.trim() || detectedTitle || undefined,
        targetDir: targetDir || undefined,
        sourceModel: sourceModel.trim() || undefined,
        prompt: prompt.trim() || undefined,
        tags,
        format: formatChoice === 'auto' ? undefined : formatChoice
      })
      setHtml('')
      setFilename('')
      setTargetDir('')
      setTagsInput('')
      setPrompt('')
      setFormatChoice('auto')
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#1c1c21] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-3.5">
          <div className="flex items-center gap-2">
            {isJsx ? (
              <Atom className="h-4 w-4 text-indigo-400" />
            ) : (
              <Code2 className="h-4 w-4 text-amber-400" />
            )}
            <h2 className="text-sm font-semibold text-zinc-100">
              粘贴 AI HTML / React Artifact 源码入库
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {/* Format switch */}
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-300">源码类型</span>
            <div className="flex rounded-lg bg-zinc-950 p-0.5 text-[11px]">
              {(
                [
                  ['auto', `自动识别 (${resolvedFormat.toUpperCase()})`],
                  ['html', 'HTML'],
                  ['tsx', 'React TSX'],
                  ['jsx', 'React JSX']
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setFormatChoice(val)}
                  className={`rounded-md px-2.5 py-1 transition ${
                    formatChoice === val
                      ? 'bg-zinc-800 font-medium text-amber-300'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <label className="font-medium text-zinc-300">源码内容</label>
              {detectedTitle && (
                <span className="text-amber-300">识别标题：{detectedTitle}</span>
              )}
            </div>
            <textarea
              value={html}
              onChange={(e) => setHtml(e.target.value)}
              rows={8}
              placeholder="<!DOCTYPE html>... 或 import React, { useState } from 'react'; ..."
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs text-zinc-100 placeholder-zinc-600 focus:border-amber-500 focus:outline-none"
            />
            {detectedFeatures.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                <span className="text-[11px] text-zinc-400">自动识别特征：</span>
                {detectedFeatures.map((feat) => (
                  <span
                    key={feat}
                    className="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-300"
                  >
                    {feat}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                文件名（留空自动使用标题）
              </label>
              <input
                type="text"
                value={filename}
                onChange={(e) => setFilename(e.target.value)}
                placeholder={detectedTitle || '例如：Transformer架构图解'}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 focus:border-amber-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">生成模型</label>
              <select
                value={sourceModel}
                onChange={(e) => setSourceModel(e.target.value)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
              >
                <option value="Claude">Claude</option>
                <option value="Gemini">Gemini</option>
                <option value="ChatGPT">ChatGPT</option>
                <option value="Other">其他</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                保存目录
              </label>
              <select
                value={targetDir}
                onChange={(e) => setTargetDir(e.target.value)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
              >
                <option value="">根目录 (/)</option>
                {folders.map((dir) => (
                  <option key={dir} value={dir}>
                    /{dir}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                标签（逗号或空格分隔，支持 / 分层）
              </label>
              <input
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="AI/Transformer, 算法/排序"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 focus:border-amber-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              原始 Prompt 记录（可选，进入全文检索）
            </label>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={2}
              placeholder="请用单文件交互式 HTML / React 组件可视化解释..."
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-2.5 text-xs text-zinc-100 placeholder-zinc-600 focus:border-amber-500 focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] bg-[#121215]/60 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-amber-500 px-4 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:opacity-50"
          >
            {submitting ? '正在固化入库...' : '保存并打开'}
          </button>
        </div>
      </form>
    </div>
  )
}
