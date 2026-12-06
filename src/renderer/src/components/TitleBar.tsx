import React, { useEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  ChevronDown,
  Code2,
  Copy,
  FilePlus2,
  FolderOpen,
  LayoutGrid,
  Minus,
  Network,
  PanelLeft,
  Plus,
  Search,
  Settings,
  Square,
  Workflow,
  X
} from 'lucide-react'

interface TitleBarProps {
  vaultName: string
  sidebarVisible: boolean
  onToggleSidebar: () => void
  onOpenVaultDialog: () => void
  onOpenGallery: () => void
  onOpenGraph: () => void
  onOpenCanvas: () => void
  onOpenSearchModal: () => void
  onOpenPasteModal: () => void
  onImportFilesDialog: () => void
  onOpenSettingsModal: () => void
}

export const TitleBar: React.FC<TitleBarProps> = ({
  vaultName,
  sidebarVisible,
  onToggleSidebar,
  onOpenVaultDialog,
  onOpenGallery,
  onOpenGraph,
  onOpenCanvas,
  onOpenSearchModal,
  onOpenPasteModal,
  onImportFilesDialog,
  onOpenSettingsModal
}) => {
  const [isMaximized, setIsMaximized] = useState(false)
  const [showAddMenu, setShowAddMenu] = useState(false)
  const addMenuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const win = getCurrentWindow()
    let unlisten: (() => void) | null = null

    void win
      .isMaximized()
      .then(setIsMaximized)
      .catch(() => {})

    void win
      .onResized(() => {
        void win
          .isMaximized()
          .then(setIsMaximized)
          .catch(() => {})
      })
      .then((fn) => {
        unlisten = fn
      })
      .catch(() => {})

    return () => {
      if (unlisten) unlisten()
    }
  }, [])

  useEffect(() => {
    if (!showAddMenu) return
    const onDocClick = (e: MouseEvent) => {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setShowAddMenu(false)
      }
    }
    window.addEventListener('mousedown', onDocClick)
    return () => window.removeEventListener('mousedown', onDocClick)
  }, [showAddMenu])

  const handleMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement
    if (target.closest('button, input, [data-no-drag="true"]')) return
    void getCurrentWindow().startDragging()
  }

  const handleDoubleClick = (e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement
    if (target.closest('button, input, [data-no-drag="true"]')) return
    void getCurrentWindow().toggleMaximize()
  }

  return (
    <header
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDoubleClick}
      className="flex h-[38px] w-full shrink-0 select-none items-center justify-between border-b border-white/[0.06] bg-[#121215] pl-3 text-zinc-300"
    >
      {/* Left: Brand + Vault switcher + Sidebar/Gallery toggles */}
      <div className="flex min-w-0 items-center gap-1">
        <div className="flex items-center gap-2 pr-1">
          <div className="flex h-5 w-5 items-center justify-center rounded-[5px] bg-gradient-to-br from-amber-400 to-orange-500 shadow-xs">
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M8 1.5L14 8L8 14.5L2 8L8 1.5Z"
                fill="#121215"
              />
            </svg>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenVaultDialog}
          data-no-drag="true"
          title="切换或打开本地 Vault 文件夹"
          className="flex max-w-[160px] items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.06]"
        >
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400/85" />
          <span className="truncate">{vaultName}</span>
          <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
        </button>

        <button
          type="button"
          onClick={onOpenSettingsModal}
          data-no-drag="true"
          title="设置与 Web Clipper"
          className="mr-0.5 rounded-md p-1.5 text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
        >
          <Settings className="h-3.5 w-3.5" />
        </button>

        <div className="mx-1 h-3.5 w-px bg-white/[0.08]" />

        <button
          type="button"
          onClick={onToggleSidebar}
          data-no-drag="true"
          title={sidebarVisible ? '隐藏侧边栏 (Ctrl+B)' : '展开侧边栏 (Ctrl+B)'}
          className={`rounded-md p-1.5 transition ${
            sidebarVisible
              ? 'text-zinc-300 hover:bg-white/[0.06]'
              : 'text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200'
          }`}
        >
          <PanelLeft className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onOpenGallery}
          data-no-drag="true"
          title="知识库画廊 (Ctrl+G)"
          className="rounded-md p-1.5 text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
        >
          <LayoutGrid className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onOpenGraph}
          data-no-drag="true"
          title="双链知识图谱"
          className="rounded-md p-1.5 text-zinc-400 transition hover:bg-white/[0.06] hover:text-amber-300"
        >
          <Network className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onOpenCanvas}
          data-no-drag="true"
          title="无限白板路线图"
          className="rounded-md p-1.5 text-zinc-400 transition hover:bg-white/[0.06] hover:text-amber-300"
        >
          <Workflow className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Center: Floating Command Search Pill */}
      <div className="flex flex-1 items-center justify-center px-4">
        <button
          type="button"
          onClick={onOpenSearchModal}
          data-no-drag="true"
          className="flex h-[26px] w-full max-w-[300px] items-center gap-2 rounded-md border border-white/[0.06] bg-white/[0.04] px-2.5 text-xs text-zinc-400 transition hover:border-white/[0.12] hover:bg-white/[0.07] hover:text-zinc-200"
        >
          <Search className="h-3 w-3 shrink-0 text-zinc-500" />
          <span className="flex-1 truncate text-left text-[11.5px]">搜索文档、笔记...</span>
          <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-normal text-zinc-500">
            Ctrl K
          </kbd>
        </button>
      </div>

      {/* Right: + Import menu + Native-feel Window Controls */}
      <div className="flex h-full items-center">
        <div ref={addMenuRef} className="relative mr-1" data-no-drag="true">
          <button
            type="button"
            onClick={() => setShowAddMenu((v) => !v)}
            title="新建或导入资料"
            className="flex h-7 items-center gap-1 rounded-md px-2 text-xs text-zinc-300 transition hover:bg-white/[0.07] hover:text-zinc-100"
          >
            <Plus className="h-3.5 w-3.5 text-amber-400" />
            <span className="hidden text-[11.5px] sm:inline">导入</span>
          </button>

          {showAddMenu && (
            <div className="absolute top-full right-0 z-50 mt-1.5 w-52 rounded-xl border border-white/[0.09] bg-[#1c1c21] p-1.5 shadow-2xl">
              <button
                type="button"
                onClick={() => {
                  setShowAddMenu(false)
                  onOpenPasteModal()
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-zinc-200 transition hover:bg-white/[0.07]"
              >
                <Code2 className="h-3.5 w-3.5 text-amber-400" />
                <div className="flex-1">
                  <div className="font-medium">粘贴源码入库</div>
                  <div className="text-[10px] text-zinc-500">HTML / React TSX · Ctrl+Shift+V</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddMenu(false)
                  onImportFilesDialog()
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-zinc-200 transition hover:bg-white/[0.07]"
              >
                <FilePlus2 className="h-3.5 w-3.5 text-sky-400" />
                <div className="flex-1">
                  <div className="font-medium">选择本地文件...</div>
                  <div className="text-[10px] text-zinc-500">.html / .jsx / .tsx / .md</div>
                </div>
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenSettingsModal}
          data-no-drag="true"
          title="设置与 Web Clipper"
          className="mr-0.5 rounded-md p-1.5 text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
        >
          <Settings className="h-3.5 w-3.5" />
        </button>

        <div className="mx-1 h-3.5 w-px bg-white/[0.08]" />

        {/* Window Controls */}
        <button
          type="button"
          data-no-drag="true"
          onClick={() => void getCurrentWindow().minimize()}
          aria-label="最小化"
          className="flex h-full w-11 items-center justify-center text-zinc-400 transition hover:bg-white/[0.07] hover:text-zinc-100"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          data-no-drag="true"
          onClick={() => void getCurrentWindow().toggleMaximize()}
          aria-label={isMaximized ? '还原' : '最大化'}
          className="flex h-full w-11 items-center justify-center text-zinc-400 transition hover:bg-white/[0.07] hover:text-zinc-100"
        >
          {isMaximized ? <Copy className="h-3 w-3" /> : <Square className="h-3 w-3" />}
        </button>

        <button
          type="button"
          data-no-drag="true"
          onClick={() => void getCurrentWindow().close()}
          aria-label="关闭"
          className="flex h-full w-11 items-center justify-center text-zinc-400 transition hover:bg-rose-600 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  )
}
