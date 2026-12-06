use base64::Engine as _;
use chrono::{DateTime, Utc};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use crate::indexer::search_index::{IndexDocumentInput, SearchIndex};
use crate::models::{
    AnnotationItem, BacklinkItem, CacheStats, CreateNoteResponse, DocDetailResponse, DocKind,
    DocMetaUpdate, DocNetworkStats, DocVersionItem, ExportResult, GraphEdge, GraphNode,
    ImportHtmlPayload, ImportHtmlResponse, KnowledgeGraph, MicaSidecar, NetworkMode,
    SearchResultItem, VaultDocSummary, VaultFileNode, VaultSnapshot,
};
use crate::runtime::asset_proxy::{AssetCacheProxy, ReqwestAssetFetcher};
use crate::runtime::jsx_runtime::extract_jsx_title_and_features;
use crate::vault::exporter::{export_offline_zip, export_standalone_html};
use crate::vault::importer::{
    extract_title_and_features, import_files_from_paths, import_html_source,
    resolve_unique_file_path, sanitize_filename,
};
use crate::vault::sidecar::{
    atomic_write, compute_sha256, get_companion_note_path, get_sidecar_path, is_artifact_file,
    is_companion_note_file, is_jsx_file, is_sidecar_file, load_or_create_sidecar,
    read_companion_note, read_sidecar_if_exists, reconcile_renamed_artifact, save_sidecar,
    write_companion_note, InitialSidecarMeta,
};

#[derive(Debug, Clone)]
pub struct IndexedDocRecord {
    pub doc_id: String,
    pub abs_path: PathBuf,
    pub rel_path: String,
    pub kind: DocKind,
    pub summary: VaultDocSummary,
    pub sidecar: Option<MicaSidecar>,
}

fn make_markdown_doc_id(rel_path: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(rel_path.to_lowercase().as_bytes());
    let hex_str = hex::encode(hasher.finalize());
    format!("md-{}", &hex_str[..24])
}

