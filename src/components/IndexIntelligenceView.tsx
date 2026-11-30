import { useEffect, useState } from 'react';
import type { IndexCode, IndexLiveSnapshot, NewsItem, OptionScenarioPlaybook } from '../types';
import {
  formatIndexLabel,
  formatIstShort,
  formatLatency,
  priorityTextClass,
  sentimentTextClass,
} from '../utils/format';

interface IndexIntelligenceViewProps {
  news: NewsItem[];
  snapshots: IndexLiveSnapshot[];
  onSelectNews: (item: NewsItem) => void;
}

const INDICES: IndexCode[] = ['NIFTY_50', 'BANK_NIFTY', 'SENSEX'];

const INDEX_DRIVERS: Record<IndexCode, { focus: string; keyFactors: string[] }> = {
  NIFTY_50: {
    focus: 'Broad 50-stock Indian large-cap benchmark across Financials, IT, Energy, and Consumer.',
    keyFactors: ['FII / DII institutional flows', 'Macro CPI & GDP prints', 'Crude oil & USD/INR', 'US Fed & global risk appetite'],
  },
  BANK_NIFTY: {
    focus: '12-stock Indian banking benchmark highly sensitive to domestic rates, liquidity, and credit quality.',
    keyFactors: ['RBI MPC repo rate & CRR stance', 'Sovereign bond yields & liquidity', 'Credit growth & deposit competition', 'Asset quality & NPA disclosures'],
  },
  SENSEX: {
    focus: '30-stock BSE flagship bellwether reflecting concentrated institutional heavyweight moves.',
    keyFactors: ['Large-cap earnings & guidance', 'Government fiscal & capex policy', 'Global equity correlation', 'Heavyweight sector rotation'],
  },
};

