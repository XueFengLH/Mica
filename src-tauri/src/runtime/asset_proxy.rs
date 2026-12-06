use chrono::Utc;
use regex::Regex;
use reqwest::blocking::Client;
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use url::Url;

use crate::models::{CacheStats, DocNetworkStats, NetworkEventItem, NetworkMode};
use crate::vault::sidecar::atomic_write;

pub const DEFAULT_ALLOWLIST_HOSTS: &[&str] = &[
    "cdn.tailwindcss.com",
    "cdn.jsdelivr.net",
    "unpkg.com",
    "cdnjs.cloudflare.com",
    "esm.sh",
    "fonts.googleapis.com",
    "fonts.gstatic.com",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedUrlEntry {
    pub status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cors_origin: Option<String>,
    pub cached_at: String,
}

#[derive(Debug, Clone)]
pub struct FetchedHttpResponse {
    pub status: u16,
    pub body: Vec<u8>,
    pub content_type: Option<String>,
    pub location: Option<String>,
    pub cors_origin: Option<String>,
}

pub trait AssetFetcher: Send + Sync {
    fn fetch(&self, url: &str) -> Result<FetchedHttpResponse, String>;
}

pub fn parse_windows_proxy_server(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let chosen = if trimmed.contains('=') {
        let mut https_proxy: Option<&str> = None;
        let mut http_proxy: Option<&str> = None;
        for part in trimmed.split(';') {
            let part = part.trim();
            if let Some((proto, addr)) = part.split_once('=') {
                let proto = proto.trim().to_ascii_lowercase();
                let addr = addr.trim();
                if addr.is_empty() {
                    continue;
                }
                if proto == "https" && https_proxy.is_none() {
                    https_proxy = Some(addr);
                } else if proto == "http" && http_proxy.is_none() {
                    http_proxy = Some(addr);
                }
            }
        }
        https_proxy.or(http_proxy)?
    } else {
        trimmed
    };

    normalize_http_proxy_url(chosen)
}

fn normalize_http_proxy_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let normalized = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{}", trimmed)
    };
    let lower = normalized.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return None;
    }
    Url::parse(&normalized).ok().map(|u| u.to_string())
}