fn extract_markdown_title(content: &str, fallback_name: &str) -> String {
    let re = Regex::new(r"(?m)^#\s+(.+)$").unwrap();
    if let Some(cap) = re.captures(content) {
        let t = cap[1].trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    Regex::new(r"(?i)\.md$")
        .unwrap()
        .replace(fallback_name, "")
        .to_string()
}

fn should_ignore_path(vault_root: &Path, target: &Path) -> bool {
    let Ok(rel) = target.strip_prefix(vault_root) else {
        return false;
    };
    for comp in rel.components() {
        let s = comp.as_os_str().to_string_lossy();
        if s == ".mica" || s == ".git" || s == "node_modules" {
            return true;
        }
    }
    false
}

fn normalize_tag(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('#');
    let parts: Vec<&str> = trimmed
        .split('/')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn format_mtime(path: &Path) -> String {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .map(|st| {
            let dt: DateTime<Utc> = st.into();
            dt.to_rfc3339()
        })
        .unwrap_or_else(|_| Utc::now().to_rfc3339())
}

pub struct VaultManager {
    vault_root: Option<PathBuf>,
    index: Option<SearchIndex>,
    proxy: Arc<Mutex<Option<AssetCacheProxy>>>,
    docs_by_id: Arc<RwLock<HashMap<String, IndexedDocRecord>>>,
    id_by_abs_path: HashMap<PathBuf, String>,
    rendered_text_cache: HashMap<String, String>,
    server_port: u16,
    watcher: Option<RecommendedWatcher>,
}

impl VaultManager {
    pub fn new(
        docs_by_id: Arc<RwLock<HashMap<String, IndexedDocRecord>>>,
        proxy: Arc<Mutex<Option<AssetCacheProxy>>>,
        server_port: u16,
    ) -> Self {
        Self {
            vault_root: None,
            index: None,
            proxy,
            docs_by_id,
            id_by_abs_path: HashMap::new(),
            rendered_text_cache: HashMap::new(),
            server_port,
            watcher: None,
        }
    }

    pub fn open(&mut self, vault_root: &Path) -> Result<VaultSnapshot, String> {
        self.close();

        let resolved_root = fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf());
        fs::create_dir_all(resolved_root.join(".mica").join("cache").join("thumbnails"))
            .map_err(|e| e.to_string())?;
        fs::create_dir_all(resolved_root.join(".mica").join("assets"))
            .map_err(|e| e.to_string())?;
        fs::create_dir_all(resolved_root.join(".mica").join("history"))
            .map_err(|e| e.to_string())?;

        let db_path = resolved_root.join(".mica").join("cache").join("index.db");
        let index = SearchIndex::open(&db_path)?;

        let new_proxy = AssetCacheProxy::new(
            &resolved_root,
            NetworkMode::OnlineCache,
            Box::new(ReqwestAssetFetcher::new()),
        );
        {
            let mut guard = self.proxy.lock().unwrap();
            *guard = Some(new_proxy);
        }

        self.vault_root = Some(resolved_root);
        self.index = Some(index);

        self.scan_and_index_all()?;
        self.get_snapshot()
    }

    pub fn start_watcher(&mut self, manager_arc: Arc<Mutex<VaultManager>>, on_change: Box<dyn Fn(VaultSnapshot) + Send + Sync>) {
        let Some(root) = self.vault_root.clone() else {
            return;
        };
        let (tx, rx) = std::sync::mpsc::channel::<notify::Result<Event>>();
        let Ok(mut watcher) = RecommendedWatcher::new(tx, notify::Config::default()) else {
            return;
        };
        if watcher.watch(&root, RecursiveMode::Recursive).is_err() {
            return;
        }
        self.watcher = Some(watcher);

        let root_clone = root.clone();
        std::thread::spawn(move || {
            let mut dirty_paths: HashSet<PathBuf> = HashSet::new();
            let mut removed_paths: HashSet<PathBuf> = HashSet::new();

            loop {
                match rx.recv_timeout(Duration::from_millis(250)) {
                    Ok(Ok(ev)) => {
                        for p in ev.paths {
                            if should_ignore_path(&root_clone, &p) {
                                continue;
                            }
                            match ev.kind {
                                EventKind::Remove(_) => {
                                    removed_paths.insert(p);
                                }
                                EventKind::Create(_) | EventKind::Modify(_) => {
                                    removed_paths.remove(&p);
                                    dirty_paths.insert(p);
                                }
                                _ => {}
                            }
                        }
                    }
                    Ok(Err(_)) => {}
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                        if dirty_paths.is_empty() && removed_paths.is_empty() {
                            continue;
                        }
                        let to_remove: Vec<PathBuf> = removed_paths.drain().collect();
                        let to_index: Vec<PathBuf> = dirty_paths.drain().collect();
                        let snap_opt = {
                            let Ok(mut mgr) = manager_arc.lock() else {
                                break;
                            };
                            if mgr.vault_root.as_ref() != Some(&root_clone) {
                                break;
                            }
                            for p in to_remove {
                                mgr.handle_unlink(&p);
                            }
                            for p in to_index {
                                let _ = mgr.index_file(&p);
                            }
                            mgr.get_snapshot().ok()
                        };
                        if let Some(snap) = snap_opt {
                            on_change(snap);
                        }
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
        });
    }

    pub fn close(&mut self) {
        self.watcher = None;
        if let Ok(mut guard) = self.proxy.lock() {
            if let Some(p) = guard.as_ref() {
                p.flush_index_sync();
            }
            *guard = None;
        }
        self.index = None;
        if let Ok(mut map) = self.docs_by_id.write() {
            map.clear();
        }
        self.id_by_abs_path.clear();
        self.rendered_text_cache.clear();
        self.vault_root = None;
    }

    pub fn get_vault_root(&self) -> Option<PathBuf> {
        self.vault_root.clone()
    }

    pub fn get_thumbnail_path(&self, doc_id: &str) -> Option<PathBuf> {
        let root = self.vault_root.as_ref()?;
        let safe: String = doc_id
            .to_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
            .collect();
        if safe.is_empty() {
            return None;
        }
        Some(
            root.join(".mica")
                .join("cache")
                .join("thumbnails")
                .join(format!("{}.png", safe)),
        )
    }

    fn get_thumbnail_url_if_exists(&self, doc_id: &str) -> Option<String> {
        let thumb = self.get_thumbnail_path(doc_id)?;
        if thumb.is_file() {
            let ts = fs::metadata(&thumb)
                .and_then(|m| m.modified())
                .map(|t| t.duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs())
                .unwrap_or(0);
            Some(format!(
                "http://127.0.0.1:{}/thumbnail/{}.png?t={}",
                self.server_port, doc_id, ts
            ))
        } else {
            None
        }
    }

    fn scan_and_index_all(&mut self) -> Result<(), String> {
        let Some(root) = self.vault_root.clone() else {
            return Ok(());
        };
        if let Some(idx) = self.index.as_mut() {
            idx.clear_all()?;
        }
        if let Ok(mut map) = self.docs_by_id.write() {
            map.clear();
        }
        self.id_by_abs_path.clear();

        let mut files = Vec::new();
        Self::walk_dir(&root, &root, &mut files);
        for f in files {
            let _ = self.index_file(&f);
        }
        Ok(())
    }

    fn walk_dir(vault_root: &Path, dir: &Path, out: &mut Vec<PathBuf>) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if should_ignore_path(vault_root, &p) {
                continue;
            }
            if p.is_dir() {
                Self::walk_dir(vault_root, &p, out);
            } else if p.is_file() {
                out.push(p);
            }
        }
    }

    fn index_file(&mut self, abs_path: &Path) -> Result<(), String> {
        let Some(root) = self.vault_root.clone() else {
            return Ok(());
        };
        if !abs_path.is_file() || should_ignore_path(&root, abs_path) {
            return Ok(());
        }

        if is_sidecar_file(abs_path) {
            if let Some(name) = abs_path
                .file_name()
                .and_then(|n| n.to_str())
                .and_then(|s| s.strip_suffix(".mica.json"))
            {
                let parent = abs_path.parent().unwrap_or(&root);
                for ext in [".html", ".htm", ".jsx", ".tsx"] {
                    let cand = parent.join(format!("{}{}", name, ext));
                    if cand.is_file() {
                        return self.index_artifact_file(&cand);
                    }
                }
            }
            return Ok(());
        }

        if is_companion_note_file(abs_path) {
            if let Some(name) = abs_path
                .file_name()
                .and_then(|n| n.to_str())
                .and_then(|s| s.strip_suffix(".note.md"))
            {
                let parent = abs_path.parent().unwrap_or(&root);
                for ext in [".html", ".htm", ".jsx", ".tsx"] {
                    let cand = parent.join(format!("{}{}", name, ext));
                    if cand.is_file() {
                        return self.index_artifact_file(&cand);
                    }
                }
            }
            return Ok(());
        }

        if is_artifact_file(abs_path) {
            return self.index_artifact_file(abs_path);
        }

        if abs_path
            .extension()
            .map(|e| e.to_string_lossy().eq_ignore_ascii_case("md"))
            .unwrap_or(false)
        {
            return self.index_markdown_file(abs_path);
        }

        Ok(())
    }

    fn index_artifact_file(&mut self, abs_path: &Path) -> Result<(), String> {
        let Some(root) = self.vault_root.clone() else {
            return Ok(());
        };
        if !abs_path.is_file() {
            return Ok(());
        }
        let abs_canon = fs::canonicalize(abs_path).unwrap_or_else(|_| abs_path.to_path_buf());
        let rel_path = abs_canon
            .strip_prefix(&root)
            .unwrap_or(&abs_canon)
            .to_string_lossy()
            .replace('\\', "/");
        let name = abs_canon
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let stem = abs_canon
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();

        let bytes = fs::read(&abs_canon).map_err(|e| e.to_string())?;
        let text_str = String::from_utf8_lossy(&bytes).to_string();
        let sha256 = compute_sha256(&bytes);
        let kind = if is_jsx_file(&abs_canon) {
            DocKind::Jsx
        } else {
            DocKind::Html
        };

        let (ext_title, ext_text, ext_features) = if kind == DocKind::Jsx {
            let ex = extract_jsx_title_and_features(&text_str, &stem);
            (ex.title, ex.text, ex.auto_features)
        } else {
            let ex = extract_title_and_features(&text_str, &stem);
            (ex.title, ex.text, ex.auto_features)
        };

        let mut sidecar = read_sidecar_if_exists(&abs_canon)
            .or_else(|| reconcile_renamed_artifact(&root, &abs_canon, &sha256));

        let sidecar = match sidecar.take() {
            Some(mut sc) => {
                let mut modified = false;
                if sc.sha256 != sha256 {
                    sc.sha256 = sha256.clone();
                    modified = true;
                }
                let mut seen: HashSet<String> = sc.auto_features.iter().cloned().collect();
                for f in &ext_features {
                    if seen.insert(f.clone()) {
                        sc.auto_features.push(f.clone());
                        modified = true;
                    }
                }
                if sc.title.is_none() && !ext_title.is_empty() {
                    sc.title = Some(ext_title.clone());
                    modified = true;
                }
                if modified {
                    save_sidecar(&abs_canon, &sc)?
                } else {
                    sc
                }
            }
            None => load_or_create_sidecar(
                &abs_canon,
                InitialSidecarMeta {
                    title: Some(ext_title.clone()),
                    auto_features: ext_features,
                    ..Default::default()
                },
            )?,
        };

        let note_text = read_companion_note(&abs_canon);
        let has_note =
            get_companion_note_path(&abs_canon).is_file() && !note_text.trim().is_empty();
        let search_note_text = if sidecar.annotations.is_empty() {
            note_text
        } else {
            let mut parts = Vec::with_capacity(1 + sidecar.annotations.len() * 2);
            if !note_text.trim().is_empty() {
                parts.push(note_text);
            }
            for ann in &sidecar.annotations {
                if !ann.selector.exact.trim().is_empty() {
                    parts.push(ann.selector.exact.trim().to_string());
                }
                if let Some(note) = ann.note.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    parts.push(note.to_string());
                }
            }
            parts.join("\n")
        };
        let body_text = self
            .rendered_text_cache
            .get(&sidecar.doc_id)
            .filter(|rt| rt.len() > ext_text.len())
            .cloned()
            .unwrap_or(ext_text);
        let title = sidecar.title.clone().unwrap_or(ext_title);
        let updated_at = format_mtime(&abs_canon);

        if let Some(idx) = self.index.as_mut() {
            idx.upsert_document(IndexDocumentInput {
                doc_id: &sidecar.doc_id,
                rel_path: &rel_path,
                kind,
                title: &title,
                tags: &sidecar.tags,
                prompt: sidecar.prompt.as_deref(),
                body_text: &body_text,
                note_text: &search_note_text,
                sha256: &sha256,
                updated_at: &updated_at,
            })?;
        }

        let summary = VaultDocSummary {
            doc_id: sidecar.doc_id.clone(),
            rel_path: rel_path.clone(),
            name,
            kind,
            title,
            tags: sidecar.tags.clone(),
            auto_features: sidecar.auto_features.clone(),
            prompt: sidecar.prompt.clone(),
            source_model: sidecar.source_model.clone(),
            dark_mode: sidecar.dark_mode,
            has_note,
            thumbnail_url: self.get_thumbnail_url_if_exists(&sidecar.doc_id),
            updated_at,
        };

        let doc_id = sidecar.doc_id.clone();
        if let Ok(mut map) = self.docs_by_id.write() {
            map.insert(
                doc_id.clone(),
                IndexedDocRecord {
                    doc_id: doc_id.clone(),
                    abs_path: abs_canon.clone(),
                    rel_path,
                    kind,
                    summary,
                    sidecar: Some(sidecar),
                },
            );
        }
        self.id_by_abs_path.insert(abs_canon, doc_id);
        Ok(())
    }

    fn index_markdown_file(&mut self, abs_path: &Path) -> Result<(), String> {
        let Some(root) = self.vault_root.clone() else {
            return Ok(());
        };
        if !abs_path.is_file() {
            return Ok(());
        }
        let abs_canon = fs::canonicalize(abs_path).unwrap_or_else(|_| abs_path.to_path_buf());
        let rel_path = abs_canon
            .strip_prefix(&root)
            .unwrap_or(&abs_canon)
            .to_string_lossy()
            .replace('\\', "/");
        let name = abs_canon
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let doc_id = make_markdown_doc_id(&rel_path);
        let content = fs::read_to_string(&abs_canon).map_err(|e| e.to_string())?;
        let sha256 = compute_sha256(content.as_bytes());
        let title = extract_markdown_title(&content, &name);
        let updated_at = format_mtime(&abs_canon);

        let tag_re = Regex::new(r"(?:^|\s)#([A-Za-z0-9_\u4e00-\u9fff/-]+)").unwrap();
        let mut seen = HashSet::new();
        let mut tags = Vec::new();
        for cap in tag_re.captures_iter(&content) {
            if let Some(t) = normalize_tag(&cap[1]) {
                if seen.insert(t.clone()) {
                    tags.push(t);
                }
            }
        }

        if let Some(idx) = self.index.as_mut() {
            idx.upsert_document(IndexDocumentInput {
                doc_id: &doc_id,
                rel_path: &rel_path,
                kind: DocKind::Markdown,
                title: &title,
                tags: &tags,
                prompt: None,
                body_text: &content,
                note_text: "",
                sha256: &sha256,
                updated_at: &updated_at,
            })?;
        }

        let summary = VaultDocSummary {
            doc_id: doc_id.clone(),
            rel_path: rel_path.clone(),
            name,
            kind: DocKind::Markdown,
            title,
            tags,
            auto_features: Vec::new(),
            prompt: None,
            source_model: None,
            dark_mode: Default::default(),
            has_note: false,
            thumbnail_url: None,
            updated_at,
        };

        if let Ok(mut map) = self.docs_by_id.write() {
            map.insert(
                doc_id.clone(),
                IndexedDocRecord {
                    doc_id: doc_id.clone(),
                    abs_path: abs_canon.clone(),
                    rel_path,
                    kind: DocKind::Markdown,
                    summary,
                    sidecar: None,
                },
            );
        }
        self.id_by_abs_path.insert(abs_canon, doc_id);
        Ok(())
    }

    fn handle_unlink(&mut self, abs_path: &Path) {
        let canon = fs::canonicalize(abs_path).unwrap_or_else(|_| abs_path.to_path_buf());
        let matched_key = if self.id_by_abs_path.contains_key(&canon) {
            Some(canon)
        } else if let Some(root) = self.vault_root.as_ref() {
            let root_str = root.to_string_lossy();
            let root_plain = root_str.strip_prefix(r"\\?\").unwrap_or(&root_str);
            let target_rel = abs_path
                .strip_prefix(root)
                .ok()
                .map(|p| p.to_string_lossy().replace('\\', "/").to_lowercase())
                .or_else(|| {
                    let s = abs_path.to_string_lossy();
                    let s_plain = s.strip_prefix(r"\\?\").unwrap_or(&s);
                    s_plain
                        .strip_prefix(root_plain)
                        .map(|r| r.trim_start_matches(['\\', '/']).replace('\\', "/").to_lowercase())
                });
            target_rel.and_then(|rel_norm| {
                self.id_by_abs_path
                    .keys()
                    .find(|k| {
                        k.strip_prefix(root)
                            .ok()
                            .map(|p| p.to_string_lossy().replace('\\', "/").to_lowercase())
                            .as_deref()
                            == Some(rel_norm.as_str())
                    })
                    .cloned()
            })
        } else {
            None
        };

        if let Some(key) = matched_key {
            if let Some(doc_id) = self.id_by_abs_path.remove(&key) {
                if let Ok(mut map) = self.docs_by_id.write() {
                    map.remove(&doc_id);
                }
                self.rendered_text_cache.remove(&doc_id);
                if let Some(idx) = self.index.as_mut() {
                    let _ = idx.remove_document(&doc_id);
                }
            }
        } else if is_companion_note_file(abs_path) {
            if let Some(name) = abs_path
                .file_name()
                .and_then(|n| n.to_str())
                .and_then(|s| s.strip_suffix(".note.md"))
            {
                if let Some(parent) = abs_path.parent() {
                    for ext in [".html", ".htm", ".jsx", ".tsx"] {
                        let cand = parent.join(format!("{}{}", name, ext));
                        if cand.is_file() {
                            let _ = self.index_artifact_file(&cand);
                            break;
                        }
                    }
                }
            }
        }
    }

    pub fn resolve_doc(&self, doc_id: &str) -> Option<IndexedDocRecord> {
        self.docs_by_id
            .read()
            .ok()
            .and_then(|m| m.get(&doc_id.to_lowercase()).cloned())
    }

    pub fn get_snapshot(&self) -> Result<VaultSnapshot, String> {
        let Some(root) = self.vault_root.as_ref() else {
            return Err("No Vault is currently open".to_string());
        };

        let docs_map = self.docs_by_id.read().map_err(|e| e.to_string())?;
        let tree = self.build_tree(root, root, &docs_map);

        let mut docs: Vec<VaultDocSummary> =
            docs_map.values().map(|r| r.summary.clone()).collect();
        docs.sort_by(|a, b| a.title.cmp(&b.title));

        let network_mode = self
            .proxy
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|p| p.get_mode()))
            .unwrap_or_default();

        let vault_name = root
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "Mica Vault".to_string());

        Ok(VaultSnapshot {
            root_path: root.to_string_lossy().to_string(),
            name: vault_name,
            tree,
            docs,
            network_mode,
        })
    }

    fn build_tree(
        &self,
        vault_root: &Path,
        dir: &Path,
        docs_map: &HashMap<String, IndexedDocRecord>,
    ) -> Vec<VaultFileNode> {
        let Ok(entries) = fs::read_dir(dir) else {
            return Vec::new();
        };
        let mut dirs = Vec::new();
        let mut files = Vec::new();

        for entry in entries.flatten() {
            let full = entry.path();
            if should_ignore_path(vault_root, &full) {
                continue;
            }
            let full_canon = fs::canonicalize(&full).unwrap_or_else(|_| full.clone());
            let rel = full_canon
                .strip_prefix(vault_root)
                .unwrap_or(&full_canon)
                .to_string_lossy()
                .replace('\\', "/");
            let name = entry.file_name().to_string_lossy().to_string();

            if full.is_dir() {
                let children = self.build_tree(vault_root, &full, docs_map);
                dirs.push(VaultFileNode {
                    id: format!("dir:{}", rel),
                    name,
                    rel_path: rel,
                    node_type: "dir".to_string(),
                    doc_id: None,
                    title: None,
                    tags: None,
                    auto_features: None,
                    has_note: None,
                    thumbnail_url: None,
                    updated_at: None,
                    children: Some(children),
                });
            } else if full.is_file() {
                if let Some(doc_id) = self.id_by_abs_path.get(&full_canon) {
                    if let Some(rec) = docs_map.get(doc_id) {
                        let type_str = match rec.kind {
                            DocKind::Html => "html",
                            DocKind::Jsx => "jsx",
                            DocKind::Markdown => "markdown",
                        };
                        files.push(VaultFileNode {
                            id: rec.doc_id.clone(),
                            name,
                            rel_path: rec.rel_path.clone(),
                            node_type: type_str.to_string(),
                            doc_id: Some(rec.doc_id.clone()),
                            title: Some(rec.summary.title.clone()),
                            tags: Some(rec.summary.tags.clone()),
                            auto_features: Some(rec.summary.auto_features.clone()),
                            has_note: Some(rec.summary.has_note),
                            thumbnail_url: rec.summary.thumbnail_url.clone(),
                            updated_at: Some(rec.summary.updated_at.clone()),
                            children: None,
                        });
                    }
                }
            }
        }

        dirs.sort_by(|a, b| a.name.cmp(&b.name));
        files.sort_by(|a, b| {
            let ta = a.title.as_deref().unwrap_or(&a.name);
            let tb = b.title.as_deref().unwrap_or(&b.name);
            ta.cmp(tb)
        });
        dirs.extend(files);
        dirs
    }

    pub fn get_doc_detail(&self, doc_id: &str) -> Result<Option<DocDetailResponse>, String> {
        let Some(rec) = self.resolve_doc(doc_id) else {
            return Ok(None);
        };
        let backlinks = self.get_backlinks(doc_id)?;

        if rec.kind == DocKind::Markdown {
            let md = fs::read_to_string(&rec.abs_path).unwrap_or_default();
            return Ok(Some(DocDetailResponse {
                doc: rec.summary,
                sidecar: None,
                markdown_content: Some(md),
                note_content: String::new(),
                backlinks,
            }));
        }

        let sidecar = read_sidecar_if_exists(&rec.abs_path).or(rec.sidecar);
        let note_content = read_companion_note(&rec.abs_path);
        Ok(Some(DocDetailResponse {
            doc: rec.summary,
            sidecar,
            markdown_content: None,
            note_content,
            backlinks,
        }))
    }

    pub fn update_doc_meta(
        &mut self,
        doc_id: &str,
        patch: DocMetaUpdate,
    ) -> Result<Option<DocDetailResponse>, String> {
        let Some(rec) = self.resolve_doc(doc_id) else {
            return Ok(None);
        };
        if rec.kind == DocKind::Markdown {
            return Ok(None);
        }
        let mut current = load_or_create_sidecar(&rec.abs_path, InitialSidecarMeta::default())?;
        if let Some(t) = patch.title {
            current.title = Some(t);
        }
        if let Some(tags) = patch.tags {
            let mut seen = HashSet::new();
            let mut cleaned = Vec::new();
            for raw in tags {
                if let Some(t) = normalize_tag(&raw) {
                    if seen.insert(t.clone()) {
                        cleaned.push(t);
                    }
                }
            }
            current.tags = cleaned;
        }
        if let Some(p) = patch.prompt {
            current.prompt = Some(p);
        }
        if let Some(m) = patch.source_model {
            current.source_model = Some(m);
        }
        if let Some(u) = patch.source_url {
            current.source_url = Some(u);
        }
        if let Some(dm) = patch.dark_mode {
            current.dark_mode = dm;
        }
        save_sidecar(&rec.abs_path, &current)?;
        self.index_artifact_file(&rec.abs_path)?;
        self.get_doc_detail(doc_id)
    }

    pub fn save_doc_annotations(
        &mut self,
        doc_id: &str,
        annotations: Vec<AnnotationItem>,
    ) -> Result<Option<DocDetailResponse>, String> {
        let Some(rec) = self.resolve_doc(doc_id) else {
            return Ok(None);
        };
        if rec.kind == DocKind::Markdown {
            return Ok(None);
        }
        let mut current = load_or_create_sidecar(&rec.abs_path, InitialSidecarMeta::default())?;
        current.annotations = annotations;
        save_sidecar(&rec.abs_path, &current)?;
        self.index_artifact_file(&rec.abs_path)?;
        self.get_doc_detail(doc_id)
    }

    pub fn read_doc_source(&self, doc_id: &str) -> Result<String, String> {
        let rec = self
            .resolve_doc(doc_id)
            .ok_or_else(|| "Document not found".to_string())?;
        fs::read_to_string(&rec.abs_path).map_err(|e| e.to_string())
    }

    pub fn write_doc_source(
        &mut self,
        doc_id: &str,
        content: &str,
    ) -> Result<Option<DocDetailResponse>, String> {
        let Some(rec) = self.resolve_doc(doc_id) else {
            return Ok(None);
        };
        if rec.kind != DocKind::Markdown {
            if let Ok(existing_bytes) = fs::read(&rec.abs_path) {
                if compute_sha256(&existing_bytes) != compute_sha256(content.as_bytes()) {
                    let _ = self.archive_current_version(&rec, Some("源码热修前自动归档"));
                    if let Some(thumb) = self.get_thumbnail_path(&rec.doc_id) {
                        let _ = fs::remove_file(thumb);
                    }
                }
            }
        }
        atomic_write(&rec.abs_path, content.as_bytes())?;
        if rec.kind == DocKind::Markdown {
            self.index_markdown_file(&rec.abs_path)?;
        } else {
            self.rendered_text_cache.remove(&rec.doc_id);
            self.index_artifact_file(&rec.abs_path)?;
        }
        self.get_doc_detail(doc_id)
    }

    pub fn save_doc_thumbnail(
        &mut self,
        doc_id: &str,
        data_url: &str,
    ) -> Result<VaultSnapshot, String> {
        let _ = self
            .resolve_doc(doc_id)
            .ok_or_else(|| "Document not found".to_string())?;
        let thumb_path = self
            .get_thumbnail_path(doc_id)
            .ok_or_else(|| "Invalid document ID".to_string())?;
        let b64 = data_url
            .split_once(";base64,")
            .map(|(_, rest)| rest)
            .unwrap_or(data_url)
            .trim();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("Invalid thumbnail base64: {}", e))?;
        if bytes.is_empty() || bytes.len() > 4 * 1024 * 1024 {
            return Err("Thumbnail payload size out of bounds".to_string());
        }
        atomic_write(&thumb_path, &bytes)?;
        let next_thumb_url = self.get_thumbnail_url_if_exists(doc_id);
        let key = doc_id.to_lowercase();
        if let Ok(mut map) = self.docs_by_id.write() {
            if let Some(entry) = map.get_mut(&key) {
                entry.summary.thumbnail_url = next_thumb_url;
            }
        }
        self.get_snapshot()
    }

    fn get_doc_history_dir(&self, doc_id: &str) -> Result<PathBuf, String> {
        let root = self
            .vault_root
            .as_ref()
            .ok_or_else(|| "No Vault is currently open".to_string())?;
        let safe: String = doc_id
            .to_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
            .collect();
        if safe.is_empty() {
            return Err("Invalid document ID".to_string());
        }
        Ok(root.join(".mica").join("history").join(safe))
    }

    fn read_history_manifest(&self, history_dir: &Path) -> Vec<DocVersionItem> {
        let manifest_path = history_dir.join("index.json");
        fs::read_to_string(manifest_path)
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<DocVersionItem>>(&s).ok())
            .unwrap_or_default()
    }

    fn archive_current_version(
        &self,
        rec: &IndexedDocRecord,
        note: Option<&str>,
    ) -> Result<DocVersionItem, String> {
        let history_dir = self.get_doc_history_dir(&rec.doc_id)?;
        fs::create_dir_all(&history_dir).map_err(|e| e.to_string())?;
        let mut versions = self.read_history_manifest(&history_dir);

        let bytes = fs::read(&rec.abs_path).map_err(|e| e.to_string())?;
        let sha256 = compute_sha256(&bytes);
        if let Some(last) = versions.last() {
            if last.sha256 == sha256 {
                return Ok(last.clone());
            }
        }

        let next_ver = versions.iter().map(|v| v.version).max().unwrap_or(0) + 1;
        let ext = rec
            .abs_path
            .extension()
            .map(|e| format!(".{}", e.to_string_lossy()))
            .unwrap_or_else(|| ".html".to_string());
        let filename = format!("v{:03}{}", next_ver, ext);
        let dest = history_dir.join(&filename);
        atomic_write(&dest, &bytes)?;

        let item = DocVersionItem {
            version: next_ver,
            filename,
            sha256,
            created_at: Utc::now().to_rfc3339(),
            note: note
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            byte_len: bytes.len() as u64,
        };
        versions.push(item.clone());
        let manifest_json = serde_json::to_string_pretty(&versions).map_err(|e| e.to_string())?;
        atomic_write(&history_dir.join("index.json"), manifest_json.as_bytes())?;
        Ok(item)
    }

    pub fn list_doc_versions(&self, doc_id: &str) -> Result<Vec<DocVersionItem>, String> {
        let history_dir = self.get_doc_history_dir(doc_id)?;
        if !history_dir.is_dir() {
            return Ok(Vec::new());
        }
        let mut versions = self.read_history_manifest(&history_dir);
        versions.sort_by(|a, b| b.version.cmp(&a.version));
        Ok(versions)
    }

    pub fn read_doc_version_source(&self, doc_id: &str, version: u32) -> Result<String, String> {
        let history_dir = self.get_doc_history_dir(doc_id)?;
        let versions = self.read_history_manifest(&history_dir);
        let item = versions
            .into_iter()
            .find(|v| v.version == version)
            .ok_or_else(|| format!("未找到 v{} 历史版本", version))?;
        let target = history_dir.join(item.filename);
        fs::read_to_string(target).map_err(|e| e.to_string())
    }

    pub fn import_new_version(
        &mut self,
        doc_id: &str,
        new_source: &str,
        note: Option<&str>,
    ) -> Result<Option<DocDetailResponse>, String> {
        let Some(rec) = self.resolve_doc(doc_id) else {
            return Ok(None);
        };
        if rec.kind == DocKind::Markdown {
            return Err("Markdown 文档请直接编辑保存".to_string());
        }
        self.archive_current_version(&rec, note.or(Some("新版本覆盖前归档")))?;
        if let Some(thumb) = self.get_thumbnail_path(&rec.doc_id) {
            let _ = fs::remove_file(thumb);
        }
        self.rendered_text_cache.remove(&rec.doc_id);
        atomic_write(&rec.abs_path, new_source.as_bytes())?;
        self.index_artifact_file(&rec.abs_path)?;
        self.get_doc_detail(doc_id)
    }

    pub fn restore_doc_version(
        &mut self,
        doc_id: &str,
        version: u32,
    ) -> Result<Option<DocDetailResponse>, String> {
        let Some(rec) = self.resolve_doc(doc_id) else {
            return Ok(None);
        };
        if rec.kind == DocKind::Markdown {
            return Ok(None);
        }
        let target_source = self.read_doc_version_source(doc_id, version)?;
        self.archive_current_version(&rec, Some(&format!("回滚至 v{} 前备份", version)))?;
        if let Some(thumb) = self.get_thumbnail_path(&rec.doc_id) {
            let _ = fs::remove_file(thumb);
        }
        self.rendered_text_cache.remove(&rec.doc_id);
        atomic_write(&rec.abs_path, target_source.as_bytes())?;
        self.index_artifact_file(&rec.abs_path)?;
        self.get_doc_detail(doc_id)
    }

    pub fn get_cache_stats(&self) -> CacheStats {
        self.proxy
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|p| p.get_cache_stats()))
            .unwrap_or_default()
    }

    pub fn clear_asset_cache(&self) -> Result<CacheStats, String> {
        let mut guard = self.proxy.lock().map_err(|e| e.to_string())?;
        if let Some(p) = guard.as_mut() {
            p.clear_cache()
        } else {
            Ok(CacheStats::default())
        }
    }

    pub fn resolve_reveal_path(&self, rel_path: &str) -> Result<PathBuf, String> {
        let resolved = self.resolve_inside_vault(Some(rel_path))?;
        if !resolved.exists() {
            return Err("目标路径不存在".to_string());
        }
        let raw = resolved.to_string_lossy().to_string();
        if let Some(stripped) = raw.strip_prefix(r"\\?\") {
            Ok(PathBuf::from(stripped))
        } else {
            Ok(resolved)
        }
    }

    pub fn get_knowledge_graph(&self) -> Result<KnowledgeGraph, String> {
        let docs_map = self.docs_by_id.read().map_err(|e| e.to_string())?;
        let mut records: Vec<&IndexedDocRecord> = docs_map.values().collect();
        records.sort_by(|a, b| a.summary.title.cmp(&b.summary.title));

        let ext_re = Regex::new(r"(?i)\.(html?|jsx|tsx|md)$").unwrap();
        let mut target_lookup: HashMap<String, String> = HashMap::new();
        for rec in &records {
            let rel_no_ext = ext_re.replace(&rec.rel_path, "").to_lowercase();
            let name_no_ext = ext_re.replace(&rec.summary.name, "").to_lowercase();
            target_lookup.insert(rec.rel_path.to_lowercase(), rec.doc_id.clone());
            target_lookup.insert(rel_no_ext, rec.doc_id.clone());
            target_lookup
                .entry(name_no_ext)
                .or_insert_with(|| rec.doc_id.clone());
            target_lookup
                .entry(rec.summary.title.trim().to_lowercase())
                .or_insert_with(|| rec.doc_id.clone());
        }

        let mut edges: Vec<GraphEdge> = Vec::new();
        let mut seen_pair_wikilink: HashSet<(String, String)> = HashSet::new();
        let mut seen_undirected: HashSet<(String, String)> = HashSet::new();
        let mut degree_map: HashMap<String, usize> = HashMap::new();

        if let Some(idx) = self.index.as_ref() {
            if let Ok(raw_links) = idx.get_all_links() {
                for (src_id, target_name) in raw_links {
                    if !docs_map.contains_key(&src_id) {
                        continue;
                    }
                    let key = ext_re.replace(target_name.trim(), "").to_lowercase();
                    if let Some(dst_id) = target_lookup.get(&key) {
                        if *dst_id == src_id {
                            continue;
                        }
                        if seen_pair_wikilink.insert((src_id.clone(), dst_id.clone())) {
                            let pair = if src_id < *dst_id {
                                (src_id.clone(), dst_id.clone())
                            } else {
                                (dst_id.clone(), src_id.clone())
                            };
                            seen_undirected.insert(pair);
                            *degree_map.entry(src_id.clone()).or_insert(0) += 1;
                            *degree_map.entry(dst_id.clone()).or_insert(0) += 1;
                            edges.push(GraphEdge {
                                source: src_id,
                                target: dst_id.clone(),
                                kind: "wikilink".to_string(),
                            });
                        }
                    }
                }
            }
        }

        for i in 0..records.len() {
            if records[i].summary.tags.is_empty() {
                continue;
            }
            let tags_i: HashSet<String> = records[i]
                .summary
                .tags
                .iter()
                .map(|t| t.split('/').next().unwrap_or(t).to_lowercase())
                .collect();
            for j in (i + 1)..records.len() {
                if records[j].summary.tags.is_empty() {
                    continue;
                }
                let shares_tag = records[j].summary.tags.iter().any(|t| {
                    let top = t.split('/').next().unwrap_or(t).to_lowercase();
                    tags_i.contains(&top)
                });
                if !shares_tag {
                    continue;
                }
                let a = &records[i].doc_id;
                let b = &records[j].doc_id;
                let pair = if a < b {
                    (a.clone(), b.clone())
                } else {
                    (b.clone(), a.clone())
                };
                if seen_undirected.insert(pair) {
                    *degree_map.entry(a.clone()).or_insert(0) += 1;
                    *degree_map.entry(b.clone()).or_insert(0) += 1;
                    edges.push(GraphEdge {
                        source: a.clone(),
                        target: b.clone(),
                        kind: "shared-tag".to_string(),
                    });
                }
            }
        }

        let nodes = records
            .into_iter()
            .map(|rec| {
                let folder = Path::new(&rec.rel_path)
                    .parent()
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_default();
                GraphNode {
                    id: rec.doc_id.clone(),
                    title: rec.summary.title.clone(),
                    rel_path: rec.rel_path.clone(),
                    kind: rec.kind,
                    folder,
                    tags: rec.summary.tags.clone(),
                    thumbnail_url: rec.summary.thumbnail_url.clone(),
                    degree: *degree_map.get(&rec.doc_id).unwrap_or(&0),
                }
            })
            .collect();

        Ok(KnowledgeGraph { nodes, edges })
    }

    pub fn load_canvas_board(&self) -> Option<serde_json::Value> {
        let root = self.vault_root.as_ref()?;
        let board_path = root.join(".mica").join("canvas").join("roadmap.json");
        fs::read_to_string(board_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
    }

    pub fn save_canvas_board(&self, board: &serde_json::Value) -> Result<(), String> {
        let Some(root) = self.vault_root.as_ref() else {
            return Ok(());
        };
        let board_path = root.join(".mica").join("canvas").join("roadmap.json");
        let json = serde_json::to_string_pretty(board).map_err(|e| e.to_string())?;
        atomic_write(&board_path, json.as_bytes())
    }

    pub fn save_doc_state(
        &mut self,
        doc_id: &str,
        state: HashMap<String, String>,
    ) -> Result<(), String> {
        let Some(rec) = self.resolve_doc(doc_id) else {
            return Ok(());
        };
        if rec.kind == DocKind::Markdown {
            return Ok(());
        }
        let mut current = load_or_create_sidecar(&rec.abs_path, InitialSidecarMeta::default())?;
        current.state = state;
        let saved = save_sidecar(&rec.abs_path, &current)?;
        if let Ok(mut map) = self.docs_by_id.write() {
            if let Some(entry) = map.get_mut(&rec.doc_id) {
                entry.sidecar = Some(saved);
            }
        }
        Ok(())
    }

    pub fn update_rendered_text(&mut self, doc_id: &str, text: &str) -> Result<(), String> {
        let Some(rec) = self.resolve_doc(doc_id) else {
            return Ok(());
        };
        if rec.kind == DocKind::Markdown {
            return Ok(());
        }
        let cleaned: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if cleaned.is_empty() {
            return Ok(());
        }
        if self.rendered_text_cache.get(&rec.doc_id) == Some(&cleaned) {
            return Ok(());
        }
        self.rendered_text_cache.insert(rec.doc_id, cleaned);
        self.index_artifact_file(&rec.abs_path)
    }

    pub fn read_note(&self, doc_id: &str) -> String {
        let Some(rec) = self.resolve_doc(doc_id) else {
            return String::new();
        };
        if rec.kind == DocKind::Markdown {
            fs::read_to_string(&rec.abs_path).unwrap_or_default()
        } else {
            read_companion_note(&rec.abs_path)
        }
    }

    pub fn write_note(&mut self, doc_id: &str, content: &str) -> Result<(), String> {
        let Some(rec) = self.resolve_doc(doc_id) else {
            return Ok(());
        };
        if rec.kind == DocKind::Markdown {
            atomic_write(&rec.abs_path, content.as_bytes())?;
            self.index_markdown_file(&rec.abs_path)?;
        } else {
            write_companion_note(&rec.abs_path, content)?;
            self.index_artifact_file(&rec.abs_path)?;
        }
        Ok(())
    }

    pub fn import_files(
        &mut self,
        file_paths: &[String],
        target_dir: Option<&str>,
    ) -> Result<VaultSnapshot, String> {
        let Some(root) = self.vault_root.clone() else {
            return Err("No Vault open".to_string());
        };
        let imported = import_files_from_paths(&root, file_paths, target_dir)?;
        for path in imported {
            self.index_file(&path)?;
        }
        self.get_snapshot()
    }

    pub fn import_html(&mut self, payload: &ImportHtmlPayload) -> Result<ImportHtmlResponse, String> {
        let Some(root) = self.vault_root.clone() else {
            return Err("No Vault open".to_string());
        };
        let res = import_html_source(&root, payload)?;
        self.index_file(&res.abs_path)?;
        let snapshot = self.get_snapshot()?;
        Ok(ImportHtmlResponse {
            doc_id: res.doc_id,
            snapshot,
        })
    }

    pub fn search(&self, query: &str) -> Result<Vec<SearchResultItem>, String> {
        let Some(idx) = self.index.as_ref() else {
            return Ok(Vec::new());
        };
        idx.search(query, 30)
    }

    pub fn get_backlinks(&self, doc_id: &str) -> Result<Vec<BacklinkItem>, String> {
        let Some(idx) = self.index.as_ref() else {
            return Ok(Vec::new());
        };
        let Some(rec) = self.resolve_doc(doc_id) else {
            return Ok(Vec::new());
        };
        let stem = Path::new(&rec.rel_path)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let rel_no_ext = Regex::new(r"(?i)\.(html?|jsx|tsx|md)$")
            .unwrap()
            .replace(&rec.rel_path, "")
            .to_string();
        let candidates = vec![rec.summary.title, stem, rel_no_ext, rec.rel_path];
        idx.get_backlinks(&candidates, Some(&rec.doc_id))
    }

    pub fn get_network_mode(&self) -> NetworkMode {
        self.proxy
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|p| p.get_mode()))
            .unwrap_or_default()
    }

    pub fn set_network_mode(&self, mode: NetworkMode) -> NetworkMode {
        if let Ok(mut guard) = self.proxy.lock() {
            if let Some(p) = guard.as_mut() {
                p.set_mode(mode);
                return p.get_mode();
            }
        }
        mode
    }

    pub fn get_network_stats(&self) -> DocNetworkStats {
        self.proxy
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|p| p.get_stats()))
            .unwrap_or_default()
    }

    pub fn load_workspace_layout(&self) -> Option<serde_json::Value> {
        let root = self.vault_root.as_ref()?;
        let layout_path = root.join(".mica").join("cache").join("workspace-layout.json");
        fs::read_to_string(layout_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
    }

    pub fn save_workspace_layout(&self, layout: &serde_json::Value) -> Result<(), String> {
        let Some(root) = self.vault_root.as_ref() else {
            return Ok(());
        };
        let layout_path = root.join(".mica").join("cache").join("workspace-layout.json");
        let json = serde_json::to_string_pretty(layout).map_err(|e| e.to_string())?;
        atomic_write(&layout_path, json.as_bytes())
    }

    pub fn export_html(&self, doc_id: &str, output_path: &Path) -> Result<ExportResult, String> {
        let root = self
            .vault_root
            .as_ref()
            .ok_or_else(|| "No Vault open".to_string())?;
        let detail = self
            .get_doc_detail(doc_id)?
            .ok_or_else(|| "Document not found".to_string())?;
        let rec = self
            .resolve_doc(doc_id)
            .ok_or_else(|| "Document not found".to_string())?;
        if rec.kind == DocKind::Markdown {
            return Ok(ExportResult {
                canceled: Some(true),
                ..Default::default()
            });
        }
        export_standalone_html(
            root,
            &rec.abs_path,
            rec.kind,
            &detail.doc.title,
            detail.sidecar.as_ref(),
            &detail.note_content,
            output_path,
        )
    }

    pub fn export_zip(&self, doc_id: &str, output_path: &Path) -> Result<ExportResult, String> {
        let root = self
            .vault_root
            .as_ref()
            .ok_or_else(|| "No Vault open".to_string())?;
        let detail = self
            .get_doc_detail(doc_id)?
            .ok_or_else(|| "Document not found".to_string())?;
        let rec = self
            .resolve_doc(doc_id)
            .ok_or_else(|| "Document not found".to_string())?;
        if rec.kind == DocKind::Markdown {
            return Ok(ExportResult {
                canceled: Some(true),
                ..Default::default()
            });
        }
        export_offline_zip(
            root,
            &rec.abs_path,
            rec.kind,
            &detail.doc.title,
            detail.sidecar.as_ref(),
            &detail.note_content,
            output_path,
        )
    }

    fn resolve_inside_vault(&self, rel_path: Option<&str>) -> Result<PathBuf, String> {
        let root = self
            .vault_root
            .as_ref()
            .ok_or_else(|| "No Vault is currently open".to_string())?;
        let Some(raw) = rel_path.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(root.clone());
        };
        let normalized = raw.replace('\\', "/");
        if normalized.starts_with('/') || normalized.contains(':') {
            return Err("路径不能包含盘符或绝对根路径".to_string());
        }
        let mut candidate = root.clone();
        for seg in normalized.split('/').filter(|s| !s.is_empty()) {
            if seg == "." || seg == ".." || seg == ".mica" || seg == ".git" || seg == "node_modules" {
                return Err("包含非法或受保护的路径片段".to_string());
            }
            candidate.push(seg);
        }
        if candidate.exists() {
            let canon = fs::canonicalize(&candidate).map_err(|e| e.to_string())?;
            if canon != *root && !canon.starts_with(root) {
                return Err("目标路径超出 Vault 根目录范围".to_string());
            }
            return Ok(canon);
        }
        Ok(candidate)
    }

    fn validate_item_name(raw: &str) -> Result<String, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty()
            || trimmed == "."
            || trimmed == ".."
            || trimmed == ".mica"
            || trimmed == ".git"
            || trimmed == "node_modules"
        {
            return Err("名称无效或为系统保留名称".to_string());
        }
        let cleaned = sanitize_filename(trimmed, "");
        if cleaned.is_empty() || cleaned == ".mica" || cleaned == ".git" || cleaned == "node_modules" {
            return Err("名称包含非法字符或无效".to_string());
        }
        Ok(cleaned)
    }

    fn move_artifact_with_companions(&self, src_abs: &Path, dst_abs: &Path) -> Result<(), String> {
        let old_sidecar = get_sidecar_path(src_abs);
        let old_note = get_companion_note_path(src_abs);
        let new_sidecar = get_sidecar_path(dst_abs);
        let new_note = get_companion_note_path(dst_abs);

        fs::rename(src_abs, dst_abs).map_err(|e| e.to_string())?;
        if old_sidecar.is_file() && old_sidecar != new_sidecar {
            let _ = fs::rename(&old_sidecar, &new_sidecar);
        }
        if old_note.is_file() && old_note != new_note {
            let _ = fs::rename(&old_note, &new_note);
        }
        Ok(())
    }

    pub fn create_folder(
        &mut self,
        parent_rel_path: Option<&str>,
        name: &str,
    ) -> Result<VaultSnapshot, String> {
        let parent_dir = self.resolve_inside_vault(parent_rel_path)?;
        if !parent_dir.is_dir() {
            return Err("父目录不存在".to_string());
        }
        let safe_name = Self::validate_item_name(name)?;
        let target_dir = parent_dir.join(&safe_name);
        if target_dir.exists() {
            return Err("同名文件夹或文件已存在".to_string());
        }
        fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
        self.get_snapshot()
    }

    pub fn create_markdown_note(
        &mut self,
        parent_rel_path: Option<&str>,
        name: &str,
    ) -> Result<CreateNoteResponse, String> {
        let parent_dir = self.resolve_inside_vault(parent_rel_path)?;
        if !parent_dir.is_dir() {
            return Err("目标文件夹不存在".to_string());
        }
        let trimmed = name.trim();
        let without_ext = Regex::new(r"(?i)\.md$")
            .unwrap()
            .replace(trimmed, "")
            .to_string();
        let safe_base = if without_ext.trim().is_empty() {
            "未命名笔记".to_string()
        } else {
            Self::validate_item_name(&without_ext)?
        };
        let abs_path = resolve_unique_file_path(&parent_dir, &safe_base, ".md");
        let display_title = abs_path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| safe_base.clone());
        let initial_content = format!("# {}\n\n", display_title);
        atomic_write(&abs_path, initial_content.as_bytes())?;
        self.index_markdown_file(&abs_path)?;

        let canon = fs::canonicalize(&abs_path).unwrap_or_else(|_| abs_path.clone());
        let doc_id = self
            .id_by_abs_path
            .get(&canon)
            .cloned()
            .ok_or_else(|| "无法读取新建笔记的文档 ID".to_string())?;
        let snapshot = self.get_snapshot()?;
        Ok(CreateNoteResponse { doc_id, snapshot })
    }

    pub fn rename_item(&mut self, rel_path: &str, new_name: &str) -> Result<VaultSnapshot, String> {
        let root = self
            .vault_root
            .clone()
            .ok_or_else(|| "No Vault is currently open".to_string())?;
        let src_abs = self.resolve_inside_vault(Some(rel_path))?;
        if src_abs == root || !src_abs.exists() {
            return Err("要重命名的文件或文件夹不存在".to_string());
        }
        let parent = src_abs
            .parent()
            .ok_or_else(|| "无法解析父目录".to_string())?
            .to_path_buf();
        let old_name = src_abs
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        if src_abs.is_dir() {
            let safe_name = Self::validate_item_name(new_name)?;
            if safe_name == old_name {
                return self.get_snapshot();
            }
            let dst_abs = parent.join(&safe_name);
            let same_ci = old_name.to_lowercase() == safe_name.to_lowercase();
            if !same_ci && dst_abs.exists() {
                return Err("目标目录中已存在同名项目".to_string());
            }
            fs::rename(&src_abs, &dst_abs).map_err(|e| e.to_string())?;
            self.scan_and_index_all()?;
            return self.get_snapshot();
        }

        let ext = src_abs
            .extension()
            .map(|e| format!(".{}", e.to_string_lossy()))
            .unwrap_or_default();
        let old_stem = src_abs
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let raw_trimmed = new_name.trim();
        let stem_candidate = if !ext.is_empty() && raw_trimmed.to_lowercase().ends_with(&ext.to_lowercase()) {
            &raw_trimmed[..raw_trimmed.len() - ext.len()]
        } else {
            raw_trimmed
        };
        let safe_stem = Self::validate_item_name(stem_candidate)?;
        let new_file_name = format!("{}{}", safe_stem, ext);
        if new_file_name == old_name {
            return self.get_snapshot();
        }
        let dst_abs = parent.join(&new_file_name);
        let same_ci = old_name.to_lowercase() == new_file_name.to_lowercase();
        if !same_ci && dst_abs.exists() {
            return Err("同名文件已存在".to_string());
        }

        let old_canon = fs::canonicalize(&src_abs).unwrap_or_else(|_| src_abs.clone());
        if is_artifact_file(&src_abs) {
            self.handle_unlink(&old_canon);
            self.move_artifact_with_companions(&src_abs, &dst_abs)?;
            if let Some(mut sc) = read_sidecar_if_exists(&dst_abs) {
                sc.title = Some(safe_stem);
                save_sidecar(&dst_abs, &sc)?;
            }
            self.index_artifact_file(&dst_abs)?;
        } else {
            let content = fs::read_to_string(&src_abs).unwrap_or_default();
            let updated_content = {
                let mut lines: Vec<String> = content.lines().map(|l| l.to_string()).collect();
                if let Some(first_non_empty) = lines.iter_mut().find(|l| !l.trim().is_empty()) {
                    if first_non_empty.trim() == format!("# {}", old_stem) {
                        *first_non_empty = format!("# {}", safe_stem);
                        Some(if content.ends_with('\n') {
                            format!("{}\n", lines.join("\n"))
                        } else {
                            lines.join("\n")
                        })
                    } else {
                        None
                    }
                } else {
                    None
                }
            };
            self.handle_unlink(&old_canon);
            fs::rename(&src_abs, &dst_abs).map_err(|e| e.to_string())?;
            if let Some(next_md) = updated_content {
                atomic_write(&dst_abs, next_md.as_bytes())?;
            }
            self.index_file(&dst_abs)?;
        }
        self.get_snapshot()
    }

    pub fn move_item(
        &mut self,
        source_rel_path: &str,
        target_dir_rel_path: Option<&str>,
    ) -> Result<VaultSnapshot, String> {
        let root = self
            .vault_root
            .clone()
            .ok_or_else(|| "No Vault is currently open".to_string())?;
        let src_abs = self.resolve_inside_vault(Some(source_rel_path))?;
        if src_abs == root || !src_abs.exists() {
            return Err("要移动的文件或文件夹不存在".to_string());
        }
        let target_dir_abs = self.resolve_inside_vault(target_dir_rel_path)?;
        if !target_dir_abs.is_dir() {
            return Err("目标文件夹不存在".to_string());
        }
        if src_abs.parent() == Some(target_dir_abs.as_path()) {
            return self.get_snapshot();
        }
        if src_abs.is_dir() && (target_dir_abs == src_abs || target_dir_abs.starts_with(&src_abs)) {
            return Err("不能将文件夹移动到自身或其子目录中".to_string());
        }
        let file_name = src_abs
            .file_name()
            .ok_or_else(|| "无法解析源文件名".to_string())?;
        let dst_abs = target_dir_abs.join(file_name);
        if dst_abs.exists() {
            return Err("目标目录中已存在同名文件或文件夹".to_string());
        }

        if src_abs.is_dir() {
            fs::rename(&src_abs, &dst_abs).map_err(|e| e.to_string())?;
            self.scan_and_index_all()?;
            return self.get_snapshot();
        }

        let old_canon = fs::canonicalize(&src_abs).unwrap_or_else(|_| src_abs.clone());
        self.handle_unlink(&old_canon);
        if is_artifact_file(&src_abs) {
            self.move_artifact_with_companions(&src_abs, &dst_abs)?;
            self.index_artifact_file(&dst_abs)?;
        } else {
            fs::rename(&src_abs, &dst_abs).map_err(|e| e.to_string())?;
            self.index_file(&dst_abs)?;
        }
        self.get_snapshot()
    }

    pub fn delete_item(&mut self, rel_path: &str) -> Result<VaultSnapshot, String> {
        let root = self
            .vault_root
            .clone()
            .ok_or_else(|| "No Vault is currently open".to_string())?;
        let target_abs = self.resolve_inside_vault(Some(rel_path))?;
        if target_abs == root || !target_abs.exists() {
            return Err("要删除的文件或文件夹不存在".to_string());
        }

        if target_abs.is_dir() {
            fs::remove_dir_all(&target_abs).map_err(|e| e.to_string())?;
            self.scan_and_index_all()?;
            return self.get_snapshot();
        }

        let canon = fs::canonicalize(&target_abs).unwrap_or_else(|_| target_abs.clone());
        if is_artifact_file(&target_abs) {
            let sidecar_path = get_sidecar_path(&target_abs);
            let note_path = get_companion_note_path(&target_abs);
            if sidecar_path.is_file() {
                let _ = fs::remove_file(sidecar_path);
            }
            if note_path.is_file() {
                let _ = fs::remove_file(note_path);
            }
        }
        fs::remove_file(&target_abs).map_err(|e| e.to_string())?;
        self.handle_unlink(&canon);
        self.get_snapshot()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn make_manager() -> VaultManager {
        VaultManager::new(
            Arc::new(RwLock::new(HashMap::new())),
            Arc::new(Mutex::new(None)),
            0,
        )
    }

    #[test]
    fn empty_folders_and_nested_tags_are_indexed() {
        let dir = tempdir().unwrap();
        let vault = dir.path();
        fs::create_dir_all(vault.join("空专题")).unwrap();
        fs::write(
            vault.join("笔记.md"),
            "# 嵌套标签测试\n\n这里引用 #AI/Transformer 和 #算法//排序/。\n",
        )
        .unwrap();

        let mut mgr = make_manager();
        let snap = mgr.open(vault).unwrap();
        assert!(snap.tree.iter().any(|n| n.node_type == "dir" && n.name == "空专题"));
        let md_doc = snap.docs.iter().find(|d| d.kind == DocKind::Markdown).unwrap();
        assert!(md_doc.tags.contains(&"AI/Transformer".to_string()));
        assert!(md_doc.tags.contains(&"算法/排序".to_string()));
    }

    #[test]
    fn create_rename_move_delete_preserve_sidecar_and_note() {
        let dir = tempdir().unwrap();
        let vault = dir.path();

        let mut mgr = make_manager();
        mgr.open(vault).unwrap();

        mgr.create_folder(None, "AI与深度学习").unwrap();
        mgr.create_folder(Some("AI与深度学习"), "子专题").unwrap();

        let imported = mgr
            .import_html(&ImportHtmlPayload {
                html: "<html><head><title>注意力图解</title></head><body><h1>Self-Attention</h1></body></html>".into(),
                filename: Some("attention-demo".into()),
                target_dir: None,
                prompt: None,
                source_model: Some("Claude".into()),
                tags: Some(vec!["#AI/Transformer".into(), "可视化".into()]),
                format: None,
            })
            .unwrap();
        let original_doc_id = imported.doc_id.clone();

        let mut st = HashMap::new();
        st.insert("slider".into(), "88".into());
        mgr.save_doc_state(&original_doc_id, st).unwrap();
        mgr.write_note(&original_doc_id, "关联笔记内容").unwrap();

        let moved = mgr
            .move_item("attention-demo.html", Some("AI与深度学习/子专题"))
            .unwrap();
        let moved_doc = moved
            .docs
            .iter()
            .find(|d| d.doc_id == original_doc_id)
            .expect("doc_id should remain unchanged after move");
        assert_eq!(moved_doc.rel_path, "AI与深度学习/子专题/attention-demo.html");
        assert!(moved_doc.has_note);

        let moved_detail = mgr.get_doc_detail(&original_doc_id).unwrap().unwrap();
        assert_eq!(
            moved_detail.sidecar.unwrap().state.get("slider").map(String::as_str),
            Some("88")
        );
        assert_eq!(moved_detail.note_content, "关联笔记内容");

        let renamed = mgr
            .rename_item("AI与深度学习/子专题/attention-demo.html", "注意力机制图解")
            .unwrap();
        let renamed_doc = renamed
            .docs
            .iter()
            .find(|d| d.doc_id == original_doc_id)
            .unwrap();
        assert_eq!(
            renamed_doc.rel_path,
            "AI与深度学习/子专题/注意力机制图解.html"
        );
        assert_eq!(renamed_doc.title, "注意力机制图解");

        let self_move_err = mgr
            .move_item("AI与深度学习", Some("AI与深度学习/子专题"))
            .unwrap_err();
        assert!(self_move_err.contains("自身或"));

        let created_note = mgr
            .create_markdown_note(Some("AI与深度学习"), "实验记录")
            .unwrap();
        assert!(created_note
            .snapshot
            .docs
            .iter()
            .any(|d| d.doc_id == created_note.doc_id && d.rel_path == "AI与深度学习/实验记录.md"));

        let after_del = mgr
            .delete_item("AI与深度学习/子专题/注意力机制图解.html")
            .unwrap();
        assert!(!after_del.docs.iter().any(|d| d.doc_id == original_doc_id));
        assert!(!vault.join("AI与深度学习/子专题/注意力机制图解.mica.json").exists());
        assert!(!vault.join("AI与深度学习/子专题/注意力机制图解.note.md").exists());
    }

    #[test]
    fn annotations_and_source_hot_edit_are_persisted_and_indexed() {
        use crate::models::{AnnotationItem, TextQuoteSelector};

        let dir = tempdir().unwrap();
        let vault = dir.path();

        let mut mgr = make_manager();
        mgr.open(vault).unwrap();

        let imported = mgr
            .import_html(&ImportHtmlPayload {
                html: "<html><head><title>批注热修测试</title></head><body><p>旧版正文内容</p></body></html>".into(),
                filename: Some("ann-hot".into()),
                target_dir: None,
                prompt: None,
                source_model: Some("Claude".into()),
                tags: None,
                format: None,
            })
            .unwrap();
        let doc_id = imported.doc_id.clone();

        let ann = AnnotationItem {
            id: "ann-1".into(),
            color: "yellow".into(),
            note: Some("核心推导关键句".into()),
            selector: TextQuoteSelector {
                kind: "TextQuoteSelector".into(),
                exact: "旧版正文内容".into(),
                prefix: None,
                suffix: None,
            },
            created_at: "2026-12-06T12:00:00Z".into(),
            updated_at: "2026-12-06T12:00:00Z".into(),
        };
        let detail = mgr
            .save_doc_annotations(&doc_id, vec![ann])
            .unwrap()
            .expect("detail should exist");
        assert_eq!(detail.sidecar.as_ref().unwrap().annotations.len(), 1);

        let ann_hits = mgr.search("核心推导").unwrap();
        assert!(ann_hits.iter().any(|r| r.doc_id == doc_id));

        let raw = mgr.read_doc_source(&doc_id).unwrap();
        assert!(raw.contains("旧版正文内容"));

        let updated_html =
            "<html><head><title>批注热修测试</title></head><body><p>全新热修公式内容</p></body></html>";
        let after_edit = mgr
            .write_doc_source(&doc_id, updated_html)
            .unwrap()
            .expect("updated detail");
        assert_eq!(mgr.read_doc_source(&doc_id).unwrap(), updated_html);
        assert_ne!(
            after_edit.sidecar.unwrap().sha256,
            detail.sidecar.unwrap().sha256
        );

        let source_hits = mgr.search("热修公式").unwrap();
        assert!(source_hits.iter().any(|r| r.doc_id == doc_id));
    }

    #[test]
    fn version_history_thumbnail_and_cache_stats_work() {
        let dir = tempdir().unwrap();
        let vault = dir.path();

        let mut mgr = make_manager();
        mgr.open(vault).unwrap();

        let imported = mgr
            .import_html(&ImportHtmlPayload {
                html: "<html><head><title>版本实验</title></head><body><h1>V1 版本</h1></body></html>".into(),
                filename: Some("ver-demo".into()),
                target_dir: None,
                prompt: Some("生成 V1".into()),
                source_model: Some("Claude".into()),
                tags: None,
                format: None,
            })
            .unwrap();
        let doc_id = imported.doc_id.clone();

        mgr.import_new_version(
            &doc_id,
            "<html><head><title>版本实验</title></head><body><h1>V2 改进版</h1></body></html>",
            Some("升级标题与布局"),
        )
        .unwrap();

        let versions = mgr.list_doc_versions(&doc_id).unwrap();
        assert_eq!(versions.len(), 1);
        assert_eq!(versions[0].version, 1);
        assert_eq!(versions[0].note.as_deref(), Some("升级标题与布局"));
        let v1_src = mgr.read_doc_version_source(&doc_id, 1).unwrap();
        assert!(v1_src.contains("V1 版本"));

        mgr.restore_doc_version(&doc_id, 1).unwrap();
        assert!(mgr.read_doc_source(&doc_id).unwrap().contains("V1 版本"));
        let versions_after_restore = mgr.list_doc_versions(&doc_id).unwrap();
        assert_eq!(versions_after_restore.len(), 2);

        // Save 1x1 PNG thumbnail
        let png_data = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        let snap_with_thumb = mgr.save_doc_thumbnail(&doc_id, png_data).unwrap();
        let doc_summary = snap_with_thumb
            .docs
            .iter()
            .find(|d| d.doc_id == doc_id)
            .unwrap();
        assert!(doc_summary.thumbnail_url.is_some());

        // Cache stats & clear
        let assets_dir = vault.join(".mica").join("assets");
        fs::write(assets_dir.join("dummyhash"), b"hello-asset").unwrap();
        let st = mgr.get_cache_stats();
        assert!(st.file_count >= 1);
        assert!(st.total_bytes >= 11);
        let cleared = mgr.clear_asset_cache().unwrap();
        assert_eq!(cleared.file_count, 0);
        assert_eq!(cleared.total_bytes, 0);
    }

    #[test]
    fn knowledge_graph_and_canvas_board_work() {
        let dir = tempdir().unwrap();
        let vault = dir.path();

        let mut mgr = make_manager();
        mgr.open(vault).unwrap();

        let imp = mgr
            .import_html(&ImportHtmlPayload {
                html: "<html><head><title>神经网络可视化</title></head><body><h1>NN</h1></body></html>".into(),
                filename: Some("nn-demo".into()),
                target_dir: Some("AI与深度学习".into()),
                prompt: None,
                source_model: Some("Claude".into()),
                tags: Some(vec!["AI/基础".into()]),
                format: None,
            })
            .unwrap();
        let nn_id = imp.doc_id;

        let note = mgr.create_markdown_note(None, "总纲").unwrap();
        mgr.write_note(&note.doc_id, "# 总纲\n\n参考 [[nn-demo]] 学习。\n#AI/进阶")
            .unwrap();

        let graph = mgr.get_knowledge_graph().unwrap();
        assert_eq!(graph.nodes.len(), 2);
        assert!(graph
            .edges
            .iter()
            .any(|e| e.source == note.doc_id && e.target == nn_id && e.kind == "wikilink"));

        let board = serde_json::json!({
            "cards": [{ "id": "c1", "type": "note", "text": "学习起点", "x": 100, "y": 120 }],
            "edges": []
        });
        mgr.save_canvas_board(&board).unwrap();
        let loaded = mgr.load_canvas_board().expect("canvas board should load");
        assert_eq!(loaded["cards"][0]["text"], "学习起点");
    }
}
