use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use tauri::{AppHandle, Emitter, State};

use crate::models::{
    AnnotationItem, BacklinkItem, CacheStats, ClipperInfo, CreateNoteResponse, DocDetailResponse,
    DocMetaUpdate, DocNetworkStats, DocVersionItem, ExportResult, ImportHtmlPayload,
    ImportHtmlResponse, KnowledgeGraph, NetworkMode, SearchResultItem, UpdateCheckResult,
    VaultSnapshot,
};
use crate::runtime::asset_proxy::build_http_client;
use crate::vault::manager::VaultManager;

pub struct AppState {
    pub manager: Arc<Mutex<VaultManager>>,
    pub vault_root_provider: Arc<RwLock<Option<PathBuf>>>,
    pub server_port: u16,
    pub clipper_token: String,
    pub config_path: PathBuf,
}

fn save_last_vault_path(config_path: &Path, vault_path: &str) {
    if let Some(parent) = config_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let json = serde_json::json!({ "lastVaultPath": vault_path });
    let _ = std::fs::write(
        config_path,
        serde_json::to_string_pretty(&json).unwrap_or_default(),
    );
}

fn emit_vault_changed(app: &AppHandle, snap: &VaultSnapshot) {
    let _ = app.emit("vault:changed", snap);
}

#[tauri::command]
pub fn get_server_port(state: State<'_, AppState>) -> u16 {
    state.server_port
}

#[tauri::command]
pub fn open_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    vault_path: Option<String>,
) -> Result<VaultSnapshot, String> {
    let Some(path_str) = vault_path else {
        let mgr = state.manager.lock().map_err(|e| e.to_string())?;
        return mgr.get_snapshot();
    };

    let snap = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        let snap = mgr.open(Path::new(&path_str))?;
        let app_clone = app.clone();
        let mgr_arc = state.manager.clone();
        mgr.start_watcher(
            mgr_arc,
            Box::new(move |next_snap| {
                let _ = app_clone.emit("vault:changed", next_snap);
            }),
        );
        snap
    };

    if let Ok(mut root_guard) = state.vault_root_provider.write() {
        *root_guard = Some(PathBuf::from(&snap.root_path));
    }
    save_last_vault_path(&state.config_path, &snap.root_path);
    Ok(snap)
}

#[tauri::command]
pub fn get_vault_snapshot(state: State<'_, AppState>) -> Result<VaultSnapshot, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.get_snapshot()
}

#[tauri::command]
pub fn import_file_paths(
    app: AppHandle,
    state: State<'_, AppState>,
    file_paths: Vec<String>,
    target_dir: Option<String>,
) -> Result<VaultSnapshot, String> {
    let snap = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        mgr.import_files(&file_paths, target_dir.as_deref())?
    };
    emit_vault_changed(&app, &snap);
    Ok(snap)
}

#[tauri::command]
pub fn import_html_source(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: ImportHtmlPayload,
) -> Result<ImportHtmlResponse, String> {
    let res = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        mgr.import_html(&payload)?
    };
    emit_vault_changed(&app, &res.snapshot);
    Ok(res)
}

#[tauri::command]
pub fn get_doc_detail(
    state: State<'_, AppState>,
    doc_id: String,
) -> Result<Option<DocDetailResponse>, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.get_doc_detail(&doc_id)
}

#[tauri::command]
pub fn get_doc_abs_path(state: State<'_, AppState>, doc_id: String) -> Result<Option<String>, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    Ok(mgr
        .resolve_doc(&doc_id)
        .map(|r| r.abs_path.to_string_lossy().to_string()))
}

#[tauri::command]
pub fn update_doc_meta(
    app: AppHandle,
    state: State<'_, AppState>,
    doc_id: String,
    patch: DocMetaUpdate,
) -> Result<Option<DocDetailResponse>, String> {
    let (detail, snap_opt) = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        let d = mgr.update_doc_meta(&doc_id, patch)?;
        let s = mgr.get_snapshot().ok();
        (d, s)
    };
    if let Some(snap) = snap_opt {
        emit_vault_changed(&app, &snap);
    }
    Ok(detail)
}

