use std::collections::HashMap;
use regex::Regex;
use serde::Serialize;

use crate::models::DarkModePreference;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeInitConfig<'a> {
    doc_id: &'a str,
    token: &'a str,
    initial_state: &'a HashMap<String, String>,
    dark_mode: &'a str,
}

pub fn build_bridge_script(
    doc_id: &str,
    token: &str,
    initial_state: &HashMap<String, String>,
    dark_mode: DarkModePreference,
) -> String {
    let cfg = BridgeInitConfig {
        doc_id,
        token,
        initial_state,
        dark_mode: dark_mode.as_str(),
    };
    let serialized = serde_json::to_string(&cfg)
        .unwrap_or_else(|_| "{}".to_string())
        .replace("</script", "<\\/script");

    format!(
        r#"<script data-mica-bridge="true">
(function () {{
  if (window.__MICA_BRIDGE_INITIALIZED__) return;
  window.__MICA_BRIDGE_INITIALIZED__ = true;

  var CONFIG = {serialized};
  var DOC_ID = CONFIG.docId;
  var TOKEN = CONFIG.token;
  var stateMap = Object.create(null);

  if (CONFIG.initialState && typeof CONFIG.initialState === 'object') {{
    var initKeys = Object.keys(CONFIG.initialState);
    for (var i = 0; i < initKeys.length; i++) {{
      var k = initKeys[i];
      stateMap[k] = String(CONFIG.initialState[k]);
    }}
  }}

  var stateSyncTimer = null;
  function postToHost(type, payload) {{
    try {{
      if (window.parent && window.parent !== window) {{
        window.parent.postMessage({{
          source: 'mica-bridge',
          docId: DOC_ID,
          token: TOKEN,
          type: type,
          payload: payload
        }}, '*');
      }}
    }} catch (_err) {{}}
  }}

  function scheduleStatePersist() {{
    if (stateSyncTimer) clearTimeout(stateSyncTimer);
    stateSyncTimer = setTimeout(function () {{
      var snapshot = {{}};
      var keys = Object.keys(stateMap);
      for (var i = 0; i < keys.length; i++) {{
        snapshot[keys[i]] = stateMap[keys[i]];
      }}
      postToHost('state-change', {{ state: snapshot }});
    }}, 300);
  }}

  // Transparently route external https:// fetch() calls through Mica's local proxy
  if (typeof window.fetch === 'function') {{
    var origFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {{
      try {{
        var rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
        if (/^https?:\/\//i.test(rawUrl) && rawUrl.indexOf(window.location.origin) !== 0) {{
          var proxied = window.location.origin + '/__mica_proxy?url=' + encodeURIComponent(rawUrl);
          if (typeof input === 'string') {{
            return origFetch(proxied, init);
          }}
          var cloned = new Request(proxied, input);
          return origFetch(cloned, init);
        }}
      }} catch (_e) {{}}
      return origFetch(input, init);
    }};
  }}

  // Synchronous localStorage proxy pre-hydrated from .mica.json
  var storageProxy = {{
    getItem: function (key) {{
      var k = String(key);
      return Object.prototype.hasOwnProperty.call(stateMap, k) ? stateMap[k] : null;
    }},
    setItem: function (key, value) {{
      stateMap[String(key)] = String(value);
      scheduleStatePersist();
    }},
    removeItem: function (key) {{
      var k = String(key);
      if (Object.prototype.hasOwnProperty.call(stateMap, k)) {{
        delete stateMap[k];
        scheduleStatePersist();
      }}
    }},
    clear: function () {{
      var keys = Object.keys(stateMap);
      if (keys.length > 0) {{
        for (var i = 0; i < keys.length; i++) {{
          delete stateMap[keys[i]];
        }}
        scheduleStatePersist();
      }}
    }},
    key: function (index) {{
      var keys = Object.keys(stateMap);
      return index >= 0 && index < keys.length ? keys[index] : null;
    }},
    get length() {{
      return Object.keys(stateMap).length;
    }}
  }};

  try {{
    Object.defineProperty(window, 'localStorage', {{
      configurable: true,
      enumerable: true,
      get: function () {{
        return storageProxy;
      }}
    }});
  }} catch (_err) {{}}

  var THEME_STYLE_ID = '__mica_theme_style__';
  function getThemeCss(mode) {{
    if (mode === 'dim') {{
      return 'html {{ filter: brightness(0.84) contrast(0.97) !important; }}';
    }}
    if (mode === 'smart-dark') {{
      return [
        'html {{ filter: invert(0.9) hue-rotate(180deg) !important; background: #111 !important; }}',
        'img, video, canvas, svg, picture, iframe {{ filter: invert(1) hue-rotate(180deg) !important; }}'
      ].join('\n');
    }}
    return '';
  }}

  function applyDarkMode(mode) {{
    var root = document.head || document.documentElement;
    if (!root) return;
    var styleEl = document.getElementById(THEME_STYLE_ID);
    if (!styleEl) {{
      styleEl = document.createElement('style');
      styleEl.id = THEME_STYLE_ID;
      root.appendChild(styleEl);
    }}
    styleEl.textContent = getThemeCss(mode);
  }}

  function applyZoom(zoomPercent) {{
    var val = Number(zoomPercent);
    if (!Number.isFinite(val) || val < 30 || val > 250) return;
    if (document.documentElement) {{
      document.documentElement.style.zoom = String(val / 100);
    }}
  }}

  var headingEls = [];
  var lastOutlineHash = '';
  var lastTextSent = '';

  function collectOutlineAndText() {{
    if (!document.body) return;
    var nodes = document.querySelectorAll('h1, h2, h3, h4, h5, h6');
    var items = [];
    headingEls = [];
    for (var i = 0; i < nodes.length; i++) {{
      var el = nodes[i];
      var txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt) continue;
      headingEls.push(el);
      items.push({{
        level: Number(el.tagName.slice(1)),
        text: txt,
        index: items.length
      }});
    }}
    var outlineHash = JSON.stringify(items);
    if (outlineHash !== lastOutlineHash) {{
      lastOutlineHash = outlineHash;
      postToHost('outline', {{ headings: items }});
    }}

    var bodyText = (document.body.innerText || '').replace(/\s+/g, ' ').trim();
    if (bodyText.length > 300000) {{
      bodyText = bodyText.slice(0, 300000);
    }}
    if (bodyText && bodyText !== lastTextSent && bodyText.length > 20) {{
      lastTextSent = bodyText;
      postToHost('rendered-text', {{ text: bodyText, headings: items }});
    }}
  }}

  function initCustomHighlightHook() {{
    if (typeof CSS !== 'undefined' && 'highlights' in CSS) {{
      var root = document.head || document.documentElement;
      if (!root) return;
      var hlStyle = document.createElement('style');
      hlStyle.id = '__mica_highlight_style__';
      hlStyle.textContent = '::highlight(mica-yellow) {{ background-color: rgba(250, 204, 21, 0.35); }}';
      root.appendChild(hlStyle);
    }}
  }}

  var observerTimer = null;
  function setupObservers() {{
    applyDarkMode(CONFIG.darkMode || 'original');
    initCustomHighlightHook();
    collectOutlineAndText();

    if (typeof MutationObserver !== 'undefined' && document.body) {{
      var observer = new MutationObserver(function () {{
        if (observerTimer) clearTimeout(observerTimer);
        observerTimer = setTimeout(collectOutlineAndText, 400);
      }});
      observer.observe(document.body, {{
        childList: true,
        subtree: true,
        characterData: true
      }});
    }}
  }}

  if (document.readyState === 'loading') {{
    document.addEventListener('DOMContentLoaded', setupObservers);
  }} else {{
    setupObservers();
  }}
  window.addEventListener('load', function () {{
    setTimeout(collectOutlineAndText, 250);
  }});

  window.addEventListener('message', function (event) {{
    var data = event.data;
    if (!data || data.source !== 'mica-host' || data.docId !== DOC_ID || data.token !== TOKEN) {{
      return;
    }}
    if (data.type === 'set-dark-mode') {{
      applyDarkMode(data.payload && data.payload.darkMode);
    }} else if (data.type === 'set-zoom') {{
      applyZoom(data.payload && data.payload.zoom);
    }} else if (data.type === 'scroll-to-heading') {{
      var idx = data.payload && data.payload.index;
      if (typeof idx === 'number' && headingEls[idx]) {{
        headingEls[idx].scrollIntoView({{ behavior: 'smooth', block: 'start' }});
      }}
    }}
  }});
}})();
</script>"#
    )
}

pub fn inject_bridge_into_html(html: &str, bridge_script_tag: &str) -> String {
    let head_re = Regex::new(r"(?i)<head\b[^>]*>").unwrap();
    if let Some(m) = head_re.find(html) {
        return format!("{}\n{}\n{}", &html[..m.end()], bridge_script_tag, &html[m.end()..]);
    }
    let html_re = Regex::new(r"(?i)<html\b[^>]*>").unwrap();
    if let Some(m) = html_re.find(html) {
        return format!(
            "{}\n<head>\n{}\n</head>\n{}",
            &html[..m.end()],
            bridge_script_tag,
            &html[m.end()..]
        );
    }
    format!("{}\n{}", bridge_script_tag, html)
}
