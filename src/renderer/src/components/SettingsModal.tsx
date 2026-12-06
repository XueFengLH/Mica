import React, { useEffect, useState } from 'react'
import { Check, Copy, ExternalLink, Eye, EyeOff, Globe, Keyboard, RefreshCw, Settings, Trash2, X } from 'lucide-react'
import type { CacheStats, ClipperInfo, NetworkMode } from '../../../shared/types'
import { useVaultStore } from '../store/useVaultStore'

interface SettingsModalProps {
  open: boolean
  onClose: () => void
}

const APP_VERSION = '0.4.0'

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose }) => {
  const snapshot = useVaultStore((s) => s.snapshot)
  const setNetworkMode = useVaultStore((s) => s.setNetworkMode)
  const setInfoMessage = useVaultStore((s) => s.setInfoMessage)

  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null)
  const [clipperInfo, setClipperInfo] = useState<ClipperInfo | null>(null)
  const [showToken, setShowToken] = useState(false)
  const [copiedField, setCopiedField] = useState<string | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateState, setUpdateState] = useState<{
    kind: 'up-to-date' | 'available' | 'error'
    message: string
    releaseUrl?: string
  } | null>(null)
  const [currentVersion, setCurrentVersion] = useState(APP_VERSION)

  useEffect(() => {
    if (!open) return
    void window.mica.getCacheStats().then(setCacheStats).catch(() => {})
    void window.mica.getClipperInfo().then(setClipperInfo).catch(() => {})
    setUpdateState(null)
  }, [open])

  if (!open) return null

  const networkMode = snapshot?.networkMode ?? 'online-cache'

  const copyText = (field: string, value: string) => {
    void navigator.clipboard.writeText(value).then(() => {
      setCopiedField(field)
      setTimeout(() => setCopiedField(null), 1600)
    })
  }

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true)
    setUpdateState(null)
    try {
      const res = await window.mica.checkLatestRelease()
      setCurrentVersion(res.currentVersion)
      if (!res.hasUpdate) {
        setUpdateState({
          kind: 'up-to-date',
          message: `当前已是最新版本 v${res.currentVersion}`
        })
      } else {
        setUpdateState({
          kind: 'available',
          message: `发现新版本 v${res.latestVersion}，可前往 GitHub Releases 下载`,
          releaseUrl: res.releaseUrl
        })
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      setUpdateState({
        kind: 'error',
        message: `检查更新失败：${reason}`
      })
    } finally {
      setCheckingUpdate(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#1c1c21] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-zinc-100">Mica 设置与扩展中心</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto p-5 text-xs">
          {/* 1. Network & Cache */}
          <section className="space-y-2.5">
            <div className="flex items-center gap-1.5 font-medium text-zinc-200">
              <Globe className="h-3.5 w-3.5 text-amber-400" />
              <span>网络策略与离线资产缓存</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-[#121215] p-1">
              {(
                [
                  ['online-cache', '联网并缓存'],
                  ['strict-offline', '严格离线'],
                  ['allowlist', '仅白名单']
                ] as [NetworkMode, string][]
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => void setNetworkMode(mode)}
                  className={`rounded-md py-1.5 text-xs transition ${
                    networkMode === mode
                      ? 'bg-amber-400 font-semibold text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {cacheStats && (
              <div className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#16161a] px-3 py-2 text-zinc-300">
                <span>
                  当前 Vault 已离线固化 {cacheStats.fileCount} 个外部资产 · 共{' '}
                  {formatSize(cacheStats.totalBytes)}
                </span>
                {cacheStats.fileCount > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      const next = await window.mica.clearAssetCache()
                      setCacheStats(next)
                      setInfoMessage('已清空本地离线资产缓存')
                    }}
                    className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/15"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>清理缓存</span>
                  </button>
                )}
              </div>
            )}
          </section>

          {/* 2. Web Clipper */}
          <section className="space-y-2.5 border-t border-white/[0.06] pt-4">
            <div className="font-medium text-zinc-200">
              Web Clipper 浏览器一键采集（Claude / Gemini / ChatGPT）
            </div>
            <p className="leading-relaxed text-zinc-400">
              在 Edge / Chrome 打开 <code className="rounded bg-white/[0.06] px-1 text-zinc-200">edge://extensions</code> 开启开发者模式，加载项目内的{' '}
              <code className="rounded bg-white/[0.06] px-1 text-amber-300">extensions/mica-clipper</code> 目录后填入以下配置：
            </p>
            {clipperInfo && (
              <div className="space-y-2 rounded-lg border border-white/[0.06] bg-[#16161a] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">本地端口</span>
                  <div className="flex items-center gap-1.5">
                    <code className="rounded bg-[#121215] px-2 py-0.5 font-mono text-zinc-100">
                      {clipperInfo.port}
                    </code>
                    <button
                      type="button"
                      onClick={() => copyText('port', String(clipperInfo.port))}
                      className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                    >
                      {copiedField === 'port' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">授权 Token</span>
                  <div className="flex items-center gap-1">
                    <code className="max-w-[260px] truncate rounded bg-[#121215] px-2 py-0.5 font-mono text-zinc-100">
                      {showToken ? clipperInfo.token : '••••••••••••••••••••••••'}
                    </code>
                    <button
                      type="button"
                      onClick={() => setShowToken((v) => !v)}
                      className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                    >
                      {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => copyText('token', clipperInfo.token)}
                      className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                    >
                      {copiedField === 'token' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* 3. Shortcuts & Version */}
          <section className="space-y-2.5 border-t border-white/[0.06] pt-4">
            <div className="flex items-center gap-1.5 font-medium text-zinc-200">
              <Keyboard className="h-3.5 w-3.5 text-amber-400" />
              <span>常用快捷键与版本</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 text-[11px] text-zinc-300">
              <div className="flex justify-between rounded bg-[#16161a] px-2.5 py-1.5">
                <span>全局搜索 / 语法过滤</span>
                <kbd className="text-zinc-400">Ctrl+K</kbd>
              </div>
              <div className="flex justify-between rounded bg-[#16161a] px-2.5 py-1.5">
                <span>粘贴源码入库</span>
                <kbd className="text-zinc-400">Ctrl+Shift+V</kbd>
              </div>
              <div className="flex justify-between rounded bg-[#16161a] px-2.5 py-1.5">
                <span>知识库画廊</span>
                <kbd className="text-zinc-400">Ctrl+G</kbd>
              </div>
              <div className="flex justify-between rounded bg-[#16161a] px-2.5 py-1.5">
                <span>折叠 / 展开侧边栏</span>
                <kbd className="text-zinc-400">Ctrl+B</kbd>
              </div>
            </div>

            <div className="flex items-center justify-between pt-2">
              <span className="text-zinc-400">
                当前版本：<strong className="text-zinc-200">Mica v{currentVersion}</strong>
              </span>
              <button
                type="button"
                disabled={checkingUpdate}
                onClick={() => void handleCheckUpdate()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.08] px-3 py-1.5 text-[11.5px] text-zinc-200 hover:bg-white/[0.14] disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${checkingUpdate ? 'animate-spin' : ''}`} />
                <span>检查最新版本</span>
              </button>
            </div>
            {updateState && (
              <div
                className={`flex items-center justify-between gap-2 rounded-lg bg-[#16161a] px-3 py-2 text-[11.5px] ${
                  updateState.kind === 'up-to-date'
                    ? 'text-emerald-400'
                    : updateState.kind === 'available'
                      ? 'text-amber-300'
                      : 'text-rose-300'
                }`}
              >
                <span className="break-all">{updateState.message}</span>
                {updateState.kind === 'available' && updateState.releaseUrl && (
                  <button
                    type="button"
                    onClick={() => void window.mica.openExternalUrl(updateState.releaseUrl!)}
                    className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-400/15 px-2 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-400/25"
                  >
                    <span>前往 GitHub 下载</span>
                    <ExternalLink className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
export default SettingsModal