#[tauri::command]
pub fn save_doc_state(
    state: State<'_, AppState>,
    doc_id: String,
    doc_state: HashMap<String, String>,
) -> Result<(), String> {
    let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.save_doc_state(&doc_id, doc_state)
}

#[tauri::command]
pub fn update_rendered_text(
    state: State<'_, AppState>,
    doc_id: String,
    text: String,
) -> Result<(), String> {
    let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.update_rendered_text(&doc_id, &text)
}

#[tauri::command]
pub fn read_note(state: State<'_, AppState>, doc_id: String) -> Result<String, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    Ok(mgr.read_note(&doc_id))
}

#[tauri::command]
pub fn write_note(
    app: AppHandle,
    state: State<'_, AppState>,
    doc_id: String,
    content: String,
) -> Result<(), String> {
    let snap_opt = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        mgr.write_note(&doc_id, &content)?;
        mgr.get_snapshot().ok()
    };
    if let Some(snap) = snap_opt {
        emit_vault_changed(&app, &snap);
    }
    Ok(())
}

#[tauri::command]
pub fn search_docs(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<SearchResultItem>, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.search(&query)
}

#[tauri::command]
pub fn get_backlinks(
    state: State<'_, AppState>,
    doc_id: String,
) -> Result<Vec<BacklinkItem>, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.get_backlinks(&doc_id)
}

#[tauri::command]
pub fn get_network_mode(state: State<'_, AppState>) -> Result<NetworkMode, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    Ok(mgr.get_network_mode())
}

#[tauri::command]
pub fn set_network_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: NetworkMode,
) -> Result<NetworkMode, String> {
    let (applied, snap_opt) = {
        let mgr = state.manager.lock().map_err(|e| e.to_string())?;
        let m = mgr.set_network_mode(mode);
        let s = mgr.get_snapshot().ok();
        (m, s)
    };
    if let Some(snap) = snap_opt {
        emit_vault_changed(&app, &snap);
    }
    Ok(applied)
}

#[tauri::command]
pub fn get_network_stats(state: State<'_, AppState>) -> Result<DocNetworkStats, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    Ok(mgr.get_network_stats())
}

#[tauri::command]
pub fn export_standalone_html_cmd(
    state: State<'_, AppState>,
    doc_id: String,
    output_path: String,
) -> Result<ExportResult, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.export_html(&doc_id, Path::new(&output_path))
}

#[tauri::command]
pub fn export_offline_zip_cmd(
    state: State<'_, AppState>,
    doc_id: String,
    output_path: String,
) -> Result<ExportResult, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.export_zip(&doc_id, Path::new(&output_path))
}

#[tauri::command]
pub fn load_workspace_layout(
    state: State<'_, AppState>,
) -> Result<Option<serde_json::Value>, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    Ok(mgr.load_workspace_layout())
}

#[tauri::command]
pub fn save_workspace_layout(
    state: State<'_, AppState>,
    layout: serde_json::Value,
) -> Result<(), String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.save_workspace_layout(&layout)
}

#[tauri::command]
pub fn create_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    parent_rel_path: Option<String>,
    name: String,
) -> Result<VaultSnapshot, String> {
    let snap = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        mgr.create_folder(parent_rel_path.as_deref(), &name)?
    };
    emit_vault_changed(&app, &snap);
    Ok(snap)
}

#[tauri::command]
pub fn create_markdown_note(
    app: AppHandle,
    state: State<'_, AppState>,
    parent_rel_path: Option<String>,
    name: String,
) -> Result<CreateNoteResponse, String> {
    let res = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        mgr.create_markdown_note(parent_rel_path.as_deref(), &name)?
    };
    emit_vault_changed(&app, &res.snapshot);
    Ok(res)
}

#[tauri::command]
pub fn rename_item(
    app: AppHandle,
    state: State<'_, AppState>,
    rel_path: String,
    new_name: String,
) -> Result<VaultSnapshot, String> {
    let snap = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        mgr.rename_item(&rel_path, &new_name)?
    };
    emit_vault_changed(&app, &snap);
    Ok(snap)
}

