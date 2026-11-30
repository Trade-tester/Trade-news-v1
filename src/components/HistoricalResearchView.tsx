import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { HistoricalEvaluationSummary, IndexCode, NewsItem, PriorityLevel, SentimentDirection, SourceHealth } from '../types';
import {
  formatIndexLabel,
  formatIstTime,
  formatLatency,
  priorityTextClass,
  sentimentTextClass,
} from '../utils/format';

interface HistoricalResearchViewProps {
  sources: SourceHealth[];
  initialEvaluation: HistoricalEvaluationSummary;
  onSelectNews: (item: NewsItem) => void;
}

export function HistoricalResearchView({ sources, initialEvaluation, onSelectNews }: HistoricalResearchViewProps) {
  const [search, setSearch] = useState('');
  const [indexFilter, setIndexFilter] = useState<IndexCode | 'ALL'>('ALL');
  const [priorityFilter, setPriorityFilter] = useState<PriorityLevel | 'ALL'>('ALL');
  const [sentimentFilter, setSentimentFilter] = useState<SentimentDirection | 'ALL'>('ALL');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [items, setItems] = useState<NewsItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [evaluation, setEvaluation] = useState<HistoricalEvaluationSummary>(initialEvaluation);

  const runSearch = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '100' });
      if (search.trim()) params.set('search', search.trim());
      if (indexFilter !== 'ALL') params.set('index', indexFilter);
      if (priorityFilter !== 'ALL') params.set('priority', priorityFilter);
      if (sentimentFilter !== 'ALL') params.set('sentiment', sentimentFilter);
      if (sourceFilter !== 'ALL') params.set('sourceId', sourceFilter);
      if (dateFrom) params.set('dateFrom', dateFrom);

      const [newsRes, evalRes] = await Promise.all([
        fetch(`/api/news?${params.toString()}`),
        fetch('/api/historical/evaluation'),
      ]);
      const newsData = await newsRes.json();
      const evalData = await evalRes.json();
      setItems(newsData.items || []);
      setTotal(newsData.total || 0);
      setEvaluation(evalData);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void runSearch();
  }, [indexFilter, priorityFilter, sentimentFilter, sourceFilter, dateFrom]);

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Historical Learning & Look-Ahead-Safe Market Evaluation
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {evaluation.disclaimer}
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div>
            <div className="text-slate-500 dark:text-slate-400">Evaluated Pairs</div>
            <div className="font-mono-num text-lg font-semibold text-slate-900 dark:text-white mt-0.5">
              {evaluation.totalEvaluated}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Directional Matches</div>
            <div className="font-mono-num text-lg font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
              {evaluation.directionalMatchCount}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">False Bullish</div>
            <div className="font-mono-num text-lg font-semibold text-red-700 dark:text-red-400 mt-0.5">
              {evaluation.falseBullishCount}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">False Bearish</div>
            <div className="font-mono-num text-lg font-semibold text-red-700 dark:text-red-400 mt-0.5">
              {evaluation.falseBearishCount}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Volatility-Only</div>
            <div className="font-mono-num text-lg font-semibold text-amber-700 dark:text-amber-400 mt-0.5">
              {evaluation.volatilityOnlyCount}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Insufficient Window</div>
            <div className="font-mono-num text-lg font-semibold text-slate-600 dark:text-slate-300 mt-0.5">
              {evaluation.insufficientDataCount}
            </div>
          </div>
        </div>

        {evaluation.byCategory.length > 0 && (
          <div className="overflow-x-auto pt-2 border-t border-slate-100 dark:border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-2 pr-4 font-medium">Category</th>
                  <th className="py-2 px-3 font-medium text-right">Articles</th>
                  <th className="py-2 px-3 font-medium text-right">Matched</th>
                  <th className="py-2 px-3 font-medium text-right">Volatility-Only</th>
                  <th className="py-2 pl-3 font-medium text-right">Awaiting Market Window</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {evaluation.byCategory.map((c) => (
                  <tr key={c.category}>
                    <td className="py-2 pr-4 text-slate-800 dark:text-slate-200">{c.category}</td>
                    <td className="py-2 px-3 text-right font-mono-num">{c.total}</td>
                    <td className="py-2 px-3 text-right font-mono-num text-emerald-700 dark:text-emerald-400">{c.matched}</td>
                    <td className="py-2 px-3 text-right font-mono-num text-amber-700 dark:text-amber-400">{c.volatilityOnly}</td>
                    <td className="py-2 pl-3 text-right font-mono-num text-slate-500 dark:text-slate-400">{c.insufficientData}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            SQLite Historical News Archive ({total} matching)
          </h2>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch();
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search headline or keyword..."
                className="pl-8 pr-3 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
              />
            </div>
            <select
              value={indexFilter}
              onChange={(e) => setIndexFilter(e.target.value as IndexCode | 'ALL')}
              className="px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100"
            >
              <option value="ALL">All Indices</option>
              <option value="NIFTY_50">NIFTY 50</option>
              <option value="BANK_NIFTY">BANK NIFTY</option>
              <option value="SENSEX">SENSEX</option>
            </select>
            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as PriorityLevel | 'ALL')}
              className="px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100"
            >
              <option value="ALL">All Priorities</option>
              <option value="CRITICAL">CRITICAL</option>
              <option value="HIGH">HIGH</option>
              <option value="MEDIUM">MEDIUM</option>
              <option value="LOW">LOW</option>
            </select>
            <select
              value={sentimentFilter}
              onChange={(e) => setSentimentFilter(e.target.value as SentimentDirection | 'ALL')}
              className="px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100"
            >
              <option value="ALL">All Sentiments</option>
              <option value="Bullish">Bullish</option>
              <option value="Bearish">Bearish</option>
              <option value="Mixed">Mixed</option>
              <option value="Neutral">Neutral</option>
            </select>
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 max-w-[170px]"
            >
              <option value="ALL">All Sources</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100"
            />
            <button
              type="submit"
              className="px-3 py-1.5 text-xs font-medium rounded bg-slate-900 dark:bg-blue-600 text-white hover:bg-slate-800 dark:hover:bg-blue-500 cursor-pointer"
            >
              Filter
            </button>
          </form>
        </div>

        {loading ? (
          <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">Querying SQLite archive...</div>
        ) : items.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
            No stored articles match the active filters.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectNews(item)}
                className="w-full text-left py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 px-2 -mx-2 rounded transition-colors cursor-pointer space-y-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <div className="flex items-center gap-2">
                    <span className={priorityTextClass(item.priority)}>{item.priority}</span>
                    <span aria-hidden="true">·</span>
                    <span className={sentimentTextClass(item.sentiment)}>{item.sentiment}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.affectedIndices.map(formatIndexLabel).join(', ')}</span>
                  </div>
                  <span className="font-mono-num">
                    Detected {formatIstTime(item.firstDetectedAt)} · Delay {formatLatency(item.detectionDelayMs)}
                  </span>
                </div>
                <div className="text-sm font-medium text-slate-900 dark:text-white">{item.headline}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {item.sourceName} · {item.analysisStatus} · Confidence: {item.confidenceLabel}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
