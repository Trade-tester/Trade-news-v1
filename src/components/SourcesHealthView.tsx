import { Pause, Play, RefreshCw } from 'lucide-react';
import { Fragment, useState } from 'react';
import type { DocumentedUnavailableSource, SourceHealth } from '../types';
import { formatIstShort, formatLatency, sourceStatusTextClass } from '../utils/format';

interface SourcesHealthViewProps {
  sources: SourceHealth[];
  unavailableSources: DocumentedUnavailableSource[];
  onRefreshData: () => Promise<void>;
}

const CATEGORY_LABEL: Record<string, string> = {
  official_india: 'Official Indian Exchange / Regulator',
  indian_financial: 'Indian Financial Wire',
  international: 'International Macro & Policy',
  global_markets: 'Global Markets & Commodities',
};

export function SourcesHealthView({ sources, unavailableSources, onRefreshData }: SourcesHealthViewProps) {
  const [busySource, setBusySource] = useState<string | null>(null);
  const [pollFeedback, setPollFeedback] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const handlePollOne = async (id: string) => {
    setBusySource(id);
    setPollFeedback(null);
    try {
      const resp = await fetch(`/api/sources/${id}/poll`, { method: 'POST' });
      const data = await resp.json();
      setPollFeedback(`${data.source?.name || id}: ${data.result?.statusText || 'Polled'}`);
      await onRefreshData();
    } catch {
      setPollFeedback(`Failed to poll ${id}`);
    } finally {
      setBusySource(null);
    }
  };

  const handleToggle = async (s: SourceHealth) => {
    setBusySource(s.id);
    try {
      await fetch(`/api/sources/${s.id}/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !s.enabled }),
      });
      await onRefreshData();
    } finally {
      setBusySource(null);
    }
  };

  const healthyCount = sources.filter((s) => s.status === 'healthy' && s.enabled).length;
  const degradedCount = sources.filter((s) => s.status === 'degraded' && s.enabled).length;
  const failedCount = sources.filter((s) => s.status === 'failed' && s.enabled).length;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Active Healthy Sources</div>
          <div className="font-mono-num text-2xl font-semibold text-emerald-700 dark:text-emerald-400 mt-1">
            {healthyCount} / {sources.length}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Degraded / Backoff</div>
          <div className="font-mono-num text-2xl font-semibold text-amber-700 dark:text-amber-400 mt-1">
            {degradedCount}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Failed Connectors</div>
          <div className="font-mono-num text-2xl font-semibold text-red-700 dark:text-red-400 mt-1">
            {failedCount}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Total Collected Items</div>
          <div className="font-mono-num text-2xl font-semibold text-slate-900 dark:text-white mt-1">
            {sources.reduce((acc, s) => acc + s.articlesCollected, 0)}
          </div>
        </div>
      </div>

      {pollFeedback && (
        <div className="text-xs px-4 py-2.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
          {pollFeedback}
        </div>
      )}

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Independent Source Connectors</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Each connector polls on an isolated schedule with conditional ETag/Last-Modified requests and bounded retry backoff.
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-3 px-4 font-medium">Source</th>
                <th className="py-3 px-3 font-medium">Status</th>
                <th className="py-3 px-3 font-medium text-right">Interval</th>
                <th className="py-3 px-3 font-medium text-right">Last Update</th>
                <th className="py-3 px-3 font-medium text-right">Avg Delay</th>
                <th className="py-3 px-3 font-medium text-right">Collected</th>
                <th className="py-3 px-4 font-medium text-right">Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {sources.map((s) => {
                const isExpanded = expandedId === s.id;
                return (
                  <Fragment key={s.id}>
                    <tr
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : s.id)}
                          className="text-left cursor-pointer"
                        >
                          <div className="font-medium text-slate-900 dark:text-white">{s.name}</div>
                          <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                            {CATEGORY_LABEL[s.category]} · {s.method.toUpperCase()} · {s.rateLimitStatus}
                          </div>
                        </button>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className={sourceStatusTextClass(s.status)}>
                          {s.status.charAt(0).toUpperCase() + s.status.slice(1)}
                        </span>
                        {s.lastError && (
                          <div className="text-red-600 dark:text-red-400 max-w-[180px] truncate mt-0.5" title={s.lastError}>
                            {s.lastError}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num text-slate-700 dark:text-slate-300">
                        {s.pollingIntervalSec}s
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num text-slate-700 dark:text-slate-300">
                        {formatIstShort(s.lastSuccessAt)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num text-slate-700 dark:text-slate-300">
                        {formatLatency(s.avgDetectionDelayMs)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num text-slate-900 dark:text-white font-medium">
                        {s.articlesCollected}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busySource === s.id || !s.enabled}
                            onClick={() => void handlePollOne(s.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                            title="Poll source immediately"
                          >
                            <RefreshCw className={`w-3 h-3 ${busySource === s.id ? 'animate-spin' : ''}`} />
                            Poll
                          </button>
                          <button
                            type="button"
                            disabled={busySource === s.id}
                            onClick={() => void handleToggle(s)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            title={s.enabled ? 'Pause connector' : 'Resume connector'}
                          >
                            {s.enabled ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                            {s.enabled ? 'Pause' : 'Resume'}
                          </button>
                        </div>
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr className="bg-slate-50/70 dark:bg-slate-800/30">
                        <td colSpan={7} className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300 space-y-1">
                          <div><span className="font-medium text-slate-800 dark:text-slate-200">Endpoint:</span> <span className="font-mono-num break-all">{s.url}</span></div>
                          <div><span className="font-medium text-slate-800 dark:text-slate-200">Access & Latency:</span> Free Public Access · {s.realtimeStatus} · Last HTTP RTT: {s.lastResponseTimeMs ?? '—'}ms</div>
                          <div><span className="font-medium text-slate-800 dark:text-slate-200">Legal Storage Scope:</span> {s.legalStorageNote}</div>
                          <div><span className="font-medium text-slate-800 dark:text-slate-200">Known Limitations:</span> {s.limitations}</div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Documented Restricted / Non-Free Sources (Never Bypassed)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Sources without free real-time feeds or protected by anti-bot / paywall controls are explicitly documented with legitimate alternatives.
          </p>
        </div>
        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {unavailableSources.map((u) => (
            <div key={u.name} className="px-5 py-3.5 text-xs space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-900 dark:text-white">{u.name}</span>
                <span className="text-amber-700 dark:text-amber-400 font-medium">{u.testedStatus}</span>
              </div>
              <div className="text-slate-600 dark:text-slate-300">Constraint: {u.reason}</div>
              <div className="text-slate-500 dark:text-slate-400">Legitimate Alternative: {u.alternative}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
