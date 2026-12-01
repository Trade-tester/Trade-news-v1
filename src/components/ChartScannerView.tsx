import {
  Activity,
  Brain,
  CheckCircle2,
  Clock,
  Database,
  Gauge,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Target,
  TrendingDown,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ChartScannerResult,
  JournalTradeRecord,
  LearningDashboardPayload,
  OhlcBar,
  ScannerIndexCode,
  ScannerTimeframe,
  ScreenerRow,
  TradeExitCategory,
} from '../types';
import { formatIstShort } from '../utils/format';

interface ChartScannerViewProps {
  liveLearningUpdate: LearningDashboardPayload | null;
}

function formatNum(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  return val.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function formatBarIstTime(unixSec: number, timeframe: ScannerTimeframe): string {
  const istMs = (unixSec + 19800) * 1000;
  const d = new Date(istMs);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  const day = String(d.getUTCDate()).padStart(2, '0');
  return timeframe === '60m' ? `${day} ${mon} ${hh}:${mm}` : `${day} ${mon} ${hh}:${mm}`;
}

export function ChartScannerView({ liveLearningUpdate }: ChartScannerViewProps) {
  const [selectedIndex, setSelectedIndex] = useState<ScannerIndexCode>('NIFTY_50');
  const [timeframe, setTimeframe] = useState<ScannerTimeframe>('15m');

  const [scanResult, setScanResult] = useState<ChartScannerResult | null>(null);
  const [screenerRows, setScreenerRows] = useState<ScreenerRow[]>([]);
  const [learning, setLearning] = useState<LearningDashboardPayload | null>(null);

  const [loadingScan, setLoadingScan] = useState(true);
  const [loadingScreener, setLoadingScreener] = useState(true);
  const [scanError, setScanError] = useState<string | null>(null);

  const [showEma9, setShowEma9] = useState(true);
  const [showEma21, setShowEma21] = useState(true);
  const [showVwap, setShowVwap] = useState(true);
  const [showSupertrend, setShowSupertrend] = useState(true);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const [loggingTrade, setLoggingTrade] = useState(false);
  const [tradeFeedback, setTradeFeedback] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const [recheckFeedback, setRecheckFeedback] = useState<string | null>(null);
  const [meterFilter, setMeterFilter] = useState<'ALL' | 'TARGET_MET' | 'EARLY_EXIT' | 'MISSED' | 'ACTIVE'>('ALL');
  const [capitalPerTradeInr, setCapitalPerTradeInr] = useState<50000 | 100000 | 250000 | 500000>(100000);
  const [histFilter, setHistFilter] = useState<'ALL' | 'TARGET_HIT' | 'EARLY_EXIT' | 'STOP_LOSS_HIT' | '15M' | 'DAILY'>('ALL');
  const [refreshingInst, setRefreshingInst] = useState(false);

  const scaleFactor = capitalPerTradeInr / 100000;
  const formatInrScaled = (per1L: number, signed = true): string => {
    const val = Math.round(per1L * scaleFactor);
    const absStr = Math.abs(val).toLocaleString('en-IN');
    if (!signed) return `₹${absStr}`;
    if (val > 0) return `+₹${absStr}`;
    if (val < 0) return `-₹${absStr}`;
    return '₹0';
  };

  const fetchScanner = useCallback(async (idx: ScannerIndexCode, tf: ScannerTimeframe) => {
    setLoadingScan(true);
    setScanError(null);
    try {
      const resp = await fetch(`/api/scanner?index=${idx}&timeframe=${tf}`);
      if (!resp.ok) throw new Error(`Scanner HTTP ${resp.status}`);
      const data = (await resp.json()) as ChartScannerResult;
      setScanResult(data);
      setHoverIdx(null);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Unable to scan chart');
    } finally {
      setLoadingScan(false);
    }
  }, []);

  const fetchScreenerAndLearning = useCallback(async () => {
    setLoadingScreener(true);
    try {
      const [scrResp, lrnResp] = await Promise.all([fetch('/api/screener'), fetch('/api/learning')]);
      if (scrResp.ok) {
        const scrData = (await scrResp.json()) as { rows: ScreenerRow[] };
        setScreenerRows(scrData.rows || []);
      }
      if (lrnResp.ok) {
        const lrnData = (await lrnResp.json()) as LearningDashboardPayload;
        setLearning(lrnData);
      }
    } finally {
      setLoadingScreener(false);
    }
  }, []);

  useEffect(() => {
    void fetchScanner(selectedIndex, timeframe);
  }, [selectedIndex, timeframe, fetchScanner]);

  useEffect(() => {
    void fetchScreenerAndLearning();
  }, [fetchScreenerAndLearning]);

  useEffect(() => {
    if (liveLearningUpdate) {
      setLearning(liveLearningUpdate);
    }
  }, [liveLearningUpdate]);

  const handleRefreshAll = async () => {
    await Promise.all([fetchScanner(selectedIndex, timeframe), fetchScreenerAndLearning()]);
  };

  const handleTrackSetup = async () => {
    if (!scanResult) return;
    const t = scanResult.tradeTicket;
    if (!t.spotEntryTrigger || !t.spotTarget1 || !t.spotStopLoss) return;
    const optionType: 'CE' | 'PE' = t.optionType === 'PE' ? 'PE' : t.optionType === 'CE' ? 'CE' : t.compositeScore < 0 ? 'PE' : 'CE';

    setLoggingTrade(true);
    setTradeFeedback(null);
    try {
      const resp = await fetch('/api/journal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          indexCode: scanResult.index,
          timeframe: scanResult.timeframe,
          strategyId: t.dominantStrategyId,
          strategyName: t.dominantStrategyName,
          optionType,
          contractLabel: t.contractLabel || `${scanResult.displayName} ${t.strikePrice || ''} ${optionType}`,
          strikePrice: t.strikePrice || Math.round(scanResult.spotPrice),
          spotAtSignal: scanResult.spotPrice,
          entryTriggerSpot: t.spotEntryTrigger,
          targetSpot: t.spotTarget1,
          stopLossSpot: t.spotStopLoss,
          entryPremium: t.liveLtp,
          stopLossPremium: t.premiumStopLoss,
          timeMachineWinOddsPct: scanResult.timeMachine.honestOddsPct,
          notes: `Logged from ${scanResult.timeframe} Chart Scanner (${t.conviction} conviction, ${scanResult.trendRegime}).`,
          entryContext: {
            rsi14: scanResult.indicators.rsi14,
            compositeScore: t.compositeScore,
            supertrendDir: scanResult.indicators.supertrendDir,
            indiaVix: scanResult.indiaVix,
            advances: scanResult.breadth.advances,
            declines: scanResult.breadth.declines,
          },
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = (await resp.json()) as { dashboard?: LearningDashboardPayload; trade?: JournalTradeRecord };
      if (payload.dashboard) setLearning(payload.dashboard);
      setTradeFeedback(`Tracked ${payload.trade?.contractLabel || 'trade'} in Target Meter & Learning Journal.`);
    } catch (err) {
      setTradeFeedback(err instanceof Error ? err.message : 'Failed to log trade');
    } finally {
      setLoggingTrade(false);
    }
  };

  const handleRecheckNow = async () => {
    setRechecking(true);
    setRecheckFeedback(null);
    try {
      const resp = await fetch('/api/journal/recheck', { method: 'POST' });
      if (!resp.ok) throw new Error(`Recheck HTTP ${resp.status}`);
      const data = (await resp.json()) as {
        resolvedCount: number;
        dashboard?: LearningDashboardPayload;
      };
      if (data.dashboard) setLearning(data.dashboard);
      setRecheckFeedback(
        data.resolvedCount > 0
          ? `Rechecked live NSE spot, charts, breadth & news: ${data.resolvedCount} prediction(s) updated/exited and self-calibrated.`
          : 'Rechecked all open predictions against live NSE spot, charts, breadth & news — Target Meter progress updated.',
      );
      void fetchScanner(selectedIndex, timeframe);
      void fetchScreenerAndLearning();
    } catch (err) {
      setRecheckFeedback(err instanceof Error ? err.message : 'Failed to recheck predictions');
    } finally {
      setRechecking(false);
    }
  };

  const handleRefreshInstitutional = async () => {
    setRefreshingInst(true);
    try {
      await fetch('/api/institutional?refresh=1');
      const lrnResp = await fetch('/api/learning');
      if (lrnResp.ok) {
        const lrnData = (await lrnResp.json()) as LearningDashboardPayload;
        setLearning(lrnData);
      }
    } finally {
      setRefreshingInst(false);
    }
  };

  const handleResolveTrade = async (
    id: string,
    status: 'WON' | 'LOST' | 'SCRATCHED' | 'EARLY_EXIT',
    opts?: { exitCategory?: TradeExitCategory; exitReason?: string },
  ) => {
    setResolvingId(id);
    try {
      const resp = await fetch(`/api/journal/${encodeURIComponent(id)}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status,
          exitCategory: opts?.exitCategory,
          exitReason: opts?.exitReason,
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { dashboard?: LearningDashboardPayload };
        if (data.dashboard) setLearning(data.dashboard);
        void fetchScanner(selectedIndex, timeframe);
        void fetchScreenerAndLearning();
      }
    } finally {
      setResolvingId(null);
    }
  };

  // SVG Candlestick geometry
  const chartData = useMemo(() => {
    if (!scanResult || scanResult.bars.length === 0) return null;
    const bars = scanResult.bars;
    const highs = bars.map((b) => b.high);
    const lows = bars.map((b) => b.low);
    const extraLevels: number[] = [];
    if (scanResult.tradeTicket.spotTarget1) extraLevels.push(scanResult.tradeTicket.spotTarget1);
    if (scanResult.tradeTicket.spotStopLoss) extraLevels.push(scanResult.tradeTicket.spotStopLoss);
    for (const b of bars) {
      if (b.ema9) extraLevels.push(b.ema9);
      if (b.ema21) extraLevels.push(b.ema21);
      if (b.vwap) extraLevels.push(b.vwap);
      if (b.supertrend) extraLevels.push(b.supertrend);
    }
    const rawMin = Math.min(...lows, ...(extraLevels.length ? extraLevels : lows));
    const rawMax = Math.max(...highs, ...(extraLevels.length ? extraLevels : highs));
    const pad = Math.max(10, (rawMax - rawMin) * 0.08);
    const minPrice = rawMin - pad;
    const maxPrice = rawMax + pad;
    return { bars, minPrice, maxPrice };
  }, [scanResult]);

  const hoveredBar: OhlcBar | null =
    chartData && hoverIdx !== null && chartData.bars[hoverIdx]
      ? chartData.bars[hoverIdx]
      : chartData
        ? chartData.bars[chartData.bars.length - 1]
        : null;

  // SVG Time Machine Fan Cone geometry
  const fanChart = useMemo(() => {
    const tm = scanResult?.timeMachine;
    if (!tm || tm.percentilePaths.length === 0) return null;
    const steps = tm.percentilePaths;
    const allPrices = [
      tm.targetSpot,
      tm.stopLossSpot,
      ...steps.flatMap((s) => [s.p10, s.p90]),
    ];
    const minY = Math.min(...allPrices);
    const maxY = Math.max(...allPrices);
    const span = Math.max(10, maxY - minY);
    const yMin = minY - span * 0.08;
    const yMax = maxY + span * 0.08;
    return { steps, yMin, yMax, tm };
  }, [scanResult]);

  return (
    <div className="space-y-6">
      {/* Control Strip */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-slate-500" />
            Live NSE Chart Scanner, Trade Screener &amp; Time Machine
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Real-time NSE spot/Greeks/breadth + intraday OHLC price action + 10,000-path session replay + self-learning strategy weights
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <div className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden">
            {(['NIFTY_50', 'BANK_NIFTY'] as ScannerIndexCode[]).map((idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setSelectedIndex(idx)}
                className={`px-3 py-1.5 font-medium cursor-pointer transition-colors ${
                  selectedIndex === idx
                    ? 'bg-slate-900 dark:bg-blue-600 text-white'
                    : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {idx === 'NIFTY_50' ? 'NIFTY 50' : 'BANK NIFTY'}
              </button>
            ))}
          </div>

          <div className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden">
            {(['5m', '15m', '60m'] as ScannerTimeframe[]).map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setTimeframe(tf)}
                className={`px-2.5 py-1.5 font-mono-num font-medium cursor-pointer transition-colors ${
                  timeframe === tf
                    ? 'bg-slate-900 dark:bg-blue-600 text-white'
                    : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={loadingScan || loadingScreener}
            onClick={() => void handleRefreshAll()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingScan || loadingScreener ? 'animate-spin' : ''}`} />
            Rescan Live
          </button>
        </div>
      </div>

      {/* Multi-Index / Multi-Timeframe Trade Screener Matrix */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Multi-Index Option Trade Screener (NIFTY 50 &amp; BANK NIFTY)
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Click any row to open its full chart, entry/exit levels, and 10,000-path Time Machine odds.
            </p>
          </div>
          {scanResult && (
            <span className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
              VIX {scanResult.indiaVix ?? '—'} · Scanned {formatIstShort(scanResult.scannedAt)}
            </span>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/60 dark:bg-slate-950/50">
                <th className="py-2.5 px-4 font-medium">Index / TF</th>
                <th className="py-2.5 px-3 font-medium">Spot</th>
                <th className="py-2.5 px-3 font-medium">Regime &amp; Pattern</th>
                <th className="py-2.5 px-3 font-medium">RSI / PCR / Pain</th>
                <th className="py-2.5 px-3 font-medium">Breadth</th>
                <th className="py-2.5 px-3 font-medium">Option Signal</th>
                <th className="py-2.5 px-3 font-medium">Target / SL (R:R)</th>
                <th className="py-2.5 px-3 font-medium">Time Machine</th>
                <th className="py-2.5 px-4 font-medium">Lead Strategy (Wt)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {screenerRows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-500 dark:text-slate-400">
                    {loadingScreener ? 'Scanning live NIFTY 50 & BANK NIFTY timeframes...' : 'No screener rows available.'}
                  </td>
                </tr>
              ) : (
                screenerRows.map((row) => {
                  const isActive = row.index === selectedIndex && row.timeframe === timeframe;
                  return (
                    <tr
                      key={`${row.index}-${row.timeframe}`}
                      onClick={() => {
                        setSelectedIndex(row.index);
                        setTimeframe(row.timeframe);
                      }}
                      className={`cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-slate-100 dark:bg-slate-800/80'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <div className="font-semibold text-slate-900 dark:text-white">{row.displayName}</div>
                        <div className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">{row.timeframe}</div>
                      </td>
                      <td className="py-2.5 px-3 font-mono-num whitespace-nowrap">
                        <div className="font-medium text-slate-900 dark:text-white">{formatNum(row.spotPrice, 1)}</div>
                        {row.changePct !== null && (
                          <div className={row.changePct >= 0 ? 'text-emerald-700 dark:text-emerald-400 text-[11px]' : 'text-red-700 dark:text-red-400 text-[11px]'}>
                            {row.changePct >= 0 ? '+' : ''}
                            {row.changePct}%
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-slate-800 dark:text-slate-200">{row.trendRegime}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[165px]">
                          {row.candlePattern}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono-num whitespace-nowrap">
                        <div>RSI {row.rsi14 ?? '—'} · PCR {row.pcr ?? '—'}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          Pain {row.maxPainStrike ? row.maxPainStrike.toLocaleString('en-IN') : '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono-num whitespace-nowrap">
                        {row.advances !== null && row.declines !== null ? (
                          <span>
                            <span className="text-emerald-700 dark:text-emerald-400">{row.advances}↑</span>
                            {' / '}
                            <span className="text-red-700 dark:text-red-400">{row.declines}↓</span>
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div
                          className={`font-semibold ${
                            row.action === 'BUY_CE'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : row.action === 'BUY_PE'
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {row.action === 'BUY_CE' ? 'BUY CE' : row.action === 'BUY_PE' ? 'BUY PE' : 'WAIT / CHOP'}
                        </div>
                        <div className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                          {row.liveLtp ? `LTP ₹${row.liveLtp}` : row.contractLabel || '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono-num whitespace-nowrap">
                        <div>
                          T {formatNum(row.spotTarget1, 0)} / SL {formatNum(row.spotStopLoss, 0)}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">R:R {row.riskRewardRatio}</div>
                      </td>
                      <td className="py-2.5 px-3 font-mono-num whitespace-nowrap">
                        <span
                          className={`font-semibold ${
                            row.honestOddsPct >= 56
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : row.honestOddsPct >= 46
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {row.honestOddsPct}% odds
                        </span>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="text-slate-800 dark:text-slate-200 truncate max-w-[175px]">{row.dominantStrategy}</div>
                        <div className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                          Weight {row.learnedWeight.toFixed(2)}x · {row.conviction}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {scanError && (
        <div className="p-4 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          Scanner error: {scanError}
        </div>
      )}

      {scanResult && (
        <>
          {/* Live Candlestick Chart + Option Trade Ticket */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            {/* Candlestick & Indicators SVG Chart */}
            <section className="xl:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2.5">
                    <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                      {scanResult.displayName} · {scanResult.timeframe} Live Chart
                    </h3>
                    <span className="font-mono-num text-sm font-semibold text-slate-900 dark:text-white">
                      {formatNum(scanResult.spotPrice, 2)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {scanResult.trendRegime}
                    {scanResult.marketRegime ? ` · ${scanResult.marketRegime}` : ''}
                    {scanResult.cprClassification ? ` · CPR ${scanResult.cprClassification}` : ''}
                    {` · ${scanResult.indicators.candlePattern} · ${scanResult.indicators.structurePattern}`}
                  </div>
                </div>

                {/* Overlay Toggles */}
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <label className="inline-flex items-center gap-1 cursor-pointer text-blue-600 dark:text-blue-400 font-medium">
                    <input type="checkbox" checked={showEma9} onChange={(e) => setShowEma9(e.target.checked)} />
                    EMA 9
                  </label>
                  <label className="inline-flex items-center gap-1 cursor-pointer text-amber-600 dark:text-amber-400 font-medium">
                    <input type="checkbox" checked={showEma21} onChange={(e) => setShowEma21(e.target.checked)} />
                    EMA 21
                  </label>
                  <label className="inline-flex items-center gap-1 cursor-pointer text-violet-600 dark:text-violet-400 font-medium">
                    <input type="checkbox" checked={showVwap} onChange={(e) => setShowVwap(e.target.checked)} />
                    VWAP
                  </label>
                  <label className="inline-flex items-center gap-1 cursor-pointer text-emerald-600 dark:text-emerald-400 font-medium">
                    <input type="checkbox" checked={showSupertrend} onChange={(e) => setShowSupertrend(e.target.checked)} />
                    SuperTrend
                  </label>
                </div>
              </div>

              {/* Crosshair OHLC Strip */}
              {hoveredBar && (
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 py-2 px-3 rounded bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 text-[11px] font-mono-num">
                  <div>
                    <span className="text-slate-400">Bar: </span>
                    <span className="text-slate-800 dark:text-slate-200">{formatBarIstTime(hoveredBar.time, scanResult.timeframe)}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">O: </span>
                    <span className="text-slate-800 dark:text-slate-200">{formatNum(hoveredBar.open, 1)}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">H: </span>
                    <span className="text-emerald-700 dark:text-emerald-400">{formatNum(hoveredBar.high, 1)}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">L: </span>
                    <span className="text-red-700 dark:text-red-400">{formatNum(hoveredBar.low, 1)}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">C: </span>
                    <span className="font-semibold text-slate-900 dark:text-white">{formatNum(hoveredBar.close, 1)}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">VWAP: </span>
                    <span className="text-violet-600 dark:text-violet-400">{formatNum(hoveredBar.vwap, 1)}</span>
                  </div>
                </div>
              )}

              {/* SVG Canvas */}
              {chartData ? (
                <div className="w-full overflow-hidden">
                  <svg
                    viewBox="0 0 760 320"
                    className="w-full h-[290px] select-none"
                    onMouseLeave={() => setHoverIdx(null)}
                  >
                    {(() => {
                      const W = 760;
                      const H = 320;
                      const padL = 12;
                      const padR = 64;
                      const padT = 14;
                      const padB = 24;
                      const plotW = W - padL - padR;
                      const plotH = H - padT - padB;
                      const { bars, minPrice, maxPrice } = chartData;
                      const span = Math.max(1, maxPrice - minPrice);
                      const yOf = (p: number) => padT + ((maxPrice - p) / span) * plotH;
                      const stepX = plotW / Math.max(1, bars.length);
                      const bodyW = Math.max(2.5, Math.min(8, stepX * 0.62));

                      const buildPath = (extractor: (b: OhlcBar) => number | null | undefined) => {
                        let d = '';
                        bars.forEach((b, i) => {
                          const val = extractor(b);
                          if (val === null || val === undefined) return;
                          const x = padL + i * stepX + stepX / 2;
                          const y = yOf(val);
                          d += d === '' ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
                        });
                        return d;
                      };

                      const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => minPrice + span * t);

                      return (
                        <>
                          {/* Horizontal Price Grid */}
                          {gridTicks.map((price, idx) => {
                            const y = yOf(price);
                            return (
                              <g key={idx}>
                                <line
                                  x1={padL}
                                  x2={W - padR}
                                  y1={y}
                                  y2={y}
                                  stroke="currentColor"
                                  className="text-slate-100 dark:text-slate-800"
                                  strokeWidth={1}
                                />
                                <text
                                  x={W - padR + 6}
                                  y={y + 3}
                                  fontSize={10}
                                  className="fill-slate-400 font-mono-num"
                                >
                                  {price.toFixed(0)}
                                </text>
                              </g>
                            );
                          })}

                          {/* Target 1 & Stop Loss Dashed Reference Lines */}
                          {scanResult.tradeTicket.spotTarget1 && (
                            <g>
                              <line
                                x1={padL}
                                x2={W - padR}
                                y1={yOf(scanResult.tradeTicket.spotTarget1)}
                                y2={yOf(scanResult.tradeTicket.spotTarget1)}
                                stroke="#059669"
                                strokeWidth={1.2}
                                strokeDasharray="4 4"
                              />
                              <text
                                x={padL + 4}
                                y={Math.max(12, yOf(scanResult.tradeTicket.spotTarget1) - 4)}
                                fontSize={9.5}
                                fill="#059669"
                                className="font-mono-num font-semibold"
                              >
                                T1 {scanResult.tradeTicket.spotTarget1}
                              </text>
                            </g>
                          )}

                          {scanResult.tradeTicket.spotStopLoss && (
                            <g>
                              <line
                                x1={padL}
                                x2={W - padR}
                                y1={yOf(scanResult.tradeTicket.spotStopLoss)}
                                y2={yOf(scanResult.tradeTicket.spotStopLoss)}
                                stroke="#dc2626"
                                strokeWidth={1.2}
                                strokeDasharray="4 4"
                              />
                              <text
                                x={padL + 4}
                                y={Math.min(H - padB - 4, yOf(scanResult.tradeTicket.spotStopLoss) + 11)}
                                fontSize={9.5}
                                fill="#dc2626"
                                className="font-mono-num font-semibold"
                              >
                                SL {scanResult.tradeTicket.spotStopLoss}
                              </text>
                            </g>
                          )}

                          {/* Candlesticks */}
                          {bars.map((b, i) => {
                            const xCenter = padL + i * stepX + stepX / 2;
                            const isBull = b.close >= b.open;
                            const color = isBull ? '#059669' : '#dc2626';
                            const yHigh = yOf(b.high);
                            const yLow = yOf(b.low);
                            const yOpen = yOf(b.open);
                            const yClose = yOf(b.close);
                            const rectY = Math.min(yOpen, yClose);
                            const rectH = Math.max(1.5, Math.abs(yClose - yOpen));
                            return (
                              <g key={b.time} onMouseEnter={() => setHoverIdx(i)}>
                                <rect
                                  x={padL + i * stepX}
                                  y={padT}
                                  width={stepX}
                                  height={plotH}
                                  fill="transparent"
                                />
                                <line x1={xCenter} x2={xCenter} y1={yHigh} y2={yLow} stroke={color} strokeWidth={1.1} />
                                <rect
                                  x={xCenter - bodyW / 2}
                                  y={rectY}
                                  width={bodyW}
                                  height={rectH}
                                  fill={color}
                                  rx={0.5}
                                />
                              </g>
                            );
                          })}

                          {/* Indicator Overlays */}
                          {showEma9 && (
                            <path d={buildPath((b) => b.ema9)} fill="none" stroke="#2563eb" strokeWidth={1.3} />
                          )}
                          {showEma21 && (
                            <path d={buildPath((b) => b.ema21)} fill="none" stroke="#d97706" strokeWidth={1.3} />
                          )}
                          {showVwap && (
                            <path
                              d={buildPath((b) => b.vwap)}
                              fill="none"
                              stroke="#7c3aed"
                              strokeWidth={1.4}
                              strokeDasharray="2 2"
                            />
                          )}
                          {showSupertrend && (
                            <path d={buildPath((b) => b.supertrend)} fill="none" stroke="#10b981" strokeWidth={1.4} />
                          )}

                          {/* Active Hover Vertical Guide */}
                          {hoverIdx !== null && bars[hoverIdx] && (
                            <line
                              x1={padL + hoverIdx * stepX + stepX / 2}
                              x2={padL + hoverIdx * stepX + stepX / 2}
                              y1={padT}
                              y2={H - padB}
                              stroke="currentColor"
                              className="text-slate-400"
                              strokeWidth={1}
                              strokeDasharray="2 2"
                            />
                          )}

                          {/* Bottom Time Labels */}
                          {[0, Math.floor(bars.length / 2), bars.length - 1]
                            .filter((idx, i, arr) => bars[idx] && arr.indexOf(idx) === i)
                            .map((idx) => (
                              <text
                                key={idx}
                                x={padL + idx * stepX}
                                y={H - 6}
                                fontSize={9.5}
                                textAnchor={idx === bars.length - 1 ? 'end' : idx === 0 ? 'start' : 'middle'}
                                className="fill-slate-400 font-mono-num"
                              >
                                {formatBarIstTime(bars[idx].time, scanResult.timeframe)}
                              </text>
                            ))}
                        </>
                      );
                    })()}
                  </svg>
                </div>
              ) : (
                <div className="py-16 text-center text-xs text-slate-500">Loading candlestick bars...</div>
              )}

              {/* Indicator & Pivot Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">RSI (14) / ADX (14)</div>
                  <div className="font-mono-num font-medium text-slate-900 dark:text-white mt-0.5">
                    {scanResult.indicators.rsi14 ?? '—'} / {scanResult.indicators.adx14 ?? '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">MACD Hist / CPR</div>
                  <div className="font-mono-num font-medium text-slate-900 dark:text-white mt-0.5">
                    {scanResult.indicators.macdHist ?? '—'} · {scanResult.cprClassification ?? 'MODERATE'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">ATR (14) / BB Width</div>
                  <div className="font-mono-num font-medium text-slate-900 dark:text-white mt-0.5">
                    {scanResult.indicators.atr14 ?? '—'} pts / {scanResult.indicators.bbWidthPct ?? '—'}%
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">15m ORB High / Low</div>
                  <div className="font-mono-num font-medium text-slate-900 dark:text-white mt-0.5">
                    {formatNum(scanResult.indicators.orbHigh, 0)} / {formatNum(scanResult.indicators.orbLow, 0)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">MTF Confluence (5/15/60m)</div>
                  <div className="font-mono-num font-medium text-slate-900 dark:text-white mt-0.5">
                    {scanResult.mtfConfluence.tf5m} · {scanResult.mtfConfluence.tf15m} · {scanResult.mtfConfluence.tf60m}
                  </div>
                </div>
              </div>
            </section>

            {/* Option Entry / Exit Trade Ticket */}
            <section className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-[11px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">
                    Suggested Option Execution Plan
                  </div>
                  <h3
                    className={`text-lg font-bold mt-0.5 flex items-center gap-1.5 ${
                      scanResult.tradeTicket.action === 'BUY_CE'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : scanResult.tradeTicket.action === 'BUY_PE'
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {scanResult.tradeTicket.action === 'BUY_CE' && <TrendingUp className="w-5 h-5" />}
                    {scanResult.tradeTicket.action === 'BUY_PE' && <TrendingDown className="w-5 h-5" />}
                    {scanResult.tradeTicket.action === 'WAIT' && <Clock className="w-5 h-5" />}
                    {scanResult.tradeTicket.action === 'BUY_CE'
                      ? 'BUY CE (Bullish Setup)'
                      : scanResult.tradeTicket.action === 'BUY_PE'
                        ? 'BUY PE (Bearish Setup)'
                        : 'WAIT / NO CLEAR BREAKOUT'}
                  </h3>
                </div>
                <div className="text-right font-mono-num text-xs">
                  <div className="font-semibold text-slate-900 dark:text-white">
                    Score {scanResult.tradeTicket.compositeScore >= 0 ? '+' : ''}
                    {scanResult.tradeTicket.compositeScore}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {scanResult.tradeTicket.conviction} Conviction
                  </div>
                </div>
              </div>

              {/* Contract & Live NSE Greeks */}
              <div className="p-3.5 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {scanResult.tradeTicket.contractLabel}
                  </span>
                  <span className="font-mono-num font-semibold text-slate-900 dark:text-white">
                    {scanResult.tradeTicket.liveLtp !== null ? `LTP ₹${scanResult.tradeTicket.liveLtp}` : 'LTP Pending'}
                  </span>
                </div>

                {(scanResult.tradeTicket.lotSize || scanResult.marketRegime) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-num text-slate-600 dark:text-slate-300">
                    <span>
                      Lot: {scanResult.tradeTicket.lotSize ?? '—'} qty
                      {scanResult.tradeTicket.capitalRequiredInr
                        ? ` · Capital/Lot ₹${scanResult.tradeTicket.capitalRequiredInr.toLocaleString('en-IN')}`
                        : ''}
                    </span>
                    <span>
                      Regime: {scanResult.marketRegime ?? '—'}
                    </span>
                  </div>
                )}

                {scanResult.tradeTicket.greeks && (
                  <div className="grid grid-cols-4 gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/70 font-mono-num text-[11px]">
                    <div>
                      <span className="text-slate-500 block">Delta</span>
                      <span className="font-semibold text-slate-900 dark:text-white">{scanResult.tradeTicket.greeks.delta}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Theta/d</span>
                      <span className="font-semibold text-red-700 dark:text-red-400">{scanResult.tradeTicket.greeks.thetaPerDay}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">IV %</span>
                      <span className="font-semibold text-slate-900 dark:text-white">{scanResult.tradeTicket.iv ?? '—'}%</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">DTE</span>
                      <span className="font-semibold text-slate-900 dark:text-white">{scanResult.tradeTicket.greeks.dteDays}d</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Entry / Target / Stop Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono-num">
                <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                  <div className="text-[10px] uppercase text-slate-500">Entry Trigger</div>
                  <div className="font-semibold text-slate-900 dark:text-white mt-0.5">
                    {formatNum(scanResult.tradeTicket.spotEntryTrigger, 1)}
                  </div>
                </div>
                <div className="p-2.5 rounded border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20">
                  <div className="text-[10px] uppercase text-emerald-700 dark:text-emerald-400">Target 1 / T2</div>
                  <div className="font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
                    {formatNum(scanResult.tradeTicket.spotTarget1, 0)} / {formatNum(scanResult.tradeTicket.spotTarget2, 0)}
                  </div>
                </div>
                <div className="p-2.5 rounded border border-red-200 dark:border-red-900/60 bg-red-50/40 dark:bg-red-950/20">
                  <div className="text-[10px] uppercase text-red-700 dark:text-red-400">Spot Stop Loss</div>
                  <div className="font-semibold text-red-700 dark:text-red-400 mt-0.5">
                    {formatNum(scanResult.tradeTicket.spotStopLoss, 1)}
                  </div>
                </div>
                <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                  <div className="text-[10px] uppercase text-slate-500">Risk : Reward</div>
                  <div className="font-semibold text-slate-900 dark:text-white mt-0.5">
                    {scanResult.tradeTicket.riskRewardRatio}
                  </div>
                </div>
              </div>

              {/* Entry, Invalidation & Exit Rules */}
              <div className="space-y-2 text-xs">
                <div>
                  <span className="font-semibold text-slate-900 dark:text-white">Entry Rule: </span>
                  <span className="text-slate-600 dark:text-slate-300">{scanResult.tradeTicket.entryRule}</span>
                </div>
                {scanResult.tradeTicket.invalidationRule && (
                  <div>
                    <span className="font-semibold text-red-700 dark:text-red-400">Invalidation: </span>
                    <span className="text-slate-600 dark:text-slate-300">{scanResult.tradeTicket.invalidationRule}</span>
                  </div>
                )}
                {scanResult.tradeTicket.timeExitRule && (
                  <div>
                    <span className="font-semibold text-slate-900 dark:text-white">Time-Exit Window: </span>
                    <span className="text-slate-600 dark:text-slate-300">{scanResult.tradeTicket.timeExitRule}</span>
                  </div>
                )}
                <div className="space-y-1 pt-1">
                  <div className="font-semibold text-slate-900 dark:text-white">Exit Protocol:</div>
                  <ul className="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
                    {scanResult.tradeTicket.exitRules.map((rule, i) => (
                      <li key={i}>{rule}</li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <button
                  type="button"
                  disabled={loggingTrade}
                  onClick={() => void handleTrackSetup()}
                  className="w-full py-2.5 px-4 rounded-md bg-slate-900 dark:bg-blue-600 text-white text-xs font-medium hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50 cursor-pointer"
                >
                  {loggingTrade ? 'Saving to Learning Journal...' : 'Track & Learn From This Setup in Journal'}
                </button>
                {tradeFeedback && (
                  <div className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">{tradeFeedback}</div>
                )}
              </div>
            </section>
          </div>

          {/* THE TIME MACHINE: 10,000-Session Monte Carlo + 2Y Historical Setup Replay */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div>
                <div className="text-[11px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">
                  The Time Machine · Pre-Trade Stress Test
                </div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white mt-0.5">
                  {scanResult.timeMachine.simulationsRun.toLocaleString('en-IN')} Session Replays + 2-Year Historical Setup Scan
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Setup tested: <span className="font-medium text-slate-800 dark:text-slate-200">{scanResult.timeMachine.setupSignature}</span> · Horizon: {scanResult.timeMachine.horizonLabel}
                </p>
              </div>

              <div className="text-left md:text-right">
                <div className="text-[11px] uppercase text-slate-500 dark:text-slate-400">Honest Blended Win Odds</div>
                <div className="flex md:justify-end items-baseline gap-2.5 mt-0.5">
                  <span
                    className={`font-mono-num text-2xl font-bold ${
                      scanResult.timeMachine.honestOddsVerdict === 'FAVORABLE_EDGE'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : scanResult.timeMachine.honestOddsVerdict === 'MARGINAL_EDGE'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {scanResult.timeMachine.honestOddsPct}%
                  </span>
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300">
                    {scanResult.timeMachine.honestOddsVerdict.replace('_', ' ')}
                  </span>
                </div>
              </div>
            </div>

            <div className="p-3 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              <span className="font-semibold text-slate-900 dark:text-white">Honest Verdict: </span>
              {scanResult.timeMachine.honestCaveat}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Fan Cone Chart (10,000 simulated paths) */}
              <div className="lg:col-span-6 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    10,000-Path Session Probability Cone (P10 / P50 / P90)
                  </span>
                  <span className="font-mono-num text-[11px] text-slate-500">
                    Median End: {formatNum(scanResult.timeMachine.simMedianClose, 1)}
                  </span>
                </div>

                {fanChart && (
                  <svg viewBox="0 0 560 220" className="w-full h-[210px] border border-slate-100 dark:border-slate-800 rounded bg-slate-50/40 dark:bg-slate-950/40">
                    {(() => {
                      const W = 560;
                      const H = 220;
                      const pL = 12;
                      const pR = 56;
                      const pT = 14;
                      const pB = 22;
                      const plotW = W - pL - pR;
                      const plotH = H - pT - pB;
                      const { steps, yMin, yMax, tm } = fanChart;
                      const span = Math.max(1, yMax - yMin);
                      const xOf = (i: number) => pL + (i / Math.max(1, steps.length - 1)) * plotW;
                      const yOf = (val: number) => pT + ((yMax - val) / span) * plotH;

                      const polyOuter = [
                        ...steps.map((s, i) => `${xOf(i).toFixed(1)},${yOf(s.p90).toFixed(1)}`),
                        ...[...steps].reverse().map((s, i) => `${xOf(steps.length - 1 - i).toFixed(1)},${yOf(s.p10).toFixed(1)}`),
                      ].join(' ');

                      const polyInner = [
                        ...steps.map((s, i) => `${xOf(i).toFixed(1)},${yOf(s.p75).toFixed(1)}`),
                        ...[...steps].reverse().map((s, i) => `${xOf(steps.length - 1 - i).toFixed(1)},${yOf(s.p25).toFixed(1)}`),
                      ].join(' ');

                      const medianPath = steps
                        .map((s, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(s.p50).toFixed(1)}`)
                        .join(' ');

                      return (
                        <>
                          {/* Outer P10-P90 Fan */}
                          <polygon points={polyOuter} fill="#3b82f6" fillOpacity={0.12} />
                          {/* Inner P25-P75 Fan */}
                          <polygon points={polyInner} fill="#3b82f6" fillOpacity={0.22} />
                          {/* Target Line */}
                          <line
                            x1={pL}
                            x2={W - pR}
                            y1={yOf(tm.targetSpot)}
                            y2={yOf(tm.targetSpot)}
                            stroke="#059669"
                            strokeWidth={1.3}
                            strokeDasharray="4 4"
                          />
                          <text x={W - pR + 4} y={yOf(tm.targetSpot) + 3} fontSize={9.5} fill="#059669" className="font-mono-num">
                            T {tm.targetSpot.toFixed(0)}
                          </text>
                          {/* Stop Loss Line */}
                          <line
                            x1={pL}
                            x2={W - pR}
                            y1={yOf(tm.stopLossSpot)}
                            y2={yOf(tm.stopLossSpot)}
                            stroke="#dc2626"
                            strokeWidth={1.3}
                            strokeDasharray="4 4"
                          />
                          <text x={W - pR + 4} y={yOf(tm.stopLossSpot) + 3} fontSize={9.5} fill="#dc2626" className="font-mono-num">
                            SL {tm.stopLossSpot.toFixed(0)}
                          </text>
                          {/* Median Path */}
                          <path d={medianPath} fill="none" stroke="#1d4ed8" strokeWidth={2} />
                          {/* Labels */}
                          <text x={W - pR + 4} y={yOf(tm.simP90Close) + 3} fontSize={9} className="fill-slate-500 font-mono-num">
                            P90 {tm.simP90Close.toFixed(0)}
                          </text>
                          <text x={W - pR + 4} y={yOf(tm.simP10Close) + 3} fontSize={9} className="fill-slate-500 font-mono-num">
                            P10 {tm.simP10Close.toFixed(0)}
                          </text>
                          {[0, Math.floor(steps.length / 2), steps.length - 1].map((idx) => (
                            <text
                              key={idx}
                              x={xOf(idx)}
                              y={H - 6}
                              fontSize={9.5}
                              textAnchor={idx === steps.length - 1 ? 'end' : idx === 0 ? 'start' : 'middle'}
                              className="fill-slate-400 font-mono-num"
                            >
                              {steps[idx].label}
                            </text>
                          ))}
                        </>
                      );
                    })()}
                  </svg>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono-num">
                  <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500">Hit Target First</div>
                    <div className="font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
                      {scanResult.timeMachine.simTargetFirstPct}%
                    </div>
                  </div>
                  <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500">Hit Stop First</div>
                    <div className="font-semibold text-red-700 dark:text-red-400 mt-0.5">
                      {scanResult.timeMachine.simStopFirstPct}%
                    </div>
                  </div>
                  <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500">Neither / Time Exit</div>
                    <div className="font-semibold text-slate-800 dark:text-slate-200 mt-0.5">
                      {scanResult.timeMachine.simNeitherPct}%
                    </div>
                  </div>
                  <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500">Exp Option EV</div>
                    <div
                      className={`font-semibold mt-0.5 ${
                        scanResult.timeMachine.simExpectedOptionReturnPct >= 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {scanResult.timeMachine.simExpectedOptionReturnPct >= 0 ? '+' : ''}
                      {scanResult.timeMachine.simExpectedOptionReturnPct}%
                    </div>
                  </div>
                </div>
              </div>

              {/* 2-Year Historical Same-Setup Replay */}
              <div className="lg:col-span-6 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    Past Days Same Setup Fired ({scanResult.timeMachine.historicalMatchesCount} matches / {scanResult.timeMachine.historicalDaysScanned} days)
                  </span>
                  <span className="font-mono-num text-[11px] text-slate-600 dark:text-slate-300">
                    Hist WR: {scanResult.timeMachine.historicalWinRatePct !== null ? `${scanResult.timeMachine.historicalWinRatePct}%` : '—'}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2.5 text-xs font-mono-num">
                  <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500">Avg Fwd Move</div>
                    <div className="font-semibold text-slate-900 dark:text-white mt-0.5">
                      {scanResult.timeMachine.historicalAvgReturnPct !== null
                        ? `${scanResult.timeMachine.historicalAvgReturnPct >= 0 ? '+' : ''}${scanResult.timeMachine.historicalAvgReturnPct}%`
                        : '—'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500">Median Move</div>
                    <div className="font-semibold text-slate-900 dark:text-white mt-0.5">
                      {scanResult.timeMachine.historicalMedianReturnPct !== null
                        ? `${scanResult.timeMachine.historicalMedianReturnPct >= 0 ? '+' : ''}${scanResult.timeMachine.historicalMedianReturnPct}%`
                        : '—'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500">Worst Drawdown</div>
                    <div className="font-semibold text-red-700 dark:text-red-400 mt-0.5">
                      {scanResult.timeMachine.historicalWorstDrawdownPct !== null
                        ? `${scanResult.timeMachine.historicalWorstDrawdownPct}%`
                        : '—'}
                    </div>
                  </div>
                </div>

                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
                  <table className="w-full text-left border-collapse text-[11px] font-mono-num">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-slate-500">
                        <th className="py-2 px-2.5 font-medium">Date</th>
                        <th className="py-2 px-2 font-medium">Entry</th>
                        <th className="py-2 px-2 font-medium">Range (L–H)</th>
                        <th className="py-2 px-2 font-medium">Fwd %</th>
                        <th className="py-2 px-2.5 font-medium">Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {scanResult.timeMachine.recentHistoricalMatches.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-5 text-center text-slate-500">
                            No clean historical setup matches found in 2Y window.
                          </td>
                        </tr>
                      ) : (
                        scanResult.timeMachine.recentHistoricalMatches.slice(0, 7).map((m) => (
                          <tr key={m.date}>
                            <td className="py-1.5 px-2.5 text-slate-700 dark:text-slate-300">{m.date}</td>
                            <td className="py-1.5 px-2 text-slate-900 dark:text-white">{m.entrySpot}</td>
                            <td className="py-1.5 px-2 text-slate-500">
                              {m.minLow}–{m.maxHigh}
                            </td>
                            <td
                              className={`py-1.5 px-2 font-medium ${
                                m.forwardReturnPct >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {m.forwardReturnPct >= 0 ? '+' : ''}
                              {m.forwardReturnPct}%
                            </td>
                            <td
                              className={`py-1.5 px-2.5 font-semibold ${
                                m.outcome === 'WIN'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : m.outcome === 'LOSS'
                                    ? 'text-red-700 dark:text-red-400'
                                    : 'text-slate-500'
                              }`}
                            >
                              {m.outcome}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </section>

          {/* 7-Strategy Weighted Confluence Breakdown */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  7-Strategy Technical, Price Action &amp; OI Matrix (Learned Weights Applied)
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Each strategy’s raw score (-2 to +2) is multiplied by its Continuous Learning weight (0.45x to 1.65x).
                </p>
              </div>
              {scanResult.pivots && (
                <div className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                  Pivots: S1 {scanResult.pivots.s1} · PP {scanResult.pivots.pp} · R1 {scanResult.pivots.r1}
                </div>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 bg-slate-50/60 dark:bg-slate-950/50">
                    <th className="py-2.5 px-4 font-medium">Strategy</th>
                    <th className="py-2.5 px-3 font-medium">Category</th>
                    <th className="py-2.5 px-3 font-medium">Signal</th>
                    <th className="py-2.5 px-3 font-medium">Learned Weight</th>
                    <th className="py-2.5 px-3 font-medium">Weighted Score</th>
                    <th className="py-2.5 px-4 font-medium">Live Reading &amp; Rationale</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {scanResult.strategySignals.map((sig) => (
                    <tr key={sig.strategyId}>
                      <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                        {sig.strategyName}
                      </td>
                      <td className="py-2.5 px-3 text-slate-500 dark:text-slate-400 whitespace-nowrap">{sig.category}</td>
                      <td
                        className={`py-2.5 px-3 font-semibold whitespace-nowrap ${
                          sig.signal === 'CE'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : sig.signal === 'PE'
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-slate-500'
                        }`}
                      >
                        {sig.signal}
                      </td>
                      <td className="py-2.5 px-3 font-mono-num font-semibold text-slate-800 dark:text-slate-200">
                        {sig.learnedWeight.toFixed(2)}x
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono-num font-semibold ${
                          sig.weightedContribution > 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : sig.weightedContribution < 0
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-slate-500'
                        }`}
                      >
                        {sig.weightedContribution > 0 ? '+' : ''}
                        {sig.weightedContribution.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-mono-num text-[11px] font-medium text-slate-800 dark:text-slate-200">
                          {sig.reading}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">{sig.reason}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {/* CONTINUOUS LEARNING RESEARCH ANALYST, TARGET METER & TRADE JOURNAL */}
      {learning && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
          {/* Header + Live Recheck Control */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Brain className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                Target Meter, Live Prediction Rechecker &amp; Self-Learning Engine
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Rechecks open predictions against live NSE spot, chart flips, breadth/conditions &amp; breaking news — diagnoses missed targets and updates scanner rules.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <button
                type="button"
                disabled={rechecking}
                onClick={() => void handleRecheckNow()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-900 dark:bg-blue-600 text-white text-xs font-medium hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-60 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${rechecking ? 'animate-spin' : ''}`} />
                {rechecking ? 'Rechecking...' : 'Recheck Open Predictions Now'}
              </button>

              <div className="grid grid-cols-4 gap-4 text-xs font-mono-num">
                <div>
                  <div className="text-[10px] text-slate-500 uppercase">Tracked / Open</div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {learning.overallSummary.totalTrades} / {learning.overallSummary.openTrades}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500 uppercase">Resolved WR</div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {learning.overallSummary.overallWinRatePct !== null
                      ? `${learning.overallSummary.overallWinRatePct}%`
                      : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500 uppercase">Avg Option P&amp;L</div>
                  <div
                    className={`font-semibold ${
                      (learning.overallSummary.avgPnlPct ?? 0) >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {learning.overallSummary.avgPnlPct !== null
                      ? `${learning.overallSummary.avgPnlPct >= 0 ? '+' : ''}${learning.overallSummary.avgPnlPct}%`
                      : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500 uppercase">Self-Updates</div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {learning.calibration.totalSelfUpdates}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {recheckFeedback && (
            <div className="text-xs px-3 py-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-700 dark:text-slate-300">
              {recheckFeedback}
            </div>
          )}

          {/* TARGET METER & EXIT CAUSE BREAKDOWN */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 rounded-md p-4 space-y-3 bg-slate-50/40 dark:bg-slate-950/30">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                  <Target className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                  Overall Target Achievement Meter (Live + Walk-Forward)
                </div>
                <div className="font-mono-num text-xs text-slate-700 dark:text-slate-200">
                  Avg Achieved:{' '}
                  <span className="font-bold text-slate-900 dark:text-white">
                    {learning.targetMeter.avgTargetAchievedPct.toFixed(1)}%
                  </span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  Avg Peak Reached:{' '}
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                    {learning.targetMeter.avgPeakTargetPct.toFixed(1)}%
                  </span>
                </div>
              </div>

              <div className="w-full h-2.5 bg-slate-200 dark:bg-slate-800 rounded overflow-hidden relative">
                <div
                  className="h-full bg-emerald-600/30 dark:bg-emerald-500/25 absolute left-0 top-0"
                  style={{ width: `${Math.min(100, Math.max(0, learning.targetMeter.avgPeakTargetPct))}%` }}
                />
                <div
                  className={`h-full relative ${
                    learning.targetMeter.avgTargetAchievedPct >= 60
                      ? 'bg-emerald-600 dark:bg-emerald-500'
                      : learning.targetMeter.avgTargetAchievedPct >= 25
                        ? 'bg-blue-600 dark:bg-blue-500'
                        : 'bg-amber-600 dark:bg-amber-500'
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, learning.targetMeter.avgTargetAchievedPct))}%` }}
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-1 text-xs font-mono-num">
                <div>
                  <div className="text-[10px] text-slate-500 uppercase">Given</div>
                  <div className="text-sm font-bold text-slate-900 dark:text-white">
                    {learning.targetMeter.totalPredictionsGiven}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500 uppercase">Target Met</div>
                  <div className="text-sm font-bold text-emerald-700 dark:text-emerald-400">
                    {learning.targetMeter.targetsFullyAchieved}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500 uppercase">Partial Exit</div>
                  <div className="text-sm font-bold text-blue-700 dark:text-blue-400">
                    {learning.targetMeter.partialProfitExits}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500 uppercase">Missed / SL</div>
                  <div className="text-sm font-bold text-red-700 dark:text-red-400">
                    {learning.targetMeter.missedOrStopped}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500 uppercase">Monitoring</div>
                  <div className="text-sm font-bold text-slate-700 dark:text-slate-300">
                    {learning.targetMeter.activeOpenCount}
                  </div>
                </div>
              </div>
            </div>

            <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 rounded-md p-4 space-y-3 bg-slate-50/40 dark:bg-slate-950/30">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                  <Gauge className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                  Exit Cause Breakdown
                </div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">Auto &amp; Manual Exits</span>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs font-mono-num">
                <div className="border border-slate-200 dark:border-slate-800 rounded p-2.5 bg-white dark:bg-slate-900">
                  <div className="text-[10px] text-slate-500 uppercase">Chart Change Exits</div>
                  <div className="text-base font-bold text-slate-900 dark:text-white mt-0.5">
                    {learning.targetMeter.exitsByChartChange}
                  </div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded p-2.5 bg-white dark:bg-slate-900">
                  <div className="text-[10px] text-slate-500 uppercase">Condition / Breadth Exits</div>
                  <div className="text-base font-bold text-slate-900 dark:text-white mt-0.5">
                    {learning.targetMeter.exitsByConditionChange}
                  </div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded p-2.5 bg-white dark:bg-slate-900">
                  <div className="text-[10px] text-slate-500 uppercase">Breaking News Exits</div>
                  <div className="text-base font-bold text-slate-900 dark:text-white mt-0.5">
                    {learning.targetMeter.exitsByNewsChange}
                  </div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded p-2.5 bg-white dark:bg-slate-900">
                  <div className="text-[10px] text-slate-500 uppercase">Stop-Loss Exits</div>
                  <div className="text-base font-bold text-red-700 dark:text-red-400 mt-0.5">
                    {learning.targetMeter.exitsByStopLoss}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* SELF-CALIBRATION PARAMETERS */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3.5 bg-slate-50/40 dark:bg-slate-950/30 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-slate-900 dark:text-white">
                Self-Calibrated Trader Parameters (Active on Next Scan)
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                {learning.calibration.calibrationSummary}
              </p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs font-mono-num shrink-0">
              <div>
                <div className="text-[10px] text-slate-500 uppercase">Entry Threshold</div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  ±{learning.calibration.minEntryScoreThreshold.toFixed(2)}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500 uppercase">Target Scale</div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  {learning.calibration.targetScaleFactor.toFixed(2)}x
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500 uppercase">SL Scale</div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  {learning.calibration.stopLossScaleFactor.toFixed(2)}x
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500 uppercase">Exit Sensitivity</div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  {learning.calibration.earlyExitSensitivity}
                </div>
              </div>
            </div>
          </div>

          {/* TARGET METER PREDICTIONS LIST & EARLY EXIT CONTROLS */}
          <div className="space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-slate-500" />
                Predictions Given, Target % Achieved &amp; Exit Reasons ({learning.recentTrades.length})
              </h4>

              <div className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden text-[11px]">
                {(
                  [
                    { id: 'ALL', label: 'All' },
                    { id: 'TARGET_MET', label: 'Target Met' },
                    { id: 'EARLY_EXIT', label: 'Early Exits' },
                    { id: 'MISSED', label: 'Missed / SL' },
                    { id: 'ACTIVE', label: 'Active' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setMeterFilter(tab.id)}
                    className={`px-2.5 py-1 font-medium cursor-pointer transition-colors ${
                      meterFilter === tab.id
                        ? 'bg-slate-900 dark:bg-blue-600 text-white'
                        : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {(() => {
              const filteredTrades = learning.recentTrades.filter((tr) => {
                if (meterFilter === 'TARGET_MET') return tr.status === 'WON' || tr.exitCategory === 'TARGET_HIT';
                if (meterFilter === 'EARLY_EXIT') {
                  return (
                    tr.status === 'EARLY_EXIT' ||
                    tr.exitCategory === 'EARLY_EXIT_CHART' ||
                    tr.exitCategory === 'EARLY_EXIT_CONDITION' ||
                    tr.exitCategory === 'EARLY_EXIT_NEWS'
                  );
                }
                if (meterFilter === 'MISSED') return tr.status === 'LOST' || tr.exitCategory === 'STOP_LOSS_HIT';
                if (meterFilter === 'ACTIVE') return tr.status === 'OPEN';
                return true;
              });

              const exitCategoryLabel = (cat: TradeExitCategory): string => {
                switch (cat) {
                  case 'TARGET_HIT':
                    return 'Target Achieved';
                  case 'EARLY_EXIT_CHART':
                    return 'Chart Change Exit';
                  case 'EARLY_EXIT_CONDITION':
                    return 'Condition / Breadth Exit';
                  case 'EARLY_EXIT_NEWS':
                    return 'Breaking News Exit';
                  case 'STOP_LOSS_HIT':
                    return 'Stop-Loss Hit';
                  case 'MANUAL_CLOSE':
                    return 'Manual Exit';
                  default:
                    return 'Live Monitoring';
                }
              };

              if (filteredTrades.length === 0) {
                return (
                  <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded">
                    {learning.recentTrades.length === 0
                      ? `No live intraday trades logged yet. Click "Track & Learn From This Setup in Journal" above or wait for the next live breakout — all ${learning.historicalTrades?.length ?? 0} walk-forward historical trades are already counted in the Target Meter above and itemized in the Historical Trades Ledger below.`
                      : 'No live predictions match this filter.'}
                  </div>
                );
              }

              return (
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-[11px] uppercase text-slate-500">
                        <th className="py-2 px-3 font-medium">Prediction &amp; Strategy</th>
                        <th className="py-2 px-3 font-medium">Entry / Target / SL</th>
                        <th className="py-2 px-3 font-medium">Target Meter %</th>
                        <th className="py-2 px-3 font-medium">Exit Cause &amp; Status</th>
                        <th className="py-2 px-3 font-medium">Post-Mortem / Self-Update or Controls</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredTrades.map((tr) => (
                        <tr key={tr.id} className="align-top">
                          <td className="py-2.5 px-3">
                            <div className="font-medium text-slate-900 dark:text-white">{tr.contractLabel}</div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {tr.strategyName} · {tr.timeframe} · {tr.source === 'AUTO_SCANNER' ? 'Auto' : 'Manual'}
                            </div>
                            <div className="text-[10px] text-slate-400 font-mono-num">
                              Opened {formatIstShort(tr.openedAt)}
                              {tr.lastCheckedAt ? ` · Checked ${formatIstShort(tr.lastCheckedAt)}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono-num whitespace-nowrap">
                            <div>
                              {formatNum(tr.spotAtSignal, 1)} → T {formatNum(tr.targetSpot, 1)}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              SL {formatNum(tr.stopLossSpot, 1)}
                              {tr.exitSpot ? ` · Exit ${formatNum(tr.exitSpot, 1)}` : ''}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              MFE +{tr.mfePts} / MAE -{tr.maePts}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono-num min-w-[140px]">
                            <div className="flex items-center justify-between text-[11px] mb-1">
                              <span
                                className={`font-semibold ${
                                  tr.targetAchievedPct >= 95
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : tr.targetAchievedPct > 0
                                      ? 'text-blue-700 dark:text-blue-400'
                                      : 'text-red-700 dark:text-red-400'
                                }`}
                              >
                                {tr.targetAchievedPct.toFixed(1)}%
                              </span>
                              <span className="text-[10px] text-slate-500">
                                Peak {tr.peakTargetPct.toFixed(0)}%
                              </span>
                            </div>
                            <div className="w-full h-1.5 bg-slate-200 dark:bg-slate-800 rounded overflow-hidden">
                              <div
                                className={`h-full ${
                                  tr.targetAchievedPct >= 95
                                    ? 'bg-emerald-600 dark:bg-emerald-500'
                                    : tr.targetAchievedPct >= 25
                                      ? 'bg-blue-600 dark:bg-blue-500'
                                      : tr.targetAchievedPct > 0
                                        ? 'bg-amber-500'
                                        : 'bg-red-500'
                                }`}
                                style={{
                                  width: `${Math.min(100, Math.max(4, Math.abs(tr.targetAchievedPct)))}%`,
                                }}
                              />
                            </div>
                            {tr.pnlPct !== null && (
                              <div
                                className={`text-[10px] mt-1 font-semibold ${
                                  tr.pnlPct >= 0
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-red-700 dark:text-red-400'
                                }`}
                              >
                                Opt P&amp;L: {tr.pnlPct >= 0 ? '+' : ''}
                                {tr.pnlPct}%
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 max-w-[230px]">
                            <div
                              className={`font-semibold text-[11px] ${
                                tr.status === 'WON'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : tr.status === 'LOST'
                                    ? 'text-red-700 dark:text-red-400'
                                    : tr.status === 'EARLY_EXIT'
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : tr.status === 'OPEN'
                                        ? 'text-blue-700 dark:text-blue-400'
                                        : 'text-slate-500'
                              }`}
                            >
                              {exitCategoryLabel(tr.exitCategory)}
                            </div>
                            <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 leading-snug">
                              {tr.exitReason || tr.notes}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 max-w-[290px]">
                            {tr.status === 'OPEN' ? (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={resolvingId === tr.id}
                                  onClick={() =>
                                    void handleResolveTrade(tr.id, 'WON', {
                                      exitCategory: 'TARGET_HIT',
                                      exitReason: 'Target achieved and confirmed manually.',
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 cursor-pointer"
                                >
                                  <CheckCircle2 className="w-3 h-3" />
                                  Target Met
                                </button>
                                <button
                                  type="button"
                                  disabled={resolvingId === tr.id}
                                  onClick={() =>
                                    void handleResolveTrade(tr.id, 'LOST', {
                                      exitCategory: 'STOP_LOSS_HIT',
                                      exitReason: 'Stop-loss triggered before target.',
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                                >
                                  <XCircle className="w-3 h-3" />
                                  SL Hit
                                </button>
                                <button
                                  type="button"
                                  disabled={resolvingId === tr.id}
                                  onClick={() =>
                                    void handleResolveTrade(tr.id, 'EARLY_EXIT', {
                                      exitCategory: 'EARLY_EXIT_CHART',
                                      exitReason: 'Manual early exit due to chart reversal.',
                                    })
                                  }
                                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  Chart Exit
                                </button>
                                <button
                                  type="button"
                                  disabled={resolvingId === tr.id}
                                  onClick={() =>
                                    void handleResolveTrade(tr.id, 'EARLY_EXIT', {
                                      exitCategory: 'EARLY_EXIT_CONDITION',
                                      exitReason: 'Manual early exit due to breadth/condition shift.',
                                    })
                                  }
                                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  Cond Exit
                                </button>
                                <button
                                  type="button"
                                  disabled={resolvingId === tr.id}
                                  onClick={() =>
                                    void handleResolveTrade(tr.id, 'EARLY_EXIT', {
                                      exitCategory: 'EARLY_EXIT_NEWS',
                                      exitReason: 'Manual early exit due to adverse news.',
                                    })
                                  }
                                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  News Exit
                                </button>
                              </div>
                            ) : (
                              <div className="space-y-1 text-[11px]">
                                {tr.postMortemAnalysis && (
                                  <div className="text-slate-700 dark:text-slate-200 leading-snug">
                                    {tr.postMortemAnalysis}
                                  </div>
                                )}
                                {tr.selfAdaptationApplied && (
                                  <div className="text-emerald-700 dark:text-emerald-400 font-medium leading-snug">
                                    Self-Update: {tr.selfAdaptationApplied}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })()}
          </div>

          {/* SELF-LEARNING EPISODES FEED */}
          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-slate-900 dark:text-white">
              Recent Post-Mortem Lessons &amp; Self-Improvements ({learning.learningEpisodes.length})
            </h4>
            {learning.learningEpisodes.length === 0 ? (
              <div className="py-4 text-center text-xs text-slate-500 dark:text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded">
                Self-learning log will record root-cause diagnoses and parameter adjustments as soon as the first prediction resolves or exits.
              </div>
            ) : (
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-[11px] uppercase text-slate-500">
                      <th className="py-2 px-3 font-medium">Contract &amp; Outcome</th>
                      <th className="py-2 px-3 font-medium">Target %</th>
                      <th className="py-2 px-3 font-medium">Why Target Met / Missed</th>
                      <th className="py-2 px-3 font-medium">Lesson Learned</th>
                      <th className="py-2 px-3 font-medium">System Update Applied</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {learning.learningEpisodes.slice(0, 12).map((ep) => (
                      <tr key={ep.id} className="align-top">
                        <td className="py-2 px-3 whitespace-nowrap">
                          <div className="font-medium text-slate-900 dark:text-white">{ep.contractLabel}</div>
                          <div className="text-[10px] text-slate-500 font-mono-num">
                            {ep.outcomeCategory} · {formatIstShort(ep.createdAt)}
                          </div>
                        </td>
                        <td className="py-2 px-3 font-mono-num font-semibold text-slate-800 dark:text-slate-200">
                          {ep.targetAchievedPct.toFixed(1)}%
                        </td>
                        <td className="py-2 px-3 text-[11px] text-slate-600 dark:text-slate-300 max-w-[240px]">
                          {ep.failureOrExitReason}
                        </td>
                        <td className="py-2 px-3 text-[11px] text-slate-700 dark:text-slate-200 max-w-[260px]">
                          {ep.lessonLearned}
                        </td>
                        <td className="py-2 px-3 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 max-w-[220px]">
                          {ep.parameterChange}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* INSTITUTIONAL PROFIT FACTOR (>2.0) & TOTAL PROFIT GAINED SCORECARD */}
          {learning.profitPerformance && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-md p-4 space-y-4 bg-slate-50/40 dark:bg-slate-950/30">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                    <h4 className="text-xs font-semibold text-slate-900 dark:text-white">
                      Institutional Profit Factor &amp; Total Profit Gained Scorecard
                    </h4>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Combines your followed live option trades with out-of-sample NSE walk-forward validation under asymmetric 2.15R+ gating.
                  </p>
                </div>

                <div className="flex items-center gap-2 text-[11px]">
                  <span className="text-slate-500 dark:text-slate-400">Capital / Trade:</span>
                  <div className="inline-flex rounded border border-slate-200 dark:border-slate-700 overflow-hidden font-mono-num">
                    {([50000, 100000, 250000, 500000] as const).map((cap) => (
                      <button
                        key={cap}
                        type="button"
                        onClick={() => setCapitalPerTradeInr(cap)}
                        className={`px-2 py-1 cursor-pointer transition-colors ${
                          capitalPerTradeInr === cap
                            ? 'bg-slate-900 dark:bg-blue-600 text-white font-semibold'
                            : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {cap === 50000 ? '₹50K' : cap === 100000 ? '₹1L' : cap === 250000 ? '₹2.5L' : '₹5L'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {/* KPI 1: Total Net Profit Gained */}
                <div className="border border-slate-200 dark:border-slate-800 rounded p-3 bg-white dark:bg-slate-900 space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">
                    Total Net Profit Gained
                  </div>
                  <div
                    className={`text-xl font-bold font-mono-num ${
                      learning.profitPerformance.combinedNetProfitInrPer1L >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {formatInrScaled(learning.profitPerformance.combinedNetProfitInrPer1L)}
                  </div>
                  <div className="text-[11px] font-mono-num text-slate-600 dark:text-slate-300">
                    ROI: {learning.profitPerformance.combinedTotalRoiPct >= 0 ? '+' : ''}
                    {learning.profitPerformance.combinedTotalRoiPct.toFixed(1)}% on {formatInrScaled(100000, false)}/trade
                  </div>
                  <div className="text-[10px] font-mono-num text-slate-500 pt-0.5 border-t border-slate-100 dark:border-slate-800">
                    Live ({learning.profitPerformance.liveTradesCount}):{' '}
                    {formatInrScaled(learning.profitPerformance.liveNetProfitInrPer1L)} · Backtest ({learning.profitPerformance.historicalTradesCount}):{' '}
                    {formatInrScaled(learning.profitPerformance.historicalNetProfitInrPer1L)}
                  </div>
                </div>

                {/* KPI 2: Institutional & Out-of-Sample Profit Factor */}
                <div className="border border-slate-200 dark:border-slate-800 rounded p-3 bg-white dark:bg-slate-900 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] uppercase tracking-wider text-slate-500">
                      Institutional Profit Factor
                    </span>
                    <span
                      className={`text-[10px] font-semibold font-mono-num ${
                        learning.profitPerformance.pfTargetMet
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      Target ≥ {learning.profitPerformance.targetPfThreshold.toFixed(2)} {learning.profitPerformance.pfTargetMet ? 'MET' : 'TUNING'}
                    </span>
                  </div>
                  <div
                    className={`text-xl font-bold font-mono-num ${
                      learning.profitPerformance.institutionalProfitFactor >= 2.0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {learning.profitPerformance.institutionalProfitFactor.toFixed(2)}
                    {learning.profitPerformance.outOfSampleProfitFactor !== undefined && (
                      <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 ml-2">
                        (OOS {learning.profitPerformance.outOfSampleProfitFactor.toFixed(2)})
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-mono-num text-slate-600 dark:text-slate-300">
                    {learning.profitPerformance.inSampleProfitFactor !== undefined
                      ? `IS ${learning.profitPerformance.inSampleProfitFactor.toFixed(2)} · OOS ${learning.profitPerformance.outOfSampleProfitFactor?.toFixed(2)} (${learning.profitPerformance.outOfSampleTradesCount ?? 0}t, ${learning.profitPerformance.outOfSampleWinRatePct ?? 0}% WR) · Raw ${learning.profitPerformance.baselineRawProfitFactor.toFixed(2)}`
                      : `Combined PF: ${learning.profitPerformance.combinedProfitFactor.toFixed(2)} · Raw Baseline: ${learning.profitPerformance.baselineRawProfitFactor.toFixed(2)}`}
                  </div>
                  <div className="text-[10px] font-mono-num text-slate-500 pt-0.5 border-t border-slate-100 dark:border-slate-800">
                    Gross Win {formatInrScaled(learning.profitPerformance.historicalGrossProfitInrPer1L + learning.profitPerformance.liveGrossProfitInrPer1L, false)} / Loss{' '}
                    {formatInrScaled(learning.profitPerformance.historicalGrossLossInrPer1L + learning.profitPerformance.liveGrossLossInrPer1L, false)}
                  </div>
                </div>

                {/* KPI 3: Win Rate & Expectancy */}
                <div className="border border-slate-200 dark:border-slate-800 rounded p-3 bg-white dark:bg-slate-900 space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">
                    Win Rate &amp; Expectancy / Trade
                  </div>
                  <div className="text-xl font-bold font-mono-num text-slate-900 dark:text-white">
                    {learning.profitPerformance.combinedWinRatePct.toFixed(1)}%
                    <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 ml-2">
                      {learning.profitPerformance.expectancyPerTradePct >= 0 ? '+' : ''}
                      {learning.profitPerformance.expectancyPerTradePct.toFixed(1)}% / trade
                    </span>
                  </div>
                  <div className="text-[11px] font-mono-num text-slate-600 dark:text-slate-300">
                    Avg Win +{learning.profitPerformance.avgWinPct.toFixed(1)}% · Avg Loss -{learning.profitPerformance.avgLossPct.toFixed(1)}%
                  </div>
                  <div className="text-[10px] font-mono-num text-slate-500 pt-0.5 border-t border-slate-100 dark:border-slate-800">
                    Payoff Ratio:{' '}
                    {learning.profitPerformance.avgLossPct > 0
                      ? (learning.profitPerformance.avgWinPct / learning.profitPerformance.avgLossPct).toFixed(2)
                      : '—'}
                    x reward per unit risk
                  </div>
                </div>

                {/* KPI 4: Max Drawdown & Exit Mix */}
                <div className="border border-slate-200 dark:border-slate-800 rounded p-3 bg-white dark:bg-slate-900 space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">
                    Max Drawdown &amp; Exit Mix
                  </div>
                  <div className="text-xl font-bold font-mono-num text-slate-900 dark:text-white">
                    -{learning.profitPerformance.maxDrawdownPct.toFixed(1)}%
                  </div>
                  <div className="text-[11px] font-mono-num text-slate-600 dark:text-slate-300">
                    Targets: <span className="text-emerald-700 dark:text-emerald-400 font-semibold">{learning.profitPerformance.totalTargetsHit}</span> · Early Exits:{' '}
                    <span className="text-blue-700 dark:text-blue-400 font-semibold">{learning.profitPerformance.totalEarlyExits}</span>
                  </div>
                  <div className="text-[10px] font-mono-num text-slate-500 pt-0.5 border-t border-slate-100 dark:border-slate-800">
                    Full Stop-Losses: <span className="text-red-700 dark:text-red-400 font-semibold">{learning.profitPerformance.totalStopLosses}</span> across{' '}
                    {learning.profitPerformance.liveTradesCount + learning.profitPerformance.historicalTradesCount} trades
                  </div>
                </div>
              </div>

              <div className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed border-t border-slate-200 dark:border-slate-800 pt-2.5">
                <div>{learning.profitPerformance.optimizationNote}</div>
                {learning.profitPerformance.executionRealismNote && (
                  <div className="text-slate-500 dark:text-slate-400 font-mono-num text-[10px]">
                    {learning.profitPerformance.executionRealismNote}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* FORECAST CALIBRATION & RELIABILITY CURVE */}
          {learning.forecastCalibration && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-md p-4 space-y-3 bg-white dark:bg-slate-900">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <h4 className="text-xs font-semibold text-slate-900 dark:text-white">
                    Forecast Probability Calibration (Time Machine Reliability)
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {learning.forecastCalibration.summaryNote}
                  </p>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs font-mono-num shrink-0">
                  <div>
                    <div className="text-[10px] text-slate-500 uppercase">Verdict</div>
                    <div
                      className={`font-semibold ${
                        learning.forecastCalibration.calibrationVerdict === 'Well-Calibrated'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {learning.forecastCalibration.calibrationVerdict}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 uppercase">Brier Score</div>
                    <div className="font-semibold text-slate-900 dark:text-white">
                      {learning.forecastCalibration.brierScore.toFixed(3)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 uppercase">ECE Error</div>
                    <div className="font-semibold text-slate-900 dark:text-white">
                      {learning.forecastCalibration.expectedCalibrationErrorPct.toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 uppercase">Live Odds Shift</div>
                    <div className="font-semibold text-blue-700 dark:text-blue-400">
                      {learning.forecastCalibration.calibrationShiftPct >= 0 ? '+' : ''}
                      {learning.forecastCalibration.calibrationShiftPct.toFixed(1)}%
                    </div>
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-[11px] uppercase tracking-wider text-slate-500">
                      <th className="py-2 px-3 font-medium">Forecast Bucket</th>
                      <th className="py-2 px-3 font-medium">Trades</th>
                      <th className="py-2 px-3 font-medium">Predicted Odds</th>
                      <th className="py-2 px-3 font-medium">Actual Win Rate</th>
                      <th className="py-2 px-3 font-medium min-w-[160px]">Predicted vs Actual Bar</th>
                      <th className="py-2 px-3 font-medium">Calibration Gap</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono-num">
                    {learning.forecastCalibration.buckets.map((b) => (
                      <tr key={b.bucketLabel}>
                        <td className="py-2 px-3 font-semibold text-slate-900 dark:text-white">{b.bucketLabel}</td>
                        <td className="py-2 px-3 text-slate-700 dark:text-slate-300">{b.sampleCount}</td>
                        <td className="py-2 px-3 text-slate-700 dark:text-slate-300">
                          {b.sampleCount > 0 ? `${b.avgPredictedPct.toFixed(1)}%` : '—'}
                        </td>
                        <td className="py-2 px-3 font-semibold text-slate-900 dark:text-white">
                          {b.sampleCount > 0 ? `${b.actualWinRatePct.toFixed(1)}%` : '—'}
                        </td>
                        <td className="py-2 px-3">
                          {b.sampleCount > 0 ? (
                            <div className="space-y-1">
                              <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded overflow-hidden">
                                <div
                                  className="h-full bg-slate-400 dark:bg-slate-500"
                                  style={{ width: `${Math.min(100, b.avgPredictedPct)}%` }}
                                />
                              </div>
                              <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded overflow-hidden">
                                <div
                                  className={`h-full ${
                                    b.actualWinRatePct >= b.avgPredictedPct - 5
                                      ? 'bg-emerald-600 dark:bg-emerald-500'
                                      : 'bg-amber-500'
                                  }`}
                                  style={{ width: `${Math.min(100, b.actualWinRatePct)}%` }}
                                />
                              </div>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400">No samples</span>
                          )}
                        </td>
                        <td
                          className={`py-2 px-3 font-semibold ${
                            b.sampleCount === 0
                              ? 'text-slate-400'
                              : Math.abs(b.calibrationGapPct) <= 6
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : b.calibrationGapPct > 0
                                  ? 'text-blue-700 dark:text-blue-400'
                                  : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {b.sampleCount === 0
                            ? '—'
                            : `${b.calibrationGapPct >= 0 ? '+' : ''}${b.calibrationGapPct.toFixed(1)}%`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* AUTONOMOUS INSTITUTIONAL DATA PROCUREMENT & LIVE BASKET */}
          {learning.institutionalSnapshot && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-md p-4 space-y-4 bg-white dark:bg-slate-900">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Database className="w-4 h-4 text-slate-700 dark:text-slate-200" />
                    <h4 className="text-xs font-semibold text-slate-900 dark:text-white">
                      Autonomous Institutional Data Procurement &amp; Live Market Feeds
                    </h4>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {learning.institutionalSnapshot.institutionalBiasNote}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void handleRefreshInstitutional()}
                  disabled={refreshingInst}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshingInst ? 'animate-spin' : ''}`} />
                  {refreshingInst ? 'Procuring Feeds...' : 'Refresh Institutional Data'}
                </button>
              </div>

              {/* Global Risk, VIX 52W Rank & Heavyweight Thrust Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs font-mono-num">
                <div className="border border-slate-200 dark:border-slate-800 rounded p-2.5 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="text-[10px] text-slate-500 uppercase">Global Risk Regime</div>
                  <div
                    className={`font-bold mt-0.5 ${
                      learning.institutionalSnapshot.globalRiskRegime === 'Risk-On'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : learning.institutionalSnapshot.globalRiskRegime === 'Risk-Off'
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {learning.institutionalSnapshot.globalRiskRegime}
                  </div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded p-2.5 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="text-[10px] text-slate-500 uppercase">NIFTY Heavyweights</div>
                  <div
                    className={`font-bold mt-0.5 ${
                      learning.institutionalSnapshot.niftyHeavyweightScore >= 15
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : learning.institutionalSnapshot.niftyHeavyweightScore <= -15
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-slate-900 dark:text-white'
                    }`}
                  >
                    {learning.institutionalSnapshot.niftyHeavyweightScore >= 0 ? '+' : ''}
                    {learning.institutionalSnapshot.niftyHeavyweightScore} ({learning.institutionalSnapshot.heavyweightsAdvancing}↑/
                    {learning.institutionalSnapshot.heavyweightsDeclining}↓)
                  </div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded p-2.5 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="text-[10px] text-slate-500 uppercase">BANK Heavyweights</div>
                  <div
                    className={`font-bold mt-0.5 ${
                      learning.institutionalSnapshot.bankHeavyweightScore >= 15
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : learning.institutionalSnapshot.bankHeavyweightScore <= -15
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-slate-900 dark:text-white'
                    }`}
                  >
                    {learning.institutionalSnapshot.bankHeavyweightScore >= 0 ? '+' : ''}
                    {learning.institutionalSnapshot.bankHeavyweightScore}
                  </div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded p-2.5 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="text-[10px] text-slate-500 uppercase">India VIX 52W Rank</div>
                  <div className="font-bold mt-0.5 text-slate-900 dark:text-white">
                    {learning.institutionalSnapshot.indiaVix !== null ? learning.institutionalSnapshot.indiaVix.toFixed(2) : '—'}{' '}
                    <span className="text-[11px] font-normal text-slate-500">
                      ({learning.institutionalSnapshot.indiaVixRankPct !== null ? `${learning.institutionalSnapshot.indiaVixRankPct.toFixed(0)}%ile` : '—'})
                    </span>
                  </div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded p-2.5 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="text-[10px] text-slate-500 uppercase">S&amp;P / NQ Futures</div>
                  <div className="font-bold mt-0.5 text-slate-900 dark:text-white">
                    {learning.institutionalSnapshot.esFuturesChangePct !== null
                      ? `${learning.institutionalSnapshot.esFuturesChangePct >= 0 ? '+' : ''}${learning.institutionalSnapshot.esFuturesChangePct.toFixed(2)}%`
                      : '—'}{' '}
                    /{' '}
                    {learning.institutionalSnapshot.nqFuturesChangePct !== null
                      ? `${learning.institutionalSnapshot.nqFuturesChangePct >= 0 ? '+' : ''}${learning.institutionalSnapshot.nqFuturesChangePct.toFixed(2)}%`
                      : '—'}
                  </div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded p-2.5 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="text-[10px] text-slate-500 uppercase">US CBOE VIX</div>
                  <div className="font-bold mt-0.5 text-slate-900 dark:text-white">
                    {learning.institutionalSnapshot.usVix !== null ? learning.institutionalSnapshot.usVix.toFixed(2) : '—'}
                  </div>
                </div>
              </div>

              {/* Heavyweight Constituents + NSE Sectoral Grid */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="border border-slate-200 dark:border-slate-800 rounded p-3 space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Index-Moving Heavyweight Constituents (Top 8)
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono-num">
                    {learning.institutionalSnapshot.heavyweights.map((hw) => (
                      <div key={hw.symbol} className="border border-slate-100 dark:border-slate-800 rounded p-2">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-semibold text-slate-900 dark:text-white">{hw.name}</span>
                          <span className="text-[10px] text-slate-400">{hw.weightPct.toFixed(1)}%</span>
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                          {hw.lastPrice !== null ? formatNum(hw.lastPrice, 1) : '—'}
                        </div>
                        <div
                          className={`text-[11px] font-semibold ${
                            (hw.changePct ?? 0) >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {hw.changePct !== null ? `${hw.changePct >= 0 ? '+' : ''}${hw.changePct.toFixed(2)}%` : '—'}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="border border-slate-200 dark:border-slate-800 rounded p-3 space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    NSE Sectoral Rotation Breadth
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono-num">
                    {learning.institutionalSnapshot.sectors.map((sec) => (
                      <div key={sec.name} className="border border-slate-100 dark:border-slate-800 rounded p-2">
                        <div className="text-[10px] font-semibold text-slate-700 dark:text-slate-200 truncate">
                          {sec.name.replace('NIFTY ', '')}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {sec.last !== null ? formatNum(sec.last, 0) : '—'}
                        </div>
                        <div
                          className={`text-[11px] font-semibold ${
                            (sec.changePct ?? 0) >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {sec.changePct !== null ? `${sec.changePct >= 0 ? '+' : ''}${sec.changePct.toFixed(2)}%` : '—'}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* 8-Dataset Institutional Procurement Registry */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Institutional Data Procurement Registry ({learning.institutionalSnapshot.procurementRegistry.length} Datasets)
                </div>
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-[11px] uppercase text-slate-500">
                        <th className="py-2 px-3 font-medium">Dataset</th>
                        <th className="py-2 px-3 font-medium">Category</th>
                        <th className="py-2 px-3 font-medium">Source &amp; Cadence</th>
                        <th className="py-2 px-3 font-medium">Live Reading</th>
                        <th className="py-2 px-3 font-medium">Role in PF &gt; 2.0</th>
                        <th className="py-2 px-3 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {learning.institutionalSnapshot.procurementRegistry.map((ds) => (
                        <tr key={ds.id} className="align-top">
                          <td className="py-2 px-3 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                            {ds.name}
                          </td>
                          <td className="py-2 px-3 text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {ds.category}
                          </td>
                          <td className="py-2 px-3 text-[11px] text-slate-500 dark:text-slate-400">
                            <div>{ds.source}</div>
                            <div className="font-mono-num text-[10px]">{ds.cadence}</div>
                          </td>
                          <td className="py-2 px-3 text-[11px] font-mono-num text-slate-800 dark:text-slate-200 max-w-[210px]">
                            {ds.latestReading}
                          </td>
                          <td className="py-2 px-3 text-[11px] text-slate-600 dark:text-slate-300 max-w-[240px]">
                            {ds.purposeForTarget}
                          </td>
                          <td className="py-2 px-3 font-mono-num text-[11px] font-semibold whitespace-nowrap">
                            <span
                              className={
                                ds.status === 'LIVE'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : ds.status === 'CACHED'
                                    ? 'text-blue-700 dark:text-blue-400'
                                    : 'text-amber-700 dark:text-amber-400'
                              }
                            >
                              {ds.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* HISTORICAL TRADES, PROFIT, EXITS & STOP-LOSSES LEDGER */}
          {learning.historicalTrades && learning.historicalTrades.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-slate-900 dark:text-white">
                  Historical Trades, Profit, Exits &amp; Stop-Losses Ledger ({learning.historicalTrades.length} Walk-Forward Signals)
                </h4>

                <div className="inline-flex flex-wrap rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden text-[11px]">
                  {(
                    [
                      { id: 'ALL', label: 'All' },
                      { id: 'TARGET_HIT', label: 'Targets Hit' },
                      { id: 'EARLY_EXIT', label: 'Early / Trail Exits' },
                      { id: 'STOP_LOSS_HIT', label: 'Stop Losses' },
                      { id: '15M', label: 'Intraday 15m' },
                      { id: 'DAILY', label: 'Swing Daily' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setHistFilter(tab.id)}
                      className={`px-2.5 py-1 font-medium cursor-pointer transition-colors ${
                        histFilter === tab.id
                          ? 'bg-slate-900 dark:bg-blue-600 text-white'
                          : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {(() => {
                const filteredHist = (learning.historicalTrades || []).filter((ht) => {
                  if (histFilter === 'TARGET_HIT') return ht.exitCategory === 'TARGET_HIT';
                  if (histFilter === 'EARLY_EXIT') {
                    return (
                      ht.exitCategory === 'EARLY_EXIT_CHART' ||
                      ht.exitCategory === 'EARLY_EXIT_CONDITION' ||
                      ht.exitCategory === 'EARLY_EXIT_NEWS'
                    );
                  }
                  if (histFilter === 'STOP_LOSS_HIT') return ht.exitCategory === 'STOP_LOSS_HIT';
                  if (histFilter === '15M') return ht.sourceKind === 'HISTORICAL_15M';
                  if (histFilter === 'DAILY') return ht.sourceKind === 'HISTORICAL_DAILY';
                  return true;
                });

                const displayed = filteredHist.slice(-40).reverse();

                return (
                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-[11px] uppercase text-slate-500">
                          <th className="py-2 px-3 font-medium">Opened / Split</th>
                          <th className="py-2 px-3 font-medium">Contract &amp; Regime</th>
                          <th className="py-2 px-3 font-medium">Spot &amp; Option ₹</th>
                          <th className="py-2 px-3 font-medium">Target / SL</th>
                          <th className="py-2 px-3 font-medium">Exit &amp; Reason</th>
                          <th className="py-2 px-3 font-medium">Odds</th>
                          <th className="py-2 px-3 font-medium">Opt P&amp;L</th>
                          <th className="py-2 px-3 font-medium">Trade Profit</th>
                          <th className="py-2 px-3 font-medium">Cum. Profit</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {displayed.map((ht) => (
                          <tr key={ht.id} className="align-top">
                            <td className="py-2 px-3 font-mono-num whitespace-nowrap text-[11px] text-slate-600 dark:text-slate-300">
                              <div>{formatIstShort(ht.openedAt)}</div>
                              <div className="text-[10px] text-slate-400">
                                {ht.sourceKind === 'HISTORICAL_15M' ? '15m Intraday' : 'Daily Swing'}
                                {ht.sampleSplit ? (ht.sampleSplit === 'OUT_OF_SAMPLE_50' ? ' · OOS' : ' · IS') : ''}
                              </div>
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">
                              <div className="font-medium text-slate-900 dark:text-white">
                                {ht.contractLabel}
                                {ht.lotSize ? ` (${ht.lotSize}q)` : ''}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {ht.strategyName}
                                {ht.marketRegime ? ` · ${ht.marketRegime}` : ''}
                              </div>
                            </td>
                            <td className="py-2 px-3 font-mono-num whitespace-nowrap">
                              <div>
                                {formatNum(ht.entrySpot, 1)} → {formatNum(ht.exitSpot, 1)}
                              </div>
                              {ht.entryOptionPremium !== undefined && ht.exitOptionPremium !== undefined && (
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                  Opt ₹{ht.entryOptionPremium.toFixed(1)} → ₹{ht.exitOptionPremium.toFixed(1)}
                                </div>
                              )}
                            </td>
                            <td className="py-2 px-3 font-mono-num whitespace-nowrap text-[11px] text-slate-600 dark:text-slate-300">
                              <div>T {formatNum(ht.targetSpot, 1)}</div>
                              <div>SL {formatNum(ht.stopLossSpot, 1)}</div>
                            </td>
                            <td className="py-2 px-3 max-w-[230px]">
                              <div
                                className={`text-[11px] font-semibold ${
                                  ht.exitCategory === 'TARGET_HIT'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : ht.exitCategory === 'STOP_LOSS_HIT'
                                      ? 'text-red-700 dark:text-red-400'
                                      : 'text-amber-700 dark:text-amber-400'
                                }`}
                              >
                                {ht.exitCategory === 'TARGET_HIT'
                                  ? 'Target Hit'
                                  : ht.exitCategory === 'STOP_LOSS_HIT'
                                    ? 'Stop-Loss Hit'
                                    : 'Chart / Trail Exit'}
                              </div>
                              <div className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
                                {ht.exitReason}
                              </div>
                            </td>
                            <td className="py-2 px-3 font-mono-num text-slate-700 dark:text-slate-300">
                              {ht.predictedWinOddsPct.toFixed(0)}%
                            </td>
                            <td
                              className={`py-2 px-3 font-mono-num font-semibold whitespace-nowrap ${
                                ht.pnlPct >= 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {ht.pnlPct >= 0 ? '+' : ''}
                              {ht.pnlPct.toFixed(1)}%
                            </td>
                            <td
                              className={`py-2 px-3 font-mono-num font-semibold whitespace-nowrap ${
                                ht.profitInrPer1L >= 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {formatInrScaled(ht.profitInrPer1L)}
                            </td>
                            <td
                              className={`py-2 px-3 font-mono-num font-bold whitespace-nowrap ${
                                ht.cumulativeProfitInrPer1L >= 0
                                  ? 'text-slate-900 dark:text-white'
                                  : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {formatInrScaled(ht.cumulativeProfitInrPer1L)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              })()}
            </div>
          )}

          {/* Continuous Self-Learning Per-Regime Strategy Matrix */}
          {learning.regimeWeights && learning.regimeWeights.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-slate-900 dark:text-white">
                  Continuous Self-Learning Regime Matrix (Strategy × Market Regime)
                </h4>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Auto-boosts high-PF regime pairs and dampens underperforming regimes directly inside Live Scanner scoring.
                </span>
              </div>
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-[11px] uppercase tracking-wider text-slate-500">
                      <th className="py-2 px-3 font-medium">Strategy</th>
                      <th className="py-2 px-3 font-medium">Market Regime</th>
                      <th className="py-2 px-3 font-medium">W / L</th>
                      <th className="py-2 px-3 font-medium">Win Rate</th>
                      <th className="py-2 px-3 font-medium">Profit Factor</th>
                      <th className="py-2 px-3 font-medium">Avg Opt P&amp;L</th>
                      <th className="py-2 px-3 font-medium">Self-Learned Wt</th>
                      <th className="py-2 px-3 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {learning.regimeWeights.map((rw) => (
                      <tr key={`${rw.strategyName}-${rw.regime}`}>
                        <td className="py-2 px-3 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                          {rw.strategyName}
                        </td>
                        <td className="py-2 px-3 font-mono-num text-[11px] text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {rw.regime}
                        </td>
                        <td className="py-2 px-3 font-mono-num whitespace-nowrap">
                          {rw.wins} / {rw.losses}
                        </td>
                        <td className="py-2 px-3 font-mono-num">{rw.winRatePct}%</td>
                        <td
                          className={`py-2 px-3 font-mono-num font-semibold ${
                            rw.profitFactor >= 1.8
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : rw.profitFactor >= 1.0
                                ? 'text-slate-900 dark:text-white'
                                : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {rw.profitFactor.toFixed(2)}
                        </td>
                        <td
                          className={`py-2 px-3 font-mono-num ${
                            rw.avgPnlPct >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {rw.avgPnlPct >= 0 ? '+' : ''}
                          {rw.avgPnlPct.toFixed(1)}%
                        </td>
                        <td
                          className={`py-2 px-3 font-mono-num font-bold ${
                            rw.confidenceWeight >= 1.05
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : rw.confidenceWeight < 0.95
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {rw.confidenceWeight.toFixed(2)}x
                        </td>
                        <td className="py-2 px-3 text-[11px] text-slate-600 dark:text-slate-300">{rw.statusNote}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Learned Strategy Weights */}
          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-slate-900 dark:text-white">
              Adaptive Bayesian Strategy Weights
            </h4>
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-[11px] uppercase tracking-wider text-slate-500">
                    <th className="py-2 px-3 font-medium">Strategy</th>
                    <th className="py-2 px-3 font-medium">W / L / S</th>
                    <th className="py-2 px-3 font-medium">Win Rate</th>
                    <th className="py-2 px-3 font-medium">Profit Factor</th>
                    <th className="py-2 px-3 font-medium">Adaptive Weight</th>
                    <th className="py-2 px-3 font-medium">Analyst Learning Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {learning.weights.map((w) => (
                    <tr key={w.strategyId}>
                      <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                        {w.strategyName}
                      </td>
                      <td className="py-2.5 px-3 font-mono-num whitespace-nowrap">
                        {w.wins} / {w.losses} / {w.scratched}
                      </td>
                      <td className="py-2.5 px-3 font-mono-num">{w.winRatePct}%</td>
                      <td className="py-2.5 px-3 font-mono-num">{w.profitFactor.toFixed(2)}</td>
                      <td
                        className={`py-2.5 px-3 font-mono-num font-bold ${
                          w.weightMultiplier > 1.05
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : w.weightMultiplier < 0.95
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-slate-800 dark:text-slate-200'
                        }`}
                      >
                        {w.weightMultiplier.toFixed(2)}x
                      </td>
                      <td className="py-2.5 px-3 text-[11px] text-slate-600 dark:text-slate-300">{w.insightNote}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
