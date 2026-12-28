export type TriggerKind =
  | 'term_search'
  | 'term_ref'
  | 'hyperlink'
  | 'same_tab_nav';

export type AiAvailability =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable';

export type ExplanationDepth = 'plain' | 'technical';
export type TermEngine = 'gemini_nano' | 'wiki_mdn' | 'byok';
export type TabGroupColor = chrome.tabGroups.TabGroup['color'];

export interface ThoughtTrail {
  id: string;
  title: string;
  rootNodeId: string;
  activeGroupId?: number;
  color: TabGroupColor;
  status: 'active' | 'archived';
  createdAt: number;
  updatedAt: number;
}

export interface TextQuoteSelector {
  type: 'TextQuoteSelector';
  exact: string;
  prefix: string;
  suffix: string;
}

export interface TermSource {
  label: string;
  url: string;
}

export interface TermLookup {
  id: string;
  term: string;
  contextSnippet: string;
  explanation: string;
  engine: TermEngine;
  selector?: TextQuoteSelector;
  sources?: TermSource[];
  timestamp: number;
}

export interface TrailNode {
  id: string;
  trailId: string;
  url: string;
  normalizedUrl: string;
  title: string;
  favicon?: string;
  tabId?: number;
  dwellMs: number;
  isSearchHub: boolean;
  lookups: TermLookup[];
  keyTakeaways: string[];
  anchorScopeId?: string;
  createdAt: number;
  lastActiveAt: number;
}

export interface TrailEdge {
  id: string;
  trailId: string;
  fromNodeId: string;
  toNodeId: string;
  trigger: TriggerKind;
  term?: string;
  contextSnippet?: string;
  searchQuery?: string;
  createdAt: number;
}

export interface PendingIntent {
  id: string;
  sourceTabId: number;
  sourceNodeId: string;
  trailId: string;
  trigger: TriggerKind;
  expectedUrl?: string;
  preboundTabId?: number;
  term?: string;
  searchQuery?: string;
  contextSnippet?: string;
  createdAt: number;
  expiresAt: number;
}

export interface SessionHotState {
  tabToNode: Record<number, { trailId: string; nodeId: string }>;
  groupToTrail: Record<number, string>;
  activeFocus?: { tabId: number; nodeId: string; enteredAt: number };
  pendingIntents: PendingIntent[];
}

export type LlmProviderKind =
  | 'builtin_nano'
  | 'openai_compatible'
  | 'anthropic'
  | 'gemini'
  | 'ollama'
  | 'wiki_mdn';

export interface ModelSlotConfig {
  provider: LlmProviderKind;
  baseUrl?: string;
  model: string;
  apiKey?: string;
  maxTokens?: number;
}

export interface AiSettings {
  fastSlot: ModelSlotConfig;
  deepSlot: ModelSlotConfig;
  explanationDepth: ExplanationDepth;
  showPromptPreview: boolean;
}

export interface TermCacheEntry {
  cacheKey: string;
  term: string;
  contextHash: string;
  trailContextHash: string;
  depth: ExplanationDepth;
  explanation: string;
  engine: TermEngine;
  sources?: TermSource[];
  createdAt: number;
  expiresAt: number;
}

export interface TermMasteryEntry {
  term: string;
  normalizedTerm: string;
  lookupCount: number;
  status: 'learning' | 'known';
  lastLookedUpAt: number;
}

export interface LocalUsageStats {
  monthKey: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheHits: number;
}

export interface SiteAdapter {
  id: string;
  match(url: URL): boolean;
  getReadableRoots(): Element[];
  observeDynamicContent(onChange: () => void): () => void;
  resolveAnchorIdentity(el: Element): {
    canonicalUrl: string;
    title: string;
    scopeId: string;
  };
  extractRichContext(range: Range): string;
  shouldInterceptClick(e: MouseEvent): boolean;
  dispose(): void;
}

export type ContentToSwMessage =
  | { type: 'OPEN_SIDE_PANEL' };

export type M0DiagnosticMessage =
  | { type: 'M0_SESSION_GET' }
  | {
      type: 'M0_SESSION_UPSERT';
      tabId: number;
      trailId: string;
      nodeId: string;
      groupId?: number;
    }
  | { type: 'M0_DB_COUNTS' };

export type IncomingSwMessage = ContentToSwMessage | M0DiagnosticMessage;

export type SwToContentMessage =
  | { type: 'TOGGLE_HIGHLIGHTS' }
  | { type: 'RUN_HIGHLIGHT_DEMO' }
  | { type: 'SPA_NAVIGATED'; url: string };

export type SwToPanelMessage =
  | { type: 'TRAIL_UPDATED'; trailId: string }
  | { type: 'ACTIVE_TAB_CHANGED'; tabId: number; nodeId?: string }
  | { type: 'SIDE_PANEL_VISIBILITY'; open: boolean };

export type TermTrailDbTableCounts = {
  trails: number;
  nodes: number;
  edges: number;
  termCache: number;
  termMastery: number;
  usageStats: number;
};
