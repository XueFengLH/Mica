use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use chrono::Utc;
use regex::Regex;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::Path;
use url::Url;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

use crate::models::{DocKind, ExportResult, MicaSidecar};
use crate::runtime::asset_proxy::CachedUrlEntry;
use crate::runtime::jsx_runtime::{build_import_map, build_jsx_sandbox_html, collect_import_specifiers};
use crate::vault::sidecar::atomic_write;

fn mime_by_ext(ext: &str) -> &'static str {
    match ext.to_lowercase().as_str() {
        ".css" => "text/css",
        ".js" | ".mjs" => "application/javascript",
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".woff" => "font/woff",
        ".woff2" => "font/woff2",
        ".ttf" => "font/ttf",
        _ => "application/octet-stream",
    }
}

fn read_url_index(vault_root: &Path) -> HashMap<String, CachedUrlEntry> {
    let index_path = vault_root
        .join(".mica")
        .join("assets")
        .join("url-index.json");
    fs::read_to_string(index_path)
        .ok()
        .and_then(|s| serde_json::from_str::<HashMap<String, CachedUrlEntry>>(&s).ok())
        .unwrap_or_default()
}

struct ResolvedAsset {
    bytes: Vec<u8>,
    content_type: String,
}

fn resolve_cached_remote(
    vault_root: &Path,
    url_index: &HashMap<String, CachedUrlEntry>,
    raw_url: &str,
) -> Option<ResolvedAsset> {
    let mut current = Url::parse(raw_url).ok()?;
    for _ in 0..5 {
        let entry = url_index.get(current.as_str())?;
        if (300..400).contains(&entry.status) {
            let loc = entry.location.as_deref()?;
            current = current.join(loc).ok()?;
            continue;
        }
        let hash = entry.content_hash.as_deref()?;
        let asset_path = vault_root.join(".mica").join("assets").join(hash);
        let bytes = fs::read(asset_path).ok()?;
        let ct = entry
            .content_type
            .as_deref()
            .and_then(|s| s.split(';').next())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("application/octet-stream")
            .to_string();
        return Some(ResolvedAsset {
            bytes,
            content_type: ct,
        });
    }
    None
}

fn resolve_local_relative(
    vault_root: &Path,
    doc_dir: &Path,
    raw_url: &str,
) -> Option<ResolvedAsset> {
    let lower = raw_url.to_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("blob:")
        || lower.starts_with("mailto:")
        || lower.starts_with('#')
        || lower.starts_with("//")
    {
        return None;
    }
    let clean = raw_url.split('?').next()?.split('#').next()?.trim();
    if clean.is_empty() {
        return None;
    }
    let vault_canon = fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf());
    let target = fs::canonicalize(doc_dir.join(clean)).ok()?;
    if target != vault_canon && !target.starts_with(&vault_canon) {
        return None;
    }
    if !target.is_file() {
        return None;
    }
    let ext = target
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let bytes = fs::read(&target).ok()?;
    Some(ResolvedAsset {
        bytes,
        content_type: mime_by_ext(&ext).to_string(),
    })
}

fn resolve_asset(
    vault_root: &Path,
    doc_dir: &Path,
    url_index: &HashMap<String, CachedUrlEntry>,
    raw_url: &str,
    base_url: Option<&str>,
) -> Option<ResolvedAsset> {
    let mut normalized = raw_url.trim().to_string();
    if normalized.is_empty() || normalized.starts_with("data:") || normalized.starts_with("blob:") {
        return None;
    }
    if normalized.starts_with("//") {
        normalized = format!("https:{}", normalized);
    }
    if let Some(base) = base_url {
        if !normalized.starts_with("http://") && !normalized.starts_with("https://") {
            if let Ok(joined) = Url::parse(base).and_then(|b| b.join(&normalized)) {
                normalized = joined.to_string();
            }
        }
    }
    if normalized.starts_with("http://") || normalized.starts_with("https://") {
        resolve_cached_remote(vault_root, url_index, &normalized)
    } else {
        resolve_local_relative(vault_root, doc_dir, &normalized)
    }
}

