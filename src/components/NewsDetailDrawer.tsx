import { ExternalLink, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { IndexCode, NewsItem, OptionScenarioPlaybook } from '../types';
import {
  formatIndexLabel,
  formatIstTime,
  formatLatency,
  priorityTextClass,
  safeExternalUrl,
  sentimentTextClass,
} from '../utils/format';

interface NewsDetailDrawerProps {
  item: NewsItem | null;
  onClose: () => void;
}

const INDICES: IndexCode[] = ['NIFTY_50', 'BANK_NIFTY', 'SENSEX'];

export function NewsDetailDrawer({ item, onClose }: NewsDetailDrawerProps) {
  const [playbooks, setPlaybooks] = useState<OptionScenarioPlaybook[]>([]);

  useEffect(() => {
    if (!item) {
      setPlaybooks([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/options/playbook/${item.id}`)
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled && Array.isArray(d.playbooks)) setPlaybooks(d.playbooks);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [item?.id]);

  if (!item) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/40 backdrop-blur-[1px]" role="dialog" aria-modal="true" aria-label="Article Intelligence Detail">
      <div className="w-full max-w-2xl bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 h-full overflow-y-auto border-l border-slate-200 dark:border-slate-800 flex flex-col">
        <div className="sticky top-0 z-10 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-6 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 min-w-0">
            <span className={priorityTextClass(item.priority)}>{item.priority}</span>
            <span aria-hidden="true">·</span>
            <span className={sentimentTextClass(item.sentiment)}>{item.sentiment}</span>
            <span aria-hidden="true">·</span>
            <span>{item.analysisStatus}</span>
            {item.stageBEngine && (
              <>
                <span aria-hidden="true">·</span>
                <span>Stage B: {item.stageBEngine}</span>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            aria-label="Close detail panel"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-6">
          <div className="space-y-3">
            <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
              <span className="font-medium text-slate-700 dark:text-slate-300">{item.sourceName}</span>
              <span aria-hidden="true">·</span>
              <span>{item.category}</span>
              <span aria-hidden="true">·</span>
              <span>Confidence: {item.confidenceLabel}</span>
            </div>
            <h2 className="text-xl font-semibold leading-snug text-slate-900 dark:text-white" style={{ textWrap: 'balance' }}>
              {item.headline}
            </h2>
            <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              {item.summary}
            </p>
            <div className="pt-1">
              <a
                href={safeExternalUrl(item.url)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
              >
                Open original source link
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>

          <div className="border-t border-slate-200 dark:border-slate-800 pt-5">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
              Measured Timestamp & Latency Audit
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div>
                <div className="text-slate-500 dark:text-slate-400">Publisher Time</div>
                <div className="font-mono-num mt-1 text-slate-900 dark:text-slate-100">
                  {item.publishedAtReliable ? formatIstTime(item.publishedAt) : 'Unavailable'}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">First Detected</div>
                <div className="font-mono-num mt-1 text-slate-900 dark:text-slate-100">
                  {formatIstTime(item.firstDetectedAt)}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Detection Delay</div>
                <div className="font-mono-num mt-1 text-slate-900 dark:text-slate-100">
                  {formatLatency(item.detectionDelayMs)}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Stage A / Stage B</div>
                <div className="font-mono-num mt-1 text-slate-900 dark:text-slate-100">
                  {formatLatency(item.stageADelayMs)} / {formatLatency(item.deepAnalysisDelayMs)}
                </div>
              </div>
            </div>
          </div>

          <div className="border-t border-slate-200 dark:border-slate-800 pt-5 space-y-4">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Evidence vs. AI Interpretation Transparency
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 text-xs">
              <div>
                <div className="font-semibold text-slate-800 dark:text-slate-200 mb-1.5">Verified Facts</div>
                <ul className="space-y-1 text-slate-600 dark:text-slate-300 list-disc pl-4">
                  {item.evidenceFacts.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              </div>
              <div>
                <div className="font-semibold text-slate-800 dark:text-slate-200 mb-1.5">AI / Quantitative Interpretation</div>
                <ul className="space-y-1 text-slate-600 dark:text-slate-300 list-disc pl-4">
                  {item.aiInterpretation.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              </div>
              <div>
                <div className="font-semibold text-slate-800 dark:text-slate-200 mb-1.5">Outlook & Uncertainty</div>
                <ul className="space-y-1 text-slate-600 dark:text-slate-300 list-disc pl-4">
                  {item.forecasts.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              </div>
              <div>
                <div className="font-semibold text-slate-800 dark:text-slate-200 mb-1.5">Missing / Unverified Info</div>
                <ul className="space-y-1 text-amber-700 dark:text-amber-400 list-disc pl-4">
                  {[...item.unverifiedClaims, ...item.missingInfo].map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                  {item.unverifiedClaims.length === 0 && item.missingInfo.length === 0 && (
                    <li className="text-slate-500">All core release checks verified across sources.</li>
                  )}
                </ul>
              </div>
            </div>
          </div>

          <div className="border-t border-slate-200 dark:border-slate-800 pt-5 space-y-3">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Independent Index Impact Evaluation
            </h3>
            <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
              {INDICES.map((code) => {
                const imp = item.indexImpacts[code];
                return (
                  <div key={code} className="p-4 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-900 dark:text-white">{formatIndexLabel(code)}</span>
                      <div className="flex items-center gap-2">
                        <span className={sentimentTextClass(imp.direction)}>{imp.direction}</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-slate-500 dark:text-slate-400">{imp.volatilityImpact} Volatility</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-slate-500 dark:text-slate-400">{imp.timeHorizon}</span>
                      </div>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                      {imp.transmissionMechanism}
                    </p>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Sectors: {imp.relevantSectors.join(', ')}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {playbooks.length > 0 && (
            <div className="border-t border-slate-200 dark:border-slate-800 pt-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Catalyst CE / PE Spot Scenario & Immediate-Exit Rules (Research Only)
                </h3>
              </div>
              <div className="space-y-3">
                {playbooks.map((pb) => (
                  <div key={pb.index} className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white">{pb.displayName}</span>
                      <div className="flex items-center gap-2">
                        <span
                          className={
                            pb.optionType === 'CE'
                              ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                              : pb.optionType === 'PE'
                                ? 'text-red-700 dark:text-red-400 font-semibold'
                                : 'text-slate-600 dark:text-slate-300 font-medium'
                          }
                        >
                          {pb.suggestedScenario}
                        </span>
                        <span
                          className={`font-mono-num text-[11px] font-semibold ${
                            pb.validationVerdict === 'VALIDATED'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : pb.validationVerdict === 'CONDITIONAL'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          [{pb.validationVerdict}]
                        </span>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] bg-slate-50 dark:bg-slate-800/40 rounded p-2 border border-slate-200 dark:border-slate-800">
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">Due to News (IN + US)</span>
                        <span
                          className={`font-semibold ${
                            pb.newsRecommendation.optionType === 'CE'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : pb.newsRecommendation.optionType === 'PE'
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          {pb.newsRecommendation.stance}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400 ml-1">
                          (IN: {pb.newsRecommendation.indiaNewsTone} · US: {pb.newsRecommendation.usNewsTone})
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">Due to Greeks, OI &amp; Price Action</span>
                        <span
                          className={`font-semibold ${
                            pb.technicalRecommendation.optionType === 'CE'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : pb.technicalRecommendation.optionType === 'PE'
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          {pb.technicalRecommendation.stance}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400 ml-1">
                          ({pb.technicalRecommendation.conviction} conf.)
                        </span>
                      </div>
                      <div className="sm:col-span-2 text-slate-600 dark:text-slate-300 pt-1 border-t border-slate-200 dark:border-slate-700/60">
                        {pb.comparisonVerdict.headline}
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-300">
                      <span className="font-mono-num font-medium">
                        Greeks: {pb.greeksScore} · Price Action: {pb.priceActionScore}
                      </span>
                      {' — '}
                      {pb.validationSummary}
                    </div>
                    <div className="grid grid-cols-3 gap-2 font-mono-num">
                      <div>
                        <span className="text-slate-500 block font-sans">Spot Trigger</span>
                        <span className="text-blue-700 dark:text-blue-400 font-semibold">
                          {pb.spotEntryTrigger !== null ? pb.spotEntryTrigger.toLocaleString('en-IN') : 'Wait'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block font-sans">Spot Target</span>
                        <span className="text-emerald-700 dark:text-emerald-400">{pb.spotTargetZone}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block font-sans">Spot Stop-Loss</span>
                        <span className="text-red-700 dark:text-red-400 font-semibold">
                          {pb.spotStopLoss !== null ? pb.spotStopLoss.toLocaleString('en-IN') : 'N/A'}
                        </span>
                      </div>
                    </div>
                    {pb.primaryContract && (
                      <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800 space-y-1.5 font-mono-num">
                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <span className="text-slate-500 block font-sans">Live NSE Contract</span>
                            <span className="text-slate-900 dark:text-white font-semibold">
                              {pb.primaryContract.strikePrice} {pb.primaryContract.optionType} @ ₹{pb.primaryContract.liveLtp ?? '—'}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-500 block font-sans">Premium Target</span>
                            <span className="text-emerald-700 dark:text-emerald-400">{pb.primaryContract.premiumTargetZone}</span>
                          </div>
                          <div>
                            <span className="text-slate-500 block font-sans">Premium SL</span>
                            <span className="text-red-700 dark:text-red-400 font-semibold">
                              {pb.primaryContract.premiumStopLoss !== null ? `₹${pb.primaryContract.premiumStopLoss}` : '—'}
                            </span>
                          </div>
                        </div>
                        {pb.primaryContract.greeks && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            Greeks: Δ {pb.primaryContract.greeks.delta} · Θ ₹{pb.primaryContract.greeks.thetaPerDay}/day · ν ₹
                            {pb.primaryContract.greeks.vegaPerPct} · {pb.primaryContract.greeks.dteDays} DTE
                          </div>
                        )}
                      </div>
                    )}
                    <div className="text-slate-600 dark:text-slate-300">
                      <span className="font-medium">Strikes:</span> {pb.referenceStrikes[0]}
                    </div>
                    <div className="text-slate-600 dark:text-slate-300">
                      <span className="font-medium">Immediate Exit:</span> {pb.immediateExitTriggers[0]} {pb.immediateExitTriggers[1]}
                    </div>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-amber-700 dark:text-amber-400">
                {playbooks[0].premiumDataLimitation}
              </p>
            </div>
          )}

          {item.corroboratedBy.length > 0 && (
            <div className="border-t border-slate-200 dark:border-slate-800 pt-5">
              <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Cross-Source Corroboration</div>
              <div className="text-xs text-slate-700 dark:text-slate-300">
                Also reported by: {item.corroboratedBy.join(', ')}
              </div>
            </div>
          )}

          <div className="border-t border-slate-200 dark:border-slate-800 pt-5">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
              Processing & Update History
            </h3>
            <div className="space-y-2">
              {item.updateHistory.map((u, idx) => (
                <div key={idx} className="flex items-start justify-between gap-4 text-xs">
                  <span className="text-slate-700 dark:text-slate-300">
                    <span className="font-medium">{u.status}</span> — {u.note}
                  </span>
                  <span className="font-mono-num text-slate-500 dark:text-slate-400 shrink-0">
                    {formatIstTime(u.timestamp)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
