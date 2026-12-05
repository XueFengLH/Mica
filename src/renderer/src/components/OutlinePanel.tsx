import React from 'react'
import { ListTree } from 'lucide-react'
import type { HeadingItem } from '../../../shared/types'

interface OutlinePanelProps {
  headings: HeadingItem[]
  onSelectHeading: (index: number) => void
}

export const OutlinePanel: React.FC<OutlinePanelProps> = ({ headings, onSelectHeading }) => {
  return (
    <div className="flex h-full flex-col border-l border-white/[0.06] bg-[#121215]">
      <div className="flex h-9 items-center gap-2 border-b border-white/[0.06] px-3 text-xs font-medium text-zinc-400">
        <ListTree className="h-3.5 w-3.5 text-amber-400" />
        <span>页面大纲</span>
        <span className="ml-auto rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400">
          {headings.length}
        </span>
      </div>
      <div className="flex-1 overflow-y-auto p-2">
        {headings.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-zinc-500">
            未检测到标题结构
          </div>
        ) : (
          <ul className="space-y-0.5">
            {headings.map((heading) => {
              const indent = Math.max(0, heading.level - 1) * 10
              return (
                <li key={`${heading.index}-${heading.text}`}>
                  <button
                    type="button"
                    onClick={() => onSelectHeading(heading.index)}
                    style={{ paddingLeft: `${8 + indent}px` }}
                    className="w-full truncate rounded px-2 py-1 text-left text-xs text-zinc-300 transition hover:bg-zinc-800/80 hover:text-amber-300"
                    title={heading.text}
                  >
                    <span className="mr-1.5 text-[10px] text-zinc-500">H{heading.level}</span>
                    {heading.text}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
