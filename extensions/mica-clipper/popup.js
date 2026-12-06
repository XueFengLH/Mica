const portInput = document.getElementById('portInput')
const tokenInput = document.getElementById('tokenInput')
const sourceInput = document.getElementById('sourceInput')
const filenameInput = document.getElementById('filenameInput')
const modelInput = document.getElementById('modelInput')
const dirInput = document.getElementById('dirInput')
const tagsInput = document.getElementById('tagsInput')
const promptInput = document.getElementById('promptInput')
const statusBox = document.getElementById('statusBox')

function showStatus(msg, isError = false) {
  statusBox.textContent = msg
  statusBox.className = `status ${isError ? 'err' : 'ok'}`
}

function saveConfig() {
  chrome.storage.local.set({
    micaPort: portInput.value.trim(),
    micaToken: tokenInput.value.trim()
  })
}

chrome.storage.local.get(['micaPort', 'micaToken'], (res) => {
  if (res.micaPort) portInput.value = res.micaPort
  if (res.micaToken) tokenInput.value = res.micaToken
})

portInput.addEventListener('change', saveConfig)
tokenInput.addEventListener('change', saveConfig)

document.getElementById('testBtn').addEventListener('click', async () => {
  saveConfig()
  const port = portInput.value.trim()
  const token = tokenInput.value.trim()
  if (!port || !token) {
    showStatus('请先填写端口与授权 Token（在 Mica 右上角「设置」中查看）', true)
    return
  }
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/__mica_clipper/ping`, {
      headers: { 'X-Mica-Token': token }
    })
    const data = await resp.json()
    if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`)
    showStatus(`连接成功：${data.app} v${data.version}`)
  } catch (err) {
    showStatus(`连接失败：${err.message}`, true)
  }
})

async function runInActiveTab(fn) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (!tab || !tab.id) throw new Error('未找到当前标签页')
  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: fn
  })
  return results?.[0]?.result
}

document.getElementById('extractCodeBtn').addEventListener('click', async () => {
  try {
    const res = await runInActiveTab(() => {
      const blocks = Array.from(document.querySelectorAll('pre code, pre'))
      const candidates = blocks
        .map((el) => (el.innerText || el.textContent || '').trim())
        .filter(
          (txt) =>
            txt.length > 80 &&
            (/<!doctype|<html\b|<body\b/i.test(txt) ||
              /import\s+.*from\s+['"]react['"]|export\s+default\s+/m.test(txt))
        )
      const best = candidates.length > 0 ? candidates[candidates.length - 1] : ''
      return { code: best, title: document.title || '' }
    })
    if (!res?.code) {
      showStatus('未检测到 HTML / React 代码块，可尝试「采集整页 HTML」或手动粘贴', true)
      return
    }
    sourceInput.value = res.code
    if (!filenameInput.value && res.title) {
      filenameInput.value = res.title.slice(0, 60)
    }
    showStatus(`已提取代码块（${res.code.length} 字符）`)
  } catch (err) {
    showStatus(`提取失败：${err.message}`, true)
  }
})

document.getElementById('extractPageBtn').addEventListener('click', async () => {
  try {
    const res = await runInActiveTab(() => ({
      html: '<!DOCTYPE html>\n' + document.documentElement.outerHTML,
      title: document.title || ''
    }))
    sourceInput.value = res.html
    if (!filenameInput.value && res.title) {
      filenameInput.value = res.title.slice(0, 60)
    }
    showStatus(`已提取整页 HTML（${res.html.length} 字符）`)
  } catch (err) {
    showStatus(`提取失败：${err.message}`, true)
  }
})

document.getElementById('sendBtn').addEventListener('click', async () => {
  saveConfig()
  const port = portInput.value.trim()
  const token = tokenInput.value.trim()
  const html = sourceInput.value.trim()
  if (!port || !token) {
    showStatus('请先配置本地端口与 Token', true)
    return
  }
  if (!html) {
    showStatus('源码内容不能为空', true)
    return
  }
  const tags = tagsInput.value
    .split(/[,，\s]+/)
    .map((t) => t.trim().replace(/^#/, ''))
    .filter(Boolean)

  try {
    const resp = await fetch(`http://127.0.0.1:${port}/__mica_clipper/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Mica-Token': token
      },
      body: JSON.stringify({
        html,
        filename: filenameInput.value.trim() || undefined,
        targetDir: dirInput.value.trim() || undefined,
        sourceModel: modelInput.value,
        prompt: promptInput.value.trim() || undefined,
        tags
      })
    })
    const data = await resp.json()
    if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`)
    showStatus('已成功归档入库！可在 Mica 侧边栏查看')
    sourceInput.value = ''
  } catch (err) {
    showStatus(`导入失败：${err.message}`, true)
  }
})
