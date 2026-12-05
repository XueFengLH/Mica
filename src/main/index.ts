import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, net } from 'electron'
import { registerIpcHandlers } from './ipc/handlers'
import { registerMicaPrivilegedSchemes, registerMicaProtocolHandlers } from './runtime/protocol'
import { VaultManager } from './vault/vaultManager'

registerMicaPrivilegedSchemes()

let mainWindow: BrowserWindow | null = null

function getConfigPath(): string {
  return path.join(app.getPath('userData'), 'mica-config.json')
}

function readLastVaultPath(): string | null {
  const cfgPath = getConfigPath()
  if (!fs.existsSync(cfgPath)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { lastVaultPath?: string }
    if (parsed.lastVaultPath && fs.existsSync(parsed.lastVaultPath)) {
      return parsed.lastVaultPath
    }
  } catch {
    // Ignore malformed config
  }
  return null
}

function saveLastVaultPath(vaultPath: string): void {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true })
    fs.writeFileSync(getConfigPath(), JSON.stringify({ lastVaultPath: vaultPath }, null, 2))
  } catch {
    // Ignore config write failures
  }
}

function resolveDefaultVaultPath(): string {
  const appPath = app.getAppPath()
  const devSample = path.join(appPath, 'sample-vault')
  if (fs.existsSync(devSample)) return devSample
  const cwdSample = path.join(process.cwd(), 'sample-vault')
  if (fs.existsSync(cwdSample)) return cwdSample
  const fallback = path.join(app.getPath('documents'), 'MicaVault')
  fs.mkdirSync(fallback, { recursive: true })
  return fallback
}

const vaultManager = new VaultManager({
  fetcher: (request) =>
    net.fetch(request, {
      bypassCustomProtocolHandlers: true,
      redirect: 'manual'
    }),
  enableOffscreenExtraction: true,
  onSnapshotChanged: (snapshot) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vault:changed', snapshot)
    }
  },
  onStatsChanged: (stats) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('network:stats', stats)
    }
  }
})

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: '#09090b',
    title: 'Mica — 云母交互式知识库',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(async () => {
  registerMicaProtocolHandlers(vaultManager)

  const initialVault = readLastVaultPath() ?? resolveDefaultVaultPath()
  await vaultManager.open(initialVault)

  registerIpcHandlers({
    vaultManager,
    getMainWindow: () => mainWindow,
    saveLastVaultPath
  })

  createMainWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  void vaultManager.close()
})
