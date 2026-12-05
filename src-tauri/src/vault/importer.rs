use regex::Regex;
use std::fs;
use std::path::{Path, PathBuf};

use crate::models::{DocKind, ImportHtmlPayload};
use crate::runtime::jsx_runtime::extract_jsx_title_and_features;
use crate::vault::sidecar::{load_or_create_sidecar, InitialSidecarMeta};

pub struct ExtractedHtmlSummary {
    pub title: String,
    pub text: String,
    pub auto_features: Vec<String>,
}

fn strip_html_tags(input: &str) -> String {
    let tag_re = Regex::new(r"<[^>]+>").unwrap();
    let stripped = tag_re.replace_all(input, " ");
    stripped
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn detect_html_features(html: &str) -> Vec<String> {
    let mut features = Vec::new();
    if Regex::new(r"(?i)(chart\.js|echarts|plotly|recharts|<canvas\b)")
        .unwrap()
        .is_match(html)
    {
        features.push("含图表".to_string());
    }
    if Regex::new(r"(?i)(katex|mathjax|\\\(|\\\[)")
        .unwrap()
        .is_match(html)
    {
        features.push("数学公式".to_string());
    }
    if Regex::new(r"(?i)(<input\b|<select\b|<button\b|addEventListener|onclick=)")
        .unwrap()
        .is_match(html)
    {
        features.push("可交互".to_string());
    }
    if Regex::new(r"(?i)<svg\b").unwrap().is_match(html) {
        features.push("SVG矢量".to_string());
    }
    features
}

pub fn extract_title_and_features(html: &str, fallback_title: &str) -> ExtractedHtmlSummary {
    let title_re = Regex::new(r"(?is)<title\b[^>]*>(.*?)</title>").unwrap();
    let h1_re = Regex::new(r"(?is)<h1\b[^>]*>(.*?)</h1>").unwrap();
    let noise_re = Regex::new(r"(?is)<(script|style|noscript|template)\b[^>]*>.*?</(script|style|noscript|template)>").unwrap();

    let title_tag = title_re
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| strip_html_tags(m.as_str()))
        .unwrap_or_default();
    let h1_tag = h1_re
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| strip_html_tags(m.as_str()))
        .unwrap_or_default();

    let title = if !title_tag.is_empty() {
        title_tag
    } else if !h1_tag.is_empty() {
        h1_tag
    } else if !fallback_title.trim().is_empty() {
        fallback_title.trim().to_string()
    } else {
        "Untitled Artifact".to_string()
    };

    let without_noise = noise_re.replace_all(html, " ");
    let text = strip_html_tags(&without_noise);
    let auto_features = detect_html_features(html);

    ExtractedHtmlSummary {
        title,
        text,
        auto_features,
    }
}

