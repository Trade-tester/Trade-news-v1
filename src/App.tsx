import {
  Activity,
  BarChart3,
  Bell,
  Calendar,
  CandlestickChart,
  Database,
  Menu,
  Moon,
  Radio,
  RefreshCw,
  Sun,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertsAndOpsView } from './components/AlertsAndOpsView';
import { ChartScannerView } from './components/ChartScannerView';
import { HistoricalResearchView } from './components/HistoricalResearchView';
import { IndexIntelligenceView } from './components/IndexIntelligenceView';
import { NewsDetailDrawer } from './components/NewsDetailDrawer';
import { SourcesHealthView } from './components/SourcesHealthView';
import type {
  AlertRecord,
  IndexCode,
  IndexLiveSnapshot,
  LearningDashboardPayload,
  MacroFlowsAndCommodities,
  NewsItem,
  OverviewPayload,
  PriorityLevel,
  SourceHealth,
  SystemMetrics,
} from './types';
import {
  formatIndexLabel,
  formatIstShort,
  formatIstTime,
  formatLatency,
  priorityTextClass,
  sentimentTextClass,
} from './utils/format';

type NavTab = 'overview' | 'indices' | 'scanner' | 'sources' | 'historical' | 'alerts';

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(false);

  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [news, setNews] = useState<NewsItem[]>([]);
  const [sources, setSources] = useState<SourceHealth[]>([]);
  const [snapshots, setSnapshots] = useState<IndexLiveSnapshot[]>([]);
  const [macroFlows, setMacroFlows] = useState<MacroFlowsAndCommodities | null>(null);
  const [liveLearningUpdate, setLiveLearningUpdate] = useState<LearningDashboardPayload | null>(null);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);

  const [selectedNews, setSelectedNews] = useState<NewsItem | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [pollingAll, setPollingAll] = useState(false);
  const [feedPriorityFilter, setFeedPriorityFilter] = useState<PriorityLevel | 'ALL'>('ALL');
  const [feedIndexFilter, setFeedIndexFilter] = useState<IndexCode | 'ALL'>('ALL');
  const [feedRegionFilter, setFeedRegionFilter] = useState<'ALL' | 'INDIA' | 'US_GLOBAL'>('ALL');
  const [toastAlert, setToastAlert] = useState<{ headline: string; priority: PriorityLevel; newsId: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  const fetchOverview = useCallback(async () => {
    try {
      const resp = await fetch('/api/overview');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as OverviewPayload;
      setOverview(data);
      setNews(data.recentNews);
      setSources(data.sources);
      setSnapshots(data.snapshots);
      setMacroFlows(data.macroFlows || null);
      setMetrics(data.metrics);
      setAlerts(data.alerts);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to reach DalalWire backend');
    }
  }, []);

  useEffect(() => {
    void fetchOverview();
  }, [fetchOverview]);

  // Real-time Server-Sent Events subscription
  useEffect(() => {
    const es = new EventSource('/api/stream');

    es.onopen = () => {
      setSseConnected(true);
    };

    es.onerror = () => {
      setSseConnected(false);
    };

    es.addEventListener('system:metrics', (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as SystemMetrics;
      setMetrics(data);
    });

    es.addEventListener('index:quotes', (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as IndexLiveSnapshot[];
      setSnapshots(data);
    });

    es.addEventListener('macro:flows', (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as MacroFlowsAndCommodities;
      setMacroFlows(data);
    });

    es.addEventListener('learning:update', (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as LearningDashboardPayload;
      setLiveLearningUpdate(data);
    });

    es.addEventListener('source:health', (ev) => {
      const updated = JSON.parse((ev as MessageEvent).data) as SourceHealth;
      setSources((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    });

    es.addEventListener('news:new', (ev) => {
      const item = JSON.parse((ev as MessageEvent).data) as NewsItem;
      setNews((prev) => {
        if (prev.some((n) => n.id === item.id)) return prev;
        return [item, ...prev].slice(0, 120);
      });
    });

    es.addEventListener('news:update', (ev) => {
      const updated = JSON.parse((ev as MessageEvent).data) as NewsItem;
      setNews((prev) => {
        const exists = prev.some((n) => n.id === updated.id);
        return exists ? prev.map((n) => (n.id === updated.id ? updated : n)) : [updated, ...prev];
      });
      setSelectedNews((cur) => (cur && cur.id === updated.id ? updated : cur));
    });

    es.addEventListener('news:alert', (ev) => {
      const payload = JSON.parse((ev as MessageEvent).data) as {
        alert: AlertRecord;
        news: NewsItem;
        desktopNotification?: boolean;
      };
      setAlerts((prev) => [payload.alert, ...prev.filter((a) => a.id !== payload.alert.id)].slice(0, 80));
      setToastAlert({
        headline: payload.news.headline,
        priority: payload.news.priority,
        newsId: payload.news.id,
      });
      setTimeout(() => {
        setToastAlert((cur) => (cur?.newsId === payload.news.id ? null : cur));
      }, 9000);

      if (
        payload.desktopNotification &&
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted'
      ) {
        try {
          new Notification(`DalalWire ${payload.news.priority} Alert`, {
            body: `${payload.news.headline} (${payload.news.sourceName})`,
          });
        } catch {
          // Ignore browser restriction in embedded frames
        }
      }
    });

    return () => {
      es.close();
    };
  }, []);

  const handlePollAll = async () => {
    setPollingAll(true);
    try {
      await fetch('/api/sources/poll-all', { method: 'POST' });
      await fetchOverview();
    } finally {
      setPollingAll(false);
    }
  };

  const indexSentimentSummary = useMemo(() => {
    const compute = (code: IndexCode) => {
      const matching = news.filter((n) => n.affectedIndices.includes(code)).slice(0, 20);
      if (matching.length === 0) return 'Uncertain';
      let bull = 0;
      let bear = 0;
      for (const m of matching) {
        const dir = m.indexImpacts[code]?.direction || m.sentiment;
        if (dir === 'Bullish') bull += 1;
        else if (dir === 'Bearish') bear += 1;
      }
      if (bull > bear + 1) return 'Bullish';
      if (bear > bull + 1) return 'Bearish';
      if (bull > 0 && bear > 0) return 'Mixed';
      return 'Neutral';
    };
    return {
      NIFTY_50: compute('NIFTY_50'),
      BANK_NIFTY: compute('BANK_NIFTY'),
      SENSEX: compute('SENSEX'),
    };
  }, [news]);

  const getItemRegion = useCallback((item: NewsItem): 'INDIA' | 'US_GLOBAL' => {
    if (item.marketRegion) return item.marketRegion;
    return item.sourceCategory === 'official_india' ||
      item.sourceCategory === 'indian_financial' ||
      item.sourceId === 'yahoo-india-indices'
      ? 'INDIA'
      : 'US_GLOBAL';
  }, []);

  const filteredLiveFeed = useMemo(() => {
    return news.filter((item) => {
      if (feedPriorityFilter !== 'ALL' && item.priority !== feedPriorityFilter) return false;
      if (feedIndexFilter !== 'ALL' && !item.affectedIndices.includes(feedIndexFilter)) return false;
      if (feedRegionFilter !== 'ALL' && getItemRegion(item) !== feedRegionFilter) return false;
      return true;
    });
  }, [news, feedPriorityFilter, feedIndexFilter, feedRegionFilter, getItemRegion]);

  const criticalAndHigh = useMemo(
    () => news.filter((n) => n.priority === 'CRITICAL' || n.priority === 'HIGH').slice(0, 6),
    [news],
  );

  const indianNiftyNews = useMemo(() => {
    const base = overview?.indianNiftyNews || [];
    const liveMatches = news.filter(
      (n) => getItemRegion(n) === 'INDIA' && n.affectedIndices.includes('NIFTY_50') && n.priority !== 'LOW',
    );
    const merged = new Map<string, NewsItem>();
    for (const item of [...base, ...liveMatches]) {
      if (!merged.has(item.id)) merged.set(item.id, item);
    }
    return Array.from(merged.values()).slice(0, 6);
  }, [overview?.indianNiftyNews, news, getItemRegion]);

  const usNiftyNews = useMemo(() => {
    const base = overview?.usNiftyNews || [];
    const liveMatches = news.filter(
      (n) => getItemRegion(n) === 'US_GLOBAL' && n.affectedIndices.includes('NIFTY_50') && n.priority !== 'LOW',
    );
    const merged = new Map<string, NewsItem>();
    for (const item of [...base, ...liveMatches]) {
      if (!merged.has(item.id)) merged.set(item.id, item);
    }
    return Array.from(merged.values()).slice(0, 6);
  }, [overview?.usNiftyNews, news, getItemRegion]);

  const navItems: Array<{ id: NavTab; label: string; icon: typeof Activity }> = [
    { id: 'overview', label: 'Live Overview', icon: Activity },
    { id: 'indices', label: 'Index Intelligence', icon: BarChart3 },
    { id: 'scanner', label: 'Chart Scanner & Time Machine', icon: CandlestickChart },
    { id: 'sources', label: 'Source Health', icon: Radio },
    { id: 'historical', label: 'Historical & Learning', icon: Database },
    { id: 'alerts', label: 'Alerts & Operations', icon: Bell },
  ];

  const tabTitles: Record<NavTab, string> = {
    overview: 'Live Intelligence Overview',
    indices: 'NIFTY 50, BANK NIFTY & SENSEX Intelligence',
    scanner: 'NSE Live Chart Scanner, Option Screener & Time Machine',
    sources: 'Source Connectors & Detection Latency',
    historical: 'Historical Research & Accuracy Evaluation',
    alerts: 'Alert Delivery, Acceptance Tests & Deployment',
  };

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-60 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
          <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
            DalalWire
          </span>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white"
            aria-label="Close navigation"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setMobileNavOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 dark:bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 text-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-slate-500 dark:text-slate-400">Live Stream</span>
            <span className={`flex items-center gap-1.5 font-medium ${sseConnected ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${sseConnected ? 'bg-emerald-600' : 'bg-amber-600'}`} />
              {sseConnected ? 'Connected' : 'Reconnecting'}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span>Stage B Engine</span>
            <span className="font-mono-num text-emerald-700 dark:text-emerald-400">
              {metrics?.stageBMode === 'gemini' ? 'gemini-4-hydrogen (free)' : 'deterministic'}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span>Active Feeds</span>
            <span className="font-mono-num text-slate-700 dark:text-slate-300">
              {metrics ? `${metrics.healthySourcesCount}/${sources.length}` : '—'}
            </span>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb/Title Left — Action Right */}
        <header className="sticky top-0 z-30 h-14 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
            <h1 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
              {tabTitles[activeTab]}
            </h1>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="p-2 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Toggle dark theme"
              title="Toggle light/dark mode"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              disabled={pollingAll}
              onClick={() => void handlePollAll()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-blue-600 text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${pollingAll ? 'animate-spin' : ''}`} />
              {pollingAll ? 'Polling Feeds...' : 'Poll All Sources'}
            </button>
          </div>
        </header>

        {/* Live Toast Alert Banner */}
        {toastAlert && (
          <div className="bg-slate-900 dark:bg-blue-950 text-white px-6 py-2.5 text-xs flex items-center justify-between gap-4 border-b border-slate-800">
            <button
              type="button"
              onClick={() => {
                const match = news.find((n) => n.id === toastAlert.newsId);
                if (match) setSelectedNews(match);
              }}
              className="text-left truncate hover:underline cursor-pointer"
            >
              <span className="font-semibold mr-2">LIVE {toastAlert.priority} ALERT:</span>
              {toastAlert.headline}
            </button>
            <button
              type="button"
              onClick={() => setToastAlert(null)}
              className="text-slate-400 hover:text-white shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto space-y-6">
          {loadError && (
            <div className="p-4 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
              Connection issue: {loadError}
            </div>
          )}

          {activeTab === 'overview' && (
            <>
              {/* Index Quotes + Sentiment Strip */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {(['NIFTY_50', 'BANK_NIFTY', 'SENSEX'] as IndexCode[]).map((code) => {
                  const snap = snapshots.find((s) => s.index === code);
                  const stance = indexSentimentSummary[code];
                  return (
                    <div
                      key={code}
                      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-2"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-900 dark:text-white">{formatIndexLabel(code)}</span>
                        <span className="font-mono-num text-slate-500 dark:text-slate-400">
                          {snap?.marketStatus || 'Polling'}
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-mono-num text-2xl font-semibold text-slate-900 dark:text-white">
                          {snap?.lastPrice !== null && snap?.lastPrice !== undefined
                            ? snap.lastPrice.toLocaleString('en-IN', { maximumFractionDigits: 2 })
                            : '—'}
                        </span>
                        {snap?.changePct !== null && snap?.changePct !== undefined && (
                          <span
                            className={`font-mono-num text-xs font-medium ${
                              snap.changePct >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                            }`}
                          >
                            {snap.changePct >= 0 ? '+' : ''}
                            {snap.changePct}%
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                        <span>
                          News Tone:{' '}
                          <span className={sentimentTextClass(stance as NewsItem['sentiment'])}>{stance}</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveTab('indices')}
                          className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          Inspect
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Measured Latency & Collector Health Strip */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-xs">
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Collector Service</div>
                  <div className="font-medium text-emerald-700 dark:text-emerald-400 mt-1">
                    {metrics?.collectorRunning ? 'Running Continuously' : 'Stopped'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Articles Stored</div>
                  <div className="font-mono-num text-base font-semibold text-slate-900 dark:text-white mt-0.5">
                    {metrics?.totalArticles ?? 0}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Critical / High</div>
                  <div className="font-mono-num text-base font-semibold text-slate-900 dark:text-white mt-0.5">
                    {metrics ? `${metrics.criticalCount} / ${metrics.highCount}` : '0 / 0'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Avg Detection Delay</div>
                  <div className="font-mono-num text-base font-semibold text-slate-900 dark:text-white mt-0.5">
                    {formatLatency(metrics?.avgDetectionDelayMs ?? null)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Stage A Classify</div>
                  <div className="font-mono-num text-base font-semibold text-slate-900 dark:text-white mt-0.5">
                    {formatLatency(metrics?.avgStageALatencyMs ?? null)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Stage B Queue</div>
                  <div className="font-mono-num text-base font-semibold text-slate-900 dark:text-white mt-0.5">
                    {metrics?.stageBQueueDepth ?? 0} pending
                  </div>
                </div>
              </div>

              {/* Foreign Inflows/Outflows (FII/DII) & Commodities/Crude Macro Check */}
              {macroFlows && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                          Foreign Inflows &amp; Outflows (FII / FPI &amp; DII)
                        </h2>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          NSE Cash Activity {macroFlows.fiiDiiDate ? `(${macroFlows.fiiDiiDate})` : ''}
                        </p>
                      </div>
                      <span
                        className={`text-xs font-semibold font-mono-num ${
                          macroFlows.flowVerdict.startsWith('Supportive')
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : macroFlows.flowVerdict.startsWith('Headwind')
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {macroFlows.flowVerdict}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-3 text-xs pt-1">
                      <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800">
                        <div className="text-slate-500 dark:text-slate-400">FII / FPI Net</div>
                        <div
                          className={`font-mono-num text-sm font-semibold mt-0.5 ${
                            (macroFlows.fiiFlow?.netValueCr ?? 0) >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {macroFlows.fiiFlow
                            ? `${macroFlows.fiiFlow.netValueCr >= 0 ? '+' : ''}₹${macroFlows.fiiFlow.netValueCr.toLocaleString('en-IN')} Cr`
                            : '—'}
                        </div>
                        {macroFlows.fiiFlow && (
                          <div className="font-mono-num text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                            B {macroFlows.fiiFlow.buyValueCr.toLocaleString('en-IN')} / S {macroFlows.fiiFlow.sellValueCr.toLocaleString('en-IN')}
                          </div>
                        )}
                      </div>

                      <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800">
                        <div className="text-slate-500 dark:text-slate-400">DII Net</div>
                        <div
                          className={`font-mono-num text-sm font-semibold mt-0.5 ${
                            (macroFlows.diiFlow?.netValueCr ?? 0) >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {macroFlows.diiFlow
                            ? `${macroFlows.diiFlow.netValueCr >= 0 ? '+' : ''}₹${macroFlows.diiFlow.netValueCr.toLocaleString('en-IN')} Cr`
                            : '—'}
                        </div>
                        {macroFlows.diiFlow && (
                          <div className="font-mono-num text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                            B {macroFlows.diiFlow.buyValueCr.toLocaleString('en-IN')} / S {macroFlows.diiFlow.sellValueCr.toLocaleString('en-IN')}
                          </div>
                        )}
                      </div>

                      <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800">
                        <div className="text-slate-500 dark:text-slate-400">Combined Net</div>
                        <div
                          className={`font-mono-num text-sm font-semibold mt-0.5 ${
                            (macroFlows.combinedNetCr ?? 0) >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {macroFlows.combinedNetCr !== null
                            ? `${macroFlows.combinedNetCr >= 0 ? '+' : ''}₹${macroFlows.combinedNetCr.toLocaleString('en-IN')} Cr`
                            : '—'}
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">FII + DII Cash</div>
                      </div>
                    </div>

                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                      {macroFlows.flowSummary}
                    </p>

                    {macroFlows.flowNews.length > 0 && (
                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
                        <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          Verified FII / FPI Flow News
                        </div>
                        {macroFlows.flowNews.slice(0, 2).map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setSelectedNews(item)}
                            className="w-full text-left text-xs text-slate-800 dark:text-slate-200 hover:underline truncate cursor-pointer block"
                          >
                            <span className={priorityTextClass(item.priority)}>{item.priority}</span>
                            {' · '}
                            {item.headline}
                          </button>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                          Commodities, Crude Oil &amp; FX Macro Checks
                        </h2>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          Brent, WTI, Gold, USD/INR, Dollar Index &amp; US 10Y Treasury Yield
                        </p>
                      </div>
                      <span
                        className={`text-xs font-semibold font-mono-num ${
                          macroFlows.crudeVerdict.startsWith('Supportive')
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : macroFlows.crudeVerdict.startsWith('Headwind')
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        Crude: {macroFlows.crudeVerdict}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs pt-1">
                      {macroFlows.commodities.map((q) => (
                        <div
                          key={q.id}
                          title={q.impactNote}
                          className="p-2.5 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800"
                        >
                          <div className="flex items-center justify-between gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                            <span className="truncate">{q.name}</span>
                            <span
                              className={
                                q.niftyImpact === 'Supportive'
                                  ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                  : q.niftyImpact === 'Headwind'
                                    ? 'text-red-700 dark:text-red-400 font-medium'
                                    : 'text-slate-500'
                              }
                            >
                              {q.niftyImpact}
                            </span>
                          </div>
                          <div className="mt-1 flex items-baseline justify-between gap-1 font-mono-num">
                            <span className="font-semibold text-slate-900 dark:text-white">
                              {q.price !== null
                                ? `${q.unit === '₹' ? '₹' : q.unit.startsWith('$') ? '$' : ''}${q.price}${q.unit === '%' ? '%' : ''}`
                                : '—'}
                            </span>
                            {q.changePct !== null && (
                              <span
                                className={`text-[11px] font-medium ${
                                  q.changePct >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                                }`}
                              >
                                {q.changePct >= 0 ? '+' : ''}
                                {q.changePct}%
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>

                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                      {macroFlows.crudeSummary}
                    </p>

                    {macroFlows.commodityNews.length > 0 && (
                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
                        <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          Verified Crude &amp; Commodity News
                        </div>
                        {macroFlows.commodityNews.slice(0, 2).map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setSelectedNews(item)}
                            className="w-full text-left text-xs text-slate-800 dark:text-slate-200 hover:underline truncate cursor-pointer block"
                          >
                            <span className={priorityTextClass(item.priority)}>{item.priority}</span>
                            {' · '}
                            {item.headline}
                          </button>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {/* Main 2-Column Workspace: Live Feed (left 2/3) + Critical/Global/Events (right 1/3) */}
              <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 items-start">
                {/* Live Chronological News Feed */}
                <section className="xl:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
                  <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Live Financial News Feed ({filteredLiveFeed.length})
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Auto-updates via server stream. Click any headline for Stage A/B evidence and index transmission.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <select
                        value={feedRegionFilter}
                        onChange={(e) => setFeedRegionFilter(e.target.value as 'ALL' | 'INDIA' | 'US_GLOBAL')}
                        className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="ALL">All Regions (IN + US)</option>
                        <option value="INDIA">Indian News</option>
                        <option value="US_GLOBAL">American / US News</option>
                      </select>
                      <select
                        value={feedPriorityFilter}
                        onChange={(e) => setFeedPriorityFilter(e.target.value as PriorityLevel | 'ALL')}
                        className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="ALL">All Priorities</option>
                        <option value="CRITICAL">CRITICAL</option>
                        <option value="HIGH">HIGH</option>
                        <option value="MEDIUM">MEDIUM</option>
                        <option value="LOW">LOW</option>
                      </select>
                      <select
                        value={feedIndexFilter}
                        onChange={(e) => setFeedIndexFilter(e.target.value as IndexCode | 'ALL')}
                        className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="ALL">All Indices</option>
                        <option value="NIFTY_50">NIFTY 50</option>
                        <option value="BANK_NIFTY">BANK NIFTY</option>
                        <option value="SENSEX">SENSEX</option>
                      </select>
                    </div>
                  </div>

                  {filteredLiveFeed.length === 0 ? (
                    <div className="py-16 px-6 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
                      <div>Collecting initial live articles from NSE, RBI, SEBI, Moneycontrol, Economic Times, Mint, and global feeds...</div>
                      <button
                        type="button"
                        onClick={() => void handlePollAll()}
                        className="px-3.5 py-2 rounded bg-slate-900 dark:bg-blue-600 text-white font-medium cursor-pointer"
                      >
                        Poll Feeds Now
                      </button>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredLiveFeed.slice(0, 60).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setSelectedNews(item)}
                          className="w-full text-left px-5 py-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors cursor-pointer space-y-1.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className={priorityTextClass(item.priority)}>{item.priority}</span>
                              <span aria-hidden="true">·</span>
                              <span className={sentimentTextClass(item.sentiment)}>{item.sentiment}</span>
                              <span aria-hidden="true">·</span>
                              <span>{item.affectedIndices.map(formatIndexLabel).join(', ')}</span>
                              <span aria-hidden="true">·</span>
                              <span>{item.analysisStatus}</span>
                            </div>
                            <span className="font-mono-num">
                              Pub {item.publishedAtReliable ? formatIstShort(item.publishedAt) : 'N/A'} · Det {formatIstShort(item.firstDetectedAt)} · Delay {formatLatency(item.detectionDelayMs)}
                            </span>
                          </div>
                          <div className="text-sm font-medium text-slate-900 dark:text-white leading-snug">
                            {item.headline}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-slate-700 dark:text-slate-200">
                              [{getItemRegion(item) === 'INDIA' ? 'India' : 'US / Global'}]
                            </span>
                            <span className="text-slate-700 dark:text-slate-300 font-medium">{item.sourceName}</span>
                            <span aria-hidden="true">·</span>
                            <span>{item.category}</span>
                            {item.corroboratedBy.length > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-emerald-700 dark:text-emerald-400">
                                  Corroborated by {item.corroboratedBy.length} other source(s)
                                </span>
                              </>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                {/* Right Column: Critical/High Highlights + Global Macro + Upcoming Events */}
                <div className="space-y-6">
                  <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Critical & High-Priority Developments
                    </h2>
                    {criticalAndHigh.length === 0 ? (
                      <div className="text-xs text-slate-500 dark:text-slate-400 py-3">
                        No CRITICAL or HIGH events detected yet in active buffer.
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-slate-800">
                        {criticalAndHigh.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setSelectedNews(item)}
                            className="w-full text-left py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/40 px-1.5 -mx-1.5 rounded cursor-pointer space-y-1"
                          >
                            <div className="flex items-center justify-between text-xs">
                              <span className={priorityTextClass(item.priority)}>
                                {item.priority} · {item.sentiment}
                              </span>
                              <span className="font-mono-num text-slate-500">{formatIstShort(item.firstDetectedAt)}</span>
                            </div>
                            <div className="text-xs font-medium text-slate-900 dark:text-white leading-snug">
                              {item.headline}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Indian News Affecting NIFTY 50
                      </h2>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Verified domestic policy, RBI, SEBI, FII/DII, and large-cap catalysts
                      </p>
                    </div>
                    {indianNiftyNews.length === 0 ? (
                      <div className="text-xs text-slate-500 dark:text-slate-400 py-3">
                        Polling RBI, SEBI, NSE, Moneycontrol, ET Markets, and Livemint...
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-slate-800">
                        {indianNiftyNews.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setSelectedNews(item)}
                            className="w-full text-left py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/40 px-1.5 -mx-1.5 rounded cursor-pointer space-y-1"
                          >
                            <div className="text-xs flex items-center justify-between gap-2">
                              <span className={priorityTextClass(item.priority)}>
                                {item.priority} · <span className={sentimentTextClass(item.sentiment)}>{item.sentiment}</span>
                              </span>
                              <span className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                                {item.analysisStatus} · {formatIstShort(item.firstDetectedAt)}
                              </span>
                            </div>
                            <div className="text-xs font-medium text-slate-900 dark:text-white leading-snug">
                              {item.headline}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {item.sourceName}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        American (US) News Affecting NIFTY 50
                      </h2>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Verified US Fed, Treasury yield, Wall Street, tariff, and global macro drivers
                      </p>
                    </div>
                    {usNiftyNews.length === 0 ? (
                      <div className="text-xs text-slate-500 dark:text-slate-400 py-3">
                        Polling US Federal Reserve, CNBC Finance, CNBC World, and Macro feeds...
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-slate-800">
                        {usNiftyNews.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setSelectedNews(item)}
                            className="w-full text-left py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/40 px-1.5 -mx-1.5 rounded cursor-pointer space-y-1"
                          >
                            <div className="text-xs flex items-center justify-between gap-2">
                              <span className={priorityTextClass(item.priority)}>
                                {item.priority} · <span className={sentimentTextClass(item.sentiment)}>{item.sentiment}</span>
                              </span>
                              <span className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                                {item.analysisStatus} · {formatIstShort(item.firstDetectedAt)}
                              </span>
                            </div>
                            <div className="text-xs font-medium text-slate-900 dark:text-white leading-snug">
                              {item.headline}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {item.sourceName}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Calendar className="w-4 h-4 text-slate-500" />
                      Upcoming Economic & Policy Events
                    </h2>
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {(overview?.events || []).map((evt) => (
                        <div key={evt.id} className="py-2.5 text-xs space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className={priorityTextClass(evt.importance)}>
                              {evt.importance} · {evt.country}
                            </span>
                            <span className="font-mono-num text-slate-500 dark:text-slate-400">
                              {formatIstTime(evt.scheduledAt)}
                            </span>
                          </div>
                          <div className="font-medium text-slate-900 dark:text-white">{evt.title}</div>
                          <div className="text-slate-500 dark:text-slate-400">{evt.notes}</div>
                        </div>
                      ))}
                    </div>
                  </section>
                </div>
              </div>
            </>
          )}

          {activeTab === 'indices' && (
            <IndexIntelligenceView
              news={news}
              snapshots={snapshots}
              onSelectNews={(item) => setSelectedNews(item)}
            />
          )}

          {activeTab === 'scanner' && (
            <ChartScannerView liveLearningUpdate={liveLearningUpdate} />
          )}

          {activeTab === 'sources' && (
            <SourcesHealthView
              sources={sources}
              unavailableSources={overview?.unavailableSources || []}
              onRefreshData={fetchOverview}
            />
          )}

          {activeTab === 'historical' && overview && (
            <HistoricalResearchView
              sources={sources}
              initialEvaluation={overview.evaluation}
              onSelectNews={(item) => setSelectedNews(item)}
            />
          )}

          {activeTab === 'alerts' && overview && (
            <AlertsAndOpsView
              settings={overview.settings}
              priorityRules={overview.priorityRules}
              alerts={alerts}
              latestTestRun={overview.latestTestRun}
              onRefreshData={fetchOverview}
            />
          )}
        </main>
      </div>

      <NewsDetailDrawer item={selectedNews} onClose={() => setSelectedNews(null)} />
    </div>
  );
}
