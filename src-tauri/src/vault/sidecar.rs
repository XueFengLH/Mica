use chrono::Utc;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

use crate::models::{DarkModePreference, MicaSidecar};

pub fn compute_sha256(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn get_sidecar_path(artifact_path: &Path) -> PathBuf {
    let stem = artifact_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "artifact".to_string());
    let dir = artifact_path.parent().unwrap_or_else(|| Path::new("."));
    dir.join(format!("{}.mica.json", stem))
}

pub fn get_companion_note_path(artifact_path: &Path) -> PathBuf {
    let stem = artifact_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "artifact".to_string());
    let dir = artifact_path.parent().unwrap_or_else(|| Path::new("."));
    dir.join(format!("{}.note.md", stem))
}

pub fn is_sidecar_file(path: &Path) -> bool {
    path.file_name()
        .map(|n| n.to_string_lossy().to_lowercase().ends_with(".mica.json"))
        .unwrap_or(false)
}

pub fn is_companion_note_file(path: &Path) -> bool {
    path.file_name()
        .map(|n| n.to_string_lossy().to_lowercase().ends_with(".note.md"))
        .unwrap_or(false)
}

pub fn is_html_file(path: &Path) -> bool {
    path.extension()
        .map(|e| {
            let low = e.to_string_lossy().to_lowercase();
            low == "html" || low == "htm"
        })
        .unwrap_or(false)
}

pub fn is_jsx_file(path: &Path) -> bool {
    path.extension()
        .map(|e| {
            let low = e.to_string_lossy().to_lowercase();
            low == "jsx" || low == "tsx"
        })
        .unwrap_or(false)
}

pub fn is_artifact_file(path: &Path) -> bool {
    is_html_file(path) || is_jsx_file(path)
}

pub fn atomic_write(target_path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp_name = format!(
        "{}.{}.{}.tmp",
        target_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "tmp".to_string()),
        std::process::id(),
        Utc::now().timestamp_millis()
    );
    let tmp_path = target_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(tmp_name);
    fs::write(&tmp_path, data).map_err(|e| e.to_string())?;
    if fs::rename(&tmp_path, target_path).is_err() {
        let copy_res = fs::copy(&tmp_path, target_path);
        let _ = fs::remove_file(&tmp_path);
        copy_res.map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Default)]
pub struct InitialSidecarMeta {
    pub title: Option<String>,
    pub tags: Vec<String>,
    pub auto_features: Vec<String>,
    pub prompt: Option<String>,
    pub source_model: Option<String>,
    pub source_url: Option<String>,
    pub dark_mode: Option<DarkModePreference>,
}

pub fn read_sidecar_if_exists(artifact_path: &Path) -> Option<MicaSidecar> {
    let sidecar_path = get_sidecar_path(artifact_path);
    if !sidecar_path.is_file() {
        return None;
    }
    let raw = fs::read_to_string(sidecar_path).ok()?;
    let mut parsed: MicaSidecar = serde_json::from_str(&raw).ok()?;
    if parsed.doc_id.trim().is_empty() {
        return None;
    }
    parsed.schema_version = 1;
    parsed.doc_id = parsed.doc_id.to_lowercase();
    Some(parsed)
}

pub fn save_sidecar(artifact_path: &Path, sidecar: &MicaSidecar) -> Result<MicaSidecar, String> {
    let sidecar_path = get_sidecar_path(artifact_path);
    let mut payload = sidecar.clone();
    payload.schema_version = 1;
    payload.doc_id = payload.doc_id.to_lowercase();
    payload.updated_at = Utc::now().to_rfc3339();
    let json = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    atomic_write(&sidecar_path, format!("{}\n", json).as_bytes())?;
    Ok(payload)
}

pub fn load_or_create_sidecar(
    artifact_path: &Path,
    initial_meta: InitialSidecarMeta,
) -> Result<MicaSidecar, String> {
    let bytes = fs::read(artifact_path).map_err(|e| e.to_string())?;
    let sha256 = compute_sha256(&bytes);

    if let Some(mut existing) = read_sidecar_if_exists(artifact_path) {
        let mut changed = false;
        if existing.sha256 != sha256 {
            existing.sha256 = sha256;
            changed = true;
        }
        if !initial_meta.auto_features.is_empty() {
            let mut seen: HashSet<String> = existing.auto_features.iter().cloned().collect();
            for feat in &initial_meta.auto_features {
                if seen.insert(feat.clone()) {
                    existing.auto_features.push(feat.clone());
                    changed = true;
                }
            }
        }
        if existing.title.is_none() && initial_meta.title.is_some() {
            existing.title = initial_meta.title;
            changed = true;
        }
        if changed {
            return save_sidecar(artifact_path, &existing);
        }
        return Ok(existing);
    }

    let now = Utc::now().to_rfc3339();
    let sidecar = MicaSidecar {
        schema_version: 1,
        doc_id: Uuid::new_v4().to_string().to_lowercase(),
        sha256,
        title: initial_meta.title,
        tags: initial_meta.tags,
        auto_features: initial_meta.auto_features,
        prompt: initial_meta.prompt,
        source_model: initial_meta.source_model,
        source_url: initial_meta.source_url,
        dark_mode: initial_meta.dark_mode.unwrap_or_default(),
        state: Default::default(),
        annotations: Vec::new(),
        created_at: now.clone(),
        updated_at: now,
    };
    save_sidecar(artifact_path, &sidecar)
}

