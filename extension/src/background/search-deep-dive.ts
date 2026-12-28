import { disambiguateSearchQuery, type RouterDeps } from '../ai/router';
import { DEFAULT_SEARCH_SUFFIX } from '../shared/constants';
import type { SessionStore, TermTrailDb } from '../shared/db';
import { applySearchQuerySuffix } from '../shared/interaction-prefs';
import type { SwToPanelMessage } from '../shared/models';
import {
  openTermSearchInGroup,
  type TabLike,
  type TabsOrchestratorApi,
} from './tab-group-orchestrator';
import type { TrailEngine } from './trail-engine';

export interface TermSearchDeepDiveDeps {
  db: TermTrailDb;
  sessionStore: SessionStore;
  tabsApi: TabsOrchestratorApi;
  engine: TrailEngine;
  broadcastToPanels?: (msg: SwToPanelMessage) => void;
  invokeWindowNano?: RouterDeps['invokeWindowNano'];
  getSearchSuffix?: () => Promise<string>;
}

export interface TermSearchDeepDiveParams {
  sourceTab: TabLike;
  sourceUrl: string;
  sourceTitle: string;
  term: string;
  contextSnippet: string;
  mode: 'search' | 'direct_ref';
  targetUrl?: string;
  anchorScopeId?: string;
  isMultiTopicFeed?: boolean;
}

export async function runTermSearchDeepDive(
  deps: TermSearchDeepDiveDeps,
  params: TermSearchDeepDiveParams
): Promise<TabLike> {
  const disambig =
    params.mode === 'search'
      ? await disambiguateSearchQuery(
          {
            term: params.term,
            contextSnippet: params.contextSnippet,
            sourceTitle: params.sourceTitle,
          },
          { db: deps.db, invokeWindowNano: deps.invokeWindowNano }
        )
      : {
          searchQuery: params.term,
          groupTitle: undefined,
          disambiguated: false,
        };

  const finalSearchQuery =
    params.mode === 'search'
      ? applySearchQuerySuffix(
          disambig.searchQuery,
          deps.getSearchSuffix
            ? await deps.getSearchSuffix()
            : DEFAULT_SEARCH_SUFFIX
        )
      : params.term;

  return openTermSearchInGroup(
    {
      db: deps.db,
      sessionStore: deps.sessionStore,
      api: deps.tabsApi,
      ensureTrailForSourceTab: (tab, url, title, fallbackTerm, options) =>
        deps.engine.ensureTrailForSourceTab(
          tab,
          url,
          title,
          fallbackTerm,
          options
        ),
      broadcastTrailUpdated: (trailId) =>
        deps.broadcastToPanels?.({ type: 'TRAIL_UPDATED', trailId }),
    },
    {
      sourceTab: params.sourceTab,
      sourceUrl: params.sourceUrl,
      sourceTitle: params.sourceTitle,
      term: params.term,
      searchQuery: finalSearchQuery,
      groupTitle: disambig.disambiguated ? disambig.groupTitle : undefined,
      contextSnippet: params.contextSnippet,
      mode: params.mode,
      targetUrl: params.targetUrl,
      anchorScopeId: params.anchorScopeId,
      isMultiTopicFeed: params.isMultiTopicFeed,
    }
  );
}