export function IndexIntelligenceView({ news, snapshots, onSelectNews }: IndexIntelligenceViewProps) {
  const [activeIndex, setActiveIndex] = useState<IndexCode>('NIFTY_50');
  const [playbooks, setPlaybooks] = useState<OptionScenarioPlaybook[]>([]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/options/playbook')
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && Array.isArray(data.playbooks)) {
          setPlaybooks(data.playbooks);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [snapshots, news.length]);

  const getIndexStats = (code: IndexCode) => {
    const relevant = news.filter((n) => n.affectedIndices.includes(code));
    let bull = 0;
    let bear = 0;
    let mixed = 0;
    for (const item of relevant.slice(0, 30)) {
      const dir = item.indexImpacts[code]?.direction || item.sentiment;
      if (dir === 'Bullish') bull += 1;
      else if (dir === 'Bearish') bear += 1;
      else if (dir === 'Mixed') mixed += 1;
    }
    const stance =
      relevant.length === 0
        ? 'Uncertain'
        : bull > bear + 1
          ? 'Bullish'
          : bear > bull + 1
            ? 'Bearish'
            : bull > 0 && bear > 0
              ? 'Mixed'
              : 'Neutral';

    return {
      relevant,
      bull,
      bear,
      mixed,
      stance,
      snapshot: snapshots.find((s) => s.index === code) || null,
    };
  };

  const activeStats = getIndexStats(activeIndex);
  const activePlaybook = playbooks.find((p) => p.index === activeIndex) || null;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {INDICES.map((code) => {
          const stats = getIndexStats(code);
          const isSelected = activeIndex === code;
          const price = stats.snapshot?.lastPrice;
          const pct = stats.snapshot?.changePct;
          return (
            <button
              key={code}
              type="button"
              onClick={() => setActiveIndex(code)}
              className={`text-left p-5 rounded-lg border transition-colors cursor-pointer ${
                isSelected
                  ? 'bg-white dark:bg-slate-900 border-blue-600 dark:border-blue-500'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900 dark:text-white">{formatIndexLabel(code)}</span>
                <span className="font-mono-num text-xs text-slate-500 dark:text-slate-400">
                  {stats.snapshot?.marketStatus || 'Status Pending'}
                </span>
              </div>

              <div className="mt-3 flex items-baseline justify-between gap-4">
                <div className="font-mono-num text-2xl font-semibold text-slate-900 dark:text-white">
                  {price !== null && price !== undefined ? price.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—'}
                </div>
                {pct !== null && pct !== undefined && (
                  <div className={`font-mono-num text-sm font-medium ${pct >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                    {pct >= 0 ? '+' : ''}{pct}%
                  </div>
                )}
              </div>

              <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
                <span className="text-slate-500 dark:text-slate-400">
                  News Tone: <span className={sentimentTextClass(stats.stance as NewsItem['sentiment'])}>{stats.stance}</span>
                </span>
                <span className="font-mono-num text-slate-600 dark:text-slate-300">
                  {stats.bull}B / {stats.bear}S / {stats.relevant.length} items
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Options Scenario & Risk Playbook */}
      {activePlaybook && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                {activePlaybook.displayName} — CE / PE Spot Scenario & Immediate-Exit Playbook
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                {activePlaybook.disclaimer}
              </p>
            </div>
            <div className="text-xs font-semibold shrink-0 flex flex-col sm:items-end gap-0.5">
              <span
                className={
                  activePlaybook.optionType === 'CE'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : activePlaybook.optionType === 'PE'
                      ? 'text-red-700 dark:text-red-400'
                      : 'text-slate-600 dark:text-slate-300'
                }
              >
                {activePlaybook.suggestedScenario}
              </span>
              <span
                className={`font-mono-num text-[11px] ${
                  activePlaybook.validationVerdict === 'VALIDATED'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : activePlaybook.validationVerdict === 'CONDITIONAL'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-red-700 dark:text-red-400'
                }`}
              >
                {activePlaybook.validationVerdict} · Greeks {activePlaybook.greeksScore} · Price Action {activePlaybook.priceActionScore}
              </span>
            </div>
          </div>

          {/* Side-by-Side Comparison: News Recommendation vs Greeks/OI/Price Action Recommendation */}
          <div className="space-y-3">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
              <div className="p-4 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    Recommendation Due to News (India + US)
                  </span>
                  <span
                    className={`font-semibold font-mono-num ${
                      activePlaybook.newsRecommendation.optionType === 'CE'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : activePlaybook.newsRecommendation.optionType === 'PE'
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {activePlaybook.newsRecommendation.stance} ({activePlaybook.newsRecommendation.conviction})
                  </span>
                </div>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                  {activePlaybook.newsRecommendation.rationale}
                </p>
                <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-700/70">
                  <div>
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      Indian News ({activePlaybook.newsRecommendation.indiaNewsTone}):{' '}
                    </span>
                    <span className="text-slate-600 dark:text-slate-300">
                      {activePlaybook.newsRecommendation.topIndiaHeadline
                        ? `${activePlaybook.newsRecommendation.topIndiaHeadline} [${activePlaybook.newsRecommendation.topIndiaStatus}]`
                        : 'No verified NIFTY Indian catalyst in active window'}
                    </span>
                  </div>
                  <div>
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      American / US News ({activePlaybook.newsRecommendation.usNewsTone}):{' '}
                    </span>
                    <span className="text-slate-600 dark:text-slate-300">
                      {activePlaybook.newsRecommendation.topUsHeadline
                        ? `${activePlaybook.newsRecommendation.topUsHeadline} [${activePlaybook.newsRecommendation.topUsStatus}]`
                        : 'No verified NIFTY US macro catalyst in active window'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    Recommendation Due to Greeks, OI &amp; Price Action
                  </span>
                  <span
                    className={`font-semibold font-mono-num ${
                      activePlaybook.technicalRecommendation.optionType === 'CE'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : activePlaybook.technicalRecommendation.optionType === 'PE'
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {activePlaybook.technicalRecommendation.stance} ({activePlaybook.technicalRecommendation.conviction})
                  </span>
                </div>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                  {activePlaybook.technicalRecommendation.rationale}
                </p>
                <div className="space-y-1 pt-2 border-t border-slate-200 dark:border-slate-700/70 font-mono-num text-[11px]">
                  <div>
                    <span className="font-sans font-medium text-slate-700 dark:text-slate-200">Greeks: </span>
                    <span className="text-slate-600 dark:text-slate-300">
                      {activePlaybook.technicalRecommendation.greeksSummary}
                    </span>
                  </div>
                  <div>
                    <span className="font-sans font-medium text-slate-700 dark:text-slate-200">NSE OI / PCR: </span>
                    <span className="text-slate-600 dark:text-slate-300">
                      {activePlaybook.technicalRecommendation.oiSummary}
                    </span>
                  </div>
                  <div>
                    <span className="font-sans font-medium text-slate-700 dark:text-slate-200">Price Action: </span>
                    <span className="text-slate-600 dark:text-slate-300">
                      {activePlaybook.technicalRecommendation.priceActionSummary}
                    </span>
                  </div>
                  {activePlaybook.technicalRecommendation.technicalContractLabel && (
                    <div>
                      <span className="font-sans font-medium text-slate-700 dark:text-slate-200">Technical Contract: </span>
                      <span className="text-slate-900 dark:text-white font-semibold">
                        {activePlaybook.technicalRecommendation.technicalContractLabel}
                        {activePlaybook.technicalRecommendation.technicalLiveLtp !== null
                          ? ` @ ₹${activePlaybook.technicalRecommendation.technicalLiveLtp}`
                          : ''}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div
              className={`rounded-md border px-4 py-2.5 text-xs space-y-0.5 ${
                activePlaybook.comparisonVerdict.status === 'ALIGNED'
                  ? 'border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/20'
                  : activePlaybook.comparisonVerdict.status === 'CONFLICT'
                    ? 'border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/20'
                    : 'border-amber-200 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/20'
              }`}
            >
              <div
                className={`font-semibold ${
                  activePlaybook.comparisonVerdict.status === 'ALIGNED'
                    ? 'text-emerald-800 dark:text-emerald-300'
                    : activePlaybook.comparisonVerdict.status === 'CONFLICT'
                      ? 'text-red-800 dark:text-red-300'
                      : 'text-amber-800 dark:text-amber-300'
                }`}
              >
                {activePlaybook.comparisonVerdict.headline}
              </div>
              <div className="text-slate-700 dark:text-slate-300">
                {activePlaybook.comparisonVerdict.actionGuidance}
              </div>
            </div>

            {activePlaybook.macroChecks && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">
                      Foreign Flows {activePlaybook.macroChecks.fiiDate ? `(${activePlaybook.macroChecks.fiiDate})` : ''}
                    </span>
                    <span
                      className={`font-semibold ${
                        activePlaybook.macroChecks.flowVerdict.startsWith('Supportive')
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : activePlaybook.macroChecks.flowVerdict.startsWith('Headwind')
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {activePlaybook.macroChecks.flowVerdict}
                    </span>
                  </div>
                  <div className="font-mono-num text-slate-900 dark:text-white font-semibold mt-1">
                    FII{' '}
                    {activePlaybook.macroChecks.fiiNetCr !== null
                      ? `${activePlaybook.macroChecks.fiiNetCr >= 0 ? '+' : ''}₹${activePlaybook.macroChecks.fiiNetCr.toLocaleString('en-IN')} Cr`
                      : '—'}
                    {' · '}
                    DII{' '}
                    {activePlaybook.macroChecks.diiNetCr !== null
                      ? `${activePlaybook.macroChecks.diiNetCr >= 0 ? '+' : ''}₹${activePlaybook.macroChecks.diiNetCr.toLocaleString('en-IN')} Cr`
                      : '—'}
                  </div>
                </div>

                <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Brent Crude Check</span>
                    <span
                      className={`font-semibold ${
                        activePlaybook.macroChecks.crudeVerdict.startsWith('Supportive')
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : activePlaybook.macroChecks.crudeVerdict.startsWith('Headwind')
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {activePlaybook.macroChecks.crudeVerdict}
                    </span>
                  </div>
                  <div className="font-mono-num text-slate-900 dark:text-white font-semibold mt-1">
                    {activePlaybook.macroChecks.brentPrice !== null ? `$${activePlaybook.macroChecks.brentPrice}/bbl` : '—'}
                    {activePlaybook.macroChecks.brentChangePct !== null
                      ? ` (${activePlaybook.macroChecks.brentChangePct >= 0 ? '+' : ''}${activePlaybook.macroChecks.brentChangePct}%)`
                      : ''}
                  </div>
                </div>

                <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">USD/INR, DXY &amp; US 10Y</span>
                    <span
                      className={`font-semibold ${
                        activePlaybook.macroChecks.fxYieldVerdict === 'Supportive'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : activePlaybook.macroChecks.fxYieldVerdict === 'Headwind'
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {activePlaybook.macroChecks.fxYieldVerdict}
                    </span>
                  </div>
                  <div className="font-mono-num text-slate-900 dark:text-white font-semibold mt-1">
                    ₹{activePlaybook.macroChecks.usdInr ?? '—'} · DXY {activePlaybook.macroChecks.dxy ?? '—'} · 10Y{' '}
                    {activePlaybook.macroChecks.us10y !== null ? `${activePlaybook.macroChecks.us10y}%` : '—'}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-xs">
            <div>
              <div className="text-slate-500 dark:text-slate-400">Live Spot / ATM Strike</div>
              <div className="font-mono-num font-semibold text-slate-900 dark:text-white mt-1">
                {activePlaybook.spotPrice !== null ? activePlaybook.spotPrice.toLocaleString('en-IN') : '—'} /{' '}
                {activePlaybook.atmStrike !== null ? activePlaybook.atmStrike.toLocaleString('en-IN') : '—'}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Open / High / Low</div>
              <div className="font-mono-num text-slate-800 dark:text-slate-200 mt-1">
                {activePlaybook.dayOpen !== null ? activePlaybook.dayOpen.toLocaleString('en-IN') : '—'} /{' '}
                {activePlaybook.dayHigh !== null ? activePlaybook.dayHigh.toLocaleString('en-IN') : '—'} /{' '}
                {activePlaybook.dayLow !== null ? activePlaybook.dayLow.toLocaleString('en-IN') : '—'}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">INDIA VIX (1D Implied)</div>
              <div className="font-mono-num text-slate-900 dark:text-white mt-1">
                {activePlaybook.indiaVix !== null ? `${activePlaybook.indiaVix}` : '—'}
                {activePlaybook.dailyImpliedMovePts !== null
                  ? ` (±${activePlaybook.dailyImpliedMovePts} pts / ±${activePlaybook.dailyImpliedMovePct}%)`
                  : ''}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Spot Entry Trigger</div>
              <div className="font-mono-num font-semibold text-blue-700 dark:text-blue-400 mt-1">
                {activePlaybook.spotEntryTrigger !== null
                  ? activePlaybook.spotEntryTrigger.toLocaleString('en-IN')
                  : 'Stand Aside'}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Spot Target Zone</div>
              <div className="font-mono-num text-emerald-700 dark:text-emerald-400 mt-1">
                {activePlaybook.spotTargetZone}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Spot Stop-Loss (Exit)</div>
              <div className="font-mono-num font-semibold text-red-700 dark:text-red-400 mt-1">
                {activePlaybook.spotStopLoss !== null
                  ? activePlaybook.spotStopLoss.toLocaleString('en-IN')
                  : 'Capital Risk Cap'}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-4 border-t border-slate-100 dark:border-slate-800 text-xs">
            <div className="space-y-3">
              {activePlaybook.primaryContract && (
                <div className="p-3.5 rounded-md bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white font-mono-num">
                      {activePlaybook.primaryContract.contractLabel}
                    </span>
                    <span className="font-mono-num text-slate-500 dark:text-slate-400">
                      PCR: {activePlaybook.pcr ?? '—'} · IV: {activePlaybook.primaryContract.iv ?? '—'}%
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-3 font-mono-num">
                    <div>
                      <div className="text-slate-500 font-sans">Live NSE LTP</div>
                      <div className="font-semibold text-slate-900 dark:text-white">
                        {activePlaybook.primaryContract.liveLtp !== null ? `₹${activePlaybook.primaryContract.liveLtp}` : '—'}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Bid/Ask: {activePlaybook.primaryContract.bid ?? '—'} / {activePlaybook.primaryContract.ask ?? '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500 font-sans">Scenario Target</div>
                      <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                        {activePlaybook.primaryContract.premiumTargetZone}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500 font-sans">Scenario Stop-Loss</div>
                      <div className="font-semibold text-red-700 dark:text-red-400">
                        {activePlaybook.primaryContract.premiumStopLoss !== null
                          ? `₹${activePlaybook.primaryContract.premiumStopLoss}`
                          : '—'}
                      </div>
                    </div>
                  </div>
                  {activePlaybook.primaryContract.greeks && (
                    <div className="pt-2 border-t border-slate-200 dark:border-slate-700 grid grid-cols-4 gap-2 font-mono-num text-[11px]">
                      <div>
                        <span className="text-slate-500 font-sans block">Delta (Δ)</span>
                        <span className="text-slate-900 dark:text-white font-semibold">
                          {activePlaybook.primaryContract.greeks.delta}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 font-sans block">Gamma (Γ)</span>
                        <span className="text-slate-900 dark:text-white">
                          {activePlaybook.primaryContract.greeks.gamma}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 font-sans block">Theta (Θ/d)</span>
                        <span className="text-red-700 dark:text-red-400 font-semibold">
                          ₹{activePlaybook.primaryContract.greeks.thetaPerDay}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 font-sans block">Vega (ν) · DTE</span>
                        <span className="text-slate-900 dark:text-white">
                          ₹{activePlaybook.primaryContract.greeks.vegaPerPct} · {activePlaybook.primaryContract.greeks.dteDays}d
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Greeks & Price Action Self-Validation Audit */}
              <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    Greeks & Price Action Strategy Validation
                  </span>
                  <span
                    className={`font-mono-num font-semibold ${
                      activePlaybook.validationVerdict === 'VALIDATED'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : activePlaybook.validationVerdict === 'CONDITIONAL'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {activePlaybook.validationVerdict}
                  </span>
                </div>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                  {activePlaybook.validationSummary}
                </p>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {activePlaybook.validationChecks.map((chk) => (
                    <div key={chk.id} className="py-2 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-800 dark:text-slate-200">
                          <span className="text-slate-400 mr-1">[{chk.category}]</span>
                          {chk.strategyName}
                        </span>
                        <span
                          className={`font-mono-num font-semibold shrink-0 ${
                            chk.status === 'PASS'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : chk.status === 'CAUTION'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {chk.status}
                        </span>
                      </div>
                      <div className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                        {chk.measuredValue}
                      </div>
                      <div className="text-slate-600 dark:text-slate-300">{chk.verdictDetail}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="font-semibold text-slate-800 dark:text-slate-200">
                Reference Strikes & Opening Confirmation Rule
              </div>
              <ul className="space-y-1 text-slate-600 dark:text-slate-300 list-disc pl-4">
                {activePlaybook.referenceStrikes.map((s, idx) => (
                  <li key={idx} className="font-mono-num">{s}</li>
                ))}
              </ul>
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed pt-1">
                <span className="font-medium text-slate-800 dark:text-slate-200">Opening Rule: </span>
                {activePlaybook.openingConfirmationRule}
              </p>
              {activePlaybook.catalystHeadline && (
                <p className="text-slate-500 dark:text-slate-400">
                  Primary News Catalyst ({activePlaybook.catalystPriority}): {activePlaybook.catalystHeadline}
                </p>
              )}
            </div>

            <div className="space-y-3">
              <div className="font-semibold text-red-700 dark:text-red-400">
                Immediate Exit / Abort Conditions (Close Immediately If Triggered)
              </div>
              <ul className="space-y-1.5 text-slate-600 dark:text-slate-300 list-disc pl-4">
                {activePlaybook.immediateExitTriggers.map((trig, idx) => (
                  <li key={idx}>{trig}</li>
                ))}
              </ul>

              {activePlaybook.nearbyStrikes.length > 0 && (
                <div className="pt-2">
                  <div className="font-semibold text-slate-800 dark:text-slate-200 mb-1.5">
                    Live NSE Option Chain Ladder (Expiry {activePlaybook.expiryDate} · PCR {activePlaybook.pcr ?? '—'})
                  </div>
                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
                    <table className="w-full text-right font-mono-num text-[11px]">
                      <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400">
                        <tr>
                          <th className="py-1.5 px-2">CE LTP</th>
                          <th className="py-1.5 px-2">CE IV</th>
                          <th className="py-1.5 px-2 text-center">Strike</th>
                          <th className="py-1.5 px-2">PE LTP</th>
                          <th className="py-1.5 px-2">PE IV</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {activePlaybook.nearbyStrikes.map((row) => (
                          <tr
                            key={row.strikePrice}
                            className={row.strikePrice === activePlaybook.atmStrike ? 'bg-blue-50/60 dark:bg-blue-950/30 font-semibold' : ''}
                          >
                            <td className="py-1 px-2 text-emerald-700 dark:text-emerald-400">
                              {row.ceLastPrice !== null ? `₹${row.ceLastPrice}` : '—'}
                            </td>
                            <td className="py-1 px-2 text-slate-500">{row.ceIv ?? '—'}%</td>
                            <td className="py-1 px-2 text-center text-slate-900 dark:text-white">{row.strikePrice}</td>
                            <td className="py-1 px-2 text-red-700 dark:text-red-400">
                              {row.peLastPrice !== null ? `₹${row.peLastPrice}` : '—'}
                            </td>
                            <td className="py-1 px-2 text-slate-500">{row.peIv ?? '—'}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded px-3.5 py-2.5">
            {activePlaybook.premiumDataLimitation}
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {formatIndexLabel(activeIndex)} Transmission & Driver Analysis
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {INDEX_DRIVERS[activeIndex].focus}
            </p>
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Note: News sentiment is research intelligence, not an automated price direction guarantee.
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {INDEX_DRIVERS[activeIndex].keyFactors.map((factor) => (
            <div key={factor} className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-md text-slate-700 dark:text-slate-300">
              {factor}
            </div>
          ))}
        </div>

        <div>
          <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
            Relevant Stories & Index-Specific Mechanisms ({activeStats.relevant.length})
          </h3>
          {activeStats.relevant.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
              No developments mapped to {formatIndexLabel(activeIndex)} yet. Background collector is actively polling feeds.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {activeStats.relevant.slice(0, 40).map((item) => {
                const impact = item.indexImpacts[activeIndex];
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectNews(item)}
                    className="w-full text-left py-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/40 px-2 -mx-2 rounded transition-colors cursor-pointer space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
                        <span className={priorityTextClass(impact.importance)}>{impact.importance}</span>
                        <span aria-hidden="true">·</span>
                        <span className={sentimentTextClass(impact.direction)}>{impact.direction}</span>
                        <span aria-hidden="true">·</span>
                        <span>{impact.volatilityImpact} Volatility</span>
                        <span aria-hidden="true">·</span>
                        <span>{impact.timeHorizon}</span>
                      </div>
                      <span className="font-mono-num text-slate-500 dark:text-slate-400">
                        {formatIstShort(item.firstDetectedAt)} · Delay {formatLatency(item.detectionDelayMs)}
                      </span>
                    </div>
                    <div className="text-sm font-medium text-slate-900 dark:text-white leading-snug">
                      {item.headline}
                    </div>
                    <div className="text-xs text-slate-600 dark:text-slate-300">
                      {impact.transmissionMechanism}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {item.sourceName} · Sectors: {impact.relevantSectors.join(', ')} · {item.analysisStatus}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