pub fn sanitize_filename(raw: &str, fallback: &str) -> String {
    let invalid_re = Regex::new(r#"[<>:"/\\|?*\x00-\x1f]"#).unwrap();
    let reserved_re = Regex::new(r"(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])$").unwrap();

    let replaced = invalid_re.replace_all(raw, " ");
    let collapsed = replaced
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_end_matches(['.', ' '])
        .to_string();

    let mut cleaned = if collapsed.is_empty() || reserved_re.is_match(&collapsed) {
        fallback.to_string()
    } else {
        collapsed
    };

    if cleaned.chars().count() > 80 {
        cleaned = cleaned
            .chars()
            .take(80)
            .collect::<String>()
            .trim_end_matches(['.', ' '])
            .to_string();
    }

    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

pub fn resolve_unique_file_path(dir: &Path, base_name: &str, ext: &str) -> PathBuf {
    let normalized_ext = if ext.starts_with('.') {
        ext.to_string()
    } else {
        format!(".{}", ext)
    };
    let mut candidate = dir.join(format!("{}{}", base_name, normalized_ext));
    let mut counter = 2usize;
    while candidate.exists() {
        candidate = dir.join(format!("{}-{}{}", base_name, counter, normalized_ext));
        counter += 1;
    }
    candidate
}

fn resolve_target_dir_inside_vault(
    vault_root: &Path,
    target_dir: Option<&str>,
) -> Result<PathBuf, String> {
    let root_resolved = fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf());
    let Some(sub) = target_dir.filter(|s| !s.trim().is_empty()) else {
        return Ok(root_resolved);
    };
    let candidate = root_resolved.join(sub);
    fs::create_dir_all(&candidate).map_err(|e| e.to_string())?;
    let resolved = fs::canonicalize(&candidate).unwrap_or(candidate);
    if resolved != root_resolved && !resolved.starts_with(&root_resolved) {
        return Err("Target directory escapes vault root".to_string());
    }
    Ok(resolved)
}

pub fn detect_code_format(source: &str) -> &'static str {
    let trimmed = source.trim();
    if Regex::new(r"(?i)^\s*(<!doctype|<html\b)")
        .unwrap()
        .is_match(trimmed)
    {
        return "html";
    }
    if Regex::new(r#"(?m)(^\s*import\s+[\s\S]*?\s+from\s+['"]react['"]|export\s+default\s+(?:function|const|class)|return\s*\(\s*<)"#)
        .unwrap()
        .is_match(trimmed)
        && !Regex::new(r"(?i)<body\b").unwrap().is_match(trimmed)
    {
        return "tsx";
    }
    "html"
}

pub struct ImportedArtifact {
    pub abs_path: PathBuf,
    pub rel_path: String,
    pub doc_id: String,
    pub kind: DocKind,
}

pub fn import_html_source(
    vault_root: &Path,
    input: &ImportHtmlPayload,
) -> Result<ImportedArtifact, String> {
    let dest_dir = resolve_target_dir_inside_vault(vault_root, input.target_dir.as_deref())?;
    let format = input
        .format
        .as_deref()
        .unwrap_or_else(|| detect_code_format(&input.html));
    let is_jsx = format == "jsx" || format == "tsx";
    let ext = match format {
        "jsx" => ".jsx",
        "tsx" => ".tsx",
        _ => ".html",
    };

    let fallback_name = input
        .filename
        .as_deref()
        .and_then(|f| Path::new(f).file_stem().map(|s| s.to_string_lossy().to_string()))
        .unwrap_or_else(|| "ReactArtifact".to_string());

    let (title, auto_features) = if is_jsx {
        let ext_info = extract_jsx_title_and_features(&input.html, &fallback_name);
        (ext_info.title, ext_info.auto_features)
    } else {
        let ext_info = extract_title_and_features(&input.html, "");
        (ext_info.title, ext_info.auto_features)
    };

    let raw_base = input
        .filename
        .as_deref()
        .and_then(|f| Path::new(f).file_stem().map(|s| s.to_string_lossy().to_string()))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| title.clone());

    let safe_base = sanitize_filename(&raw_base, "untitled-artifact");
    let abs_path = resolve_unique_file_path(&dest_dir, &safe_base, ext);
    fs::write(&abs_path, &input.html).map_err(|e| e.to_string())?;

    let sidecar = load_or_create_sidecar(
        &abs_path,
        InitialSidecarMeta {
            title: Some(title),
            auto_features,
            prompt: input.prompt.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
            source_model: input.source_model.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
            tags: input
                .tags
                .clone()
                .unwrap_or_default()
                .into_iter()
                .filter(|t| !t.trim().is_empty())
                .collect(),
            ..Default::default()
        },
    )?;

    let rel_path = abs_path
        .strip_prefix(fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf()))
        .unwrap_or(&abs_path)
        .to_string_lossy()
        .replace('\\', "/");

    Ok(ImportedArtifact {
        abs_path,
        rel_path,
        doc_id: sidecar.doc_id,
        kind: if is_jsx { DocKind::Jsx } else { DocKind::Html },
    })
}

