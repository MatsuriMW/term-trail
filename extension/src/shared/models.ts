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
  pageSummary?: string;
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
  scopeToTrail?: Record<string, { trailId: string; nodeId: string }>;
  pendingRedirects?: Record<number, { shortUrl: string; startedAt: number }>;
  activeFocus?: { tabId: number; nodeId: string; enteredAt: number };
  activeFocusByWindow?: Record<
    number,
    { tabId: number; nodeId: string; enteredAt: number }
  >;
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

export interface MasterySnapshot {
  knownTerms: string[];
  blindSpots: TermMasteryEntry[];
  countsByNormalized: Record<string, number>;
}

export interface LocalUsageStats {
  monthKey: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheHits: number;
}

export interface AnchorIdentity {
  canonicalUrl: string;
  title: string;
  scopeId: string;
  isMultiTopicFeed?: boolean;
}

export interface SiteAdapter {
  id: string;
  match(url: URL): boolean;
  shouldActivate?(): boolean;
  getReadableRoots(): Element[];
  observeDynamicContent(onChange: () => void): () => void;
  resolveAnchorIdentity(el: Element): AnchorIdentity;
  extractRichContext(range: Range): string;
  shouldInterceptClick(e: MouseEvent): boolean;
  dispose(): void;
}

export type ContentToSwMessage =
  | {
      type: 'TERM_LOOKUP_REQUEST';
      term: string;
      contextSnippet: string;
      trailContextTerms?: string[];
      explanationDepth?: ExplanationDepth;
      url: string;
      title: string;
    }
  | {
      type: 'DISAMBIGUATE_QUERY';
      term: string;
      contextSnippet: string;
    }
  | {
      type: 'ASK_TRAIL';
      trailId: string;
      question: string;
    }
  | {
      type: 'TERM_NOTE_SAVE';
      term: string;
      contextSnippet: string;
      explanation: string;
      url: string;
      title: string;
      engine?: TermEngine;
      sources?: TermSource[];
      selector?: TextQuoteSelector;
      anchorScopeId?: string;
      isMultiTopicFeed?: boolean;
    }
  | {
      type: 'PAGE_SAVED_LOOKUPS_REQUEST';
      url: string;
      anchorScopeId?: string;
    }
  | {
      type: 'PAGE_SUMMARY_REPORT';
      url: string;
      title: string;
      summary: string;
      anchorScopeId?: string;
    }
  | {
      type: 'MASTERY_GET_SNAPSHOT';
    }
  | {
      type: 'TERM_MASTERY_SET';
      term: string;
      status: 'known' | 'learning';
    }
  | {
      type: 'TERM_SEARCH_OPEN';
      term: string;
      contextSnippet: string;
      sourceUrl: string;
      sourceTitle: string;
      mode: 'search' | 'direct_ref';
      targetUrl?: string;
      anchorScopeId?: string;
      isMultiTopicFeed?: boolean;
      windowId?: number;
    }
  | {
      type: 'LINK_CLICK_INTENT';
      href: string;
      anchorText: string;
      contextSnippet: string;
      sourceUrl: string;
      sourceTitle: string;
      anchorScopeId?: string;
      isMultiTopicFeed?: boolean;
    }
  | {
      type: 'TAKEAWAY_ADD';
      text: string;
      url: string;
    }
  | {
      type: 'OPEN_SIDE_PANEL';
    };

export interface TermLookupResult {
  term: string;
  explanation: string;
  engine: TermEngine;
  sources: TermSource[];
  primaryRefUrl?: string;
  cached: boolean;
  promptPreview?: string;
  fallbackReason?: string;
}

export interface PublicAiPreferences {
  explanationDepth: ExplanationDepth;
  showPromptPreview: boolean;
  fastProvider: LlmProviderKind;
  deepProvider: LlmProviderKind;
}

export interface TermStreamRequest {
  type: 'TERM_STREAM_REQUEST';
  requestId: string;
  term: string;
  contextSnippet: string;
  explanationDepth?: ExplanationDepth;
  url: string;
  title: string;
  anchorScopeId?: string;
  isMultiTopicFeed?: boolean;
}

export interface TermStreamCancelRequest {
  type: 'TERM_STREAM_CANCEL';
  requestId: string;
}