#[tauri::command]
pub fn move_item(
    app: AppHandle,
    state: State<'_, AppState>,
    source_rel_path: String,
    target_dir_rel_path: Option<String>,
) -> Result<VaultSnapshot, String> {
    let snap = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        mgr.move_item(&source_rel_path, target_dir_rel_path.as_deref())?
    };
    emit_vault_changed(&app, &snap);
    Ok(snap)
}

#[tauri::command]
pub fn delete_item(
    app: AppHandle,
    state: State<'_, AppState>,
    rel_path: String,
) -> Result<VaultSnapshot, String> {
    let snap = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        mgr.delete_item(&rel_path)?
    };
    emit_vault_changed(&app, &snap);
    Ok(snap)
}

#[tauri::command]
pub fn save_doc_annotations(
    app: AppHandle,
    state: State<'_, AppState>,
    doc_id: String,
    annotations: Vec<AnnotationItem>,
) -> Result<Option<DocDetailResponse>, String> {
    let (detail, snap_opt) = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        let d = mgr.save_doc_annotations(&doc_id, annotations)?;
        let s = mgr.get_snapshot().ok();
        (d, s)
    };
    if let Some(snap) = snap_opt {
        emit_vault_changed(&app, &snap);
    }
    Ok(detail)
}

#[tauri::command]
pub fn read_doc_source(state: State<'_, AppState>, doc_id: String) -> Result<String, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.read_doc_source(&doc_id)
}

#[tauri::command]
pub fn write_doc_source(
    app: AppHandle,
    state: State<'_, AppState>,
    doc_id: String,
    content: String,
) -> Result<Option<DocDetailResponse>, String> {
    let (detail, snap_opt) = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        let d = mgr.write_doc_source(&doc_id, &content)?;
        let s = mgr.get_snapshot().ok();
        (d, s)
    };
    if let Some(snap) = snap_opt {
        emit_vault_changed(&app, &snap);
    }
    Ok(detail)
}

#[tauri::command]
pub fn save_doc_thumbnail(
    app: AppHandle,
    state: State<'_, AppState>,
    doc_id: String,
    data_url: String,
) -> Result<VaultSnapshot, String> {
    let snap = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        mgr.save_doc_thumbnail(&doc_id, &data_url)?
    };
    emit_vault_changed(&app, &snap);
    Ok(snap)
}

#[tauri::command]
pub fn list_doc_versions(
    state: State<'_, AppState>,
    doc_id: String,
) -> Result<Vec<DocVersionItem>, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.list_doc_versions(&doc_id)
}

#[tauri::command]
pub fn read_doc_version_source(
    state: State<'_, AppState>,
    doc_id: String,
    version: u32,
) -> Result<String, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.read_doc_version_source(&doc_id, version)
}

#[tauri::command]
pub fn import_new_version(
    app: AppHandle,
    state: State<'_, AppState>,
    doc_id: String,
    new_source: String,
    note: Option<String>,
) -> Result<Option<DocDetailResponse>, String> {
    let (detail, snap_opt) = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        let d = mgr.import_new_version(&doc_id, &new_source, note.as_deref())?;
        let s = mgr.get_snapshot().ok();
        (d, s)
    };
    if let Some(snap) = snap_opt {
        emit_vault_changed(&app, &snap);
    }
    Ok(detail)
}

#[tauri::command]
pub fn restore_doc_version(
    app: AppHandle,
    state: State<'_, AppState>,
    doc_id: String,
    version: u32,
) -> Result<Option<DocDetailResponse>, String> {
    let (detail, snap_opt) = {
        let mut mgr = state.manager.lock().map_err(|e| e.to_string())?;
        let d = mgr.restore_doc_version(&doc_id, version)?;
        let s = mgr.get_snapshot().ok();
        (d, s)
    };
    if let Some(snap) = snap_opt {
        emit_vault_changed(&app, &snap);
    }
    Ok(detail)
}

