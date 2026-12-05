import { describe, expect, it } from 'vitest'
import { SearchIndex } from '../src/main/indexer/searchIndex'

describe('SearchIndex (node-sqlite3-wasm + FTS5)', () => {
  it('indexes Chinese/English HTML docs, companion notes, tags, and prompts with BM25 ranking', () => {
    const index = new SearchIndex(':memory:')

    index.upsertDocument({
      docId: 'doc-attention',
      relPath: 'ML/Attention.html',
      kind: 'html',
      title: 'Attention机制交互图解',
      tags: ['深度学习', 'Transformer'],
      prompt: '请生成一个可视化自注意力权重的交互页面',
      bodyText: 'Self-Attention 通过 Softmax 归一化 Query 和 Key 的点积。',
      noteText: '重点复习缩放因子根号 dk，参考 [[深度学习总纲]]',
      sha256: 'abc',
      updatedAt: '2026-12-05T00:00:00Z'
    })

    index.upsertDocument({
      docId: 'doc-sort',
      relPath: 'Algo/Sort.html',
      kind: 'html',
      title: '排序算法可视化实验室',
      tags: ['算法'],
      prompt: '冒泡排序和插入排序动画',
      bodyText: '使用 Canvas 动画展示冒泡排序比较过程。',
      noteText: '',
      sha256: 'def',
      updatedAt: '2026-12-05T00:00:00Z'
    })

    index.upsertDocument({
      docId: 'doc-overview',
      relPath: '深度学习总纲.md',
      kind: 'markdown',
      title: '深度学习总纲',
      tags: ['总纲'],
      bodyText: '包含 [[Attention机制交互图解]] 与 [[排序算法可视化实验室]]。',
      noteText: '',
      sha256: 'ghi',
      updatedAt: '2026-12-05T00:00:00Z'
    })

    const zhHits = index.search('自注意力')
    expect(zhHits.length).toBeGreaterThanOrEqual(1)
    expect(zhHits[0].docId).toBe('doc-attention')

    const noteHits = index.search('缩放因子')
    expect(noteHits.length).toBe(1)
    expect(noteHits[0].docId).toBe('doc-attention')

    const promptHits = index.search('冒泡排序')
    expect(promptHits.length).toBe(1)
    expect(promptHits[0].docId).toBe('doc-sort')

    const backlinksToAttention = index.getBacklinks(['Attention机制交互图解', 'ML/Attention'], 'doc-attention')
    expect(backlinksToAttention.map((b) => b.docId)).toContain('doc-overview')

    const backlinksToOverview = index.getBacklinks(['深度学习总纲'], 'doc-overview')
    expect(backlinksToOverview.map((b) => b.docId)).toContain('doc-attention')

    index.removeDocument('doc-sort')
    expect(index.search('冒泡排序')).toHaveLength(0)

    index.clearAll()
    expect(index.search('Attention')).toHaveLength(0)

    index.close()
  })
})