export type NanoBridgeRequest =
  | {
      type: 'NANO_BRIDGE_PROMPT';
      requestId: string;
      systemPrompt: string;
      userPrompt: string;
      responseConstraint?: Record<string, unknown>;
    }
  | {
      type: 'NANO_BRIDGE_SUMMARIZE';
      requestId: string;
      text: string;
      context?: string;
    };

export type TrailChatTurn = {
  role: 'user' | 'assistant';
  content: string;
};

export type TrailChatStreamRequest =
  | {
      type: 'TRAIL_SUMMARY_REQUEST';
      requestId: string;
      trailId: string;
    }
  | {
      type: 'TRAIL_ASK_REQUEST';
      requestId: string;
      trailId: string;
      question: string;
      history?: TrailChatTurn[];
    };

export type NanoBridgeResponse =
  | { type: 'chunk'; requestId: string; delta: string }
  | { type: 'done'; requestId: string; fullText: string }
  | { type: 'error'; requestId: string; message: string };

export type OptionsToSwMessage =
  | {
      type: 'AI_TEST_CONNECTION';
      slot: ModelSlotConfig;
    }
  | {
      type: 'AI_GET_PUBLIC_PREFS';
    };

export type PanelToSwMessage =
  | {
      type: 'PANEL_FOCUS_OR_RESTORE_NODE';
      trailId: string;
      nodeId: string;
      windowId?: number;
    }
  | {
      type: 'PANEL_ADD_TAKEAWAY';
      trailId: string;
      nodeId: string;
      text: string;
    }
  | {
      type: 'PANEL_RENAME_TRAIL';
      trailId: string;
      title: string;
    }
  | {
      type: 'PANEL_TOGGLE_HIGHLIGHTS';
      windowId?: number;
    }
  | {
      type: 'TERM_MASTERY_SET';
      term: string;
      status: 'known' | 'learning';
    }
  | {
      type: 'PDF_FETCH_BYTES';
      url: string;
    }
  | {
      type: 'PANEL_STORE_PAGE_SUMMARY';
      trailId?: string;
      nodeId?: string;
      url: string;
      summary: string;
    };

export type DiagnosticMessage =
  | { type: 'DIAG_SESSION_GET' }
  | {
      type: 'DIAG_SESSION_UPSERT';
      tabId: number;
      trailId: string;
      nodeId: string;
      groupId?: number;
    }
  | { type: 'DIAG_DB_COUNTS' };

export type IncomingSwMessage =
  | ContentToSwMessage
  | PanelToSwMessage
  | OptionsToSwMessage
  | DiagnosticMessage;

export interface SelectionContextResponse {
  ok: boolean;
  contextSnippet: string;
  sourceUrl: string;
  sourceTitle: string;
  anchorScopeId?: string;
  isMultiTopicFeed?: boolean;
}

export type SwToContentMessage =
  | { type: 'TOGGLE_HIGHLIGHTS' }
  | { type: 'SPA_NAVIGATED'; url: string }
  | { type: 'MASTERY_UPDATED' }
  | { type: 'GET_SELECTION_CONTEXT'; selectionText?: string }
  | {
      type: 'SETTINGS_UPDATED';
      hoverPreview?: boolean;
      selectionPopup?: boolean;
      publicAiPrefs?: PublicAiPreferences;
    };

export type StreamPortEvent =
  | { type: 'chunk'; requestId: string; delta: string }
  | {
      type: 'done';
      requestId: string;
      fullText: string;
      engine?: TermEngine;
      sources?: TermSource[];
      cached?: boolean;
      promptPreview?: string;
      fallbackReason?: string;
      usage?: { inputTokens: number; outputTokens: number };
    }
  | { type: 'error'; requestId: string; message: string };

export type SwToPanelMessage =
  | { type: 'TRAIL_UPDATED'; trailId: string }
  | { type: 'ACTIVE_TAB_CHANGED'; tabId: number; windowId?: number; nodeId?: string }
  | { type: 'MASTERY_UPDATED' }
  | { type: 'AI_STATUS_CHANGED'; state: AiAvailability }
  | { type: 'SIDE_PANEL_VISIBILITY'; open: boolean };

export type TermTrailDbTableCounts = {
  trails: number;
  nodes: number;
  edges: number;
  termCache: number;
  termMastery: number;
  usageStats: number;
};
