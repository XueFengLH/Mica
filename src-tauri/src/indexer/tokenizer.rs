use std::collections::HashSet;

fn is_cjk(ch: char) -> bool {
    let code = ch as u32;
    (0x4E00..=0x9FFF).contains(&code)
        || (0x3400..=0x4DBF).contains(&code)
        || (0xF900..=0xFAFF).contains(&code)
}

fn is_ascii_word_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_'
}

/// Segment mixed Chinese/English text into space-delimited tokens for SQLite FTS5's
/// unicode61 tokenizer. Emits ASCII words, individual CJK characters, and sliding
/// CJK bigrams so both single-char and multi-char Chinese queries match reliably.
pub fn tokenize_for_search(text: &str) -> String {
    if text.trim().is_empty() {
        return String::new();
    }

    let mut tokens: Vec<String> = Vec::new();
    let mut ascii_buf = String::new();
    let mut cjk_run: Vec<char> = Vec::new();

    let flush_ascii = |buf: &mut String, out: &mut Vec<String>| {
        if !buf.is_empty() {
            out.push(buf.to_lowercase());
            buf.clear();
        }
    };

    let flush_cjk = |run: &mut Vec<char>, out: &mut Vec<String>| {
        if run.is_empty() {
            return;
        }
        for &c in run.iter() {
            out.push(c.to_string());
        }
        if run.len() >= 2 {
            for win in run.windows(2) {
                let mut bigram = String::with_capacity(6);
                bigram.push(win[0]);
                bigram.push(win[1]);
                out.push(bigram);
            }
        }
        run.clear();
    };

    for ch in text.chars() {
        if is_ascii_word_char(ch) {
            flush_cjk(&mut cjk_run, &mut tokens);
            ascii_buf.push(ch);
        } else if is_cjk(ch) {
            flush_ascii(&mut ascii_buf, &mut tokens);
            cjk_run.push(ch);
        } else if ch.is_alphanumeric() {
            flush_cjk(&mut cjk_run, &mut tokens);
            for lc in ch.to_lowercase() {
                ascii_buf.push(lc);
            }
        } else {
            flush_ascii(&mut ascii_buf, &mut tokens);
            flush_cjk(&mut cjk_run, &mut tokens);
        }
    }
    flush_ascii(&mut ascii_buf, &mut tokens);
    flush_cjk(&mut cjk_run, &mut tokens);

    tokens.join(" ")
}

/// Convert a raw user search string into a safe FTS5 MATCH query.
pub fn build_fts_query(raw_query: &str) -> String {
    let trimmed = raw_query.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    let mut terms: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut ascii_buf = String::new();
    let mut cjk_run: Vec<char> = Vec::new();

    let push_term = |term: String, seen: &mut HashSet<String>, out: &mut Vec<String>| {
        if !term.is_empty() && seen.insert(term.clone()) {
            out.push(term);
        }
    };

    let flush_ascii = |buf: &mut String, seen: &mut HashSet<String>, out: &mut Vec<String>| {
        if !buf.is_empty() {
            let lower = buf.to_lowercase();
            buf.clear();
            push_term(lower, seen, out);
        }
    };

    let flush_cjk = |run: &mut Vec<char>, seen: &mut HashSet<String>, out: &mut Vec<String>| {
        if run.is_empty() {
            return;
        }
        if run.len() == 1 {
            push_term(run[0].to_string(), seen, out);
        } else {
            for win in run.windows(2) {
                let mut bigram = String::with_capacity(6);
                bigram.push(win[0]);
                bigram.push(win[1]);
                push_term(bigram, seen, out);
            }
        }
        run.clear();
    };

    for ch in trimmed.chars() {
        if is_ascii_word_char(ch) {
            flush_cjk(&mut cjk_run, &mut seen, &mut terms);
            ascii_buf.push(ch);
        } else if is_cjk(ch) {
            flush_ascii(&mut ascii_buf, &mut seen, &mut terms);
            cjk_run.push(ch);
        } else if ch.is_alphanumeric() {
            flush_cjk(&mut cjk_run, &mut seen, &mut terms);
            for lc in ch.to_lowercase() {
                ascii_buf.push(lc);
            }
        } else {
            flush_ascii(&mut ascii_buf, &mut seen, &mut terms);
            flush_cjk(&mut cjk_run, &mut seen, &mut terms);
        }
    }
    flush_ascii(&mut ascii_buf, &mut seen, &mut terms);
    flush_cjk(&mut cjk_run, &mut seen, &mut terms);

    if terms.is_empty() {
        return String::new();
    }

    terms
        .into_iter()
        .map(|tok| {
            let safe = tok.replace('"', "\"\"");
            format!("\"{}\"*", safe)
        })
        .collect::<Vec<_>>()
        .join(" AND ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segments_mixed_cjk_and_ascii() {
        let out = tokenize_for_search("Attention机制交互图解与Transformer架构");
        assert!(out.contains("attention"));
        assert!(out.contains("transformer"));
        assert!(out.contains("机制"));
        assert!(out.contains("交互"));
        assert!(out.contains("图解"));
        assert!(out.contains("架构"));
    }

    #[test]
    fn escapes_fts5_special_characters() {
        let q = build_fts_query("C++ \"Attention\"* (v2): 机制-测试");
        assert!(q.contains("\"attention\"*"));
        assert!(q.contains("\"机制\"*"));
        assert!(q.contains("\"测试\"*"));
        assert!(!q.contains("\"\"*"));
    }

    #[test]
    fn empty_for_punctuation_only() {
        assert_eq!(build_fts_query("   "), "");
        assert_eq!(build_fts_query("---***\"\"()"), "");
    }
}
