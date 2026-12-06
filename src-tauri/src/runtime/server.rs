use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use tiny_http::{Header, Method, Response, Server, StatusCode};
use url::Url;

use crate::models::{DocKind, DocNetworkStats, ImportHtmlPayload};
use crate::runtime::asset_proxy::{rewrite_html_external_urls, AssetCacheProxy};
use crate::runtime::bridge_script::{build_bridge_script, inject_bridge_into_html};
use crate::runtime::jsx_runtime::{
    build_import_map, build_jsx_sandbox_html, collect_import_specifiers,
};
use crate::vault::manager::IndexedDocRecord;
use crate::vault::sidecar::read_sidecar_if_exists;

fn embedded_vendor_bundle(file_name: &str) -> Option<&'static [u8]> {
    match file_name {
        "react.mjs" => Some(include_bytes!("../../../resources/jsx-vendor/react.mjs")),
        "react-jsx-runtime.mjs" => Some(include_bytes!(
            "../../../resources/jsx-vendor/react-jsx-runtime.mjs"
        )),
        "react-dom-client.mjs" => Some(include_bytes!(
            "../../../resources/jsx-vendor/react-dom-client.mjs"
        )),
        "lucide-react.mjs" => Some(include_bytes!(
            "../../../resources/jsx-vendor/lucide-react.mjs"
        )),
        "sucrase.mjs" => Some(include_bytes!("../../../resources/jsx-vendor/sucrase.mjs")),
        _ => None,
    }
}