#[tauri::command]
pub fn get_cache_stats(state: State<'_, AppState>) -> Result<CacheStats, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    Ok(mgr.get_cache_stats())
}

#[tauri::command]
pub fn clear_asset_cache(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CacheStats, String> {
    let stats = {
        let mgr = state.manager.lock().map_err(|e| e.to_string())?;
        mgr.clear_asset_cache()?
    };
    let net_stats = {
        let mgr = state.manager.lock().map_err(|e| e.to_string())?;
        mgr.get_network_stats()
    };
    let _ = app.emit("network:stats", net_stats);
    Ok(stats)
}

#[tauri::command]
pub fn reveal_in_explorer(state: State<'_, AppState>, rel_path: String) -> Result<(), String> {
    let target = {
        let mgr = state.manager.lock().map_err(|e| e.to_string())?;
        mgr.resolve_reveal_path(&rel_path)?
    };
    #[cfg(target_os = "windows")]
    {
        if target.is_dir() {
            std::process::Command::new("explorer")
                .arg(&target)
                .spawn()
                .map_err(|e| e.to_string())?;
        } else {
            std::process::Command::new("explorer")
                .arg(format!("/select,{}", target.display()))
                .spawn()
                .map_err(|e| e.to_string())?;
        }
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let open_dir = if target.is_dir() {
            target.as_path()
        } else {
            target.parent().unwrap_or(target.as_path())
        };
        std::process::Command::new("xdg-open")
            .arg(open_dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn get_knowledge_graph(state: State<'_, AppState>) -> Result<KnowledgeGraph, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.get_knowledge_graph()
}

#[tauri::command]
pub fn load_canvas_board(state: State<'_, AppState>) -> Result<Option<serde_json::Value>, String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    Ok(mgr.load_canvas_board())
}

#[tauri::command]
pub fn save_canvas_board(
    state: State<'_, AppState>,
    board: serde_json::Value,
) -> Result<(), String> {
    let mgr = state.manager.lock().map_err(|e| e.to_string())?;
    mgr.save_canvas_board(&board)
}

#[tauri::command]
pub fn get_clipper_info(state: State<'_, AppState>) -> ClipperInfo {
    ClipperInfo {
        port: state.server_port,
        token: state.clipper_token.clone(),
        endpoint: format!("http://127.0.0.1:{}/__mica_clipper/import", state.server_port),
    }
}

fn parse_version_parts(raw: &str) -> Vec<u64> {
    let stripped = raw.trim().trim_start_matches(['v', 'V']);
    let core = stripped.split(['-', '+']).next().unwrap_or("");
    core.split('.')
        .filter(|s| !s.is_empty())
        .map(|s| s.parse::<u64>().unwrap_or(0))
        .collect()
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    let cur = parse_version_parts(current);
    let lat = parse_version_parts(latest);
    if lat.is_empty() {
        return false;
    }
    let len = cur.len().max(lat.len());
    for i in 0..len {
        let c = *cur.get(i).unwrap_or(&0);
        let l = *lat.get(i).unwrap_or(&0);
        if l != c {
            return l > c;
        }
    }
    false
}

pub fn parse_release_tag_from_location(location: &str) -> Option<String> {
    let (_, after) = location.split_once("/releases/tag/")?;
    let clean = after
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .trim_end_matches('/')
        .trim();
    if clean.is_empty() {
        None
    } else {
        Some(clean.to_string())
    }
}

#[tauri::command]
pub async fn check_latest_release() -> Result<UpdateCheckResult, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<UpdateCheckResult, String> {
        let current = env!("CARGO_PKG_VERSION").to_string();
        let api_url = "https://api.github.com/repos/XueFengLH/Mica/releases/latest";
        let fallback_url = "https://github.com/XueFengLH/Mica/releases/latest";

        let primary_err: String = match build_http_client(15, true) {
            Ok(client) => match client
                .get(api_url)
                .header(reqwest::header::ACCEPT, "application/vnd.github+json")
                .send()
            {
                Ok(resp) => {
                    let status = resp.status();
                    if status.is_success() {
                        let parsed = resp
                            .text()
                            .map_err(|e| format!("读取 GitHub API 响应失败: {}", e))
                            .and_then(|body| {
                                serde_json::from_str::<serde_json::Value>(&body)
                                    .map_err(|e| format!("解析 GitHub API 响应失败: {}", e))
                            });
                        match parsed {
                            Ok(val) => {
                                if let Some(tag_name) =
                                    val.get("tag_name").and_then(|v| v.as_str())
                                {
                                    let latest =
                                        tag_name.trim().trim_start_matches(['v', 'V']).to_string();
                                    if !latest.is_empty() {
                                        let release_url = val
                                            .get("html_url")
                                            .and_then(|v| v.as_str())
                                            .map(str::to_string)
                                            .unwrap_or_else(|| fallback_url.to_string());
                                        let published_at = val
                                            .get("published_at")
                                            .and_then(|v| v.as_str())
                                            .map(str::to_string);
                                        return Ok(UpdateCheckResult {
                                            has_update: is_newer_version(&current, &latest),
                                            current_version: current,
                                            latest_version: latest,
                                            release_url,
                                            published_at,
                                        });
                                    }
                                }
                                "GitHub API 响应缺少 tag_name".to_string()
                            }
                            Err(msg) => msg,
                        }
                    } else {
                        format!("GitHub API 返回 HTTP {}", status.as_u16())
                    }
                }
                Err(e) => format!("请求 GitHub API 失败: {}", e),
            },
            Err(e) => format!("初始化 HTTP 客户端失败: {}", e),
        };

        // Fallback: follow_redirects=false on releases/latest avoids unauthenticated API rate limits.
        let fallback_err: String = match build_http_client(15, false) {
            Ok(client) => match client.get(fallback_url).send() {
                Ok(resp) => {
                    let status = resp.status().as_u16();
                    if (300..400).contains(&status) {
                        if let Some(loc) = resp
                            .headers()
                            .get(reqwest::header::LOCATION)
                            .and_then(|v| v.to_str().ok())
                        {
                            if let Some(tag) = parse_release_tag_from_location(loc) {
                                let latest =
                                    tag.trim().trim_start_matches(['v', 'V']).to_string();
                                if !latest.is_empty() {
                                    let release_url = if loc.starts_with("http") {
                                        loc.to_string()
                                    } else {
                                        format!(
                                            "https://github.com/XueFengLH/Mica/releases/tag/v{}",
                                            latest
                                        )
                                    };
                                    return Ok(UpdateCheckResult {
                                        has_update: is_newer_version(&current, &latest),
                                        current_version: current,
                                        latest_version: latest,
                                        release_url,
                                        published_at: None,
                                    });
                                }
                            }
                        }
                    }
                    format!("GitHub Releases 返回 HTTP {}", status)
                }
                Err(e) => format!("请求 GitHub Releases 失败: {}", e),
            },
            Err(e) => format!("初始化回退客户端失败: {}", e),
        };

        Err(format!("{}；{}", primary_err, fallback_err))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_versions() {
        assert!(!is_newer_version("0.4.0", "v0.4.0"));
        assert!(!is_newer_version("0.4.0", "0.3.9"));
        assert!(is_newer_version("0.4.0", "v0.4.1"));
        assert!(is_newer_version("0.4.0", "v0.10.0"));
        assert!(is_newer_version("0.4.0", "1.0.0"));
    }

    #[test]
    fn parses_release_tag_from_redirect_location() {
        assert_eq!(
            parse_release_tag_from_location(
                "https://github.com/XueFengLH/Mica/releases/tag/v0.4.0"
            )
            .as_deref(),
            Some("v0.4.0")
        );
        assert_eq!(
            parse_release_tag_from_location(
                "https://github.com/XueFengLH/Mica/releases/tag/v0.4.1?ref=1"
            )
            .as_deref(),
            Some("v0.4.1")
        );
        assert_eq!(
            parse_release_tag_from_location("https://github.com/XueFengLH/Mica/releases"),
            None
        );
    }
}
