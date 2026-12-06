pub mod commands;
pub mod indexer;
pub mod models;
pub mod runtime;
pub mod vault;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use tauri::{Emitter, Manager};
use uuid::Uuid;

use crate::commands::AppState;
use crate::runtime::server::{start_local_server, ClipperHandler, ServerContext};
use crate::vault::manager::VaultManager;

fn load_or_create_clipper_token(config_dir: &Path) -> String {
    let token_path = config_dir.join("mica-clipper-token.txt");
    if let Ok(existing) = fs::read_to_string(&token_path) {
        let trimmed = existing.trim();
        if trimmed.len() >= 16 {
            return trimmed.to_string();
        }
    }
    let token = Uuid::new_v4().to_string();
    let _ = fs::create_dir_all(config_dir);
    let _ = fs::write(&token_path, &token);
    token
}

fn resolve_vendor_dir(app: &tauri::App) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("resources").join("jsx-vendor"));
            candidates.push(exe_dir.join("jsx-vendor"));
        }
        for ancestor in exe_path.ancestors().skip(1).take(5) {
            candidates.push(ancestor.join("resources").join("jsx-vendor"));
        }
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("resources").join("jsx-vendor"));
        candidates.push(res_dir.join("jsx-vendor"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("resources").join("jsx-vendor"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("resources").join("jsx-vendor"));
        }
    }
    candidates.into_iter().find(|p| p.is_dir())
}

fn read_last_vault_path(config_path: &Path) -> Option<PathBuf> {
    let raw = fs::read_to_string(config_path).ok()?;
    let val: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let p = val.get("lastVaultPath")?.as_str()?;
    let pb = PathBuf::from(p);
    if pb.is_dir() {
        Some(pb)
    } else {
        None
    }
}

fn is_dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".mica_write_probe_{}", std::process::id()));
    match fs::OpenOptions::new().create(true).write(true).open(&probe) {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let name = entry.file_name();
        if name.to_string_lossy() == ".mica" {
            continue;
        }
        let src_path = entry.path();
        let dst_path = dst.join(name);
        if src_path.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else if src_path.is_file() && !dst_path.exists() {
            fs::copy(&src_path, &dst_path)?;
        }
    }
    Ok(())
}

fn resolve_default_vault_path(app: &tauri::App) -> PathBuf {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("sample-vault"));
        }
        for ancestor in exe_path.ancestors().skip(1).take(5) {
            candidates.push(ancestor.join("sample-vault"));
        }
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("sample-vault"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("sample-vault"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("sample-vault"));
        }
    }

    let fallback = app
        .path()
        .document_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("MicaVault");

    for cand in candidates {
        if cand.is_dir() {
            if is_dir_writable(&cand) {
                return cand;
            }
            let _ = copy_dir_recursive(&cand, &fallback);
            return fallback;
        }
    }

    let _ = fs::create_dir_all(&fallback);
    fallback
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let docs_by_id = Arc::new(RwLock::new(HashMap::new()));
            let proxy = Arc::new(Mutex::new(None));
            let vault_root_provider = Arc::new(RwLock::new(None));
            let vendor_dir = resolve_vendor_dir(app);

            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let config_path = config_dir.join("mica-config.json");
            let clipper_token = load_or_create_clipper_token(&config_dir);

            let app_handle_stats = app.handle().clone();
            let server_ctx = Arc::new(ServerContext {
                docs_by_id: docs_by_id.clone(),
                proxy: proxy.clone(),
                vault_root_provider: vault_root_provider.clone(),
                vendor_dir,
                clipper_token: clipper_token.clone(),
                clipper_handler: RwLock::new(None),
                on_stats: Arc::new(move |stats| {
                    let _ = app_handle_stats.emit("network:stats", stats);
                }),
            });

            let server_port = start_local_server(server_ctx.clone())
                .map_err(|e| Box::new(std::io::Error::new(std::io::ErrorKind::Other, e)))?;

            let initial_vault = read_last_vault_path(&config_path)
                .unwrap_or_else(|| resolve_default_vault_path(app));

            let mut mgr = VaultManager::new(docs_by_id, proxy, server_port);
            if let Ok(snap) = mgr.open(&initial_vault) {
                if let Ok(mut guard) = vault_root_provider.write() {
                    *guard = Some(PathBuf::from(&snap.root_path));
                }
            }

            let manager_arc = Arc::new(Mutex::new(mgr));
            {
                let app_handle_clipper = app.handle().clone();
                let mgr_for_clipper = manager_arc.clone();
                let handler: ClipperHandler = Arc::new(move |payload| {
                    let res = {
                        let mut guard = mgr_for_clipper.lock().map_err(|e| e.to_string())?;
                        guard.import_html(&payload)?
                    };
                    let _ = app_handle_clipper.emit("vault:changed", res.snapshot);
                    Ok(res.doc_id)
                });
                if let Ok(mut guard) = server_ctx.clipper_handler.write() {
                    *guard = Some(handler);
                }
            }
            {
                let app_handle_watch = app.handle().clone();
                let mgr_for_watcher = manager_arc.clone();
                if let Ok(mut guard) = manager_arc.lock() {
                    guard.start_watcher(
                        mgr_for_watcher,
                        Box::new(move |next_snap| {
                            let _ = app_handle_watch.emit("vault:changed", next_snap);
                        }),
                    );
                }
            }

            app.manage(AppState {
                manager: manager_arc,
                vault_root_provider,
                server_port,
                clipper_token,
                config_path,
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_server_port,
            commands::open_vault,
            commands::get_vault_snapshot,
            commands::import_file_paths,
            commands::import_html_source,
            commands::get_doc_detail,
            commands::get_doc_abs_path,
            commands::update_doc_meta,
            commands::save_doc_state,
            commands::update_rendered_text,
            commands::read_note,
            commands::write_note,
            commands::search_docs,
            commands::get_backlinks,
            commands::get_network_mode,
            commands::set_network_mode,
            commands::get_network_stats,
            commands::export_standalone_html_cmd,
            commands::export_offline_zip_cmd,
            commands::load_workspace_layout,
            commands::save_workspace_layout,
            commands::create_folder,
            commands::create_markdown_note,
            commands::rename_item,
            commands::move_item,
            commands::delete_item,
            commands::save_doc_annotations,
            commands::read_doc_source,
            commands::write_doc_source,
            commands::save_doc_thumbnail,
            commands::list_doc_versions,
            commands::read_doc_version_source,
            commands::import_new_version,
            commands::restore_doc_version,
            commands::get_cache_stats,
            commands::clear_asset_cache,
            commands::reveal_in_explorer,
            commands::get_knowledge_graph,
            commands::load_canvas_board,
            commands::save_canvas_board,
            commands::get_clipper_info,
            commands::check_latest_release,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
