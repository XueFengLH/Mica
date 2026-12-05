const zhSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
    : null

const CJK_RUN_REGEX = /[\u4e00-\u9fff\u3400-\u4dbf]{2,}/g
const TOKEN_CHAR_REGEX = /[\p{L}\p{N}_]+/u

/**
 * Segment mixed Chinese/English text into space-delimited tokens suitable for
 * SQLite FTS5's unicode61 tokenizer without native C++ tokenizer plugins.
 * Also emits bigrams across contiguous CJK runs so arbitrary 2-char Chinese
 * queries match even when Intl.Segmenter splits compound words into single chars.
 */
export function tokenizeForSearch(text: string): string {
  if (!text) return ''
  const normalized = text.normalize('NFKC').trim()
  if (!normalized) return ''

  const tokens: string[] = []

  if (zhSegmenter) {
    for (const seg of zhSegmenter.segment(normalized)) {
      const word = seg.segment.trim().toLowerCase()
      if (!word || !TOKEN_CHAR_REGEX.test(word)) continue
      tokens.push(word)
    }
  } else {
    const matches = normalized.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []
    tokens.push(...matches)
  }

  // Emit sliding bigrams across contiguous CJK runs (e.g., "机制交互图解" -> "机制 制交 交互 互图 图解")
  const cjkRuns = normalized.match(CJK_RUN_REGEX)
  if (cjkRuns) {
    for (const run of cjkRuns) {
      const chars = Array.from(run)
      for (let i = 0; i < chars.length - 1; i++) {
        tokens.push(chars[i] + chars[i + 1])
      }
    }
  }

  return tokens.join(' ')
}

/**
 * Convert a raw user search string into a safe FTS5 MATCH query.
 * Escapes double quotes and uses prefix matching on segmented terms.
 */
export function buildFtsQuery(rawQuery: string): string {
  const trimmed = rawQuery.trim()
  if (!trimmed) return ''

  const rawTokens: string[] = []
  if (zhSegmenter) {
    for (const seg of zhSegmenter.segment(trimmed.normalize('NFKC'))) {
      const piece = seg.segment.trim().toLowerCase()
      if (!piece || !TOKEN_CHAR_REGEX.test(piece)) continue
      rawTokens.push(piece)
    }
  } else {
    const matches = trimmed.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []
    rawTokens.push(...matches)
  }

  // Deduplicate while preserving order
  const uniqueTokens = Array.from(new Set(rawTokens))
  if (uniqueTokens.length === 0) return ''

  return uniqueTokens
    .map((tok) => {
      const safe = tok.replace(/"/g, '""')
      return `"${safe}"*`
    })
    .join(' AND ')
}
