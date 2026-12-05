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
    BacklinkItem, DocDetailResponse, DocKind, DocMetaUpdate, DocNetworkStats, ExportResult,
    ImportHtmlPayload, ImportHtmlResponse, MicaSidecar, NetworkMode, SearchResultItem,
    VaultDocSummary, VaultFileNode, VaultSnapshot,
};
use crate::runtime::asset_proxy::{AssetCacheProxy, ReqwestAssetFetcher};
use crate::runtime::jsx_runtime::extract_jsx_title_and_features;
use crate::vault::exporter::{export_offline_zip, export_standalone_html};
use crate::vault::importer::{
    extract_title_and_features, import_files_from_paths, import_html_source,
};
use crate::vault::sidecar::{
    atomic_write, compute_sha256, get_companion_note_path, is_artifact_file,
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
                note_text: &note_text,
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

        let tag_re = Regex::new(r"(?:^|\s)#([A-Za-z0-9_\u4e00-\u9fff-]+)").unwrap();
        let mut seen = HashSet::new();
        let mut tags = Vec::new();
        for cap in tag_re.captures_iter(&content) {
            let t = cap[1].to_string();
            if seen.insert(t.clone()) {
                tags.push(t);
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
        if let Some(doc_id) = self.id_by_abs_path.remove(&canon) {
            if let Ok(mut map) = self.docs_by_id.write() {
                map.remove(&doc_id);
            }
            self.rendered_text_cache.remove(&doc_id);
            if let Some(idx) = self.index.as_mut() {
                let _ = idx.remove_document(&doc_id);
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
                if !children.is_empty() {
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
                }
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
            current.tags = tags;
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
}
