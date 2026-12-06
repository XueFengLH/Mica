import React, { useMemo } from 'react'
import { CheckSquare, Square } from 'lucide-react'

interface MarkdownPreviewProps {
  content: string
  onNavigateWikilink: (target: string) => void
}

function renderInline(
  text: string,
  onNavigateWikilink: (target: string) => void,
  keyPrefix: string
): React.ReactNode[] {
  const tokenRegex =
    /(`[^`]+`|\[\[[^\]]+\]\]|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*]+\*|(?:^|\s)#[A-Za-z0-9_\u4e00-\u9fff/-]+)/g
  const nodes: React.ReactNode[] = []
  let lastIdx = 0
  let match: RegExpExecArray | null

  while ((match = tokenRegex.exec(text)) !== null) {
    const full = match[0]
    let start = match.index

    if (full.startsWith(' ') && full.trimStart().startsWith('#')) {
      const leadingSpaceLen = full.length - full.trimStart().length
      if (start + leadingSpaceLen > lastIdx) {
        nodes.push(text.slice(lastIdx, start + leadingSpaceLen))
      }
      start += leadingSpaceLen
    } else if (start > lastIdx) {
      nodes.push(text.slice(lastIdx, start))
    }

    const token = text.slice(start, match.index + full.length)
    const key = `${keyPrefix}-${start}`

    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[11.5px] text-amber-200"
        >
          {token.slice(1, -1)}
        </code>
      )
    } else if (token.startsWith('[[') && token.endsWith(']]')) {
      const inner = token.slice(2, -2)
      const [rawTarget, alias] = inner.split('|')
      const target = rawTarget.split('#')[0].trim()
      const display = (alias ?? rawTarget).trim()
      nodes.push(
        <button
          key={key}
          type="button"
          onClick={() => onNavigateWikilink(target)}
          className="mx-0.5 inline-flex items-center rounded bg-amber-400/15 px-1.5 py-0.5 text-[12px] font-medium text-amber-300 ring-1 ring-amber-400/30 transition hover:bg-amber-400/25"
        >
          {display}
        </button>
      )
    } else if (token.startsWith('[') && match[2] && match[3]) {
      nodes.push(
        <a
          key={key}
          href={match[3]}
          target="_blank"
          rel="noreferrer"
          className="text-sky-400 underline decoration-sky-400/40 underline-offset-2 hover:text-sky-300"
        >
          {match[2]}
        </a>
      )
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold text-zinc-100">
          {token.slice(2, -2)}
        </strong>
      )
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(
        <del key={key} className="text-zinc-500 line-through">
          {token.slice(2, -2)}
        </del>
      )
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key} className="italic text-zinc-200">
          {token.slice(1, -1)}
        </em>
      )
    } else if (token.startsWith('#')) {
      nodes.push(
        <span
          key={key}
          className="inline-block rounded bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-amber-300/90"
        >
          {token}
        </span>
      )
    } else {
      nodes.push(token)
    }

    lastIdx = match.index + full.length
  }

  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx))
  }
  return nodes
}

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = ({
  content,
  onNavigateWikilink
}) => {
  const blocks = useMemo(() => {
    const lines = content.replace(/\r\n/g, '\n').split('\n')
    const elements: React.ReactNode[] = []
    let i = 0

    while (i < lines.length) {
      const line = lines[i]
      const trimmed = line.trim()

      if (!trimmed) {
        i += 1
        continue
      }

      // Fenced code block
      if (trimmed.startsWith('```')) {
        const lang = trimmed.slice(3).trim()
        const codeLines: string[] = []
        i += 1
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i])
          i += 1
        }
        i += 1
        elements.push(
          <div
            key={`code-${i}`}
            className="my-2 overflow-x-auto rounded-lg border border-white/[0.06] bg-[#121215] p-3"
          >
            {lang && (
              <div className="mb-1.5 text-[10px] uppercase tracking-wider text-zinc-500">
                {lang}
              </div>
            )}
            <pre className="font-mono text-xs leading-relaxed text-zinc-200">
              <code>{codeLines.join('\n')}</code>
            </pre>
          </div>
        )
        continue
      }

      // Horizontal rule
      if (/^([-*_])\1{2,}$/.test(trimmed)) {
        elements.push(<hr key={`hr-${i}`} className="my-4 border-white/[0.08]" />)
        i += 1
        continue
      }

      // Heading
      const headingMatch = line.match(/^(#{1,6})\s+(.*)$/)
      if (headingMatch) {
        const level = headingMatch[1].length
        const headingText = headingMatch[2]
        const sizeClass =
          level === 1
            ? 'mt-1 mb-3 text-lg font-bold text-zinc-100'
            : level === 2
            ? 'mt-4 mb-2 border-b border-white/[0.06] pb-1 text-base font-semibold text-zinc-100'
            : level === 3
            ? 'mt-3 mb-1.5 text-sm font-semibold text-zinc-200'
            : 'mt-2.5 mb-1 text-xs font-semibold text-zinc-300'
        elements.push(
          <div key={`h-${i}`} className={sizeClass}>
            {renderInline(headingText, onNavigateWikilink, `h-${i}`)}
          </div>
        )
        i += 1
        continue
      }

      // Blockquote
      if (trimmed.startsWith('>')) {
        const quoteLines: string[] = []
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ''))
          i += 1
        }
        elements.push(
          <blockquote
            key={`q-${i}`}
            className="my-2 border-l-2 border-amber-400/60 bg-white/[0.03] px-3 py-2 text-xs leading-relaxed text-zinc-300"
          >
            {quoteLines.map((ql, idx) => (
              <p key={idx} className={idx > 0 ? 'mt-1' : ''}>
                {renderInline(ql, onNavigateWikilink, `q-${i}-${idx}`)}
              </p>
            ))}
          </blockquote>
        )
        continue
      }

      // Unordered / Task list
      if (/^\s*[-*+]\s+/.test(line)) {
        const listItems: { text: string; task?: boolean; checked?: boolean }[] = []
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const itemRaw = lines[i].replace(/^\s*[-*+]\s+/, '')
          const taskMatch = itemRaw.match(/^\[( |x|X)\]\s+(.*)$/)
          if (taskMatch) {
            listItems.push({
              task: true,
              checked: taskMatch[1].toLowerCase() === 'x',
              text: taskMatch[2]
            })
          } else {
            listItems.push({ text: itemRaw })
          }
          i += 1
        }
        elements.push(
          <ul key={`ul-${i}`} className="my-2 space-y-1.5 pl-1 text-xs leading-relaxed text-zinc-300">
            {listItems.map((item, idx) => (
              <li key={idx} className="flex items-start gap-2">
                {item.task ? (
                  item.checked ? (
                    <CheckSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  ) : (
                    <Square className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  )
                ) : (
                  <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-zinc-500" />
                )}
                <span className={item.checked ? 'text-zinc-500 line-through' : ''}>
                  {renderInline(item.text, onNavigateWikilink, `ul-${i}-${idx}`)}
                </span>
              </li>
            ))}
          </ul>
        )
        continue
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const listItems: string[] = []
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          listItems.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
          i += 1
        }
        elements.push(
          <ol key={`ol-${i}`} className="my-2 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-zinc-300">
            {listItems.map((item, idx) => (
              <li key={idx}>{renderInline(item, onNavigateWikilink, `ol-${i}-${idx}`)}</li>
            ))}
          </ol>
        )
        continue
      }

      // Paragraph
      const paraLines: string[] = []
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !lines[i].trim().startsWith('```') &&
        !lines[i].trim().startsWith('>') &&
        !/^(#{1,6})\s+/.test(lines[i]) &&
        !/^\s*[-*+]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i])
      ) {
        paraLines.push(lines[i])
        i += 1
      }
      elements.push(
        <p key={`p-${i}`} className="my-2 text-xs leading-6 text-zinc-300">
          {renderInline(paraLines.join(' '), onNavigateWikilink, `p-${i}`)}
        </p>
      )
    }

    return elements
  }, [content, onNavigateWikilink])

  return (
    <div className="h-full overflow-y-auto bg-[#16161a] px-5 py-4">
      {content.trim().length === 0 ? (
        <div className="py-10 text-center text-xs text-zinc-500">
          暂无笔记内容，切换「编辑」开始书写或从交互页面「摘录」高亮内容
        </div>
      ) : (
        <div className="mx-auto max-w-3xl">{blocks}</div>
      )}
    </div>
  )
}