pub fn import_files_from_paths(
    vault_root: &Path,
    file_paths: &[String],
    target_dir: Option<&str>,
) -> Result<Vec<PathBuf>, String> {
    let dest_dir = resolve_target_dir_inside_vault(vault_root, target_dir)?;
    let mut imported = Vec::new();

    for src in file_paths {
        let src_path = Path::new(src);
        if !src_path.is_file() {
            continue;
        }
        let Some(stem) = src_path.file_stem().map(|s| s.to_string_lossy().to_string()) else {
            continue;
        };
        let ext_lower = src_path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();

        if ext_lower == "html" || ext_lower == "htm" {
            let html = fs::read_to_string(src_path).map_err(|e| e.to_string())?;
            let safe_base = sanitize_filename(&stem, "untitled-artifact");
            let dest_path = resolve_unique_file_path(&dest_dir, &safe_base, ".html");
            fs::write(&dest_path, &html).map_err(|e| e.to_string())?;
            let extracted = extract_title_and_features(&html, &stem);
            load_or_create_sidecar(
                &dest_path,
                InitialSidecarMeta {
                    title: Some(extracted.title),
                    auto_features: extracted.auto_features,
                    ..Default::default()
                },
            )?;
            imported.push(dest_path);
        } else if ext_lower == "jsx" || ext_lower == "tsx" {
            let source = fs::read_to_string(src_path).map_err(|e| e.to_string())?;
            let safe_base = sanitize_filename(&stem, "untitled-artifact");
            let dest_path = resolve_unique_file_path(&dest_dir, &safe_base, &format!(".{}", ext_lower));
            fs::write(&dest_path, &source).map_err(|e| e.to_string())?;
            let extracted = extract_jsx_title_and_features(&source, &stem);
            load_or_create_sidecar(
                &dest_path,
                InitialSidecarMeta {
                    title: Some(extracted.title),
                    auto_features: extracted.auto_features,
                    ..Default::default()
                },
            )?;
            imported.push(dest_path);
        } else if ext_lower == "md" {
            let safe_base = sanitize_filename(&stem, "untitled-note");
            let dest_path = resolve_unique_file_path(&dest_dir, &safe_base, ".md");
            fs::copy(src_path, &dest_path).map_err(|e| e.to_string())?;
            imported.push(dest_path);
        }
    }
    Ok(imported)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn extracts_html_and_sanitizes_filenames() {
        let html = r#"<!doctype html><html><head><title>神经网络</title><style>.x{}</style><script>const s=1;</script></head><body><h1>梯度下降</h1><canvas></canvas><svg></svg><button onclick="a()">Go</button><p>\(x^2\)</p></body></html>"#;
        let info = extract_title_and_features(html, "");
        assert_eq!(info.title, "神经网络");
        assert!(info.text.contains("梯度下降"));
        assert!(!info.text.contains("const s=1"));
        assert!(info.auto_features.contains(&"含图表".to_string()));
        assert!(info.auto_features.contains(&"数学公式".to_string()));
        assert!(info.auto_features.contains(&"可交互".to_string()));
        assert!(info.auto_features.contains(&"SVG矢量".to_string()));

        assert_eq!(sanitize_filename("A<B>:C/D\\E|F?G*H", "x"), "A B C D E F G H");
        assert_eq!(sanitize_filename("CON", "untitled-artifact"), "untitled-artifact");
    }

    #[test]
    fn imports_html_and_auto_detected_tsx() {
        let dir = tempdir().unwrap();
        let vault = dir.path();
        let first = import_html_source(
            vault,
            &ImportHtmlPayload {
                html: "<html><head><title>测试</title></head><body>Hi</body></html>".into(),
                filename: None,
                target_dir: None,
                prompt: None,
                source_model: None,
                tags: Some(vec!["tag1".into()]),
                format: None,
            },
        )
        .unwrap();
        let second = import_html_source(
            vault,
            &ImportHtmlPayload {
                html: "<html><head><title>测试</title></head><body>Hi</body></html>".into(),
                filename: None,
                target_dir: None,
                prompt: None,
                source_model: None,
                tags: None,
                format: None,
            },
        )
        .unwrap();
        assert_eq!(first.rel_path, "测试.html");
        assert_eq!(second.rel_path, "测试-2.html");

        let tsx = import_html_source(
            vault,
            &ImportHtmlPayload {
                html: "import { useState } from 'react';\nexport default function QuickPlot() { const [x] = useState(0); return <button>{x}</button>; }".into(),
                filename: None,
                target_dir: None,
                prompt: None,
                source_model: None,
                tags: None,
                format: None,
            },
        )
        .unwrap();
        assert_eq!(tsx.kind, DocKind::Jsx);
        assert_eq!(tsx.rel_path, "QuickPlot.tsx");
    }
}
