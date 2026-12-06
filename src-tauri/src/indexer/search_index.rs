use std::collections::HashSet;
use std::fs;
use std::path::Path;
use regex::Regex;
use rusqlite::{params, Connection};

use crate::indexer::tokenizer::{build_fts_query, tokenize_for_search};
use crate::models::{BacklinkItem, DocKind, SearchResultItem};

pub struct IndexDocumentInput<'a> {
    pub doc_id: &'a str,
    pub rel_path: &'a str,
    pub kind: DocKind,
    pub title: &'a str,
    pub tags: &'a [String],
    pub prompt: Option<&'a str>,
    pub body_text: &'a str,
    pub note_text: &'a str,
    pub sha256: &'a str,
    pub updated_at: &'a str,
}

fn kind_to_str(kind: DocKind) -> &'static str {
    match kind {
        DocKind::Html => "html",
        DocKind::Jsx => "jsx",
        DocKind::Markdown => "markdown",
    }
}

fn str_to_kind(raw: &str) -> DocKind {
    match raw {
        "jsx" => DocKind::Jsx,
        "markdown" => DocKind::Markdown,
        _ => DocKind::Html,
    }
}

pub fn extract_wikilink_targets(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    let re = Regex::new(r"\[\[([^\]]+)\]\]").unwrap();
    let ext_re = Regex::new(r"(?i)\.(html?|jsx|tsx|md)$").unwrap();
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    for cap in re.captures_iter(text) {
        let raw = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let clean = raw
            .split('|')
            .next()
            .unwrap_or("")
            .split('#')
            .next()
            .unwrap_or("")
            .trim();
        if !clean.is_empty() {
            let norm = ext_re.replace(clean, "").to_lowercase();
            if seen.insert(norm.clone()) {
                out.push(norm);
            }
        }
    }
    out
}

fn make_snippet(text: &str, query: &str) -> String {
    let clean: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        return String::new();
    }
    let q_lower = query.trim().to_lowercase();
    let lower = clean.to_lowercase();
    if !q_lower.is_empty() {
        if let Some(byte_idx) = lower.find(&q_lower) {
            let char_idx = lower[..byte_idx].chars().count();
            let chars: Vec<char> = clean.chars().collect();
            let q_chars = q_lower.chars().count();
            let start = char_idx.saturating_sub(45);
            let end = (char_idx + q_chars + 95).min(chars.len());
            let prefix = if start > 0 { "..." } else { "" };
            let suffix = if end < chars.len() { "..." } else { "" };
            let slice: String = chars[start..end].iter().collect();
            return format!("{}{}{}", prefix, slice, suffix);
        }
    }
    let chars: Vec<char> = clean.chars().collect();
    if chars.len() > 140 {
        let slice: String = chars[..140].iter().collect();
        format!("{}...", slice)
    } else {
        clean
    }
}

pub struct SearchIndex {
    conn: Connection,
}

impl SearchIndex {
    pub fn open(db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
        let idx = Self { conn };
        idx.init_schema()?;
        Ok(idx)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        let idx = Self { conn };
        idx.init_schema()?;
        Ok(idx)
    }

