import fs from 'node:fs'
import path from 'node:path'
import { Database } from 'node-sqlite3-wasm'
import type { BacklinkItem, DocKind, SearchResultItem } from '../../shared/types'
import { buildFtsQuery, tokenizeForSearch } from './tokenizer'

export interface IndexDocumentInput {
  docId: string
  relPath: string
  kind: DocKind
  title: string
  tags: string[]
  prompt?: string
  bodyText: string
  noteText: string
  sha256: string
  updatedAt: string
}

export function extractWikilinkTargets(text: string): string[] {
  if (!text) return []
  const targets = new Set<string>()
  const regex = /\[\[([^\]]+)\]\]/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    const cleaned = match[1].split('|')[0].split('#')[0].trim()
    if (cleaned) {
      targets.add(cleaned.replace(/\.(html?|md)$/i, '').toLowerCase())
    }
  }
  return Array.from(targets)
}

function makeSnippet(text: string, query: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const lower = clean.toLowerCase()
  const qLower = query.trim().toLowerCase()
  const idx = qLower ? lower.indexOf(qLower) : -1
  if (idx === -1) {
    return clean.length > 140 ? clean.slice(0, 140) + '...' : clean
  }
  const start = Math.max(0, idx - 45)
  const end = Math.min(clean.length, idx + qLower.length + 95)
  const prefix = start > 0 ? '...' : ''
  const suffix = end < clean.length ? '...' : ''
  return prefix + clean.slice(start, end) + suffix
}

export class SearchIndex {
  private db: Database

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    }
    this.db = new Database(dbPath)
    this.initSchema()
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        doc_id TEXT PRIMARY KEY,
        rel_path TEXT NOT NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        tags TEXT NOT NULL,
        prompt TEXT NOT NULL,
        preview_text TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
        doc_id UNINDEXED,
        title_tok,
        body_tok,
        note_tok,
        tags_tok,
        prompt_tok,
        tokenize='unicode61'
      );
      CREATE TABLE IF NOT EXISTS links (
        source_doc_id TEXT NOT NULL,
        target_name TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_links_target ON links(target_name);
    `)
  }

  public upsertDocument(input: IndexDocumentInput): void {
    const titleTok = tokenizeForSearch(input.title)
    const bodyTok = tokenizeForSearch(input.bodyText)
    const noteTok = tokenizeForSearch(input.noteText)
    const tagsTok = tokenizeForSearch(input.tags.join(' '))
    const promptTok = tokenizeForSearch(input.prompt ?? '')
    const previewSource = [input.noteText, input.bodyText, input.prompt ?? '']
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 4000)

    this.db.exec('BEGIN')
    try {
      this.db.run(
        `INSERT OR REPLACE INTO documents
          (doc_id, rel_path, kind, title, tags, prompt, preview_text, sha256, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.docId,
          input.relPath,
          input.kind,
          input.title,
          JSON.stringify(input.tags),
          input.prompt ?? '',
          previewSource,
          input.sha256,
          input.updatedAt
        ]
      )

      this.db.run('DELETE FROM docs_fts WHERE doc_id = ?', [input.docId])
      this.db.run(
        `INSERT INTO docs_fts (doc_id, title_tok, body_tok, note_tok, tags_tok, prompt_tok)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [input.docId, titleTok, bodyTok, noteTok, tagsTok, promptTok]
      )

      this.db.run('DELETE FROM links WHERE source_doc_id = ?', [input.docId])
      const linkSourceText =
        input.kind === 'markdown' ? `${input.bodyText}\n${input.noteText}` : input.noteText
      const targets = extractWikilinkTargets(linkSourceText)
      for (const target of targets) {
        this.db.run('INSERT INTO links (source_doc_id, target_name) VALUES (?, ?)', [
          input.docId,
          target
        ])
      }

      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  public removeDocument(docId: string): void {
    this.db.exec('BEGIN')
    try {
      this.db.run('DELETE FROM docs_fts WHERE doc_id = ?', [docId])
      this.db.run('DELETE FROM links WHERE source_doc_id = ?', [docId])
      this.db.run('DELETE FROM documents WHERE doc_id = ?', [docId])
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  public clearAll(): void {
    this.db.exec(`
      DELETE FROM docs_fts;
      DELETE FROM links;
      DELETE FROM documents;
    `)
  }

  public search(rawQuery: string, limit = 30): SearchResultItem[] {
    const ftsQuery = buildFtsQuery(rawQuery)
    if (!ftsQuery) return []

    const rows = this.db.all(
      `SELECT
        d.doc_id,
        d.rel_path,
        d.kind,
        d.title,
        d.tags,
        d.preview_text,
        bm25(docs_fts, 10.0, 2.0, 4.0, 5.0, 3.0) AS score
       FROM docs_fts
       JOIN documents d ON d.doc_id = docs_fts.doc_id
       WHERE docs_fts MATCH ?
       ORDER BY score ASC
       LIMIT ?`,
      [ftsQuery, limit]
    ) as Array<{
      doc_id: string
      rel_path: string
      kind: DocKind
      title: string
      tags: string
      preview_text: string
      score: number
    }>

    return rows.map((row) => {
      let tags: string[] = []
      try {
        tags = JSON.parse(row.tags) as string[]
      } catch {
        tags = []
      }
      return {
        docId: row.doc_id,
        relPath: row.rel_path,
        title: row.title,
        kind: row.kind,
        snippet: makeSnippet(row.preview_text, rawQuery),
        tags,
        score: Number(row.score)
      }
    })
  }

  public getBacklinks(candidateTargetNames: string[], excludeDocId?: string): BacklinkItem[] {
    const normalized = Array.from(
      new Set(
        candidateTargetNames
          .map((t) => t.replace(/\.(html?|md)$/i, '').trim().toLowerCase())
          .filter(Boolean)
      )
    )
    if (normalized.length === 0) return []

    const placeholders = normalized.map(() => '?').join(', ')
    const rows = this.db.all(
      `SELECT DISTINCT d.doc_id, d.rel_path, d.title, d.kind
       FROM links l
       JOIN documents d ON d.doc_id = l.source_doc_id
       WHERE l.target_name IN (${placeholders})`,
      normalized
    ) as Array<{
      doc_id: string
      rel_path: string
      title: string
      kind: DocKind
    }>

    return rows
      .filter((r) => r.doc_id !== excludeDocId)
      .map((r) => ({
        docId: r.doc_id,
        relPath: r.rel_path,
        title: r.title,
        kind: r.kind
      }))
  }

  public close(): void {
    if (this.db.isOpen) {
      this.db.close()
    }
  }
}
