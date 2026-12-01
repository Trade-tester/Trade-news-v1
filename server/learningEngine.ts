import { GoogleGenAI } from '@google/genai';
import crypto from 'crypto';
import db from './db.js';
import {
  buildForecastCalibration,
  computeCombinedProfitPerformance,
  computeRegimeWeightsFromTrades,
  getCachedHistoricalBundleSync,
  getWalkForwardHistoricalBundle,
} from './historicalBacktest.js';
import { getCachedInstitutionalSnapshot, pollInstitutionalSnapshot } from './institutionalData.js';
import type { LiveOptionChainSummary } from './nseOptionChain.js';
import type {
  ChartScannerResult,
  IndexCode,
  IndexLiveSnapshot,
  JournalTradeRecord,
  LearningDashboardPayload,
  LearningEpisode,
  NewsItem,
  ScannerIndexCode,
  ScannerTimeframe,
  StrategyId,
  StrategyLearningWeight,
  TargetMeterSummary,
  TradeExitCategory,
  TraderCalibrationState,
} from './types.js';

let lastPostMortemGeminiAt = 0;

function mapWeightRow(r: Record<string, unknown>): StrategyLearningWeight {
  return {
    strategyId: r.strategy_id as StrategyId,
    strategyName: String(r.strategy_name),
    totalTrades: Number(r.total_trades || 0),
    wins: Number(r.wins || 0),
    losses: Number(r.losses || 0),
    scratched: Number(r.scratched || 0),
    winRatePct: Number(Number(r.win_rate_pct ?? 50).toFixed(1)),
    avgPnlPct: Number(Number(r.avg_pnl_pct ?? 0).toFixed(1)),
    profitFactor: Number(Number(r.profit_factor ?? 1).toFixed(2)),
    weightMultiplier: Number(Number(r.weight_multiplier ?? 1).toFixed(2)),
    lastUpdatedAt: String(r.last_updated_at),
    insightNote: String(r.insight_note || ''),
  };
}

function mapJournalRow(r: Record<string, unknown>): JournalTradeRecord {
  return {
    id: String(r.id),
    indexCode: r.index_code as ScannerIndexCode,
    timeframe: r.timeframe as ScannerTimeframe,
    strategyId: r.strategy_id as StrategyId,
    strategyName: String(r.strategy_name),
    optionType: r.option_type as 'CE' | 'PE',
    contractLabel: String(r.contract_label),
    strikePrice: Number(r.strike_price),
    spotAtSignal: Number(r.spot_at_signal),
    entryTriggerSpot: Number(r.entry_trigger_spot),
    targetSpot: Number(r.target_spot),
    stopLossSpot: Number(r.stop_loss_spot),
    entryPremium: r.entry_premium !== null && r.entry_premium !== undefined ? Number(r.entry_premium) : null,
    targetPremium: r.target_premium !== null && r.target_premium !== undefined ? Number(r.target_premium) : null,
    stopLossPremium: r.stop_loss_premium !== null && r.stop_loss_premium !== undefined ? Number(r.stop_loss_premium) : null,
    timeMachineWinOddsPct: Number(r.time_machine_win_odds_pct),
    status: r.status as JournalTradeRecord['status'],
    exitCategory: (r.exit_category as TradeExitCategory) || 'ACTIVE',
    exitReason: String(r.exit_reason || ''),
    targetAchievedPct: Number(Number(r.target_achieved_pct ?? 0).toFixed(1)),
    peakTargetPct: Number(Number(r.peak_target_pct ?? 0).toFixed(1)),
    postMortemAnalysis: String(r.post_mortem_analysis || ''),
    selfAdaptationApplied: String(r.self_adaptation_applied || ''),
    source: r.source as JournalTradeRecord['source'],
    exitSpot: r.exit_spot !== null && r.exit_spot !== undefined ? Number(r.exit_spot) : null,
    exitPremium: r.exit_premium !== null && r.exit_premium !== undefined ? Number(r.exit_premium) : null,
    pnlPct: r.pnl_pct !== null && r.pnl_pct !== undefined ? Number(Number(r.pnl_pct).toFixed(1)) : null,
    mfePts: Number(Number(r.mfe_pts ?? 0).toFixed(1)),
    maePts: Number(Number(r.mae_pts ?? 0).toFixed(1)),
    notes: String(r.notes || ''),
    openedAt: String(r.opened_at),
    resolvedAt: (r.resolved_at as string) || null,
    lastCheckedAt: (r.last_checked_at as string) || null,
    learningApplied: Boolean(r.learning_applied),
  };
}

function mapEpisodeRow(r: Record<string, unknown>): LearningEpisode {
  return {
    id: String(r.id),
    tradeId: String(r.trade_id),
    contractLabel: String(r.contract_label),
    strategyId: r.strategy_id as StrategyId,
    outcomeCategory: r.outcome_category as TradeExitCategory,
    targetAchievedPct: Number(Number(r.target_achieved_pct ?? 0).toFixed(1)),
    failureOrExitReason: String(r.failure_or_exit_reason || ''),
    lessonLearned: String(r.lesson_learned || ''),
    parameterChange: String(r.parameter_change || ''),
    createdAt: String(r.created_at),
  };
}

export function getTraderCalibration(): TraderCalibrationState {
  const row = db.prepare("SELECT * FROM trader_calibration WHERE id = 'default'").get() as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    return {
      minEntryScoreThreshold: 2.2,
      targetScaleFactor: 1.0,
      stopLossScaleFactor: 1.0,
      earlyExitSensitivity: 'BALANCED',
      totalSelfUpdates: 0,
      lastCalibratedAt: new Date().toISOString(),
      calibrationSummary: 'Initial baseline calibration active.',
    };
  }
  return {
    minEntryScoreThreshold: Number(Number(row.min_entry_score_threshold).toFixed(2)),
    targetScaleFactor: Number(Number(row.target_scale_factor).toFixed(2)),
    stopLossScaleFactor: Number(Number(row.stop_loss_scale_factor).toFixed(2)),
    earlyExitSensitivity: (row.early_exit_sensitivity as TraderCalibrationState['earlyExitSensitivity']) || 'BALANCED',
    totalSelfUpdates: Number(row.total_self_updates || 0),
    lastCalibratedAt: String(row.last_calibrated_at),
    calibrationSummary: String(row.calibration_summary || ''),
  };
}

