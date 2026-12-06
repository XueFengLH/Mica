use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use tauri::{AppHandle, Emitter, State};

use crate::models::{
    AnnotationItem, BacklinkItem, CreateNoteResponse, DocDetailResponse, DocMetaUpdate,
    DocNetworkStats, ExportResult, ImportHtmlPayload, ImportHtmlResponse, NetworkMode,
    SearchResultItem, VaultSnapshot,
};
use crate::vault::manager::VaultManager;

pub struct AppState {
    pub manager: Arc<Mutex<VaultManager>>,
    pub vault_root_provider: Arc<RwLock<Option<PathBuf>>>,
    pub server_port: u16,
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
