import type { VaultDocSummary, VaultFileNode } from '../../../shared/types'

export type SortMode = 'name' | 'updatedAt'

export interface TagTreeNode {
  segment: string
  fullPath: string
  docCount: number
  children: TagTreeNode[]
}

export function matchesTagPrefix(docTags: string[], selectedTag: string): boolean {
  return docTags.some((t) => t === selectedTag || t.startsWith(`${selectedTag}/`))
}

export function matchesAllSelectedTags(docTags: string[], selectedTags: string[]): boolean {
  if (selectedTags.length === 0) return true
  return selectedTags.every((sel) => matchesTagPrefix(docTags, sel))
}

interface MutableTagNode {
  segment: string
  fullPath: string
  docIds: Set<string>
  children: Map<string, MutableTagNode>
}

function finalizeTagNodes(map: Map<string, MutableTagNode>): TagTreeNode[] {
  const list: TagTreeNode[] = Array.from(map.values()).map((node) => ({
    segment: node.segment,
    fullPath: node.fullPath,
    docCount: node.docIds.size,
    children: finalizeTagNodes(node.children)
  }))
  list.sort((a, b) => {
    if (b.docCount !== a.docCount) return b.docCount - a.docCount
    return a.segment.localeCompare(b.segment, 'zh-CN')
  })
  return list
}

export function buildTagTree(docs: VaultDocSummary[]): TagTreeNode[] {
  const roots = new Map<string, MutableTagNode>()

  for (const doc of docs) {
    for (const rawTag of doc.tags) {
      const segments = rawTag
        .split('/')
        .map((s) => s.trim())
        .filter(Boolean)
      if (segments.length === 0) continue

      let cursor = roots
      let prefix = ''
      for (const seg of segments) {
        prefix = prefix ? `${prefix}/${seg}` : seg
        let existing = cursor.get(seg)
        if (!existing) {
          existing = {
            segment: seg,
            fullPath: prefix,
            docIds: new Set<string>(),
            children: new Map()
          }
          cursor.set(seg, existing)
        }
        existing.docIds.add(doc.docId)
        cursor = existing.children
      }
    }
  }

  return finalizeTagNodes(roots)
}

export function collectFolderPaths(tree: VaultFileNode[]): string[] {
  const result: string[] = []
  const walk = (nodes: VaultFileNode[]) => {
    for (const node of nodes) {
      if (node.type === 'dir') {
        result.push(node.relPath)
        if (node.children) walk(node.children)
      }
    }
  }
  walk(tree)
  return result
}

export function countFolderDocs(node: VaultFileNode): number {
  if (node.type !== 'dir') return 1
  if (!node.children) return 0
  let total = 0
  for (const child of node.children) {
    total += child.type === 'dir' ? countFolderDocs(child) : 1
  }
  return total
}

export function getParentRelPath(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx === -1 ? '' : relPath.slice(0, idx)
}

export function sortTreeNodes(nodes: VaultFileNode[], sortBy: SortMode): VaultFileNode[] {
  const dirs: VaultFileNode[] = []
  const files: VaultFileNode[] = []

  for (const node of nodes) {
    if (node.type === 'dir') {
      dirs.push({
        ...node,
        children: node.children ? sortTreeNodes(node.children, sortBy) : []
      })
    } else {
      files.push(node)
    }
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  files.sort((a, b) => {
    if (sortBy === 'updatedAt') {
      const ta = a.updatedAt ?? ''
      const tb = b.updatedAt ?? ''
      if (tb !== ta) return tb.localeCompare(ta)
    }
    const na = a.title || a.name
    const nb = b.title || b.name
    return na.localeCompare(nb, 'zh-CN')
  })

  return [...dirs, ...files]
}

export function filterTreeNodes(nodes: VaultFileNode[], rawKeyword: string): VaultFileNode[] {
  const kw = rawKeyword.trim().toLowerCase()
  if (!kw) return nodes
  const out: VaultFileNode[] = []
  for (const node of nodes) {
    if (node.type === 'dir') {
      const filteredChildren = node.children ? filterTreeNodes(node.children, kw) : []
      if (node.name.toLowerCase().includes(kw) || filteredChildren.length > 0) {
        out.push({
          ...node,
          children: filteredChildren
        })
      }
    } else {
      const hay = `${node.title ?? ''} ${node.name} ${node.relPath}`.toLowerCase()
      if (hay.includes(kw)) {
        out.push(node)
      }
    }
  }
  return out
}

export function filterTagTreeNodes(nodes: TagTreeNode[], rawKeyword: string): TagTreeNode[] {
  const kw = rawKeyword.trim().toLowerCase().replace(/^#/, '')
  if (!kw) return nodes
  const out: TagTreeNode[] = []
  for (const node of nodes) {
    const filteredChildren = filterTagTreeNodes(node.children, kw)
    if (
      node.fullPath.toLowerCase().includes(kw) ||
      node.segment.toLowerCase().includes(kw) ||
      filteredChildren.length > 0
    ) {
      out.push({
        ...node,
        children: filteredChildren
      })
    }
  }
  return out
}