fn inline_css_urls(
    css_text: &str,
    css_url: &str,
    vault_root: &Path,
    doc_dir: &Path,
    url_index: &HashMap<String, CachedUrlEntry>,
    unresolved: &mut HashSet<String>,
    inlined_count: &mut usize,
) -> String {
    let url_re = Regex::new(r#"(?i)url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s'"]+))\s*\)"#).unwrap();
    let base_opt = if css_url.starts_with("http://") || css_url.starts_with("https://") {
        Some(css_url)
    } else {
        None
    };

    url_re
        .replace_all(css_text, |caps: &regex::Captures| {
            let (quote, trimmed) = if let Some(m) = caps.get(1) {
                ("\"", m.as_str().trim())
            } else if let Some(m) = caps.get(2) {
                ("'", m.as_str().trim())
            } else if let Some(m) = caps.get(3) {
                ("\"", m.as_str().trim())
            } else {
                return caps[0].to_string();
            };
            if trimmed.is_empty() || trimmed.starts_with("data:") || trimmed.starts_with('#') {
                return caps[0].to_string();
            }
            if let Some(resolved) = resolve_asset(vault_root, doc_dir, url_index, trimmed, base_opt) {
                *inlined_count += 1;
                let data_uri = format!(
                    "data:{};base64,{}",
                    resolved.content_type,
                    BASE64.encode(&resolved.bytes)
                );
                format!("url({}{}{})", quote, data_uri, quote)
            } else {
                if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
                    unresolved.insert(trimmed.to_string());
                }
                caps[0].to_string()
            }
        })
        .to_string()
}