fn detect_system_proxy_url() -> Option<String> {
    for var in [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
    ] {
        if let Ok(val) = std::env::var(var) {
            if let Some(proxy_url) = normalize_http_proxy_url(&val) {
                return Some(proxy_url);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(settings) =
            hkcu.open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings")
        {
            let enabled: u32 = settings.get_value("ProxyEnable").unwrap_or(0);
            if enabled == 1 {
                if let Ok(server) = settings.get_value::<String, _>("ProxyServer") {
                    if let Some(proxy_url) = parse_windows_proxy_server(&server) {
                        return Some(proxy_url);
                    }
                }
            }
        }
    }

    None
}

pub fn build_http_client(timeout_secs: u64, follow_redirects: bool) -> Result<Client, String> {
    let redirect_policy = if follow_redirects {
        Policy::limited(10)
    } else {
        Policy::none()
    };
    let mut builder = Client::builder()
        .redirect(redirect_policy)
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .user_agent(format!("Mica/{}", env!("CARGO_PKG_VERSION")));

    if let Some(proxy_url) = detect_system_proxy_url() {
        if let Ok(proxy) = reqwest::Proxy::all(&proxy_url) {
            builder = builder.proxy(proxy);
        }
    }

    builder.build().map_err(|e| e.to_string())
}

pub struct ReqwestAssetFetcher {
    client: Client,
}

impl ReqwestAssetFetcher {
    pub fn new() -> Self {
        let client = build_http_client(20, false).expect("failed to build reqwest client");
        Self { client }
    }
}

impl AssetFetcher for ReqwestAssetFetcher {
    fn fetch(&self, url: &str) -> Result<FetchedHttpResponse, String> {
        let resp = self.client.get(url).send().map_err(|e| e.to_string())?;
        let status = resp.status().as_u16();
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let location = resp
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let cors_origin = resp
            .headers()
            .get(reqwest::header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let body = resp.bytes().map_err(|e| e.to_string())?.to_vec();
        Ok(FetchedHttpResponse {
            status,
            body,
            content_type,
            location,
            cors_origin,
        })
    }
}

#[derive(Debug, Clone)]
pub struct ProxyResponse {
    pub status: u16,
    pub body: Vec<u8>,
    pub content_type: String,
    pub location: Option<String>,
    pub cors_origin: String,
}

pub fn rewrite_html_external_urls(html: &str) -> String {
    // Rewrite <script src="https://...">, <link href="https://...">, <img src="https://...">
    // to /__mica_proxy?url=<encoded> without mutating original HTML on disk.
    let attr_re = Regex::new(
        r#"(?i)\b(src|href)\s*=\s*(?:"(https?://[^"]+|//[^"]+)"|'(https?://[^']+|//[^']+)')"#,
    )
    .unwrap();
    attr_re
        .replace_all(html, |caps: &regex::Captures| {
            let attr = &caps[1];
            let (quote, raw_url) = if let Some(m) = caps.get(2) {
                ("\"", m.as_str())
            } else if let Some(m) = caps.get(3) {
                ("'", m.as_str())
            } else {
                return caps[0].to_string();
            };
            let full_url = if raw_url.starts_with("//") {
                format!("https:{}", raw_url)
            } else {
                raw_url.to_string()
            };
            format!(
                "{}={}/__mica_proxy?url={}{}",
                attr,
                quote,
                urlencoding::encode(&full_url),
                quote
            )
        })
        .to_string()
}

pub fn rewrite_css_urls(css: &str, base_url: &str) -> String {
    let url_re = Regex::new(r#"(?i)url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s'"]+))\s*\)"#).unwrap();
    let Ok(base) = Url::parse(base_url) else {
        return css.to_string();
    };
    url_re
        .replace_all(css, |caps: &regex::Captures| {
            let (quote, raw_ref) = if let Some(m) = caps.get(1) {
                ("\"", m.as_str().trim())
            } else if let Some(m) = caps.get(2) {
                ("'", m.as_str().trim())
            } else if let Some(m) = caps.get(3) {
                ("", m.as_str().trim())
            } else {
                return caps[0].to_string();
            };
            if raw_ref.is_empty()
                || raw_ref.starts_with("data:")
                || raw_ref.starts_with("blob:")
                || raw_ref.starts_with('#')
                || raw_ref.starts_with("/__mica_proxy")
            {
                return caps[0].to_string();
            }
            if let Ok(abs) = base.join(raw_ref) {
                if abs.scheme() == "http" || abs.scheme() == "https" {
                    return format!(
                        "url({}/__mica_proxy?url={}{})",
                        quote,
                        urlencoding::encode(abs.as_str()),
                        quote
                    );
                }
            }
            caps[0].to_string()
        })
        .to_string()
}

pub struct AssetCacheProxy {
    assets_dir: PathBuf,
    index_path: PathBuf,
    url_index: HashMap<String, CachedUrlEntry>,
    mode: NetworkMode,
    allowlist: HashSet<String>,
    fetcher: Box<dyn AssetFetcher>,
    stats: DocNetworkStats,
}

impl AssetCacheProxy {
    pub fn new(
        vault_root: &Path,
        mode: NetworkMode,
        fetcher: Box<dyn AssetFetcher>,
    ) -> Self {
        let assets_dir = vault_root.join(".mica").join("assets");
        let index_path = assets_dir.join("url-index.json");
        let _ = fs::create_dir_all(&assets_dir);

        let url_index = if index_path.is_file() {
            fs::read_to_string(&index_path)
                .ok()
                .and_then(|s| serde_json::from_str::<HashMap<String, CachedUrlEntry>>(&s).ok())
                .unwrap_or_default()
        } else {
            HashMap::new()
        };

        let allowlist = DEFAULT_ALLOWLIST_HOSTS
            .iter()
            .map(|h| h.to_lowercase())
            .collect();

        Self {
            assets_dir,
            index_path,
            url_index,
            mode,
            allowlist,
            fetcher,
            stats: DocNetworkStats::default(),
        }
    }

    pub fn flush_index_sync(&self) {
        if let Ok(json) = serde_json::to_string_pretty(&self.url_index) {
            let _ = atomic_write(&self.index_path, json.as_bytes());
        }
    }

    pub fn get_mode(&self) -> NetworkMode {
        self.mode
    }

    pub fn set_mode(&mut self, mode: NetworkMode) {
        self.mode = mode;
    }

    pub fn get_stats(&self) -> DocNetworkStats {
        self.stats.clone()
    }

    pub fn is_host_allowed(&self, host: &str) -> bool {
        let lower = host.to_lowercase();
        if self.allowlist.contains(&lower) {
            return true;
        }
        self.allowlist
            .iter()
            .any(|allowed| lower.ends_with(&format!(".{}", allowed)))
    }

    fn record_event(&mut self, url: &str, status: &str) {
        match status {
            "hit" => self.stats.cached_hits += 1,
            "fetched" => self.stats.fetched_and_cached += 1,
            "blocked" => self.stats.blocked += 1,
            _ => {}
        }
        self.stats.recent_events.insert(
            0,
            NetworkEventItem {
                url: url.to_string(),
                status: status.to_string(),
                timestamp: Utc::now().timestamp_millis(),
            },
        );
        if self.stats.recent_events.len() > 30 {
            self.stats.recent_events.truncate(30);
        }
    }

    pub fn get_cached_asset_path(&self, hash: &str) -> PathBuf {
        self.assets_dir.join(hash)
    }

    fn build_proxied_location(base_url: &str, raw_loc: &str) -> String {
        let resolved = Url::parse(base_url)
            .and_then(|b| b.join(raw_loc))
            .map(|u| u.to_string())
            .unwrap_or_else(|_| raw_loc.to_string());
        format!("/__mica_proxy?url={}", urlencoding::encode(&resolved))
    }

    pub fn handle_proxy_url(&mut self, raw_url: &str) -> ProxyResponse {
        let Ok(parsed) = Url::parse(raw_url) else {
            return ProxyResponse {
                status: 400,
                body: b"Invalid proxy target URL".to_vec(),
                content_type: "text/plain; charset=utf-8".into(),
                location: None,
                cors_origin: "*".into(),
            };
        };

        let normalized = parsed.to_string();

        // 1. Check disk cache
        if let Some(entry) = self.url_index.get(&normalized).cloned() {
            if (300..400).contains(&entry.status) {
                if let Some(loc) = entry.location {
                    self.record_event(&normalized, "hit");
                    return ProxyResponse {
                        status: entry.status,
                        body: Vec::new(),
                        content_type: "text/plain".into(),
                        location: Some(Self::build_proxied_location(&normalized, &loc)),
                        cors_origin: entry.cors_origin.unwrap_or_else(|| "*".into()),
                    };
                }
            }
            if let Some(hash) = entry.content_hash {
                let asset_path = self.get_cached_asset_path(&hash);
                if let Ok(mut bytes) = fs::read(&asset_path) {
                    let ct = entry
                        .content_type
                        .unwrap_or_else(|| "application/octet-stream".into());
                    if ct.to_lowercase().contains("text/css") {
                        let rewritten = rewrite_css_urls(&String::from_utf8_lossy(&bytes), &normalized);
                        bytes = rewritten.into_bytes();
                    }
                    self.record_event(&normalized, "hit");
                    return ProxyResponse {
                        status: 200,
                        body: bytes,
                        content_type: ct,
                        location: None,
                        cors_origin: entry.cors_origin.unwrap_or_else(|| "*".into()),
                    };
                }
            }
        }

        // 2. Enforce offline / allowlist policy on cache miss
        if self.mode == NetworkMode::StrictOffline {
            self.record_event(&normalized, "blocked");
            return ProxyResponse {
                status: 503,
                body: b"Resource unavailable in strict-offline mode".to_vec(),
                content_type: "text/plain; charset=utf-8".into(),
                location: None,
                cors_origin: "*".into(),
            };
        }

        let host = parsed.host_str().unwrap_or("");
        if self.mode == NetworkMode::Allowlist && !self.is_host_allowed(host) {
            self.record_event(&normalized, "blocked");
            return ProxyResponse {
                status: 403,
                body: b"Host not in Mica allowlist".to_vec(),
                content_type: "text/plain; charset=utf-8".into(),
                location: None,
                cors_origin: "*".into(),
            };
        }

        // 3. Fetch from remote and cache
        match self.fetcher.fetch(&normalized) {
            Ok(resp) => {
                if (300..400).contains(&resp.status) {
                    if let Some(loc) = resp.location.clone() {
                        let resolved_loc = Url::parse(&normalized)
                            .and_then(|b| b.join(&loc))
                            .map(|u| u.to_string())
                            .unwrap_or_else(|_| loc.clone());
                        self.url_index.insert(
                            normalized.clone(),
                            CachedUrlEntry {
                                status: resp.status,
                                content_hash: None,
                                location: Some(resolved_loc.clone()),
                                content_type: None,
                                cors_origin: resp.cors_origin.clone(),
                                cached_at: Utc::now().to_rfc3339(),
                            },
                        );
                        self.flush_index_sync();
                        self.record_event(&normalized, "fetched");
                        return ProxyResponse {
                            status: resp.status,
                            body: Vec::new(),
                            content_type: "text/plain".into(),
                            location: Some(Self::build_proxied_location(&normalized, &resolved_loc)),
                            cors_origin: resp.cors_origin.unwrap_or_else(|| "*".into()),
                        };
                    }
                }

                if resp.status == 200 {
                    let mut hasher = Sha256::new();
                    hasher.update(&resp.body);
                    let hash = hex::encode(hasher.finalize());
                    let asset_path = self.get_cached_asset_path(&hash);
                    if !asset_path.exists() {
                        let _ = atomic_write(&asset_path, &resp.body);
                    }

                    let ct = resp
                        .content_type
                        .clone()
                        .unwrap_or_else(|| "application/octet-stream".into());
                    let cors = resp.cors_origin.clone().unwrap_or_else(|| "*".into());

                    self.url_index.insert(
                        normalized.clone(),
                        CachedUrlEntry {
                            status: 200,
                            content_hash: Some(hash),
                            location: None,
                            content_type: Some(ct.clone()),
                            cors_origin: Some(cors.clone()),
                            cached_at: Utc::now().to_rfc3339(),
                        },
                    );
                    self.flush_index_sync();
                    self.record_event(&normalized, "fetched");

                    let body = if ct.to_lowercase().contains("text/css") {
                        rewrite_css_urls(&String::from_utf8_lossy(&resp.body), &normalized)
                            .into_bytes()
                    } else {
                        resp.body
                    };

                    return ProxyResponse {
                        status: 200,
                        body,
                        content_type: ct,
                        location: None,
                        cors_origin: cors,
                    };
                }

                ProxyResponse {
                    status: resp.status,
                    body: resp.body,
                    content_type: resp
                        .content_type
                        .unwrap_or_else(|| "text/plain".into()),
                    location: None,
                    cors_origin: resp.cors_origin.unwrap_or_else(|| "*".into()),
                }
            }
            Err(_) => {
                self.record_event(&normalized, "error");
                ProxyResponse {
                    status: 502,
                    body: b"Failed to fetch remote asset".to_vec(),
                    content_type: "text/plain; charset=utf-8".into(),
                    location: None,
                    cors_origin: "*".into(),
                }
            }
        }
    }

    pub fn get_cache_stats(&self) -> CacheStats {
        let mut file_count = 0usize;
        let mut total_bytes = 0u64;
        if let Ok(entries) = fs::read_dir(&self.assets_dir) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                if name.to_string_lossy() == "url-index.json" {
                    continue;
                }
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        file_count += 1;
                        total_bytes += meta.len();
                    }
                }
            }
        }
        CacheStats {
            url_count: self.url_index.len(),
            file_count,
            total_bytes,
        }
    }

    pub fn clear_cache(&mut self) -> Result<CacheStats, String> {
        if let Ok(entries) = fs::read_dir(&self.assets_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    let _ = fs::remove_file(p);
                }
            }
        }
        self.url_index.clear();
        self.stats = DocNetworkStats::default();
        self.flush_index_sync();
        Ok(self.get_cache_stats())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tempfile::tempdir;

    struct MockFetcher {
        calls: Arc<AtomicUsize>,
    }

    impl AssetFetcher for MockFetcher {
        fn fetch(&self, url: &str) -> Result<FetchedHttpResponse, String> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if url == "https://esm.sh/react" {
                return Ok(FetchedHttpResponse {
                    status: 302,
                    body: Vec::new(),
                    content_type: None,
                    location: Some("https://esm.sh/react@19.0.0/es2022/react.mjs".into()),
                    cors_origin: Some("*".into()),
                });
            }
            Ok(FetchedHttpResponse {
                status: 200,
                body: b"console.log('shared-lib');".to_vec(),
                content_type: Some("application/javascript; charset=utf-8".into()),
                location: None,
                cors_origin: None,
            })
        }
    }

    #[test]
    fn deduplicates_identical_bytes_and_enforces_strict_offline() {
        let dir = tempdir().unwrap();
        let calls = Arc::new(AtomicUsize::new(0));
        let mut proxy = AssetCacheProxy::new(
            dir.path(),
            NetworkMode::OnlineCache,
            Box::new(MockFetcher {
                calls: calls.clone(),
            }),
        );

        let r1 = proxy.handle_proxy_url("https://cdn.jsdelivr.net/npm/lib@1.0.0/index.js");
        assert_eq!(r1.status, 200);
        let r2 = proxy.handle_proxy_url("https://unpkg.com/lib@1.0.0/index.js");
        assert_eq!(r2.status, 200);
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        let asset_files: Vec<_> = fs::read_dir(dir.path().join(".mica").join("assets"))
            .unwrap()
            .flatten()
            .filter(|e| e.file_name() != "url-index.json")
            .collect();
        assert_eq!(asset_files.len(), 1);

        proxy.set_mode(NetworkMode::StrictOffline);
        let hit = proxy.handle_proxy_url("https://cdn.jsdelivr.net/npm/lib@1.0.0/index.js");
        assert_eq!(hit.status, 200);
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        let blocked = proxy.handle_proxy_url("https://example.com/uncached.js");
        assert_eq!(blocked.status, 503);
    }

    #[test]
    fn caches_302_redirects_and_enforces_allowlist() {
        let dir = tempdir().unwrap();
        let calls = Arc::new(AtomicUsize::new(0));
        let mut proxy = AssetCacheProxy::new(
            dir.path(),
            NetworkMode::Allowlist,
            Box::new(MockFetcher {
                calls: calls.clone(),
            }),
        );

        let blocked = proxy.handle_proxy_url("https://tracker.evil.example/a.js");
        assert_eq!(blocked.status, 403);
        assert_eq!(calls.load(Ordering::SeqCst), 0);

        let redir = proxy.handle_proxy_url("https://esm.sh/react");
        assert_eq!(redir.status, 302);
        assert!(redir.location.unwrap().starts_with("/__mica_proxy?url="));
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        proxy.set_mode(NetworkMode::StrictOffline);
        let cached_redir = proxy.handle_proxy_url("https://esm.sh/react");
        assert_eq!(cached_redir.status, 302);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn rewrites_html_and_css_external_urls() {
        let html = r#"<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter"><script src="https://cdn.tailwindcss.com"></script>"#;
        let rewritten = rewrite_html_external_urls(html);
        assert!(rewritten.contains("/__mica_proxy?url=https%3A%2F%2Fcdn.tailwindcss.com"));

        let css = "@font-face{src:url('https://fonts.gstatic.com/s/inter.woff2')}";
        let css_out = rewrite_css_urls(css, "https://fonts.googleapis.com/css2");
        assert!(css_out.contains("/__mica_proxy?url=https%3A%2F%2Ffonts.gstatic.com"));
    }

    #[test]
    fn parses_windows_proxy_server_variants() {
        assert_eq!(
            parse_windows_proxy_server("127.0.0.1:7897").as_deref(),
            Some("http://127.0.0.1:7897/")
        );
        assert_eq!(
            parse_windows_proxy_server("http://127.0.0.1:7897").as_deref(),
            Some("http://127.0.0.1:7897/")
        );
        assert_eq!(
            parse_windows_proxy_server("http=127.0.0.1:7897;https=127.0.0.1:7898").as_deref(),
            Some("http://127.0.0.1:7898/")
        );
        assert_eq!(
            parse_windows_proxy_server("socks=127.0.0.1:1080"),
            None
        );
        assert_eq!(parse_windows_proxy_server(""), None);
    }
}
