use std::collections::HashMap;
use regex::Regex;
use serde::Serialize;

use crate::models::{AnnotationItem, DarkModePreference};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeInitConfig<'a> {
    doc_id: &'a str,
    token: &'a str,
    initial_state: &'a HashMap<String, String>,
    dark_mode: &'a str,
    initial_annotations: &'a [AnnotationItem],
}

pub fn build_bridge_script(
    doc_id: &str,
    token: &str,
    initial_state: &HashMap<String, String>,
    dark_mode: DarkModePreference,
    initial_annotations: &[AnnotationItem],
) -> String {
    let cfg = BridgeInitConfig {
        doc_id,
        token,
        initial_state,
        dark_mode: dark_mode.as_str(),
        initial_annotations,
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

  var currentAnnotations = Array.isArray(CONFIG.initialAnnotations) ? CONFIG.initialAnnotations.slice() : [];
  var annotationRangeById = Object.create(null);
  var focusTimer = null;

  function initCustomHighlightHook() {{
    if (typeof CSS !== 'undefined' && 'highlights' in CSS) {{
      var root = document.head || document.documentElement;
      if (!root || document.getElementById('__mica_highlight_style__')) return;
      var hlStyle = document.createElement('style');
      hlStyle.id = '__mica_highlight_style__';
      hlStyle.textContent = [
        '::highlight(mica-yellow) {{ background-color: rgba(250, 204, 21, 0.36); }}',
        '::highlight(mica-green) {{ background-color: rgba(52, 211, 153, 0.34); }}',
        '::highlight(mica-blue) {{ background-color: rgba(56, 189, 248, 0.34); }}',
        '::highlight(mica-rose) {{ background-color: rgba(251, 113, 133, 0.36); }}',
        '::highlight(mica-focus) {{ background-color: rgba(251, 191, 36, 0.65); text-decoration: underline solid #f59e0b 2px; }}'
      ].join('\n');
      root.appendChild(hlStyle);
    }}
  }}

  function collectTextRuns() {{
    var runs = [];
    var full = '';
    if (!document.body || typeof document.createTreeWalker !== 'function') {{
      return {{ runs: runs, fullText: full }};
    }}
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {{
      acceptNode: function (node) {{
        var p = node.parentNode;
        if (!p || p.nodeType !== 1) return NodeFilter.FILTER_REJECT;
        var tag = p.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEXTAREA') {{
          return NodeFilter.FILTER_REJECT;
        }}
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }}
    }});
    var node;
    while ((node = walker.nextNode())) {{
      var val = node.nodeValue || '';
      var start = full.length;
      full += val;
      runs.push({{ node: node, start: start, end: full.length }});
    }}
    return {{ runs: runs, fullText: full }};
  }}

  function createRangeFromOffsets(runs, startOffset, endOffset) {{
    if (!runs || runs.length === 0 || endOffset <= startOffset) return null;
    var startNode = null;
    var startOff = 0;
    var endNode = null;
    var endOff = 0;
    for (var i = 0; i < runs.length; i++) {{
      var r = runs[i];
      if (!startNode && startOffset >= r.start && startOffset <= r.end) {{
        startNode = r.node;
        startOff = startOffset - r.start;
      }}
      if (endOffset >= r.start && endOffset <= r.end) {{
        endNode = r.node;
        endOff = endOffset - r.start;
        break;
      }}
    }}
    if (!startNode || !endNode) return null;
    try {{
      var range = document.createRange();
      range.setStart(startNode, startOff);
      range.setEnd(endNode, endOff);
      return range;
    }} catch (_e) {{
      return null;
    }}
  }}

  function scoreMatch(fullText, idx, exactLen, prefix, suffix) {{
    var score = 0;
    if (prefix) {{
      var before = fullText.slice(Math.max(0, idx - prefix.length), idx);
      if (before === prefix) score += prefix.length * 2;
      else if (before.slice(-8) === prefix.slice(-8)) score += 6;
    }}
    if (suffix) {{
      var after = fullText.slice(idx + exactLen, idx + exactLen + suffix.length);
      if (after === suffix) score += suffix.length * 2;
      else if (after.slice(0, 8) === suffix.slice(0, 8)) score += 6;
    }}
    return score;
  }}

  function findBestRangeForSelector(runs, fullText, selector) {{
    if (!selector || !selector.exact) return null;
    var exact = String(selector.exact);
    var prefix = selector.prefix ? String(selector.prefix) : '';
    var suffix = selector.suffix ? String(selector.suffix) : '';
    var pos = 0;
    var bestIdx = -1;
    var bestScore = -1;

    while (pos <= fullText.length) {{
      var hit = fullText.indexOf(exact, pos);
      if (hit === -1) break;
      var sc = scoreMatch(fullText, hit, exact.length, prefix, suffix);
      if (sc > bestScore) {{
        bestScore = sc;
        bestIdx = hit;
      }}
      pos = hit + 1;
    }}

    if (bestIdx !== -1) {{
      return createRangeFromOffsets(runs, bestIdx, bestIdx + exact.length);
    }}

    // Fallback when selection spanned formatted HTML whitespace
    var trimmed = exact.trim();
    if (trimmed && trimmed !== exact) {{
      var fallbackHit = fullText.indexOf(trimmed);
      if (fallbackHit !== -1) {{
        return createRangeFromOffsets(runs, fallbackHit, fallbackHit + trimmed.length);
      }}
    }}
    return null;
  }}

  function applyAnnotations() {{
    annotationRangeById = Object.create(null);
    if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight === 'undefined') {{
      return;
    }}
    var colors = ['yellow', 'green', 'blue', 'rose'];
    var buckets = {{ yellow: [], green: [], blue: [], rose: [] }};
    var collected = collectTextRuns();

    for (var i = 0; i < currentAnnotations.length; i++) {{
      var ann = currentAnnotations[i];
      if (!ann || !ann.selector) continue;
      var range = findBestRangeForSelector(collected.runs, collected.fullText, ann.selector);
      if (!range) continue;
      annotationRangeById[ann.id] = range;
      var c = buckets[ann.color] ? ann.color : 'yellow';
      buckets[c].push(range);
    }}

    for (var j = 0; j < colors.length; j++) {{
      var name = colors[j];
      var key = 'mica-' + name;
      if (buckets[name].length > 0) {{
        CSS.highlights.set(key, new Highlight(...buckets[name]));
      }} else {{
        CSS.highlights.delete(key);
      }}
    }}
  }}

  function computeRangeOffset(runs, container, offset) {{
    for (var i = 0; i < runs.length; i++) {{
      if (runs[i].node === container) {{
        return runs[i].start + offset;
      }}
    }}
    return -1;
  }}

  var selectionTimer = null;
  function handleSelectionReport() {{
    if (selectionTimer) clearTimeout(selectionTimer);
    selectionTimer = setTimeout(function () {{
      var sel = window.getSelection ? window.getSelection() : null;
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {{
        postToHost('selection-clear', {{}});
        return;
      }}
      var exact = sel.toString();
      if (!exact || !exact.trim()) {{
        postToHost('selection-clear', {{}});
        return;
      }}
      var range = sel.getRangeAt(0);
      var rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {{
        postToHost('selection-clear', {{}});
        return;
      }}
      var collected = collectTextRuns();
      var startOff = computeRangeOffset(collected.runs, range.startContainer, range.startOffset);
      var prefix = '';
      var suffix = '';
      if (startOff >= 0) {{
        prefix = collected.fullText.slice(Math.max(0, startOff - 32), startOff);
        suffix = collected.fullText.slice(startOff + exact.length, startOff + exact.length + 32);
      }}
      postToHost('selection-change', {{
        selector: {{
          type: 'TextQuoteSelector',
          exact: exact,
          prefix: prefix || undefined,
          suffix: suffix || undefined
        }},
        rect: {{
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height
        }}
      }});
    }}, 45);
  }}

  var observerTimer = null;
  function setupObservers() {{
    applyDarkMode(CONFIG.darkMode || 'original');
    initCustomHighlightHook();
    collectOutlineAndText();
    applyAnnotations();

    document.addEventListener('mouseup', handleSelectionReport);
    document.addEventListener('keyup', handleSelectionReport);
    window.addEventListener('scroll', function () {{
      postToHost('selection-clear', {{}});
    }}, true);

    if (typeof MutationObserver !== 'undefined' && document.body) {{
      var observer = new MutationObserver(function () {{
        if (observerTimer) clearTimeout(observerTimer);
        observerTimer = setTimeout(function () {{
          collectOutlineAndText();
          applyAnnotations();
        }}, 400);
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
    setTimeout(function () {{
      collectOutlineAndText();
      applyAnnotations();
    }}, 250);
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
    }} else if (data.type === 'set-annotations') {{
      currentAnnotations = (data.payload && Array.isArray(data.payload.annotations))
        ? data.payload.annotations
        : [];
      applyAnnotations();
    }} else if (data.type === 'clear-selection') {{
      if (window.getSelection) {{
        window.getSelection().removeAllRanges();
      }}
      postToHost('selection-clear', {{}});
    }} else if (data.type === 'scroll-to-annotation') {{
      var annId = data.payload && data.payload.id;
      if (annId && !annotationRangeById[annId]) {{
        applyAnnotations();
      }}
      var targetRange = annId ? annotationRangeById[annId] : null;
      if (targetRange) {{
        var node = targetRange.startContainer;
        var el = node && node.nodeType === 3 ? node.parentElement : node;
        if (el && typeof el.scrollIntoView === 'function') {{
          el.scrollIntoView({{ behavior: 'smooth', block: 'center' }});
        }}
        if (typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined') {{
          CSS.highlights.set('mica-focus', new Highlight(targetRange));
          if (focusTimer) clearTimeout(focusTimer);
          focusTimer = setTimeout(function () {{
            CSS.highlights.delete('mica-focus');
          }}, 1400);
        }}
      }}
    }} else if (data.type === 'find-and-scroll') {{
      var q = data.payload && data.payload.query ? String(data.payload.query).trim() : '';
      if (q) {{
        var col = collectTextRuns();
        var hitIdx = col.fullText.toLowerCase().indexOf(q.toLowerCase());
        if (hitIdx !== -1) {{
          var rng = createRangeFromOffsets(col.runs, hitIdx, hitIdx + q.length);
          if (rng) {{
            var n0 = rng.startContainer;
            var el0 = n0 && n0.nodeType === 3 ? n0.parentElement : n0;
            if (el0 && typeof el0.scrollIntoView === 'function') {{
              el0.scrollIntoView({{ behavior: 'smooth', block: 'center' }});
            }}
            if (typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined') {{
              CSS.highlights.set('mica-focus', new Highlight(rng));
              if (focusTimer) clearTimeout(focusTimer);
              focusTimer = setTimeout(function () {{
                CSS.highlights.delete('mica-focus');
              }}, 1800);
            }}
          }}
        }}
      }}
    }} else if (data.type === 'capture-thumbnail') {{
      capturePageThumbnail();
    }}
  }});

  function capturePageThumbnail() {{
    try {{
      var W = 640;
      var H = 400;
      var c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      var ctx = c.getContext('2d');
      if (!ctx) return;

      var bodyStyle = document.body ? window.getComputedStyle(document.body) : null;
      var htmlStyle = document.documentElement ? window.getComputedStyle(document.documentElement) : null;
      var bg = bodyStyle && bodyStyle.backgroundColor ? bodyStyle.backgroundColor : 'rgb(255, 255, 255)';
      if (bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') {{
        bg = htmlStyle && htmlStyle.backgroundColor && htmlStyle.backgroundColor !== 'rgba(0, 0, 0, 0)'
          ? htmlStyle.backgroundColor
          : '#ffffff';
      }}
      var fg = bodyStyle && bodyStyle.color ? bodyStyle.color : '#18181b';

      var accent = '#f59e0b';
      var btnEl = document.querySelector('button, .btn, a, h1');
      if (btnEl) {{
        var bs = window.getComputedStyle(btnEl);
        if (bs.backgroundColor && bs.backgroundColor !== 'rgba(0, 0, 0, 0)' && bs.backgroundColor !== 'transparent') {{
          accent = bs.backgroundColor;
        }}
      }}

      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = accent;
      ctx.fillRect(0, 0, W, 6);

      var h1 = document.querySelector('h1, h2');
      var titleStr = (h1 && (h1.innerText || h1.textContent) || document.title || 'Mica Artifact').replace(/\s+/g, ' ').trim();
      var snippetStr = (document.body ? (document.body.innerText || '') : '').replace(/\s+/g, ' ').trim();
      if (snippetStr.indexOf(titleStr) === 0) {{
        snippetStr = snippetStr.slice(titleStr.length).trim();
      }}

      ctx.fillStyle = fg;
      ctx.font = 'bold 26px system-ui, -apple-system, "Segoe UI", sans-serif';
      var titleOut = titleStr.length > 26 ? titleStr.slice(0, 26) + '...' : titleStr;
      ctx.fillText(titleOut, 32, 58, W - 64);

      ctx.globalAlpha = 0.72;
      ctx.font = '15px system-ui, -apple-system, "Segoe UI", sans-serif';
      var line1 = snippetStr.slice(0, 38);
      var line2 = snippetStr.slice(38, 76);
      if (line1) ctx.fillText(line1, 32, 92, W - 64);
      if (line2) ctx.fillText(line2 + (snippetStr.length > 76 ? '...' : ''), 32, 116, W - 64);
      ctx.globalAlpha = 1;

      var bestCanvas = null;
      var bestArea = 0;
      var canvases = document.querySelectorAll('canvas');
      for (var i = 0; i < canvases.length; i++) {{
        var cv = canvases[i];
        var rect = cv.getBoundingClientRect();
        var area = rect.width * rect.height;
        if (cv.width > 20 && cv.height > 20 && area > bestArea) {{
          bestArea = area;
          bestCanvas = cv;
        }}
      }}

      var emitPng = function () {{
        try {{
          var dataUrl = c.toDataURL('image/png');
          if (dataUrl && dataUrl.length > 120) {{
            postToHost('thumbnail-captured', {{ dataUrl: dataUrl }});
          }}
        }} catch (_err) {{}}
      }};

      if (bestCanvas) {{
        try {{
          ctx.drawImage(bestCanvas, 32, 138, W - 64, H - 166);
        }} catch (_e) {{}}
        emitPng();
        return;
      }}

      var bestSvg = null;
      var bestSvgArea = 0;
      var svgs = document.querySelectorAll('svg');
      for (var j = 0; j < svgs.length; j++) {{
        var sv = svgs[j];
        var sr = sv.getBoundingClientRect();
        var sa = sr.width * sr.height;
        if (sa > 3000 && sa > bestSvgArea) {{
          bestSvgArea = sa;
          bestSvg = sv;
        }}
      }}

      if (bestSvg && typeof XMLSerializer !== 'undefined') {{
        try {{
          var clone = bestSvg.cloneNode(true);
          if (!clone.getAttribute('xmlns')) {{
            clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
          }}
          var xml = new XMLSerializer().serializeToString(clone);
          var blob = new Blob([xml], {{ type: 'image/svg+xml;charset=utf-8' }});
          var url = URL.createObjectURL(blob);
          var img = new Image();
          var finished = false;
          img.onload = function () {{
            if (finished) return;
            finished = true;
            try {{ ctx.drawImage(img, 32, 138, W - 64, H - 166); }} catch (_e2) {{}}
            URL.revokeObjectURL(url);
            emitPng();
          }};
          img.onerror = function () {{
            if (finished) return;
            finished = true;
            URL.revokeObjectURL(url);
            emitPng();
          }};
          setTimeout(function () {{
            if (!finished) {{
              finished = true;
              URL.revokeObjectURL(url);
              emitPng();
            }}
          }}, 450);
          img.src = url;
          return;
        }} catch (_e3) {{}}
      }}

      emitPng();
    }} catch (_topErr) {{}}
  }}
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