pub fn export_standalone_html(
    vault_root: &Path,
    abs_path: &Path,
    kind: DocKind,
    title: &str,
    sidecar: Option<&MicaSidecar>,
    note_content: &str,
    output_path: &Path,
) -> Result<ExportResult, String> {
    let doc_dir = abs_path.parent().unwrap_or(vault_root);
    let url_index = read_url_index(vault_root);
    let mut unresolved = HashSet::new();
    let mut inlined_count = 0usize;

    let mut html = if kind == DocKind::Jsx {
        let source = fs::read_to_string(abs_path).map_err(|e| e.to_string())?;
        let specs = collect_import_specifiers(&source);
        let import_map = build_import_map(&specs, false);
        let filename = abs_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "artifact.tsx".to_string());
        let shell = build_jsx_sandbox_html(title, &import_map, &filename, false, None);
        let src_data_url = format!(
            "data:text/plain;base64,{}",
            BASE64.encode(source.as_bytes())
        );
        inlined_count += 1;
        shell.replace("fetch('/__mica_raw_source.txt', { cache: 'no-store' })", &format!("fetch('{}')", src_data_url))
    } else {
        fs::read_to_string(abs_path).map_err(|e| e.to_string())?
    };

    // 1. Inline <script src="..."></script>
    let script_re = Regex::new(
        r#"(?is)<script\b([^>]*?)\bsrc=(?:"([^"]+)"|'([^']+)')([^>]*)></script>"#,
    )
    .unwrap();
    html = script_re
        .replace_all(&html, |caps: &regex::Captures| {
            let before = &caps[1];
            let src = caps
                .get(2)
                .or_else(|| caps.get(3))
                .map(|m| m.as_str())
                .unwrap_or("");
            let after = &caps[4];
            if let Some(resolved) = resolve_asset(vault_root, doc_dir, &url_index, src, None) {
                inlined_count += 1;
                let safe_js = String::from_utf8_lossy(&resolved.bytes)
                    .replace("</script", "<\\/script");
                let attrs = format!("{} {}", before, after)
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ");
                let attr_part = if attrs.is_empty() {
                    String::new()
                } else {
                    format!(" {}", attrs)
                };
                format!(
                    "<script{} data-mica-inlined=\"{}\">\n{}\n</script>",
                    attr_part,
                    src.replace('"', "&quot;"),
                    safe_js
                )
            } else {
                if src.starts_with("http://") || src.starts_with("https://") || src.starts_with("//") {
                    unresolved.insert(src.to_string());
                }
                caps[0].to_string()
            }
        })
        .to_string();

    // 2. Inline <link rel="stylesheet" href="...">
    let link_re =
        Regex::new(r#"(?is)<link\b([^>]*?)href=(?:"([^"]+)"|'([^']+)')([^>]*)/?>"#).unwrap();
    let rel_re = Regex::new(r#"(?i)\brel=(?:"stylesheet"|'stylesheet')"#).unwrap();
    html = link_re
        .replace_all(&html, |caps: &regex::Captures| {
            let before = &caps[1];
            let href = caps
                .get(2)
                .or_else(|| caps.get(3))
                .map(|m| m.as_str())
                .unwrap_or("");
            let after = &caps[4];
            let combined = format!("{} {}", before, after);
            if !rel_re.is_match(&combined) {
                return caps[0].to_string();
            }
            if let Some(resolved) = resolve_asset(vault_root, doc_dir, &url_index, href, None) {
                inlined_count += 1;
                let css_raw = String::from_utf8_lossy(&resolved.bytes);
                let css_inlined = inline_css_urls(
                    &css_raw,
                    href,
                    vault_root,
                    doc_dir,
                    &url_index,
                    &mut unresolved,
                    &mut inlined_count,
                );
                format!(
                    "<style data-mica-inlined=\"{}\">\n{}\n</style>",
                    href.replace('"', "&quot;"),
                    css_inlined
                )
            } else {
                if href.starts_with("http://") || href.starts_with("https://") || href.starts_with("//") {
                    unresolved.insert(href.to_string());
                }
                caps[0].to_string()
            }
        })
        .to_string();

    // 3. Inline <img src="...">
    let img_re =
        Regex::new(r#"(?is)<img\b([^>]*?)\bsrc=(?:"([^"]+)"|'([^']+)')([^>]*?)>"#).unwrap();
    html = img_re
        .replace_all(&html, |caps: &regex::Captures| {
            let before = &caps[1];
            let src = caps
                .get(2)
                .or_else(|| caps.get(3))
                .map(|m| m.as_str())
                .unwrap_or("");
            let after = &caps[4];
            if let Some(resolved) = resolve_asset(vault_root, doc_dir, &url_index, src, None) {
                inlined_count += 1;
                let data_uri = format!(
                    "data:{};base64,{}",
                    resolved.content_type,
                    BASE64.encode(&resolved.bytes)
                );
                format!("<img{}src=\"{}\"{}>", before, data_uri, after)
            } else {
                if src.starts_with("http://") || src.starts_with("https://") || src.starts_with("//") {
                    unresolved.insert(src.to_string());
                }
                caps[0].to_string()
            }
        })
        .to_string();

    // 4. Embed metadata JSON
    let meta = serde_json::json!({
        "exportedBy": "Mica (云母)",
        "exportedAt": Utc::now().to_rfc3339(),
        "title": title,
        "tags": sidecar.map(|s| s.tags.clone()).unwrap_or_default(),
        "autoFeatures": sidecar.map(|s| s.auto_features.clone()).unwrap_or_default(),
        "prompt": sidecar.and_then(|s| s.prompt.clone()),
        "sourceModel": sidecar.and_then(|s| s.source_model.clone()),
        "companionNote": if note_content.is_empty() { None } else { Some(note_content) },
    });
    let meta_json = serde_json::to_string_pretty(&meta)
        .unwrap_or_else(|_| "{}".to_string())
        .replace("</script", "<\\/script");
    let meta_tag = format!(
        "\n<script type=\"application/json\" id=\"mica-export-meta\">\n{}\n</script>\n",
        meta_json
    );
    let body_close_re = Regex::new(r"(?i)</body>").unwrap();
    if body_close_re.is_match(&html) {
        html = body_close_re
            .replace(&html, format!("{}</body>", meta_tag))
            .to_string();
    } else {
        html.push_str(&meta_tag);
    }

    atomic_write(output_path, html.as_bytes())?;
    Ok(ExportResult {
        canceled: None,
        output_path: Some(output_path.to_string_lossy().to_string()),
        inlined_count: Some(inlined_count),
        unresolved_urls: Some(unresolved.into_iter().collect()),
        file_count: None,
    })
}

pub fn export_offline_zip(
    vault_root: &Path,
    abs_path: &Path,
    kind: DocKind,
    title: &str,
    sidecar: Option<&MicaSidecar>,
    note_content: &str,
    output_path: &Path,
) -> Result<ExportResult, String> {
    let source_text = fs::read_to_string(abs_path).map_err(|e| e.to_string())?;
    let base_name = abs_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "artifact.html".to_string());
    let stem = abs_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "artifact".to_string());
    let url_index = read_url_index(vault_root);

    if let Some(parent) = output_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp_zip = output_path.with_extension("zip.tmp");
    let file = fs::File::create(&tmp_zip).map_err(|e| e.to_string())?;
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut file_count = 0usize;

    zip.start_file(&base_name, opts).map_err(|e| e.to_string())?;
    zip.write_all(source_text.as_bytes()).map_err(|e| e.to_string())?;
    file_count += 1;

    if let Some(sc) = sidecar {
        let sc_json = serde_json::to_string_pretty(sc).map_err(|e| e.to_string())?;
        zip.start_file(format!("{}.mica.json", stem), opts)
            .map_err(|e| e.to_string())?;
        zip.write_all(format!("{}\n", sc_json).as_bytes())
            .map_err(|e| e.to_string())?;
        file_count += 1;
    }

    if !note_content.trim().is_empty() {
        zip.start_file(format!("{}.note.md", stem), opts)
            .map_err(|e| e.to_string())?;
        zip.write_all(note_content.as_bytes())
            .map_err(|e| e.to_string())?;
        file_count += 1;
    }

    // Collect referenced remote URLs
    let url_re = Regex::new(r#"https?://[^\s"'`)<>]+"#).unwrap();
    let mut subset_index: HashMap<String, CachedUrlEntry> = HashMap::new();
    let mut added_hashes = HashSet::new();

    for m in url_re.find_iter(&source_text) {
        let Ok(mut current) = Url::parse(m.as_str()) else {
            continue;
        };
        for _ in 0..5 {
            let Some(entry) = url_index.get(current.as_str()).cloned() else {
                break;
            };
            subset_index.insert(current.to_string(), entry.clone());
            if (300..400).contains(&entry.status) {
                if let Some(loc) = entry.location.as_deref() {
                    if let Ok(next) = current.join(loc) {
                        current = next;
                        continue;
                    }
                }
                break;
            }
            if let Some(hash) = entry.content_hash.as_deref() {
                if added_hashes.insert(hash.to_string()) {
                    let asset_path = vault_root.join(".mica").join("assets").join(hash);
                    if let Ok(bytes) = fs::read(asset_path) {
                        zip.start_file(format!("assets/{}", hash), opts)
                            .map_err(|e| e.to_string())?;
                        zip.write_all(&bytes).map_err(|e| e.to_string())?;
                        file_count += 1;
                    }
                }
            }
            break;
        }
    }

    if !subset_index.is_empty() {
        let idx_json = serde_json::to_string_pretty(&subset_index).map_err(|e| e.to_string())?;
        zip.start_file("assets/url-index.json", opts)
            .map_err(|e| e.to_string())?;
        zip.write_all(idx_json.as_bytes()).map_err(|e| e.to_string())?;
        file_count += 1;
    }

    let kind_label = match kind {
        DocKind::Html => "html",
        DocKind::Jsx => "jsx",
        DocKind::Markdown => "markdown",
    };
    let mut readme = format!(
        "Mica（云母）离线导出归档包\n================================\n文档标题: {}\n原始文件: {} ({})\n导出时间: {}\n生成模型: {}\n标签: {}\n",
        title,
        base_name,
        kind_label,
        Utc::now().to_rfc3339(),
        sidecar.and_then(|s| s.source_model.as_deref()).unwrap_or("未知"),
        sidecar
            .map(|s| if s.tags.is_empty() { "无".into() } else { s.tags.join(", ") })
            .unwrap_or_else(|| "无".into()),
    );
    if let Some(prompt) = sidecar.and_then(|s| s.prompt.as_deref()) {
        readme.push_str(&format!("\n原始 Prompt:\n{}\n", prompt));
    }
    readme.push_str("\n说明: 本归档包保留原始源码、.mica.json Sidecar、伴随笔记及已缓存的离线资源映射。\n");

    zip.start_file("README-EXPORT.txt", opts)
        .map_err(|e| e.to_string())?;
    zip.write_all(readme.as_bytes()).map_err(|e| e.to_string())?;
    file_count += 1;

    zip.finish().map_err(|e| e.to_string())?;
    if fs::rename(&tmp_zip, output_path).is_err() {
        fs::copy(&tmp_zip, output_path).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&tmp_zip);
    }

    Ok(ExportResult {
        canceled: None,
        output_path: Some(output_path.to_string_lossy().to_string()),
        inlined_count: None,
        unresolved_urls: None,
        file_count: Some(file_count),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::sidecar::{load_or_create_sidecar, write_companion_note, InitialSidecarMeta};
    use sha2::{Digest, Sha256};
    use std::io::Read;
    use tempfile::tempdir;
    use zip::ZipArchive;

    fn seed_asset(vault: &Path, url: &str, body: &[u8], ct: &str) -> String {
        let assets_dir = vault.join(".mica").join("assets");
        fs::create_dir_all(&assets_dir).unwrap();
        let mut h = Sha256::new();
        h.update(body);
        let hash = hex::encode(h.finalize());
        fs::write(assets_dir.join(&hash), body).unwrap();

        let idx_path = assets_dir.join("url-index.json");
        let mut idx: HashMap<String, CachedUrlEntry> = fs::read_to_string(&idx_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        idx.insert(
            Url::parse(url).unwrap().to_string(),
            CachedUrlEntry {
                status: 200,
                content_hash: Some(hash.clone()),
                location: None,
                content_type: Some(ct.into()),
                cors_origin: None,
                cached_at: Utc::now().to_rfc3339(),
            },
        );
        fs::write(&idx_path, serde_json::to_string_pretty(&idx).unwrap()).unwrap();
        hash
    }

    #[test]
    fn exports_standalone_html_with_redirects_css_fonts_and_images() {
        let vault_dir = tempdir().unwrap();
        let out_dir = tempdir().unwrap();
        let vault = vault_dir.path();

        let script_url = "https://cdn.example.com/app.js";
        let redir_url = "https://esm.sh/pkg";
        let final_url = "https://esm.sh/pkg@1.0.0/index.mjs";
        let css_url = "https://fonts.example.com/style.css";
        let font_url = "https://fonts.example.com/font.woff2";

        seed_asset(vault, script_url, b"console.log(\"ok</script>\");", "application/javascript");
        seed_asset(vault, final_url, b"export const x = 1;", "application/javascript");
        seed_asset(vault, font_url, &[1, 2, 3, 4], "font/woff2");
        seed_asset(
            vault,
            css_url,
            b"@font-face{src:url('https://fonts.example.com/font.woff2')}",
            "text/css",
        );

        let idx_path = vault.join(".mica").join("assets").join("url-index.json");
        let mut idx: HashMap<String, CachedUrlEntry> =
            serde_json::from_str(&fs::read_to_string(&idx_path).unwrap()).unwrap();
        idx.insert(
            Url::parse(redir_url).unwrap().to_string(),
            CachedUrlEntry {
                status: 302,
                content_hash: None,
                location: Some(final_url.into()),
                content_type: None,
                cors_origin: None,
                cached_at: Utc::now().to_rfc3339(),
            },
        );
        fs::write(&idx_path, serde_json::to_string_pretty(&idx).unwrap()).unwrap();

        fs::write(vault.join("logo.png"), [137, 80, 78, 71]).unwrap();
        let html_path = vault.join("lesson.html");
        fs::write(
            &html_path,
            format!(
                r#"<!doctype html><html><head>
                  <title>Export Test</title>
                  <link rel="stylesheet" href="{css_url}" />
                  <script src="{script_url}"></script>
                  <script src="{redir_url}"></script>
                  <script src="https://uncached.example.com/miss.js"></script>
                </head><body><img src="logo.png" /></body></html>"#
            ),
        )
        .unwrap();

        let sidecar = load_or_create_sidecar(
            &html_path,
            InitialSidecarMeta {
                title: Some("Export Test".into()),
                tags: vec!["导出".into()],
                ..Default::default()
            },
        )
        .unwrap();
        write_companion_note(&html_path, "这是伴随笔记内容").unwrap();

        let out_html = out_dir.path().join("lesson.standalone.html");
        let res = export_standalone_html(
            vault,
            &html_path,
            DocKind::Html,
            "Export Test",
            Some(&sidecar),
            "这是伴随笔记内容",
            &out_html,
        )
        .unwrap();

        assert!(res.inlined_count.unwrap() >= 5);
        assert_eq!(
            res.unresolved_urls.unwrap(),
            vec!["https://uncached.example.com/miss.js"]
        );
        let written = fs::read_to_string(&out_html).unwrap();
        assert!(written.contains("data:font/woff2;base64,"));
        assert!(written.contains("data:image/png;base64,"));
        assert!(written.contains("ok<\\/script>"));
        assert!(written.contains("export const x = 1;"));
        assert!(written.contains("这是伴随笔记内容"));
    }

    #[test]
    fn exports_offline_zip_archive() {
        let vault_dir = tempdir().unwrap();
        let out_dir = tempdir().unwrap();
        let vault = vault_dir.path();

        let js_url = "https://cdn.example.com/chart.js";
        let hash = seed_asset(vault, js_url, b"window.Chart = {};", "application/javascript");
        let html_path = vault.join("chart-demo.html");
        fs::write(
            &html_path,
            format!(r#"<html><head><script src="{js_url}"></script></head><body>Hi</body></html>"#),
        )
        .unwrap();

        let sidecar = load_or_create_sidecar(
            &html_path,
            InitialSidecarMeta {
                title: Some("Chart Demo".into()),
                prompt: Some("画一个折线图".into()),
                source_model: Some("Claude".into()),
                ..Default::default()
            },
        )
        .unwrap();
        write_companion_note(&html_path, "重点图表笔记").unwrap();

        let zip_path = out_dir.path().join("chart-demo.zip");
        let res = export_offline_zip(
            vault,
            &html_path,
            DocKind::Html,
            "Chart Demo",
            Some(&sidecar),
            "重点图表笔记",
            &zip_path,
        )
        .unwrap();

        assert!(res.file_count.unwrap() >= 6);
        let file = fs::File::open(&zip_path).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        assert!(archive.by_name("chart-demo.html").is_ok());
        assert!(archive.by_name("chart-demo.mica.json").is_ok());
        assert!(archive.by_name("chart-demo.note.md").is_ok());
        assert!(archive.by_name(&format!("assets/{}", hash)).is_ok());
        assert!(archive.by_name("assets/url-index.json").is_ok());
        let mut readme = String::new();
        archive
            .by_name("README-EXPORT.txt")
            .unwrap()
            .read_to_string(&mut readme)
            .unwrap();
        assert!(readme.contains("画一个折线图"));
    }
}
