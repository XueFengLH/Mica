use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn find_webview2_loader_dll(cargo_home: &Path, arch: &str) -> Option<PathBuf> {
    let registry_src = cargo_home.join("registry").join("src");
    let indices = fs::read_dir(registry_src).ok()?;
    for index_entry in indices.flatten() {
        let pkgs = match fs::read_dir(index_entry.path()) {
            Ok(p) => p,
            Err(_) => continue,
        };
        for pkg in pkgs.flatten() {
            let name = pkg.file_name();
            let name_str = name.to_string_lossy();
            if name_str.starts_with("webview2-com-sys-") {
                let candidate = pkg.path().join(arch).join("WebView2Loader.dll");
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn find_profile_dir(out_dir: &Path) -> Option<PathBuf> {
    for ancestor in out_dir.ancestors() {
        if let Some(name) = ancestor.file_name().and_then(|n| n.to_str()) {
            if name == "debug" || name == "release" {
                return Some(ancestor.to_path_buf());
            }
        }
    }
    out_dir.ancestors().nth(3).map(Path::to_path_buf)
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    tauri_build::build();

    // On x86_64-pc-windows-gnu, webview2-com-sys dynamically links WebView2Loader.dll.
    // Automatically place WebView2Loader.dll next to the built binary in target/<profile>/.
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if target_os == "windows" && target_env == "gnu" {
        let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap_or_default());
        if let Some(profile_dir) = find_profile_dir(&out_dir) {
            let cargo_home = env::var("CARGO_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|_| {
                    PathBuf::from(env::var("USERPROFILE").unwrap_or_default()).join(".cargo")
                });
            let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
                Ok("aarch64") => "arm64",
                Ok("x86") => "x86",
                _ => "x64",
            };
            if let Some(dll_src) = find_webview2_loader_dll(&cargo_home, arch) {
                let dll_dst = profile_dir.join("WebView2Loader.dll");
                let _ = fs::copy(&dll_src, &dll_dst);
                let deps_dst = profile_dir.join("deps").join("WebView2Loader.dll");
                if profile_dir.join("deps").is_dir() {
                    let _ = fs::copy(&dll_src, &deps_dst);
                }
            }
        }
    }
}
