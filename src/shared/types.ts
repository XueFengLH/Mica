export type NetworkMode = 'online-cache' | 'strict-offline' | 'allowlist'

export type DarkModePreference = 'original' | 'dim' | 'smart-dark'

export type DocKind = 'html' | 'jsx' | 'markdown'

export interface TextQuoteSelector {
  type: 'TextQuoteSelector'
  exact: string
  prefix?: string
  suffix?: string
}

export interface AnnotationItem {
  id: string
  color: string
  note?: string
  selector: TextQuoteSelector
  createdAt: string
  updatedAt: string
}

export interface MicaSidecar {
  schemaVersion: 1
  docId: string
  sha256: string
  title?: string
  tags: string[]
  autoFeatures: string[]
  prompt?: string
  sourceModel?: string
  sourceUrl?: string
  darkMode: DarkModePreference
  state: Record<string, string>
  annotations: AnnotationItem[]
  createdAt: string
  updatedAt: string
}

export interface VaultFileNode {
  id: string
  name: string
  relPath: string
  type: 'dir' | DocKind
  docId?: string
  title?: string
  tags?: string[]
  autoFeatures?: string[]
  hasNote?: boolean
  thumbnailUrl?: string
  updatedAt?: string
  children?: VaultFileNode[]
}

export interface VaultDocSummary {
  docId: string
  relPath: string
  name: string
  kind: DocKind
  title: string
  tags: string[]
  autoFeatures: string[]
  prompt?: string
  sourceModel?: string
  darkMode: DarkModePreference
  hasNote: boolean
  thumbnailUrl?: string
  updatedAt: string
}

export interface SearchResultItem {
  docId: string
  relPath: string
  title: string
  kind: DocKind
  snippet: string
  tags: string[]
  score: number
}

export interface BacklinkItem {
  docId: string
  relPath: string
  title: string
  kind: DocKind
}

export interface NetworkEventItem {
  url: string
  status: 'hit' | 'fetched' | 'blocked' | 'error'
  timestamp: number
}

export interface DocNetworkStats {
  cachedHits: number
  fetchedAndCached: number
  blocked: number
  recentEvents: NetworkEventItem[]
}

export interface HeadingItem {
  level: number
  text: string
  index: number
}

export interface DocMetaUpdate {
  title?: string
  tags?: string[]
  prompt?: string
  sourceModel?: string
  sourceUrl?: string
  darkMode?: DarkModePreference
}

export interface VaultSnapshot {
  rootPath: string
  name: string
  tree: VaultFileNode[]
  docs: VaultDocSummary[]
  networkMode: NetworkMode
}

export interface ImportHtmlPayload {
  html: string
  filename?: string
  targetDir?: string
  prompt?: string
  sourceModel?: string
  tags?: string[]
  format?: 'html' | 'jsx' | 'tsx'
}

export interface ExportResult {
  canceled?: boolean
  outputPath?: string
  inlinedCount?: number
  unresolvedUrls?: string[]
  fileCount?: number
}

export interface DocDetailResponse {
  doc: VaultDocSummary
  sidecar: MicaSidecar | null
  markdownContent?: string
  noteContent: string
  backlinks: BacklinkItem[]
}

export interface DocVersionItem {
  version: number
  filename: string
  sha256: string
  createdAt: string
  note?: string
  byteLen: number
}

export interface CacheStats {
  urlCount: number
  fileCount: number
  totalBytes: number
}

export interface GraphNode {
  id: string
  title: string
  relPath: string
  kind: DocKind
  folder: string
  tags: string[]
  thumbnailUrl?: string
  degree: number
}

export interface GraphEdge {
  source: string
  target: string
  kind: 'wikilink' | 'shared-tag'
}

export interface KnowledgeGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

export interface ClipperInfo {
  port: number
  token: string
  endpoint: string
}

export interface UpdateCheckResult {
  currentVersion: string
  latestVersion: string
  hasUpdate: boolean
  releaseUrl: string
  publishedAt?: string
}
