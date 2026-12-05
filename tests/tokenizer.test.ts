import { describe, expect, it } from 'vitest'
import { buildFtsQuery, tokenizeForSearch } from '../src/main/indexer/tokenizer'

describe('tokenizer', () => {
  it('segments mixed Chinese and English text into searchable tokens', () => {
    const out = tokenizeForSearch('Attention机制交互图解与Transformer架构')
    expect(out).toContain('attention')
    expect(out).toContain('transformer')
    expect(out).toContain('机制')
    expect(out).toContain('交互')
    expect(out).toContain('图解')
    expect(out).toContain('架构')
  })

  it('escapes FTS5 special characters safely in buildFtsQuery', () => {
    const query = buildFtsQuery('C++ "Attention"* (v2): 机制-测试')
    expect(query).toContain('"attention"*')
    expect(query).toContain('"机制"*')
    expect(query).toContain('"测试"*')
    expect(query).not.toContain('""*')
  })

  it('returns empty string for blank or punctuation-only queries', () => {
    expect(buildFtsQuery('   ')).toBe('')
    expect(buildFtsQuery('---***""()')).toBe('')
  })
})