fn mime_by_ext(ext: &str) -> &'static str {
    match ext.to_lowercase().as_str() {
        ".html" | ".htm" => "text/html; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".js" | ".mjs" => "application/javascript; charset=utf-8",
        ".json" => "application/json; charset=utf-8",
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".woff" => "font/woff",
        ".woff2" => "font/woff2",
        ".ttf" => "font/ttf",
        ".pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

fn make_header(name: &str, val: &str) -> Header {
    Header::from_bytes(name.as_bytes(), val.as_bytes()).unwrap()
}

fn text_response(status: u16, body: &str, content_type: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    Response::from_data(body.as_bytes().to_vec())
        .with_status_code(StatusCode(status))
        .with_header(make_header("Content-Type", content_type))
        .with_header(make_header("Access-Control-Allow-Origin", "*"))
}

fn bytes_response(
    status: u16,
    body: Vec<u8>,
    content_type: &str,
    cache_control: Option<&str>,
) -> Response<std::io::Cursor<Vec<u8>>> {
    let mut resp = Response::from_data(body)
        .with_status_code(StatusCode(status))
        .with_header(make_header("Content-Type", content_type))
        .with_header(make_header("Access-Control-Allow-Origin", "*"));
    if let Some(cc) = cache_control {
        resp = resp.with_header(make_header("Cache-Control", cc));
    }
    resp
}

pub type ClipperHandler = Arc<dyn Fn(ImportHtmlPayload) -> Result<String, String> + Send + Sync>;

pub struct ServerContext {
    pub docs_by_id: Arc<RwLock<HashMap<String, IndexedDocRecord>>>,
    pub proxy: Arc<Mutex<Option<AssetCacheProxy>>>,
    pub vault_root_provider: Arc<RwLock<Option<PathBuf>>>,
    pub vendor_dir: Option<PathBuf>,
    pub clipper_token: String,
    pub clipper_handler: RwLock<Option<ClipperHandler>>,
    pub on_stats: Arc<dyn Fn(DocNetworkStats) + Send + Sync>,
}

pub fn start_local_server(ctx: Arc<ServerContext>) -> Result<u16, String> {
    let server = Server::http("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = server
        .server_addr()
        .to_ip()
        .map(|a| a.port())
        .ok_or_else(|| "Failed to read local server port".to_string())?;

    let server = Arc::new(server);
    for _ in 0..8 {
        let srv = server.clone();
        let ctx_clone = ctx.clone();
        std::thread::spawn(move || {
            for mut request in srv.incoming_requests() {
                let resp = handle_http_request(&mut request, &ctx_clone);
                let _ = request.respond(resp);
            }
        });
    }

    Ok(port)
}

fn extract_header_token(request: &tiny_http::Request) -> Option<String> {
    request
        .headers()
        .iter()
        .find(|h| h.field.equiv("X-Mica-Token"))
        .map(|h| h.value.as_str().trim().to_string())
}

fn extract_host_doc_id(request: &tiny_http::Request) -> Option<String> {
    let host = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Host"))
        .map(|h| h.value.as_str())?;
    let host_no_port = host.split(':').next()?.to_lowercase();
    if let Some(prefix) = host_no_port.strip_suffix(".localhost") {
        if !prefix.is_empty() && !prefix.contains('.') {
            return Some(prefix.to_string());
        }
    }
    None
}

fn handle_http_request(
    request: &mut tiny_http::Request,
    ctx: &ServerContext,
) -> Response<std::io::Cursor<Vec<u8>>> {
    if *request.method() == Method::Options {
        return Response::from_data(Vec::new())
            .with_status_code(StatusCode(204))
            .with_header(make_header("Access-Control-Allow-Origin", "*"))
            .with_header(make_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS"))
            .with_header(make_header("Access-Control-Allow-Headers", "Content-Type, X-Mica-Token"));
    }

    let parsed = match Url::parse(&format!("http://localhost{}", request.url())) {
        Ok(u) => u,
        Err(_) => return text_response(400, "Bad URL", "text/plain"),
    };
    let req_path = parsed.path();

    // 0. Controlled local Web Clipper endpoints on 127.0.0.1:<port>/__mica_clipper/*
    if req_path == "/__mica_clipper/ping" && *request.method() == Method::Get {
        if extract_header_token(request).as_deref() != Some(ctx.clipper_token.as_str()) {
            return text_response(401, r#"{"ok":false,"error":"Invalid token"}"#, "application/json; charset=utf-8");
        }
        return text_response(
            200,
            r#"{"ok":true,"app":"Mica","version":"0.4.0"}"#,
            "application/json; charset=utf-8",
        );
    }

    if req_path == "/__mica_clipper/import" && *request.method() == Method::Post {
        if extract_header_token(request).as_deref() != Some(ctx.clipper_token.as_str()) {
            return text_response(401, r#"{"ok":false,"error":"Invalid token"}"#, "application/json; charset=utf-8");
        }
        let mut body = Vec::new();
        if let Err(e) = request.as_reader().take(10 * 1024 * 1024).read_to_end(&mut body) {
            return text_response(
                400,
                &serde_json::json!({ "ok": false, "error": e.to_string() }).to_string(),
                "application/json; charset=utf-8",
            );
        }
        let payload: ImportHtmlPayload = match serde_json::from_slice(&body) {
            Ok(p) => p,
            Err(e) => {
                return text_response(
                    400,
                    &serde_json::json!({ "ok": false, "error": e.to_string() }).to_string(),
                    "application/json; charset=utf-8",
                )
            }
        };
        let handler_opt = ctx.clipper_handler.read().ok().and_then(|g| g.clone());
        let Some(handler) = handler_opt else {
            return text_response(
                503,
                r#"{"ok":false,"error":"Clipper handler not ready"}"#,
                "application/json; charset=utf-8",
            );
        };
        return match handler(payload) {
            Ok(doc_id) => text_response(
                200,
                &serde_json::json!({ "ok": true, "docId": doc_id }).to_string(),
                "application/json; charset=utf-8",
            ),
            Err(err) => text_response(
                400,
                &serde_json::json!({ "ok": false, "error": err }).to_string(),
                "application/json; charset=utf-8",
            ),
        };
    }

    // 1. Thumbnail endpoint on 127.0.0.1:<port>/thumbnail/<docId>.png
    if let Some(filename) = req_path.strip_prefix("/thumbnail/") {
        let doc_id = filename
            .strip_suffix(".png")
            .unwrap_or(filename)
            .to_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
            .collect::<String>();
        if let Ok(Some(root)) = ctx.vault_root_provider.read().map(|g| g.clone()) {
            let thumb = root
                .join(".mica")
                .join("cache")
                .join("thumbnails")
                .join(format!("{}.png", doc_id));
            if let Ok(bytes) = fs::read(thumb) {
                return bytes_response(200, bytes, "image/png", Some("no-store"));
            }
        }
        return text_response(404, "Thumbnail not found", "text/plain");
    }

    // 2. Local ESM vendor bundles for React JSX/TSX sandbox
    if let Some(file_raw) = req_path.strip_prefix("/__mica_vendor/") {
        let file_name = Path::new(file_raw)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("");
        if !file_name.ends_with(".mjs") {
            return text_response(404, "Vendor bundle not found", "text/plain");
        }
        if let Some(vendor_dir) = ctx.vendor_dir.as_ref() {
            if let Ok(bytes) = fs::read(vendor_dir.join(file_name)) {
                return bytes_response(
                    200,
                    bytes,
                    "application/javascript; charset=utf-8",
                    Some("no-store"),
                );
            }
        }
        if let Some(embedded) = embedded_vendor_bundle(file_name) {
            return bytes_response(
                200,
                embedded.to_vec(),
                "application/javascript; charset=utf-8",
                Some("no-store"),
            );
        }
        return text_response(404, "Vendor file missing", "text/plain");
    }

    // 3. Transparent cache proxy endpoint: /__mica_proxy?url=<encoded>
    if req_path == "/__mica_proxy" {
        let target_url = parsed
            .query_pairs()
            .find(|(k, _)| k == "url")
            .map(|(_, v)| v.to_string());
        let Some(target) = target_url else {
            return text_response(400, "Missing url parameter", "text/plain");
        };
        let (proxy_res, stats_opt) = {
            let Ok(mut guard) = ctx.proxy.lock() else {
                return text_response(500, "Proxy lock poisoned", "text/plain");
            };
            if let Some(proxy) = guard.as_mut() {
                let res = proxy.handle_proxy_url(&target);
                let st = proxy.get_stats();
                (res, Some(st))
            } else {
                return text_response(503, "No Vault open", "text/plain");
            }
        };
        if let Some(stats) = stats_opt {
            (ctx.on_stats)(stats);
        }

        let mut resp = bytes_response(
            proxy_res.status,
            proxy_res.body,
            &proxy_res.content_type,
            None,
        );
        if let Some(loc) = proxy_res.location {
            resp = resp.with_header(make_header("Location", &loc));
        }
        return resp;
    }

    // 4. Document requests via http://<docId>.localhost:<port>/...
    let Some(doc_id) = extract_host_doc_id(request) else {
        return text_response(404, "Missing document origin host", "text/plain");
    };

    let record = match ctx
        .docs_by_id
        .read()
        .ok()
        .and_then(|m| m.get(&doc_id).cloned())
    {
        Some(r) if r.kind != DocKind::Markdown => r,
        _ => return text_response(404, "Document not found", "text/plain"),
    };

    // Raw source endpoint for JSX/TSX sandbox browser compilation
    if req_path == "/__mica_raw_source.txt" && record.kind == DocKind::Jsx {
        match fs::read(&record.abs_path) {
            Ok(bytes) => {
                return bytes_response(200, bytes, "text/plain; charset=utf-8", Some("no-store"));
            }
            Err(_) => return text_response(404, "Source JSX missing", "text/plain"),
        }
    }

    if req_path == "/" || req_path == "/index.html" || req_path.is_empty() {
        let Ok(raw_source) = fs::read_to_string(&record.abs_path) else {
            return text_response(404, "Source artifact missing", "text/plain");
        };
        let token = parsed
            .query_pairs()
            .find(|(k, _)| k == "token")
            .map(|(_, v)| v.to_string())
            .unwrap_or_default();

        let sidecar = read_sidecar_if_exists(&record.abs_path).or(record.sidecar);
        let bridge_tag = match sidecar.as_ref() {
            Some(sc) => build_bridge_script(&doc_id, &token, &sc.state, sc.dark_mode, &sc.annotations),
            None => build_bridge_script(&doc_id, &token, &Default::default(), Default::default(), &[]),
        };

        let out_html = if record.kind == DocKind::Jsx {
            let specs = collect_import_specifiers(&raw_source);
            let import_map = build_import_map(&specs, true);
            let filename = record
                .abs_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "artifact.tsx".to_string());
            build_jsx_sandbox_html(
                &record.summary.title,
                &import_map,
                &filename,
                true,
                Some(&bridge_tag),
            )
        } else {
            let rewritten = rewrite_html_external_urls(&raw_source);
            inject_bridge_into_html(&rewritten, &bridge_tag)
        };

        return bytes_response(
            200,
            out_html.into_bytes(),
            "text/html; charset=utf-8",
            Some("no-store"),
        );
    }

    // 5. Relative local assets strictly inside vaultRoot
    let vault_root = match ctx.vault_root_provider.read().ok().and_then(|g| g.clone()) {
        Some(r) => r,
        None => return text_response(404, "Vault closed", "text/plain"),
    };
    let doc_dir = record.abs_path.parent().unwrap_or(&vault_root);
    let clean_sub = urlencoding::decode(req_path.trim_start_matches('/'))
        .map(|s| s.into_owned())
        .unwrap_or_else(|_| req_path.trim_start_matches('/').to_string());

    let Ok(resolved_target) = fs::canonicalize(doc_dir.join(&clean_sub)) else {
        return text_response(404, "Asset not found", "text/plain");
    };
    let vault_canon = fs::canonicalize(&vault_root).unwrap_or(vault_root);
    if resolved_target != vault_canon && !resolved_target.starts_with(&vault_canon) {
        return text_response(403, "Forbidden path traversal", "text/plain");
    }
    if !resolved_target.is_file() {
        return text_response(404, "Asset not found", "text/plain");
    }

    let ext = resolved_target
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    match fs::read(&resolved_target) {
        Ok(bytes) => bytes_response(200, bytes, mime_by_ext(&ext), None),
        Err(_) => text_response(500, "Failed reading asset", "text/plain"),
    }
}