pub fn read_companion_note(artifact_path: &Path) -> String {
    let note_path = get_companion_note_path(artifact_path);
    fs::read_to_string(note_path).unwrap_or_default()
}

pub fn write_companion_note(artifact_path: &Path, content: &str) -> Result<(), String> {
    let note_path = get_companion_note_path(artifact_path);
    if content.trim().is_empty() && !note_path.exists() {
        return Ok(());
    }
    atomic_write(&note_path, content.as_bytes())
}

fn walk_sidecar_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str == ".mica" || name_str == ".git" || name_str == "node_modules" {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            walk_sidecar_files(&path, out);
        } else if path.is_file() && is_sidecar_file(&path) {
            out.push(path);
        }
    }
}

fn find_corresponding_artifact(sidecar_path: &Path) -> Option<PathBuf> {
    let name = sidecar_path.file_name()?.to_string_lossy().to_string();
    let base = name.strip_suffix(".mica.json")?;
    let dir = sidecar_path.parent()?;
    for ext in [".html", ".htm", ".jsx", ".tsx", ".HTML", ".HTM", ".JSX", ".TSX"] {
        let candidate = dir.join(format!("{}{}", base, ext));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Self-healing reconciliation: when a user renames or moves an artifact externally,
/// locate any orphaned .mica.json with matching sha256 and migrate sidecar + .note.md.
pub fn reconcile_renamed_artifact(
    vault_root: &Path,
    new_artifact_path: &Path,
    sha256: &str,
) -> Option<MicaSidecar> {
    let target_sidecar = get_sidecar_path(new_artifact_path);
    if target_sidecar.is_file() {
        return read_sidecar_if_exists(new_artifact_path);
    }

    let mut all_sidecars = Vec::new();
    walk_sidecar_files(vault_root, &mut all_sidecars);

    for orphan_sidecar in all_sidecars {
        if find_corresponding_artifact(&orphan_sidecar).is_some() {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&orphan_sidecar) else {
            continue;
        };
        let Ok(parsed) = serde_json::from_str::<MicaSidecar>(&raw) else {
            continue;
        };
        if parsed.sha256 == sha256 && !parsed.doc_id.is_empty() {
            if let Some(parent) = target_sidecar.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if fs::rename(&orphan_sidecar, &target_sidecar).is_ok() {
                if let Some(name) = orphan_sidecar
                    .file_name()
                    .and_then(|n| n.to_str())
                    .and_then(|s| s.strip_suffix(".mica.json"))
                {
                    let orphan_note = orphan_sidecar
                        .parent()
                        .unwrap_or_else(|| Path::new("."))
                        .join(format!("{}.note.md", name));
                    let target_note = get_companion_note_path(new_artifact_path);
                    if orphan_note.is_file() && !target_note.exists() {
                        let _ = fs::rename(&orphan_note, &target_note);
                    }
                }
                return read_sidecar_if_exists(new_artifact_path);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn creates_saves_and_migrates_sidecar_on_external_rename() {
        let dir = tempdir().unwrap();
        let vault = dir.path();
        let old_html = vault.join("old-name.html");
        let content = "<html><body><h1>Immutable Artifact</h1></body></html>";
        fs::write(&old_html, content).unwrap();

        let mut sidecar = load_or_create_sidecar(
            &old_html,
            InitialSidecarMeta {
                title: Some("Immutable Artifact".into()),
                tags: vec!["算法".into()],
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(sidecar.doc_id, sidecar.doc_id.to_lowercase());
        assert_eq!(sidecar.sha256, compute_sha256(content.as_bytes()));

        sidecar.state.insert("slider".into(), "42".into());
        save_sidecar(&old_html, &sidecar).unwrap();
        write_companion_note(&old_html, "关联 [[总纲]] 的学习笔记").unwrap();

        let sub = vault.join("Algorithms");
        fs::create_dir_all(&sub).unwrap();
        let new_html = sub.join("renamed-name.html");
        fs::rename(&old_html, &new_html).unwrap();

        let migrated =
            reconcile_renamed_artifact(vault, &new_html, &compute_sha256(content.as_bytes()))
                .expect("should migrate orphan sidecar");
        assert_eq!(migrated.doc_id, sidecar.doc_id);
        assert_eq!(migrated.tags, vec!["算法"]);
        assert_eq!(migrated.state.get("slider").map(String::as_str), Some("42"));
        assert!(!get_sidecar_path(&old_html).exists());
        assert!(!get_companion_note_path(&old_html).exists());
        assert_eq!(read_companion_note(&new_html), "关联 [[总纲]] 的学习笔记");
    }
}