export function getAllStrategyWeights(): StrategyLearningWeight[] {
  const rows = db
    .prepare('SELECT * FROM strategy_weights ORDER BY weight_multiplier DESC, total_trades DESC, strategy_id ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapWeightRow);
}

export function getStrategyWeightsMap(): Record<StrategyId, StrategyLearningWeight> {
  const list = getAllStrategyWeights();
  const map = {} as Record<StrategyId, StrategyLearningWeight>;
  for (const w of list) {
    map[w.strategyId] = w;
  }
  return map;
}

export function computeTargetProgressPct(
  trade: Pick<JournalTradeRecord, 'optionType' | 'spotAtSignal' | 'entryTriggerSpot' | 'targetSpot'>,
  currentSpot: number,
): number {
  const plannedDist = Math.max(5, Math.abs(trade.targetSpot - trade.spotAtSignal));
  const favMove =
    trade.optionType === 'CE' ? currentSpot - trade.spotAtSignal : trade.spotAtSignal - currentSpot;
  const pct = (favMove / plannedDist) * 100;
  return Number(Math.max(-100, Math.min(150, pct)).toFixed(1));
}

export function getLatestCalibrationShiftPct(): number {
  const bundle = getCachedHistoricalBundleSync();
  const rows = db.prepare("SELECT * FROM trade_journal WHERE status != 'OPEN'").all() as Array<Record<string, unknown>>;
  const closedLive = rows.map(mapJournalRow);
  const cal = buildForecastCalibration(closedLive, bundle?.historicalTrades || []);
  return cal.calibrationShiftPct;
}

export function getRegimeWeightMultiplier(strategyName: string, regime: string): number {
  const bundle = getCachedHistoricalBundleSync();
  const rows = db.prepare("SELECT * FROM trade_journal WHERE status != 'OPEN'").all() as Array<Record<string, unknown>>;
  const closedLive = rows.map(mapJournalRow);
  const regimeWeights = computeRegimeWeightsFromTrades(closedLive, bundle?.historicalTrades || []);
  const norm = (s: string) => (s.toLowerCase().includes('opening range') ? 'orb' : s.toLowerCase().trim());
  const target = norm(strategyName);
  const exact = regimeWeights.find((rw) => norm(rw.strategyName) === target && rw.regime === regime);
  if (exact) return exact.confidenceWeight;
  const byStrat = regimeWeights.filter((rw) => norm(rw.strategyName) === target);
  if (byStrat.length > 0) {
    return Number((byStrat.reduce((s, r) => s + r.confidenceWeight, 0) / byStrat.length).toFixed(2));
  }
  return 1.0;
}

export function getLearningDashboard(): LearningDashboardPayload {
  const weights = getAllStrategyWeights();
  const rows = db
    .prepare('SELECT * FROM trade_journal ORDER BY opened_at DESC LIMIT 100')
    .all() as Array<Record<string, unknown>>;
  const recentTrades = rows.map(mapJournalRow);

  const epRows = db
    .prepare('SELECT * FROM learning_episodes ORDER BY created_at DESC LIMIT 40')
    .all() as Array<Record<string, unknown>>;
  const learningEpisodes = epRows.map(mapEpisodeRow);

  const calibration = getTraderCalibration();

  const allRows = db.prepare('SELECT * FROM trade_journal').all() as Array<Record<string, unknown>>;
  const allTrades = allRows.map(mapJournalRow);

  const bundle = getCachedHistoricalBundleSync();
  const historicalTrades = bundle?.historicalTrades || [];

  const totalPredictionsGiven = allTrades.length + historicalTrades.length;
  const activeOpenCount = allTrades.filter((t) => t.status === 'OPEN').length;
  const closedTrades = allTrades.filter((t) => t.status !== 'OPEN');

  const histTargetsHit = historicalTrades.filter((h) => h.exitCategory === 'TARGET_HIT').length;
  const histPartialProfit = historicalTrades.filter(
    (h) =>
      (h.exitCategory === 'EARLY_EXIT_CHART' ||
        h.exitCategory === 'EARLY_EXIT_CONDITION' ||
        h.exitCategory === 'EARLY_EXIT_NEWS') &&
      (h.targetAchievedPct >= 15 || h.pnlPct > 0),
  ).length;
  const histMissedOrStopped = historicalTrades.filter(
    (h) =>
      h.exitCategory === 'STOP_LOSS_HIT' ||
      ((h.exitCategory === 'EARLY_EXIT_CHART' ||
        h.exitCategory === 'EARLY_EXIT_CONDITION' ||
        h.exitCategory === 'EARLY_EXIT_NEWS') &&
        h.targetAchievedPct < 15 &&
        h.pnlPct <= 0),
  ).length;

  const targetsFullyAchieved =
    closedTrades.filter((t) => t.status === 'WON' || t.exitCategory === 'TARGET_HIT' || t.targetAchievedPct >= 100)
      .length + histTargetsHit;
  const partialProfitExits =
    closedTrades.filter((t) => t.status === 'EARLY_EXIT' && (t.targetAchievedPct >= 20 || (t.pnlPct ?? 0) > 0))
      .length + histPartialProfit;
  const missedOrStopped =
    closedTrades.filter(
      (t) => t.status === 'LOST' || (t.status === 'EARLY_EXIT' && t.targetAchievedPct < 20 && (t.pnlPct ?? 0) <= 0),
    ).length + histMissedOrStopped;

  const allTargetSamples = [
    ...allTrades.map((t) => Math.max(0, t.targetAchievedPct)),
    ...historicalTrades.map((h) => Math.max(0, h.targetAchievedPct)),
  ];
  const allPeakSamples = [
    ...allTrades.map((t) => Math.max(0, t.peakTargetPct)),
    ...historicalTrades.map((h) => Math.max(0, h.peakTargetPct ?? Math.max(0, h.targetAchievedPct))),
  ];

  const avgTargetAchievedPct =
    allTargetSamples.length > 0
      ? Number((allTargetSamples.reduce((s, v) => s + v, 0) / allTargetSamples.length).toFixed(1))
      : 0;
  const avgPeakTargetPct =
    allPeakSamples.length > 0
      ? Number((allPeakSamples.reduce((s, v) => s + v, 0) / allPeakSamples.length).toFixed(1))
      : 0;

  const targetMeter: TargetMeterSummary = {
    totalPredictionsGiven,
    targetsFullyAchieved,
    partialProfitExits,
    missedOrStopped,
    activeOpenCount,
    avgTargetAchievedPct,
    avgPeakTargetPct,
    exitsByChartChange:
      allTrades.filter((t) => t.exitCategory === 'EARLY_EXIT_CHART').length +
      historicalTrades.filter((h) => h.exitCategory === 'EARLY_EXIT_CHART').length,
    exitsByConditionChange:
      allTrades.filter((t) => t.exitCategory === 'EARLY_EXIT_CONDITION').length +
      historicalTrades.filter((h) => h.exitCategory === 'EARLY_EXIT_CONDITION').length,
    exitsByNewsChange:
      allTrades.filter((t) => t.exitCategory === 'EARLY_EXIT_NEWS').length +
      historicalTrades.filter((h) => h.exitCategory === 'EARLY_EXIT_NEWS').length,
    exitsByStopLoss:
      allTrades.filter((t) => t.exitCategory === 'STOP_LOSS_HIT').length +
      historicalTrades.filter((h) => h.exitCategory === 'STOP_LOSS_HIT').length,
  };

  const liveWon = closedTrades.filter(
    (t) => t.status === 'WON' || (t.status === 'EARLY_EXIT' && (t.pnlPct ?? 0) > 0),
  ).length;
  const liveLost = closedTrades.filter(
    (t) => t.status === 'LOST' || (t.status === 'EARLY_EXIT' && (t.pnlPct ?? 0) < 0),
  ).length;
  const histWon = historicalTrades.filter((h) => h.pnlPct > 0).length;
  const histLost = historicalTrades.filter((h) => h.pnlPct < 0).length;

  const won = liveWon + histWon;
  const lost = liveLost + histLost;
  const decided = won + lost;
  const combinedClosedPnls = [
    ...closedTrades.map((t) => t.pnlPct ?? 0),
    ...historicalTrades.map((h) => h.pnlPct),
  ];
  const avgPnl =
    combinedClosedPnls.length > 0
      ? Number((combinedClosedPnls.reduce((s, v) => s + v, 0) / combinedClosedPnls.length).toFixed(1))
      : null;

  const activeWeights = weights.filter((w) => w.wins + w.losses > 0);
  const sortedByWeight = [...activeWeights].sort((a, b) => b.weightMultiplier - a.weightMultiplier);

  // Fallback strategy ranking from historical trades when live weights haven't resolved yet
  const stratStats = new Map<string, { sumPnl: number; count: number }>();
  for (const h of historicalTrades) {
    const cur = stratStats.get(h.strategyName) || { sumPnl: 0, count: 0 };
    cur.sumPnl += h.pnlPct;
    cur.count += 1;
    stratStats.set(h.strategyName, cur);
  }
  const histSortedStrats = [...stratStats.entries()].sort(
    (a, b) => b[1].sumPnl / b[1].count - a[1].sumPnl / a[1].count,
  );

  const institutionalSnapshot = getCachedInstitutionalSnapshot();
  const forecastCalibration = buildForecastCalibration(closedTrades, historicalTrades);
  const regimeWeights = computeRegimeWeightsFromTrades(closedTrades, historicalTrades);
  const profitPerformance = computeCombinedProfitPerformance({
    liveTrades: allTrades,
    historicalTrades,
    baselineRawProfitFactor: bundle?.baselineRawProfitFactor ?? 1.25,
    institutionalProfitFactor: bundle?.institutionalProfitFactor ?? 2.0,
    inSampleProfitFactor: bundle?.inSampleProfitFactor,
    outOfSampleProfitFactor: bundle?.outOfSampleProfitFactor,
    outOfSampleTradesCount: bundle?.outOfSampleTradesCount,
    outOfSampleWinRatePct: bundle?.outOfSampleWinRatePct,
    executionRealismNote: bundle?.executionRealismNote,
    optimizationNote:
      bundle?.optimizationNote ||
      'Procuring multi-year NSE bars to compute walk-forward Profit Factor & calibration...',
  });

  return {
    weights,
    regimeWeights,
    recentTrades,
    calibration,
    learningEpisodes,
    targetMeter,
    institutionalSnapshot,
    profitPerformance,
    forecastCalibration,
    historicalTrades: historicalTrades.slice(0, 80),
    overallSummary: {
      totalTrades: totalPredictionsGiven,
      openTrades: activeOpenCount,
      resolvedTrades: closedTrades.length + historicalTrades.length,
      overallWinRatePct: decided > 0 ? Number(((won / decided) * 100).toFixed(1)) : null,
      avgPnlPct: avgPnl,
      bestStrategy:
        sortedByWeight.length > 0
          ? sortedByWeight[0].strategyName
          : histSortedStrats.length > 0
            ? histSortedStrats[0][0]
            : null,
      weakestStrategy:
        sortedByWeight.length > 1
          ? sortedByWeight[sortedByWeight.length - 1].strategyName
          : histSortedStrats.length > 1
            ? histSortedStrats[histSortedStrats.length - 1][0]
            : null,
    },
  };
}

export async function getLearningDashboardFullAsync(): Promise<LearningDashboardPayload> {
  await Promise.all([
    getWalkForwardHistoricalBundle().catch(() => null),
    pollInstitutionalSnapshot(false).catch(() => null),
  ]);
  return getLearningDashboard();
}

export interface CreateJournalTradeInput {
  indexCode: ScannerIndexCode;
  timeframe: ScannerTimeframe;
  strategyId: StrategyId;
  strategyName: string;
  optionType: 'CE' | 'PE';
  contractLabel: string;
  strikePrice: number;
  spotAtSignal: number;
  entryTriggerSpot: number;
  targetSpot: number;
  stopLossSpot: number;
  entryPremium?: number | null;
  targetPremium?: number | null;
  stopLossPremium?: number | null;
  timeMachineWinOddsPct: number;
  source?: 'USER_LOGGED' | 'AUTO_SCANNER';
  notes?: string;
  entryContext?: Record<string, unknown>;
}

export function logJournalTrade(input: CreateJournalTradeInput): { trade: JournalTradeRecord; created: boolean } {
  const source = input.source || 'USER_LOGGED';
  const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

  if (source === 'AUTO_SCANNER') {
    const existingOpen = db
      .prepare(
        `SELECT * FROM trade_journal
         WHERE index_code = ? AND timeframe = ? AND option_type = ? AND strategy_id = ? AND status = 'OPEN'
         LIMIT 1`,
      )
      .get(input.indexCode, input.timeframe, input.optionType, input.strategyId) as Record<string, unknown> | undefined;
    if (existingOpen) {
      return { trade: mapJournalRow(existingOpen), created: false };
    }

    const sameDayCount = (
      db
        .prepare(
          `SELECT COUNT(*) as c FROM trade_journal
           WHERE index_code = ? AND timeframe = ? AND source = 'AUTO_SCANNER' AND substr(opened_at, 1, 10) = ?`,
        )
        .get(input.indexCode, input.timeframe, new Date().toISOString().slice(0, 10)) as { c: number }
    ).c;
    if (sameDayCount >= 2) {
      const latest = db
        .prepare(
          `SELECT * FROM trade_journal
           WHERE index_code = ? AND timeframe = ? AND source = 'AUTO_SCANNER'
           ORDER BY opened_at DESC LIMIT 1`,
        )
        .get(input.indexCode, input.timeframe) as Record<string, unknown> | undefined;
      if (latest) return { trade: mapJournalRow(latest), created: false };
    }
  }

  const id = `trd-${crypto.randomUUID().slice(0, 10)}`;
  const nowIso = new Date().toISOString();
  const noteText =
    input.notes?.trim() ||
    `${source === 'AUTO_SCANNER' ? 'Auto-tracked' : 'User logged'} on ${todayIst} IST (${input.timeframe} ${input.strategyName}).`;

  db.prepare(`
    INSERT INTO trade_journal (
      id, index_code, timeframe, strategy_id, strategy_name, option_type,
      contract_label, strike_price, spot_at_signal, entry_trigger_spot,
      target_spot, stop_loss_spot, entry_premium, target_premium, stop_loss_premium,
      time_machine_win_odds_pct, status, exit_category, exit_reason, target_achieved_pct, peak_target_pct,
      post_mortem_analysis, self_adaptation_applied, entry_context_json,
      source, mfe_pts, mae_pts, notes, opened_at, last_checked_at, learning_applied
    ) VALUES (
      @id, @indexCode, @timeframe, @strategyId, @strategyName, @optionType,
      @contractLabel, @strikePrice, @spotAtSignal, @entryTriggerSpot,
      @targetSpot, @stopLossSpot, @entryPremium, @targetPremium, @stopLossPremium,
      @timeMachineWinOddsPct, 'OPEN', 'ACTIVE', 'Monitoring live NSE price, chart structure, breadth, and breaking news...', 0, 0,
      '', '', @entryContextJson,
      @source, 0, 0, @notes, @openedAt, @openedAt, 0
    )
  `).run({
    id,
    indexCode: input.indexCode,
    timeframe: input.timeframe,
    strategyId: input.strategyId,
    strategyName: input.strategyName,
    optionType: input.optionType,
    contractLabel: input.contractLabel,
    strikePrice: input.strikePrice,
    spotAtSignal: input.spotAtSignal,
    entryTriggerSpot: input.entryTriggerSpot,
    targetSpot: input.targetSpot,
    stopLossSpot: input.stopLossSpot,
    entryPremium: input.entryPremium ?? null,
    targetPremium: input.targetPremium ?? null,
    stopLossPremium: input.stopLossPremium ?? null,
    timeMachineWinOddsPct: Number(input.timeMachineWinOddsPct.toFixed(1)),
    entryContextJson: JSON.stringify(input.entryContext || {}),
    source,
    notes: noteText,
    openedAt: nowIso,
  });

  const row = db.prepare('SELECT * FROM trade_journal WHERE id = ?').get(id) as Record<string, unknown>;
  return { trade: mapJournalRow(row), created: true };
}

export function recomputeStrategyWeight(strategyId: StrategyId): StrategyLearningWeight | null {
  const existing = db.prepare('SELECT * FROM strategy_weights WHERE strategy_id = ?').get(strategyId) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return null;

  const resolvedRows = db
    .prepare(
      `SELECT status, pnl_pct, target_achieved_pct FROM trade_journal
       WHERE strategy_id = ? AND status IN ('WON', 'LOST', 'SCRATCHED', 'EARLY_EXIT')`,
    )
    .all(strategyId) as Array<{ status: string; pnl_pct: number | null; target_achieved_pct: number | null }>;

  let wins = 0;
  let losses = 0;
  let scratched = 0;
  let sumWinPnl = 0;
  let sumLossPnl = 0;
  let sumAllPnl = 0;

  for (const r of resolvedRows) {
    const pnl = typeof r.pnl_pct === 'number' ? r.pnl_pct : r.status === 'WON' ? 30 : r.status === 'LOST' ? -25 : 0;
    sumAllPnl += pnl;
    const isProfitableEarly = r.status === 'EARLY_EXIT' && pnl > 2;
    const isLosingEarly = r.status === 'EARLY_EXIT' && pnl < -2;

    if (r.status === 'WON' || isProfitableEarly) {
      wins += 1;
      sumWinPnl += Math.max(1, pnl);
    } else if (r.status === 'LOST' || isLosingEarly) {
      losses += 1;
      sumLossPnl += Math.abs(Math.min(-1, pnl));
    } else {
      scratched += 1;
    }
  }

  const totalTrades = resolvedRows.length;
  const decided = wins + losses;
  const bayesianWr = (wins + 3) / (decided + 6);
  const rawWinRatePct = decided > 0 ? (wins / decided) * 100 : 50;
  const avgPnlPct = totalTrades > 0 ? sumAllPnl / totalTrades : 0;
  const profitFactor =
    sumLossPnl > 0 ? Math.min(4.0, Math.max(0.2, sumWinPnl / sumLossPnl)) : wins > 0 ? 2.25 : 1.0;

  const pfDelta = decided > 0 ? (Math.min(2.5, profitFactor) - 1.0) * 0.14 : 0;
  const rawMultiplier = 1.0 + (bayesianWr - 0.5) * 1.45 + pfDelta;
  const weightMultiplier = Number(Math.max(0.45, Math.min(1.65, rawMultiplier)).toFixed(2));

  let insightNote = 'Baseline prior weight (1.00x) — awaiting resolved sample trades.';
  if (decided > 0) {
    if (weightMultiplier >= 1.15) {
      insightNote = `High-edge performer across ${decided} decided trades (${rawWinRatePct.toFixed(0)}% WR, PF ${profitFactor.toFixed(2)}) — scanner boosts signal weight to ${weightMultiplier.toFixed(2)}x.`;
    } else if (weightMultiplier <= 0.85) {
      insightNote = `Recent misses across ${decided} decided trades (${rawWinRatePct.toFixed(0)}% WR, Avg ${avgPnlPct.toFixed(1)}%) — scanner dampens weight to ${weightMultiplier.toFixed(2)}x until accuracy recovers.`;
    } else {
      insightNote = `Balanced reliability across ${decided} decided trades (${rawWinRatePct.toFixed(0)}% WR, PF ${profitFactor.toFixed(2)}) — calibrated at ${weightMultiplier.toFixed(2)}x.`;
    }
  }

  const nowIso = new Date().toISOString();
  db.prepare(`
    UPDATE strategy_weights SET
      total_trades = @totalTrades,
      wins = @wins,
      losses = @losses,
      scratched = @scratched,
      sum_win_pnl = @sumWinPnl,
      sum_loss_pnl = @sumLossPnl,
      win_rate_pct = @winRatePct,
      avg_pnl_pct = @avgPnlPct,
      profit_factor = @profitFactor,
      weight_multiplier = @weightMultiplier,
      last_updated_at = @lastUpdatedAt,
      insight_note = @insightNote
    WHERE strategy_id = @strategyId
  `).run({
    strategyId,
    totalTrades,
    wins,
    losses,
    scratched,
    sumWinPnl,
    sumLossPnl,
    winRatePct: Number(rawWinRatePct.toFixed(1)),
    avgPnlPct: Number(avgPnlPct.toFixed(1)),
    profitFactor: Number(profitFactor.toFixed(2)),
    weightMultiplier,
    lastUpdatedAt: nowIso,
    insightNote,
  });

  const updated = db.prepare('SELECT * FROM strategy_weights WHERE strategy_id = ?').get(strategyId) as Record<
    string,
    unknown
  >;
  return mapWeightRow(updated);
}

function buildSelfCalibrationAndPostMortem(params: {
  trade: JournalTradeRecord;
  exitCategory: TradeExitCategory;
  exitReason: string;
  targetAchievedPct: number;
  peakTargetPct: number;
  pnlPct: number;
  updatedWeight: StrategyLearningWeight | null;
  entryContext: Record<string, unknown>;
}): { postMortemAnalysis: string; selfAdaptationApplied: string } {
  const { trade, exitCategory, exitReason, targetAchievedPct, peakTargetPct, pnlPct, updatedWeight, entryContext } =
    params;
  const cal = getTraderCalibration();
  let nextThreshold = cal.minEntryScoreThreshold;
  let nextTargetScale = cal.targetScaleFactor;
  let nextSlScale = cal.stopLossScaleFactor;
  let nextSensitivity = cal.earlyExitSensitivity;

  const entryRsi = typeof entryContext.rsi14 === 'number' ? entryContext.rsi14 : null;
  const entryScore = typeof entryContext.compositeScore === 'number' ? entryContext.compositeScore : null;
  const wtStr = updatedWeight ? `${updatedWeight.weightMultiplier.toFixed(2)}x` : '1.00x';

  let postMortemAnalysis = '';
  let lessonLearned = '';
  const changes: string[] = [];

  if (exitCategory === 'TARGET_HIT' || targetAchievedPct >= 100) {
    postMortemAnalysis = `Target 100% achieved (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}% option return). ${trade.strategyName} read structure accurately with max drawdown limited to -${trade.maePts} pts.`;
    lessonLearned = `Confirmations aligned; retain strategy edge and gradually normalize overly strict filters.`;
    nextThreshold = Math.max(2.0, Number((nextThreshold - 0.04).toFixed(2)));
    nextTargetScale = Math.min(1.12, Number((nextTargetScale + 0.02).toFixed(2)));
    changes.push(`${trade.strategyName} wt ${wtStr}`, `Target scale ${nextTargetScale.toFixed(2)}x`);
  } else if (exitCategory === 'EARLY_EXIT_CHART') {
    postMortemAnalysis = `Missed full target (${targetAchievedPct.toFixed(0)}% realized, ${peakTargetPct.toFixed(0)}% peak). Chart flipped against ${trade.optionType} (${exitReason}). Exiting on structure flip preserved capital vs waiting for full SL.`;
    lessonLearned =
      peakTargetPct >= 55
        ? `Reached ${peakTargetPct.toFixed(0)}% of target before chart reversal — tighten target projection slightly so profits are locked before exhaustion.`
        : `Chart structure failed early before 55% target — raise minimum entry confirmation score.`;
    if (peakTargetPct >= 55) {
      nextTargetScale = Math.max(0.74, Number((nextTargetScale - 0.04).toFixed(2)));
      changes.push(`Target scale tightened ${cal.targetScaleFactor.toFixed(2)}x → ${nextTargetScale.toFixed(2)}x`);
    } else {
      nextThreshold = Math.min(3.5, Number((nextThreshold + 0.1).toFixed(2)));
      changes.push(`Entry score threshold raised ${cal.minEntryScoreThreshold.toFixed(2)} → ${nextThreshold.toFixed(2)}`);
    }
    changes.push(`${trade.strategyName} wt ${wtStr}`);
  } else if (exitCategory === 'EARLY_EXIT_CONDITION') {
    postMortemAnalysis = `Target not met (${targetAchievedPct.toFixed(0)}% achieved, ${peakTargetPct.toFixed(0)}% peak). Market conditions/breadth deteriorated (${exitReason}), invalidating initial momentum thesis.`;
    lessonLearned = `Market regime or NSE breadth shifted mid-trade; tighten target scaling and require stronger multi-strategy score.`;
    nextThreshold = Math.min(3.5, Number((nextThreshold + 0.08).toFixed(2)));
    nextTargetScale = Math.max(0.75, Number((nextTargetScale - 0.03).toFixed(2)));
    changes.push(
      `Entry bar ${cal.minEntryScoreThreshold.toFixed(2)} → ${nextThreshold.toFixed(2)}`,
      `Target scale → ${nextTargetScale.toFixed(2)}x`,
    );
  } else if (exitCategory === 'EARLY_EXIT_NEWS') {
    postMortemAnalysis = `Target interrupted at ${targetAchievedPct.toFixed(0)}% by breaking news catalyst (${exitReason}). Technicals were overridden by sudden macro/index headline flow.`;
    lessonLearned = `Breaking news shock invalidated technical setup — switch early-exit sensitivity to STRICT during high-impact news windows.`;
    nextSensitivity = 'STRICT';
    changes.push(`Early-exit sensitivity → STRICT`, `${trade.strategyName} wt ${wtStr}`);
  } else if (exitCategory === 'STOP_LOSS_HIT' || pnlPct < 0) {
    const peakNote =
      peakTargetPct >= 60
        ? `Prediction reached ${peakTargetPct.toFixed(0)}% of target (+${trade.mfePts} pts) before reversing all the way to SL — target distance was too ambitious.`
        : `Price moved adversely almost immediately (Peak ${peakTargetPct.toFixed(0)}% of target; Entry RSI ${entryRsi ?? 'n/a'}, Score ${entryScore ?? 'n/a'}) — false breakout / chop entry.`;
    postMortemAnalysis = `Prediction missed target (${targetAchievedPct.toFixed(0)}% final, ${peakTargetPct.toFixed(0)}% peak). ${peakNote} ${exitReason}`;
    if (peakTargetPct >= 60) {
      lessonLearned = `Trim target distance (${cal.targetScaleFactor.toFixed(2)}x → ${Math.max(0.72, nextTargetScale - 0.06).toFixed(2)}x) to bank realistic swings instead of round-tripping.`;
      nextTargetScale = Math.max(0.72, Number((nextTargetScale - 0.06).toFixed(2)));
      changes.push(`Target scale ${cal.targetScaleFactor.toFixed(2)}x → ${nextTargetScale.toFixed(2)}x`);
    } else {
      lessonLearned = `Avoid low-conviction chop entries — raise minimum entry score threshold and dampen ${trade.strategyName} weight.`;
      nextThreshold = Math.min(3.6, Number((nextThreshold + 0.14).toFixed(2)));
      nextSlScale = Math.min(1.2, Number((nextSlScale + 0.04).toFixed(2)));
      changes.push(`Entry bar ${cal.minEntryScoreThreshold.toFixed(2)} → ${nextThreshold.toFixed(2)}`);
    }
    changes.push(`${trade.strategyName} wt ${wtStr}`);
  } else {
    postMortemAnalysis = `Closed at ${targetAchievedPct.toFixed(0)}% of target (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}%). ${exitReason}`;
    lessonLearned = `Partial/manual close logged; strategy weight calibrated to ${wtStr}.`;
    changes.push(`${trade.strategyName} wt ${wtStr}`);
  }

  const selfAdaptationApplied = changes.join(' · ');
  const nowIso = new Date().toISOString();
  const nextTotalUpdates = cal.totalSelfUpdates + 1;
  const calibrationSummary = `Entry score threshold ±${nextThreshold.toFixed(2)} · Target scale ${nextTargetScale.toFixed(2)}x · SL scale ${nextSlScale.toFixed(2)}x · Exit guard ${nextSensitivity} (${nextTotalUpdates} self-updates applied).`;

  db.prepare(`
    UPDATE trader_calibration SET
      min_entry_score_threshold = @minThreshold,
      target_scale_factor = @targetScale,
      stop_loss_scale_factor = @slScale,
      early_exit_sensitivity = @sensitivity,
      total_self_updates = @totalUpdates,
      last_calibrated_at = @nowIso,
      calibration_summary = @summary
    WHERE id = 'default'
  `).run({
    minThreshold: nextThreshold,
    targetScale: nextTargetScale,
    slScale: nextSlScale,
    sensitivity: nextSensitivity,
    totalUpdates: nextTotalUpdates,
    nowIso,
    summary: calibrationSummary,
  });

  db.prepare(`
    INSERT INTO learning_episodes (
      id, trade_id, contract_label, strategy_id, outcome_category,
      target_achieved_pct, failure_or_exit_reason, lesson_learned, parameter_change, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `ep-${crypto.randomUUID().slice(0, 10)}`,
    trade.id,
    trade.contractLabel,
    trade.strategyId,
    exitCategory,
    targetAchievedPct,
    exitReason || postMortemAnalysis,
    lessonLearned,
    selfAdaptationApplied,
    nowIso,
  );

  return { postMortemAnalysis, selfAdaptationApplied };
}

async function enrichPostMortemWithGeminiAsync(tradeId: string, trade: JournalTradeRecord): Promise<void> {
  const key = process.env.GEMINI_API_KEY;
  if (!key || key === 'MY_GEMINI_API_KEY' || key.trim().length < 10) return;
  if (Date.now() - lastPostMortemGeminiAt < 25_000) return;
  lastPostMortemGeminiAt = Date.now();

  try {
    const ai = new GoogleGenAI({ apiKey: key.trim() });
    const prompt = `You are a senior NSE Nifty/BankNifty options trading risk coach. In 2 concise sentences (max 55 words), diagnose why this trade exited and how to improve future entries/targets:\nContract: ${trade.contractLabel}\nStrategy: ${trade.strategyName}\nOutcome: ${trade.status} (${trade.exitCategory})\nTarget Achieved: ${trade.targetAchievedPct}% (Peak: ${trade.peakTargetPct}%)\nP&L: ${trade.pnlPct}%\nTrigger/Exit Reason: ${trade.exitReason}`;
    const resp = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
    });
    const text = resp.text?.trim();
    if (text && text.length > 20) {
      db.prepare('UPDATE trade_journal SET post_mortem_analysis = ? WHERE id = ?').run(text.slice(0, 420), tradeId);
    }
  } catch {
    // Keep deterministic post-mortem analysis on quota/network hiccup
  }
}

export function resolveJournalTrade(
  id: string,
  status: 'WON' | 'LOST' | 'SCRATCHED' | 'EARLY_EXIT',
  opts?: {
    exitSpot?: number | null;
    exitPremium?: number | null;
    exitCategory?: TradeExitCategory;
    exitReason?: string;
    notes?: string;
  },
): { trade: JournalTradeRecord; updatedWeight: StrategyLearningWeight | null } | null {
  const row = db.prepare('SELECT * FROM trade_journal WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  const trade = mapJournalRow(row);

  let entryContext: Record<string, unknown> = {};
  try {
    entryContext = JSON.parse(String(row.entry_context_json || '{}')) as Record<string, unknown>;
  } catch {
    entryContext = {};
  }

  const exitSpot =
    typeof opts?.exitSpot === 'number' && Number.isFinite(opts.exitSpot)
      ? opts.exitSpot
      : status === 'WON'
        ? trade.targetSpot
        : status === 'LOST'
          ? trade.stopLossSpot
          : trade.spotAtSignal;

  const exitPremium =
    typeof opts?.exitPremium === 'number' && Number.isFinite(opts.exitPremium) ? opts.exitPremium : null;

  const exitCategory: TradeExitCategory =
    opts?.exitCategory ||
    (status === 'WON'
      ? 'TARGET_HIT'
      : status === 'LOST'
        ? 'STOP_LOSS_HIT'
        : status === 'EARLY_EXIT'
          ? 'EARLY_EXIT_CONDITION'
          : 'MANUAL_CLOSE');

  let targetAchievedPct =
    status === 'WON' ? 100 : computeTargetProgressPct(trade, exitSpot);
  if (status === 'LOST' && targetAchievedPct > 0) {
    targetAchievedPct = 0;
  }
  const peakTargetPct = Math.max(trade.peakTargetPct, Math.max(0, targetAchievedPct));

  let pnlPct = 0;
  if (trade.entryPremium && trade.entryPremium > 0 && exitPremium !== null && exitPremium >= 0) {
    pnlPct = ((exitPremium - trade.entryPremium) / trade.entryPremium) * 100;
  } else if (
    status === 'WON' &&
    trade.entryPremium &&
    trade.entryPremium > 0 &&
    trade.targetPremium &&
    trade.targetPremium > trade.entryPremium
  ) {
    pnlPct = ((trade.targetPremium - trade.entryPremium) / trade.entryPremium) * 100;
  } else if (
    status === 'LOST' &&
    trade.entryPremium &&
    trade.entryPremium > 0 &&
    trade.stopLossPremium &&
    trade.stopLossPremium < trade.entryPremium
  ) {
    pnlPct = ((trade.stopLossPremium - trade.entryPremium) / trade.entryPremium) * 100;
  } else if (exitSpot > 0 && trade.spotAtSignal > 0 && exitSpot !== trade.spotAtSignal) {
    const spotMovePct =
      trade.optionType === 'CE'
        ? ((exitSpot - trade.spotAtSignal) / trade.spotAtSignal) * 100
        : ((trade.spotAtSignal - exitSpot) / trade.spotAtSignal) * 100;
    const rawLeveraged = Math.max(-85, Math.min(250, spotMovePct * 14));
    if (status === 'WON') pnlPct = Math.max(12, Math.abs(rawLeveraged));
    else if (status === 'LOST') pnlPct = -Math.max(12, Math.abs(rawLeveraged));
    else pnlPct = rawLeveraged;
  } else {
    pnlPct = status === 'WON' ? 32 : status === 'LOST' ? -25 : 0;
  }

  const exitReason =
    opts?.exitReason?.trim() ||
    opts?.notes?.trim() ||
    (exitCategory === 'TARGET_HIT'
      ? `Target spot ${trade.targetSpot.toLocaleString('en-IN')} reached.`
      : exitCategory === 'STOP_LOSS_HIT'
        ? `Stop-loss spot ${trade.stopLossSpot.toLocaleString('en-IN')} hit.`
        : `Closed at spot ${exitSpot.toLocaleString('en-IN')} (${targetAchievedPct}% of target).`);

  const resolvedIso = new Date().toISOString();
  const mergedNotes = opts?.notes?.trim() ? `${trade.notes} | ${opts.notes.trim()}` : trade.notes;

  // Persist base close metrics first so recomputeStrategyWeight picks up this trade
  db.prepare(`
    UPDATE trade_journal SET
      status = @status,
      exit_category = @exitCategory,
      exit_reason = @exitReason,
      target_achieved_pct = @targetAchievedPct,
      peak_target_pct = @peakTargetPct,
      exit_spot = @exitSpot,
      exit_premium = @exitPremium,
      pnl_pct = @pnlPct,
      notes = @notes,
      resolved_at = @resolvedAt,
      last_checked_at = @resolvedAt,
      learning_applied = 1
    WHERE id = @id
  `).run({
    id,
    status,
    exitCategory,
    exitReason,
    targetAchievedPct: Number(targetAchievedPct.toFixed(1)),
    peakTargetPct: Number(peakTargetPct.toFixed(1)),
    exitSpot: Number(exitSpot.toFixed(2)),
    exitPremium: exitPremium !== null ? Number(exitPremium.toFixed(2)) : null,
    pnlPct: Number(pnlPct.toFixed(1)),
    notes: mergedNotes,
    resolvedAt: resolvedIso,
  });

  const updatedWeight = recomputeStrategyWeight(trade.strategyId);
  const { postMortemAnalysis, selfAdaptationApplied } = buildSelfCalibrationAndPostMortem({
    trade: { ...trade, peakTargetPct, targetAchievedPct },
    exitCategory,
    exitReason,
    targetAchievedPct,
    peakTargetPct,
    pnlPct,
    updatedWeight,
    entryContext,
  });

  db.prepare(`
    UPDATE trade_journal SET
      post_mortem_analysis = @postMortem,
      self_adaptation_applied = @adaptation
    WHERE id = @id
  `).run({
    id,
    postMortem: postMortemAnalysis,
    adaptation: selfAdaptationApplied,
  });

  const refreshed = db.prepare('SELECT * FROM trade_journal WHERE id = ?').get(id) as Record<string, unknown>;
  const finalTrade = mapJournalRow(refreshed);

  if (status !== 'WON') {
    void enrichPostMortemWithGeminiAsync(id, finalTrade);
  }

  return { trade: finalTrade, updatedWeight };
}

export function evaluateOpenJournalTrades(
  snapshots: IndexLiveSnapshot[],
  getChainFn: (idx: IndexCode) => LiveOptionChainSummary | null,
  liveScans?: Partial<Record<ScannerIndexCode, ChartScannerResult | null>>,
  recentNews?: NewsItem[],
): JournalTradeRecord[] {
  const openRows = db
    .prepare("SELECT * FROM trade_journal WHERE status = 'OPEN'")
    .all() as Array<Record<string, unknown>>;
  if (openRows.length === 0) return [];

  const resolvedList: JournalTradeRecord[] = [];
  const snapMap = new Map<IndexCode, IndexLiveSnapshot>();
  for (const s of snapshots) snapMap.set(s.index, s);
  const cal = getTraderCalibration();
  const nowIso = new Date().toISOString();

  for (const raw of openRows) {
    const trade = mapJournalRow(raw);
    const snap = snapMap.get(trade.indexCode);
    const chain = getChainFn(trade.indexCode);
    const scan = liveScans?.[trade.indexCode] || null;
    const liveSpot = chain?.underlyingValue ?? snap?.lastPrice ?? scan?.spotPrice ?? null;
    if (liveSpot === null || liveSpot <= 0) continue;

    const strikeRow = chain?.strikes.find((s) => s.strikePrice === trade.strikePrice);
    const livePrem = strikeRow
      ? trade.optionType === 'CE'
        ? strikeRow.ceLastPrice
        : strikeRow.peLastPrice
      : null;

    const favPts =
      trade.optionType === 'CE' ? liveSpot - trade.spotAtSignal : trade.spotAtSignal - liveSpot;
    const nextMfe = Math.max(trade.mfePts, Number(Math.max(0, favPts).toFixed(1)));
    const nextMae = Math.max(trade.maePts, Number(Math.max(0, -favPts).toFixed(1)));
    const curTargetPct = computeTargetProgressPct(trade, liveSpot);
    const nextPeakPct = Math.max(trade.peakTargetPct, Math.max(0, curTargetPct));

    db.prepare(
      'UPDATE trade_journal SET mfe_pts = ?, mae_pts = ?, target_achieved_pct = ?, peak_target_pct = ?, last_checked_at = ? WHERE id = ?',
    ).run(nextMfe, nextMae, curTargetPct, nextPeakPct, nowIso, trade.id);

    // 1. Check Hard Target Hit
    const hitTarget =
      trade.optionType === 'CE' ? liveSpot >= trade.targetSpot : liveSpot <= trade.targetSpot;
    if (hitTarget) {
      const res = resolveJournalTrade(trade.id, 'WON', {
        exitSpot: liveSpot,
        exitPremium: livePrem,
        exitCategory: 'TARGET_HIT',
        exitReason: `Target 100% achieved at live NSE spot ${liveSpot.toLocaleString('en-IN')}.`,
      });
      if (res) resolvedList.push(res.trade);
      continue;
    }

    // 1b. Institutional Breakeven+ Trailing Profit Lock (protects Profit Factor > 2.0):
    // Once a trade reaches >= 48% of target and retraces back below +12% progress, lock small gain instead of taking full SL
    if (nextPeakPct >= 48 && curTargetPct <= 12) {
      const res = resolveJournalTrade(trade.id, 'EARLY_EXIT', {
        exitSpot: liveSpot,
        exitPremium: livePrem,
        exitCategory: 'EARLY_EXIT_CHART',
        exitReason: `Institutional Breakeven+ Trail locked capital at ${curTargetPct.toFixed(0)}% after reaching ${nextPeakPct.toFixed(0)}% peak (prevents winner turning into full SL).`,
      });
      if (res) resolvedList.push(res.trade);
      continue;
    }

    // 2. Check Hard Stop Loss Hit
    const hitStop =
      trade.optionType === 'CE' ? liveSpot <= trade.stopLossSpot : liveSpot >= trade.stopLossSpot;
    if (hitStop) {
      const res = resolveJournalTrade(trade.id, 'LOST', {
        exitSpot: liveSpot,
        exitPremium: livePrem,
        exitCategory: 'STOP_LOSS_HIT',
        exitReason: `Stop loss triggered at live NSE spot ${liveSpot.toLocaleString('en-IN')} (Peak target ${nextPeakPct.toFixed(0)}%).`,
      });
      if (res) resolvedList.push(res.trade);
      continue;
    }

    // 3. Check Breaking News Reversal Exit (detected AFTER trade opened)
    if (recentNews && recentNews.length > 0) {
      const opposingDir = trade.optionType === 'CE' ? 'Bearish' : 'Bullish';
      const shockNews = recentNews.find(
        (n) =>
          n.firstDetectedAt > trade.openedAt &&
          (n.priority === 'CRITICAL' || (cal.earlyExitSensitivity === 'STRICT' && n.priority === 'HIGH')) &&
          n.affectedIndices.includes(trade.indexCode) &&
          (n.indexImpacts[trade.indexCode]?.direction === opposingDir || n.sentiment === opposingDir),
      );
      if (shockNews) {
        const res = resolveJournalTrade(trade.id, 'EARLY_EXIT', {
          exitSpot: liveSpot,
          exitPremium: livePrem,
          exitCategory: 'EARLY_EXIT_NEWS',
          exitReason: `News reversal exit (${shockNews.priority} ${opposingDir}): "${shockNews.headline.slice(0, 95)}"`,
        });
        if (res) resolvedList.push(res.trade);
        continue;
      }
    }

    // 4. Check Live Chart Reversal Exit (SuperTrend + VWAP + Composite Score flip)
    if (scan) {
      const scoreThreshold = cal.earlyExitSensitivity === 'STRICT' ? 1.5 : cal.earlyExitSensitivity === 'PATIENT' ? 2.8 : 2.1;
      const chartFlippedAgainstCe =
        trade.optionType === 'CE' &&
        scan.indicators.supertrendDir === 'BEARISH' &&
        scan.indicators.vwap !== null &&
        liveSpot < scan.indicators.vwap &&
        scan.tradeTicket.compositeScore <= -scoreThreshold;
      const chartFlippedAgainstPe =
        trade.optionType === 'PE' &&
        scan.indicators.supertrendDir === 'BULLISH' &&
        scan.indicators.vwap !== null &&
        liveSpot > scan.indicators.vwap &&
        scan.tradeTicket.compositeScore >= scoreThreshold;

      if (chartFlippedAgainstCe || chartFlippedAgainstPe) {
        const res = resolveJournalTrade(trade.id, 'EARLY_EXIT', {
          exitSpot: liveSpot,
          exitPremium: livePrem,
          exitCategory: 'EARLY_EXIT_CHART',
          exitReason: `Chart flipped ${chartFlippedAgainstCe ? 'Bearish' : 'Bullish'} (SuperTrend ${scan.indicators.supertrendDir}, VWAP ${scan.indicators.vwap}, Score ${scan.tradeTicket.compositeScore}) — exited at ${curTargetPct.toFixed(0)}% of target.`,
        });
        if (res) resolvedList.push(res.trade);
        continue;
      }

      // 5. Check Market Condition / Breadth Shift Exit
      const adv = scan.breadth.advances;
      const dec = scan.breadth.declines;
      const breadthFlippedAgainstCe =
        trade.optionType === 'CE' && adv !== null && dec !== null && dec > 0 && adv / dec < 0.65 && curTargetPct < 50;
      const breadthFlippedAgainstPe =
        trade.optionType === 'PE' && adv !== null && dec !== null && adv > 0 && dec / adv < 0.65 && curTargetPct < 50;
      const hoursOpen = (Date.now() - new Date(trade.openedAt).getTime()) / 3600_000;
      const timeDecayStall = hoursOpen >= 4.5 && curTargetPct < 20;

      if (breadthFlippedAgainstCe || breadthFlippedAgainstPe || timeDecayStall) {
        const reason = timeDecayStall
          ? `Condition timeout: open ${hoursOpen.toFixed(1)}h with only ${curTargetPct.toFixed(0)}% progress — exited to protect against option Theta decay.`
          : `Market condition shift: NSE breadth flipped (${adv}↑ / ${dec}↓) against ${trade.optionType} position — exited at ${curTargetPct.toFixed(0)}% of target.`;
        const res = resolveJournalTrade(trade.id, 'EARLY_EXIT', {
          exitSpot: liveSpot,
          exitPremium: livePrem,
          exitCategory: 'EARLY_EXIT_CONDITION',
          exitReason: reason,
        });
        if (res) resolvedList.push(res.trade);
        continue;
      }
    }
  }

  return resolvedList;
}
