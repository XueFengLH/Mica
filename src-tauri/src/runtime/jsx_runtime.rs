use regex::Regex;
use std::collections::{BTreeMap, HashSet};

use crate::runtime::bridge_script::inject_bridge_into_html;

pub struct ExtractedJsxSummary {
    pub title: String,
    pub text: String,
    pub auto_features: Vec<String>,
}

pub fn detect_jsx_features(source: &str) -> Vec<String> {
    let mut features = vec!["React组件".to_string()];
    if Regex::new(r"(?i)(recharts|chart\.js|echarts|plotly|<canvas\b)")
        .unwrap()
        .is_match(source)
    {
        features.push("含图表".to_string());
    }
    if Regex::new(r"(?i)(katex|mathjax|\\\(|\\\[)")
        .unwrap()
        .is_match(source)
    {
        features.push("数学公式".to_string());
    }
    if Regex::new(r"(?i)(useState|useReducer|onClick|onChange|onInput|<input\b|<select\b|<button\b)")
        .unwrap()
        .is_match(source)
    {
        features.push("可交互".to_string());
    }
    if Regex::new(r"(?i)(<svg\b|lucide-react)")
        .unwrap()
        .is_match(source)
    {
        features.push("SVG矢量".to_string());
    }
    features
}

pub fn extract_jsx_title_and_features(source: &str, fallback_name: &str) -> ExtractedJsxSummary {
    let title_re = Regex::new(r"(?i)@title\s+([^\r\n*]+)").unwrap();
    let h1_re = Regex::new(r"(?i)<h1[^>]*>([^<{]+)</h1>").unwrap();
    let fn_re = Regex::new(r"export\s+default\s+(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)").unwrap();
    let const_re = Regex::new(r"(?:export\s+default\s+|export\s+const\s+|const\s+)([A-Z][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:\(|function)").unwrap();
    let ext_re = Regex::new(r"(?i)\.(jsx|tsx)$").unwrap();

    let title = title_re
        .captures(source)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            h1_re
                .captures(source)
                .and_then(|c| c.get(1))
                .map(|m| m.as_str().trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .or_else(|| {
            fn_re
                .captures(source)
                .and_then(|c| c.get(1))
                .map(|m| m.as_str().trim().to_string())
        })
        .or_else(|| {
            const_re
                .captures(source)
                .and_then(|c| c.get(1))
                .map(|m| m.as_str().trim().to_string())
        })
        .unwrap_or_else(|| {
            let cleaned = ext_re.replace(fallback_name, "").to_string();
            if cleaned.trim().is_empty() {
                "ReactArtifact".to_string()
            } else {
                cleaned
            }
        });

    let import_re = Regex::new(r#"(?m)^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?"#).unwrap();
    let tag_re = Regex::new(r"</?[A-Za-z0-9_.-]+[^>]*>").unwrap();
    let punct_re = Regex::new(r"[{}\[\]();,=<>/*`]+").unwrap();

    let no_imports = import_re.replace_all(source, " ");
    let no_tags = tag_re.replace_all(&no_imports, " ");
    let no_punct = punct_re.replace_all(&no_tags, " ");
    let text = no_punct.split_whitespace().collect::<Vec<_>>().join(" ");

    ExtractedJsxSummary {
        title,
        text,
        auto_features: detect_jsx_features(source),
    }
}

pub fn collect_import_specifiers(source: &str) -> Vec<String> {
    let re = Regex::new(r#"(?m)^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]"#).unwrap();
    let mut seen = HashSet::new();
    let mut specs = Vec::new();
    for cap in re.captures_iter(source) {
        if let Some(m) = cap.get(1) {
            let spec = m.as_str().trim();
            if !spec.is_empty()
                && !spec.starts_with('.')
                && !spec.starts_with('/')
                && !spec.starts_with("http")
                && seen.insert(spec.to_string())
            {
                specs.push(spec.to_string());
            }
        }
    }
    specs
}

pub fn build_import_map(specifiers: &[String], proxy_external: bool) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    map.insert("react".to_string(), "/__mica_vendor/react.mjs".to_string());
    map.insert(
        "react/jsx-runtime".to_string(),
        "/__mica_vendor/react-jsx-runtime.mjs".to_string(),
    );
    map.insert(
        "react-dom/client".to_string(),
        "/__mica_vendor/react-dom-client.mjs".to_string(),
    );
    map.insert(
        "lucide-react".to_string(),
        "/__mica_vendor/lucide-react.mjs".to_string(),
    );

    for spec in specifiers {
        if map.contains_key(spec) {
            continue;
        }
        let remote_url = format!("https://esm.sh/{}?external=react,react-dom", spec);
        let mapped = if proxy_external {
            format!("/__mica_proxy?url={}", urlencoding::encode(&remote_url))
        } else {
            remote_url
        };
        map.insert(spec.clone(), mapped);
    }
    map
}

pub fn build_jsx_sandbox_html(
    title: &str,
    import_map: &BTreeMap<String, String>,
    filename: &str,
    proxy_tailwind: bool,
    bridge_script_tag: Option<&str>,
) -> String {
    let escaped_title = title
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");

    let import_map_json = serde_json::to_string_pretty(&serde_json::json!({
        "imports": import_map
    }))
    .unwrap_or_else(|_| "{}".to_string())
    .replace("</script", "<\\/script");

    let tailwind_src = if proxy_tailwind {
        format!(
            "/__mica_proxy?url={}",
            urlencoding::encode("https://cdn.tailwindcss.com")
        )
    } else {
        "https://cdn.tailwindcss.com".to_string()
    };

    let filename_json = serde_json::to_string(filename).unwrap_or_else(|_| "\"artifact.tsx\"".to_string());

    let base_html = format!(
        r#"<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>{escaped_title}</title>
    <script type="importmap">
{import_map_json}
    </script>
    <script src="{tailwind_src}"></script>
    <style>
      *, *::before, *::after {{ box-sizing: border-box; }}
      body {{
        margin: 0;
        min-height: 100vh;
        background: #09090b;
        color: #f4f4f5;
        font-family: "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
      }}
    </style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module">
      import React from 'react';
      import {{ createRoot }} from 'react-dom/client';
      import {{ transform }} from '/__mica_vendor/sucrase.mjs';

      class MicaErrorBoundary extends React.Component {{
        constructor(props) {{
          super(props);
          this.state = {{ error: null }};
        }}
        static getDerivedStateFromError(error) {{
          return {{ error }};
        }}
        render() {{
          if (this.state.error) {{
            return React.createElement(
              'div',
              {{ style: {{ maxWidth: '720px', margin: '40px auto', padding: '20px', border: '1px solid #f43f5e', borderRadius: '12px', background: '#1f1216', color: '#fecdd3', fontFamily: 'monospace' }} }},
              React.createElement('h2', {{ style: {{ margin: '0 0 8px', fontSize: '15px' }} }}, 'React 运行时错误'),
              React.createElement('pre', {{ style: {{ whiteSpace: 'pre-wrap', fontSize: '12px', margin: 0 }} }}, String(this.state.error && (this.state.error.stack || this.state.error.message || this.state.error)))
            );
          }}
          return this.props.children;
        }}
      }}

      function hasDefaultReactImport(src) {{
        return /^\s*import\s+React(?:\s*,|\s+from)/m.test(src) || /^\s*import\s+\*\s+as\s+React\s+from/m.test(src);
      }}

      async function bootstrap() {{
        const rootEl = document.getElementById('root');
        try {{
          const res = await fetch('/__mica_raw_source.txt', {{ cache: 'no-store' }});
          if (!res.ok) throw new Error('无法读取 JSX/TSX 源码: ' + res.status);
          const source = await res.text();
          const result = transform(source, {{
            transforms: ['typescript', 'jsx'],
            jsxRuntime: 'classic',
            jsxPragma: 'React.createElement',
            jsxFragmentPragma: 'React.Fragment',
            filePath: {filename_json}
          }});
          let code = result.code;
          if (!hasDefaultReactImport(code)) {{
            code = "import * as __MicaReactNs from 'react';\nconst React = __MicaReactNs.default || __MicaReactNs;\n" + code;
          }}
          const blobUrl = URL.createObjectURL(new Blob([code], {{ type: 'text/javascript' }}));
          const mod = await import(blobUrl);
          URL.revokeObjectURL(blobUrl);

          let Component = mod.default;
          if (!Component) {{
            for (const key of Object.keys(mod)) {{
              if (typeof mod[key] === 'function') {{
                Component = mod[key];
                break;
              }}
            }}
          }}
          if (!Component) {{
            rootEl.innerHTML = '<div style="padding:32px;color:#a1a1aa;font-family:sans-serif;">未找到导出的 React 组件（请使用 export default function ...）</div>';
            return;
          }}
          const root = createRoot(rootEl);
          root.render(React.createElement(MicaErrorBoundary, null, React.createElement(Component)));
        }} catch (err) {{
          rootEl.innerHTML = '<div style="max-width:720px;margin:40px auto;padding:20px;border:1px solid #f43f5e', borderRadius: '12px';background:#1f1216;color:#fecdd3;font-family:monospace;"><h3>JSX / TSX 加载失败</h3><pre style="white-space:pre-wrap;font-size:12px;">' + String(err && (err.stack || err.message || err)) + '</pre></div>';
        }}
      }}
      bootstrap();
    </script>
  </body>
</html>"#
    );

    if let Some(tag) = bridge_script_tag {
        inject_bridge_into_html(&base_html, tag)
    } else {
        base_html
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_jsx_title_and_features() {
        let src = r#"
            // @title 傅里叶级数可视化
            import React, { useState } from 'react';
            import { Sparkles } from 'lucide-react';
            export default function FourierDemo() {
                const [n, setN] = useState(3);
                return <div onClick={() => setN(n + 1)}><h1>波形合成</h1><svg /></div>;
            }
        "#;
        let summary = extract_jsx_title_and_features(src, "fallback.tsx");
        assert_eq!(summary.title, "傅里叶级数可视化");
        assert!(summary.text.contains("波形合成"));
        assert!(summary.auto_features.contains(&"React组件".to_string()));
        assert!(summary.auto_features.contains(&"可交互".to_string()));
        assert!(summary.auto_features.contains(&"SVG矢量".to_string()));
    }

    #[test]
    fn builds_import_map_with_vendor_and_proxied_esm() {
        let src = r#"
            import React from 'react';
            import { Sparkles } from 'lucide-react';
            import { LineChart } from 'recharts';
        "#;
        let specs = collect_import_specifiers(src);
        let map = build_import_map(&specs, true);
        assert_eq!(map.get("react").unwrap(), "/__mica_vendor/react.mjs");
        assert_eq!(map.get("lucide-react").unwrap(), "/__mica_vendor/lucide-react.mjs");
        assert!(map.get("recharts").unwrap().starts_with("/__mica_proxy?url="));
    }
}
