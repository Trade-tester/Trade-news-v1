import { BellRing, CheckCircle2, Download, Play, ShieldCheck, XCircle } from 'lucide-react';
import { useState } from 'react';
import type {
  AcceptanceTestResult,
  AlertRecord,
  AlertSettings,
  IndexCode,
  PriorityLevel,
  PriorityRulesConfig,
} from '../types';
import { formatIstTime, formatLatency, priorityTextClass } from '../utils/format';

interface AlertsAndOpsViewProps {
  settings: AlertSettings;
  priorityRules: PriorityRulesConfig;
  alerts: AlertRecord[];
  latestTestRun: { id: string; ranAt: string; results: AcceptanceTestResult[] } | null;
  onRefreshData: () => Promise<void>;
}

const ALL_INDICES: IndexCode[] = ['NIFTY_50', 'BANK_NIFTY', 'SENSEX'];

export function AlertsAndOpsView({
  settings,
  priorityRules,
  alerts,
  latestTestRun,
  onRefreshData,
}: AlertsAndOpsViewProps) {
  const [minPriority, setMinPriority] = useState<PriorityLevel>(settings.minPriority);
  const [indexPreferences, setIndexPreferences] = useState<IndexCode[]>(settings.indexPreferences);
  const [minIntervalSec, setMinIntervalSec] = useState(settings.minIntervalSec);
  const [quietHoursEnabled, setQuietHoursEnabled] = useState(settings.quietHoursEnabled);
  const [quietStartIst, setQuietStartIst] = useState(settings.quietStartIst);
  const [quietEndIst, setQuietEndIst] = useState(settings.quietEndIst);
  const [allowCriticalInQuietHours, setAllowCriticalInQuietHours] = useState(settings.allowCriticalInQuietHours);
  const [desktopEnabled, setDesktopEnabled] = useState(settings.desktopNotificationsEnabled);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [criticalKwText, setCriticalKwText] = useState(priorityRules.criticalKeywords.join(', '));
  const [highKwText, setHighKwText] = useState(priorityRules.highKeywords.join(', '));

  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; detail: string } | null>(null);
  const [runningTests, setRunningTests] = useState(false);
  const [testRun, setTestRun] = useState(latestTestRun);
  const [bundle, setBundle] = useState<{
    pythonCollector: string;
    systemdService: string;
    dockerCompose: string;
    readme: string;
  } | null>(null);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveMessage(null);
    const resp = await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        alertSettings: {
          minPriority,
          indexPreferences,
          minIntervalSec,
          quietHoursEnabled,
          quietStartIst,
          quietEndIst,
          allowCriticalInQuietHours,
          desktopNotificationsEnabled: desktopEnabled,
          ...(webhookUrl.trim() ? { webhookUrl: webhookUrl.trim() } : {}),
        },
        priorityRules: {
          criticalKeywords: criticalKwText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          highKeywords: highKwText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        },
      }),
    });
    if (resp.ok) {
      setWebhookUrl('');
      setSaveMessage('Alert preferences and priority rules saved on server.');
      await onRefreshData();
    } else {
      setSaveMessage('Failed to save settings.');
    }
  };

  const handleTestLiveAlert = async () => {
    setTestResult(null);
    const resp = await fetch('/api/alerts/test-desktop', { method: 'POST' });
    const data = await resp.json();
    setTestResult(data);
    await onRefreshData();
  };

  const handleRequestDesktopPermission = async () => {
    if (typeof Notification !== 'undefined') {
      const perm = await Notification.requestPermission();
      setSaveMessage(`Browser desktop notification permission: ${perm}`);
    }
  };

  const handleRunAcceptanceTests = async () => {
    setRunningTests(true);
    try {
      const resp = await fetch('/api/tests/run', { method: 'POST' });
      const data = await resp.json();
      setTestRun(data);
      await onRefreshData();
    } finally {
      setRunningTests(false);
    }
  };

  const handleLoadBundle = async () => {
    const resp = await fetch('/api/deployment/bundle');
    const data = await resp.json();
    setBundle(data);
  };

  const handleBackupDb = async () => {
    const resp = await fetch('/api/backup', { method: 'POST' });
    const data = await resp.json();
    setBackupMessage(data.ok ? `SQLite backup created: ${data.backupFile}` : `Backup failed: ${data.error}`);
  };

  const toggleIndex = (code: IndexCode) => {
    setIndexPreferences((prev) =>
      prev.includes(code) ? (prev.length > 1 ? prev.filter((i) => i !== code) : prev) : [...prev, code],
    );
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Dashboard, Desktop & Webhook Preferences */}
        <form
          onSubmit={handleSaveSettings}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Dashboard, Desktop & Webhook Alert Settings
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Instant SSE dashboard delivery, browser notifications, and optional HTTPS webhook relay.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block text-slate-600 dark:text-slate-300 mb-1">Minimum Alert Priority</label>
              <select
                value={minPriority}
                onChange={(e) => setMinPriority(e.target.value as PriorityLevel)}
                className="w-full px-3 py-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="CRITICAL">CRITICAL only</option>
                <option value="HIGH">HIGH & CRITICAL</option>
                <option value="MEDIUM">MEDIUM, HIGH & CRITICAL</option>
                <option value="LOW">All Priorities</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-600 dark:text-slate-300 mb-1">
                Min Interval Between Non-Critical Webhooks (sec)
              </label>
              <input
                type="number"
                min={0}
                max={3600}
                value={minIntervalSec}
                onChange={(e) => setMinIntervalSec(Number(e.target.value))}
                className="w-full px-3 py-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-num"
              />
            </div>
          </div>

          <div className="text-xs">
            <div className="text-slate-600 dark:text-slate-300 mb-1.5">Monitored Indices</div>
            <div className="flex flex-wrap gap-2">
              {ALL_INDICES.map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => toggleIndex(code)}
                  className={`px-3 py-1.5 rounded border text-xs font-medium cursor-pointer transition-colors ${
                    indexPreferences.includes(code)
                      ? 'bg-slate-900 dark:bg-blue-600 text-white border-slate-900 dark:border-blue-600'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {code.replace('_', ' ')}
                </button>
              ))}
            </div>
          </div>

          <div className="border-t border-slate-100 dark:border-slate-800 pt-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={quietHoursEnabled}
                  onChange={(e) => setQuietHoursEnabled(e.target.checked)}
                />
                Quiet Hours (IST)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="time"
                  value={quietStartIst}
                  onChange={(e) => setQuietStartIst(e.target.value)}
                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-num"
                />
                <span>to</span>
                <input
                  type="time"
                  value={quietEndIst}
                  onChange={(e) => setQuietEndIst(e.target.value)}
                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-num"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowCriticalInQuietHours}
                  onChange={(e) => setAllowCriticalInQuietHours(e.target.checked)}
                />
                Always deliver CRITICAL during quiet hours
              </label>
              <button
                type="button"
                onClick={() => void handleRequestDesktopPermission()}
                className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
              >
                Enable Browser Desktop Alerts
              </button>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={desktopEnabled}
                onChange={(e) => setDesktopEnabled(e.target.checked)}
              />
              Push desktop notification on live alerts
            </label>
          </div>

          <div className="text-xs">
            <label className="block text-slate-600 dark:text-slate-300 mb-1">
              Optional HTTPS Webhook / Email Relay {settings.hasWebhookUrl ? `(Saved: ${settings.webhookUrlMasked})` : ''}
            </label>
            <input
              type="url"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://..."
              className="w-full px-3 py-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-num"
            />
          </div>

          <div className="border-t border-slate-100 dark:border-slate-800 pt-3 space-y-2 text-xs">
            <div>
              <label className="block text-slate-600 dark:text-slate-300 mb-1">
                Configurable CRITICAL Keywords (comma-separated)
              </label>
              <textarea
                rows={2}
                value={criticalKwText}
                onChange={(e) => setCriticalKwText(e.target.value)}
                className="w-full px-3 py-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </div>
            <div>
              <label className="block text-slate-600 dark:text-slate-300 mb-1">
                Configurable HIGH Keywords (comma-separated)
              </label>
              <textarea
                rows={2}
                value={highKwText}
                onChange={(e) => setHighKwText(e.target.value)}
                className="w-full px-3 py-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium rounded bg-slate-900 dark:bg-blue-600 text-white hover:bg-slate-800 dark:hover:bg-blue-500 cursor-pointer"
            >
              Save Alert Settings
            </button>
            <button
              type="button"
              onClick={() => void handleTestLiveAlert()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <BellRing className="w-3.5 h-3.5" />
              Send Test Live Alert
            </button>
          </div>

          {saveMessage && <div className="text-xs text-emerald-700 dark:text-emerald-400">{saveMessage}</div>}
          {testResult && (
            <div className={`text-xs ${testResult.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
              {testResult.detail}
            </div>
          )}
        </form>

        {/* Reports, Acceptance Tests & Always-On Bundle */}
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  PDF Intelligence Reports & Database Backup
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Export structured Daily/Weekly PDF briefings or snapshot SQLite persistence.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <a
                href="/api/reports/pdf?range=daily"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                Daily PDF Report
              </a>
              <a
                href="/api/reports/pdf?range=weekly"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                Weekly PDF Report
              </a>
              <button
                type="button"
                onClick={() => void handleBackupDb()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Backup SQLite Now
              </button>
              <button
                type="button"
                onClick={() => void handleLoadBundle()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                View 24/7 Local & VPS Scripts
              </button>
            </div>
            {backupMessage && <div className="text-xs text-emerald-700 dark:text-emerald-400">{backupMessage}</div>}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-blue-600" />
                  Live Acceptance Verification Suite (Tests 1–10)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Executes live source probes, latency measurements, deduplication, and isolation tests against running backend.
                </p>
              </div>
              <button
                type="button"
                disabled={runningTests}
                onClick={() => void handleRunAcceptanceTests()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded bg-slate-900 dark:bg-blue-600 text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                {runningTests ? 'Running Tests...' : 'Run All Tests'}
              </button>
            </div>

            {!testRun ? (
              <div className="text-xs text-slate-500 dark:text-slate-400 py-4">
                Click "Run All Tests" to generate an actual measured verification report.
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Last executed: <span className="font-mono-num">{formatIstTime(testRun.ranAt)}</span> · Passed:{' '}
                  <span className="font-mono-num font-semibold text-slate-900 dark:text-white">
                    {testRun.results.filter((r) => r.passed).length}/{testRun.results.length}
                  </span>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {testRun.results.map((r) => (
                    <div key={r.id} className="py-2 text-xs space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-900 dark:text-white flex items-center gap-1.5">
                          {r.passed ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                          )}
                          {r.name}
                        </span>
                        <span className="font-mono-num text-slate-600 dark:text-slate-300 text-right">{r.measuredValue}</span>
                      </div>
                      <div className="text-slate-500 dark:text-slate-400 pl-5">{r.details}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {bundle && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Always-On Local Machine & Optional VPS Deployment Scripts
            </h2>
            <button type="button" onClick={() => setBundle(null)} className="text-xs text-slate-500 hover:text-slate-900 cursor-pointer">
              Hide
            </button>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            For 24/7 alerts while your browser is closed, the host machine must stay powered on and online (or run on a small Mumbai VPS). Below are ready-to-run deployment artifacts:
          </p>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
            <div>
              <div className="font-semibold mb-1.5">Standalone Python Collector (collector_service.py)</div>
              <pre className="p-3 rounded bg-slate-950 text-slate-100 overflow-x-auto max-h-64 font-mono-num text-[11px]">
                {bundle.pythonCollector}
              </pre>
            </div>
            <div className="space-y-4">
              <div>
                <div className="font-semibold mb-1.5">Linux Auto-Start Service (/etc/systemd/system/dalalwire.service)</div>
                <pre className="p-3 rounded bg-slate-950 text-slate-100 overflow-x-auto font-mono-num text-[11px]">
                  {bundle.systemdService}
                </pre>
              </div>
              <div>
                <div className="font-semibold mb-1.5">Deployment Notes</div>
                <pre className="p-3 rounded bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 overflow-x-auto whitespace-pre-wrap text-[11px]">
                  {bundle.readme}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Alert Delivery Log */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Alert Dispatch & Audit Log ({alerts.length})
          </h2>
        </div>
        {alerts.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No alerts dispatched yet. High and Critical developments matching your index preferences appear here immediately.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Time (IST)</th>
                  <th className="py-2.5 px-3 font-medium">Channel</th>
                  <th className="py-2.5 px-3 font-medium">Priority</th>
                  <th className="py-2.5 px-3 font-medium">Headline</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {alerts.slice(0, 40).map((a) => (
                  <tr key={a.id}>
                    <td className="py-2.5 px-4 font-mono-num whitespace-nowrap text-slate-500 dark:text-slate-400">
                      {formatIstTime(a.sentAt)}
                    </td>
                    <td className="py-2.5 px-3 uppercase font-mono-num text-slate-700 dark:text-slate-300">{a.channel}</td>
                    <td className="py-2.5 px-3">
                      <span className={priorityTextClass(a.priority)}>{a.priority}</span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-900 dark:text-white max-w-md truncate">{a.headline}</td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                      {a.status} — {a.reason}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono-num text-slate-600 dark:text-slate-300">
                      {formatLatency(a.deliveryLatencyMs)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