    fn init_schema(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "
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
                ",
            )
            .map_err(|e| e.to_string())
    }

    pub fn upsert_document(&mut self, input: IndexDocumentInput<'_>) -> Result<(), String> {
        let title_tok = tokenize_for_search(input.title);
        let body_tok = tokenize_for_search(input.body_text);
        let note_tok = tokenize_for_search(input.note_text);
        let tags_joined = input.tags.join(" ");
        let tags_tok = tokenize_for_search(&tags_joined);
        let prompt_str = input.prompt.unwrap_or("");
        let prompt_tok = tokenize_for_search(prompt_str);
        let tags_json = serde_json::to_string(input.tags).unwrap_or_else(|_| "[]".to_string());

        let preview_joined = [input.note_text, input.body_text, prompt_str]
            .iter()
            .filter(|s| !s.is_empty())
            .copied()
            .collect::<Vec<_>>()
            .join(" ");
        let preview_clean: String = preview_joined
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(4000)
            .collect();

        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT OR REPLACE INTO documents
              (doc_id, rel_path, kind, title, tags, prompt, preview_text, sha256, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                input.doc_id,
                input.rel_path,
                kind_to_str(input.kind),
                input.title,
                tags_json,
                prompt_str,
                preview_clean,
                input.sha256,
                input.updated_at,
            ],
        )
        .map_err(|e| e.to_string())?;

        tx.execute("DELETE FROM docs_fts WHERE doc_id = ?1", params![input.doc_id])
            .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO docs_fts (doc_id, title_tok, body_tok, note_tok, tags_tok, prompt_tok)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![input.doc_id, title_tok, body_tok, note_tok, tags_tok, prompt_tok],
        )
        .map_err(|e| e.to_string())?;

        tx.execute("DELETE FROM links WHERE source_doc_id = ?1", params![input.doc_id])
            .map_err(|e| e.to_string())?;

        let link_source = if input.kind == DocKind::Markdown {
            format!("{}\n{}", input.body_text, input.note_text)
        } else {
            input.note_text.to_string()
        };
        for target in extract_wikilink_targets(&link_source) {
            tx.execute(
                "INSERT INTO links (source_doc_id, target_name) VALUES (?1, ?2)",
                params![input.doc_id, target],
            )
            .map_err(|e| e.to_string())?;
        }

        tx.commit().map_err(|e| e.to_string())
    }

    pub fn remove_document(&mut self, doc_id: &str) -> Result<(), String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM docs_fts WHERE doc_id = ?1", params![doc_id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM links WHERE source_doc_id = ?1", params![doc_id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM documents WHERE doc_id = ?1", params![doc_id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn clear_all(&mut self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "DELETE FROM docs_fts;
                 DELETE FROM links;
                 DELETE FROM documents;",
            )
            .map_err(|e| e.to_string())
    }

    pub fn search(&self, raw_query: &str, limit: usize) -> Result<Vec<SearchResultItem>, String> {
        let fts_query = build_fts_query(raw_query);
        if fts_query.is_empty() {
            return Ok(Vec::new());
        }

        let mut stmt = self
            .conn
            .prepare(
                "SELECT
                    d.doc_id,
                    d.rel_path,
                    d.kind,
                    d.title,
                    d.tags,
                    d.preview_text,
                    bm25(docs_fts, 10.0, 2.0, 4.0, 5.0, 3.0) AS score
                 FROM docs_fts
                 JOIN documents d ON d.doc_id = docs_fts.doc_id
                 WHERE docs_fts MATCH ?1
                 ORDER BY score ASC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![fts_query, limit as i64], |row| {
                let tags_raw: String = row.get(4)?;
                let tags: Vec<String> = serde_json::from_str(&tags_raw).unwrap_or_default();
                let preview: String = row.get(5)?;
                let kind_str: String = row.get(2)?;
                Ok(SearchResultItem {
                    doc_id: row.get(0)?,
                    rel_path: row.get(1)?,
                    kind: str_to_kind(&kind_str),
                    title: row.get(3)?,
                    snippet: make_snippet(&preview, raw_query),
                    tags,
                    score: row.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_backlinks(
        &self,
        candidate_targets: &[String],
        exclude_doc_id: Option<&str>,
    ) -> Result<Vec<BacklinkItem>, String> {
        let ext_re = Regex::new(r"(?i)\.(html?|jsx|tsx|md)$").unwrap();
        let mut normalized: Vec<String> = Vec::new();
        let mut seen = HashSet::new();
        for t in candidate_targets {
            let norm = ext_re.replace(t.trim(), "").to_lowercase();
            if !norm.is_empty() && seen.insert(norm.clone()) {
                normalized.push(norm);
            }
        }
        if normalized.is_empty() {
            return Ok(Vec::new());
        }

        let placeholders = (1..=normalized.len())
            .map(|i| format!("?{}", i))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT DISTINCT d.doc_id, d.rel_path, d.title, d.kind
             FROM links l
             JOIN documents d ON d.doc_id = l.source_doc_id
             WHERE l.target_name IN ({})",
            placeholders
        );

        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let params_iter = rusqlite::params_from_iter(normalized.iter());
        let rows = stmt
            .query_map(params_iter, |row| {
                let kind_str: String = row.get(3)?;
                Ok(BacklinkItem {
                    doc_id: row.get(0)?,
                    rel_path: row.get(1)?,
                    title: row.get(2)?,
                    kind: str_to_kind(&kind_str),
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for item in rows {
            let bl = item.map_err(|e| e.to_string())?;
            if exclude_doc_id != Some(bl.doc_id.as_str()) {
                out.push(bl);
            }
        }
        Ok(out)
    }

    pub fn get_all_links(&self) -> Result<Vec<(String, String)>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT source_doc_id, target_name FROM links")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexes_and_searches_chinese_english_with_backlinks() {
        let mut idx = SearchIndex::open_in_memory().unwrap();
        idx.upsert_document(IndexDocumentInput {
            doc_id: "doc-attention",
            rel_path: "ML/Attention.html",
            kind: DocKind::Html,
            title: "Attention机制交互图解",
            tags: &["深度学习".into(), "Transformer".into()],
            prompt: Some("请生成一个可视化自注意力权重的交互页面"),
            body_text: "Self-Attention 通过 Softmax 归一化 Query 和 Key 的点积。",
            note_text: "重点复习缩放因子根号 dk，参考 [[深度学习总纲]]",
            sha256: "abc",
            updated_at: "2026-12-05T00:00:00Z",
        })
        .unwrap();

        idx.upsert_document(IndexDocumentInput {
            doc_id: "doc-sort",
            rel_path: "Algo/Sort.html",
            kind: DocKind::Html,
            title: "排序算法可视化实验室",
            tags: &["算法".into()],
            prompt: Some("冒泡排序和插入排序动画"),
            body_text: "使用 Canvas 动画展示冒泡排序比较过程。",
            note_text: "",
            sha256: "def",
            updated_at: "2026-12-05T00:00:00Z",
        })
        .unwrap();

        idx.upsert_document(IndexDocumentInput {
            doc_id: "doc-overview",
            rel_path: "深度学习总纲.md",
            kind: DocKind::Markdown,
            title: "深度学习总纲",
            tags: &["总纲".into()],
            prompt: None,
            body_text: "包含 [[Attention机制交互图解]] 与 [[排序算法可视化实验室]]。",
            note_text: "",
            sha256: "ghi",
            updated_at: "2026-12-05T00:00:00Z",
        })
        .unwrap();

        let zh = idx.search("自注意力", 20).unwrap();
        assert!(!zh.is_empty());
        assert_eq!(zh[0].doc_id, "doc-attention");

        let note = idx.search("缩放因子", 20).unwrap();
        assert_eq!(note.len(), 1);
        assert_eq!(note[0].doc_id, "doc-attention");

        let prompt = idx.search("冒泡排序", 20).unwrap();
        assert_eq!(prompt.len(), 1);
        assert_eq!(prompt[0].doc_id, "doc-sort");

        let bl_att = idx
            .get_backlinks(
                &["Attention机制交互图解".into(), "ML/Attention".into()],
                Some("doc-attention"),
            )
            .unwrap();
        assert!(bl_att.iter().any(|b| b.doc_id == "doc-overview"));

        let bl_ov = idx
            .get_backlinks(&["深度学习总纲".into()], Some("doc-overview"))
            .unwrap();
        assert!(bl_ov.iter().any(|b| b.doc_id == "doc-attention"));

        idx.remove_document("doc-sort").unwrap();
        assert!(idx.search("冒泡排序", 20).unwrap().is_empty());

        idx.clear_all().unwrap();
        assert!(idx.search("Attention", 20).unwrap().is_empty());
    }
}
