import { getLatestIndexSnapshots } from './db.js';
import { getCachedInstitutionalSnapshot } from './institutionalData.js';
import {
  getLatestCalibrationShiftPct,
  getRegimeWeightMultiplier,
  getStrategyWeightsMap,
  getTraderCalibration,
} from './learningEngine.js';
import { getCachedMacroFlows } from './macroFlows.js';
import { getCachedOptionChain } from './nseOptionChain.js';
import { runTimeMachineSimulation } from './timeMachine.js';
import type {
  ChartScannerResult,
  IndexBreadthInfo,
  OhlcBar,
  OptionGreeks,
  ScannerIndexCode,
  ScannerTimeframe,
  ScreenerRow,
  StrategyId,
  StrategySignal,
} from './types.js';
import { fetchYahooChartSafe, type YahooChartCacheEntry } from './yahooClient.js';

const YAHOO_SYMBOLS: Record<ScannerIndexCode, string> = {
  NIFTY_50: '^NSEI',
  BANK_NIFTY: '^NSEBANK',
};

const DISPLAY_NAMES: Record<ScannerIndexCode, string> = {
  NIFTY_50: 'NIFTY 50',
  BANK_NIFTY: 'BANK NIFTY',
};

const STRIKE_STEPS: Record<ScannerIndexCode, number> = {
  NIFTY_50: 50,
  BANK_NIFTY: 100,
};

const LOT_SIZES: Record<ScannerIndexCode, number> = {
  NIFTY_50: 75,
  BANK_NIFTY: 30,
};

const RISK_FREE_RATE = 0.065;

interface BarCacheEntry {
  bars: OhlcBar[];
  metaPrice: number | null;
  metaPrevClose: number | null;
  fetchedAtMs: number;
}

const barCache = new Map<string, BarCacheEntry>();
const BAR_CACHE_TTL_MS = 45_000;

interface NseBreadthCacheEntry {
  byIndex: Map<
    ScannerIndexCode,
    {
      last: number | null;
      open: number | null;
      high: number | null;
      low: number | null;
      previousClose: number | null;
      advances: number | null;
      declines: number | null;
      unchanged: number | null;
      peRatio: number | null;
      pbRatio: number | null;
    }
  >;
  indiaVix: number | null;
  fetchedAtMs: number;
}

let nseBreadthCache: NseBreadthCacheEntry | null = null;

function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

function normCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * absX);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
      Math.exp(-absX * absX);
  return 0.5 * (1 + sign * y);
}

function parseNseExpiryDaysRemaining(expiryDate: string | null): number {
  if (!expiryDate) return 3;
  const parts = expiryDate.split('-');
  if (parts.length !== 3) return 3;
  const months: Record<string, number> = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  };
  const day = Number(parts[0]);
  const mon = months[parts[1].toLowerCase()];
  const year = Number(parts[2]);
  if (!Number.isFinite(day) || mon === undefined || !Number.isFinite(year)) return 3;
  const expiryUtc = Date.UTC(year, mon, day, 10, 0, 0);
  const diffDays = (expiryUtc - Date.now()) / (1000 * 60 * 60 * 24);
  return Number(Math.max(0.25, diffDays).toFixed(2));
}

function computeOptionGreeks(
  spot: number,
  strike: number,
  dteDays: number,
  optionType: 'CE' | 'PE',
  ivPct: number,
): OptionGreeks {
  const sigma = Math.max(0.06, ivPct / 100);
  const T = Math.max(0.25, dteDays) / 365;
  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(spot / strike) + (RISK_FREE_RATE + 0.5 * sigma * sigma) * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const delta = optionType === 'CE' ? normCdf(d1) : normCdf(d1) - 1;
  const gamma = normPdf(d1) / (spot * sigma * sqrtT);
  const term1 = -(spot * normPdf(d1) * sigma) / (2 * sqrtT);
  const thetaAnnual =
    optionType === 'CE'
      ? term1 - RISK_FREE_RATE * strike * Math.exp(-RISK_FREE_RATE * T) * normCdf(d2)
      : term1 + RISK_FREE_RATE * strike * Math.exp(-RISK_FREE_RATE * T) * normCdf(-d2);
  return {
    delta: Number(delta.toFixed(2)),
    gamma: Number(gamma.toFixed(5)),
    thetaPerDay: Number((thetaAnnual / 365).toFixed(2)),
    vegaPerPct: Number(((spot * normPdf(d1) * sqrtT) / 100).toFixed(2)),
    dteDays,
  };
}

async function fetchYahooOhlc(
  index: ScannerIndexCode,
  interval: ScannerTimeframe | '1d',
): Promise<YahooChartCacheEntry> {
  const rangeMap: Record<ScannerTimeframe | '1d', string> = {
    '5m': '5d',
    '15m': '1mo',
    '60m': '6mo',
    '1d': '2y',
  };
  const ttl = interval === '1d' ? 15 * 60_000 : 60_000;
  return fetchYahooChartSafe(YAHOO_SYMBOLS[index], interval, rangeMap[interval], ttl);
}

async function fetchNseBreadth(): Promise<NseBreadthCacheEntry> {
  if (nseBreadthCache && Date.now() - nseBreadthCache.fetchedAtMs < 45_000) {
    return nseBreadthCache;
  }
  const map: NseBreadthCacheEntry['byIndex'] = new Map();
  let indiaVix: number | null = null;
  try {
    const resp = await fetch('https://www.nseindia.com/api/allIndices', {
      signal: AbortSignal.timeout(5500),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://www.nseindia.com/',
      },
    });
    if (resp.ok) {
      const json = (await resp.json()) as { data?: Array<Record<string, unknown>> };
      for (const row of json.data || []) {
        const idxName = String(row.index || '');
        if (idxName === 'INDIA VIX' && typeof row.last === 'number') {
          indiaVix = Number(row.last.toFixed(2));
        } else if (idxName === 'NIFTY 50' || idxName === 'NIFTY BANK') {
          const code: ScannerIndexCode = idxName === 'NIFTY 50' ? 'NIFTY_50' : 'BANK_NIFTY';
          map.set(code, {
            last: typeof row.last === 'number' ? Number(row.last) : null,
            open: typeof row.open === 'number' ? Number(row.open) : null,
            high: typeof row.high === 'number' ? Number(row.high) : null,
            low: typeof row.low === 'number' ? Number(row.low) : null,
            previousClose: typeof row.previousClose === 'number' ? Number(row.previousClose) : null,
            advances: row.advances !== undefined ? Number(row.advances) : null,
            declines: row.declines !== undefined ? Number(row.declines) : null,
            unchanged: row.unchanged !== undefined ? Number(row.unchanged) : null,
            peRatio: row.pe !== undefined ? Number(row.pe) : null,
            pbRatio: row.pb !== undefined ? Number(row.pb) : null,
          });
        }
      }
      nseBreadthCache = { byIndex: map, indiaVix, fetchedAtMs: Date.now() };
      return nseBreadthCache;
    }
  } catch {
    // Use existing cache if NSE temporarily blocks
  }
  return nseBreadthCache || { byIndex: map, indiaVix, fetchedAtMs: Date.now() };
}

function getIstDateKey(unixSec: number): string {
  return new Date((unixSec + 19800) * 1000).toISOString().slice(0, 10);
}

function getIstMinutesOfDay(unixSec: number): number {
  const d = new Date((unixSec + 19800) * 1000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

function computeEma(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = Number(ema.toFixed(2));
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = Number(ema.toFixed(2));
  }
  return out;
}

function computeRsi(closes: number[], period = 14): number | null {
  if (closes.length <= period) return null;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum -= diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
  }
  if (avgLoss === 0) return 100;
  return Number((100 - 100 / (1 + avgGain / avgLoss)).toFixed(1));
}

function computeMacdHistogram(closes: number[]): number | null {
  if (closes.length < 35) return null;
  const ema12 = computeEma(closes, 12);
  const ema26 = computeEma(closes, 26);
  const macdLine: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (ema12[i] !== null && ema26[i] !== null) {
      macdLine.push(ema12[i]! - ema26[i]!);
    }
  }
  if (macdLine.length < 9) return null;
  const sig = computeEma(macdLine, 9);
  const lastIdx = macdLine.length - 1;
  if (sig[lastIdx] === null) return null;
  return Number((macdLine[lastIdx] - sig[lastIdx]!).toFixed(2));
}

function computeAtrSeries(bars: OhlcBar[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (bars.length <= period) return out;
  const trs: number[] = [bars[0].high - bars[0].low];
  for (let i = 1; i < bars.length; i++) {
    const h = bars[i].high;
    const l = bars[i].low;
    const pc = bars[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = atr;
  for (let i = period; i < bars.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
    out[i] = atr;
  }
  return out;
}

function computeAdx14(bars: OhlcBar[], period = 14): number | null {
  if (bars.length < period * 2 + 2) return null;
  const trs: number[] = [0];
  const plusDm: number[] = [0];
  const minusDm: number[] = [0];
  for (let i = 1; i < bars.length; i++) {
    const h = bars[i].high;
    const l = bars[i].low;
    const pc = bars[i - 1].close;
    const upMove = h - bars[i - 1].high;
    const downMove = bars[i - 1].low - l;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    plusDm.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDm.push(downMove > upMove && downMove > 0 ? downMove : 0);
  }
  let smTr = 0;
  let smPlus = 0;
  let smMinus = 0;
  for (let i = 1; i <= period; i++) {
    smTr += trs[i];
    smPlus += plusDm[i];
    smMinus += minusDm[i];
  }
  const dxList: number[] = [];
  for (let i = period; i < bars.length; i++) {
    if (i > period) {
      smTr = smTr - smTr / period + trs[i];
      smPlus = smPlus - smPlus / period + plusDm[i];
      smMinus = smMinus - smMinus / period + minusDm[i];
    }
    const pdi = smTr > 0 ? (100 * smPlus) / smTr : 0;
    const mdi = smTr > 0 ? (100 * smMinus) / smTr : 0;
    const dx = pdi + mdi > 0 ? (100 * Math.abs(pdi - mdi)) / (pdi + mdi) : 0;
    dxList.push(dx);
  }
  if (dxList.length < period) return null;
  let adx = dxList.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let k = period; k < dxList.length; k++) {
    adx = (adx * (period - 1) + dxList[k]) / period;
  }
  return Number(adx.toFixed(1));
}

function computeSuperTrend(
  bars: OhlcBar[],
  period = 10,
  multiplier = 3,
): { levels: Array<number | null>; dirs: Array<1 | -1> } {
  const atr = computeAtrSeries(bars, period);
  const levels: Array<number | null> = new Array(bars.length).fill(null);
  const dirs: Array<1 | -1> = new Array(bars.length).fill(1);
  if (bars.length <= period) return { levels, dirs };

  let finalUpper = 0;
  let finalLower = 0;
  let trend: 1 | -1 = 1;

  for (let i = period; i < bars.length; i++) {
    const a = atr[i];
    if (a === null) continue;
    const hl2 = (bars[i].high + bars[i].low) / 2;
    const basicUpper = hl2 + multiplier * a;
    const basicLower = hl2 - multiplier * a;

    if (i === period) {
      finalUpper = basicUpper;
      finalLower = basicLower;
      trend = bars[i].close >= hl2 ? 1 : -1;
    } else {
      const prevClose = bars[i - 1].close;
      finalUpper = basicUpper < finalUpper || prevClose > finalUpper ? basicUpper : finalUpper;
      finalLower = basicLower > finalLower || prevClose < finalLower ? basicLower : finalLower;

      if (trend === 1 && bars[i].close < finalLower) {
        trend = -1;
      } else if (trend === -1 && bars[i].close > finalUpper) {
        trend = 1;
      }
    }

    dirs[i] = trend;
    levels[i] = Number((trend === 1 ? finalLower : finalUpper).toFixed(2));
  }

  return { levels, dirs };
}

function computeSessionVwap(bars: OhlcBar[]): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  let curDate = '';
  let cumPv = 0;
  let cumVol = 0;
  for (let i = 0; i < bars.length; i++) {
    const d = getIstDateKey(bars[i].time);
    if (d !== curDate) {
      curDate = d;
      cumPv = 0;
      cumVol = 0;
    }
    const typical = (bars[i].high + bars[i].low + bars[i].close) / 3;
    // NSE indices frequently return volume=0 from Yahoo chart; fall back to equal-weight TWAP inside session
    const w = bars[i].volume > 0 ? bars[i].volume : 1;
    cumPv += typical * w;
    cumVol += w;
    out[i] = Number((cumPv / cumVol).toFixed(2));
  }
  return out;
}

function detectCandleAndStructure(bars: OhlcBar[]): { candlePattern: string; structurePattern: string } {
  if (bars.length < 12) {
    return { candlePattern: 'Insufficient Bars', structurePattern: 'Pending' };
  }
  const cur = bars[bars.length - 1];
  const prev = bars[bars.length - 2];

  const body = Math.abs(cur.close - cur.open);
  const range = Math.max(0.01, cur.high - cur.low);
  const upperWick = cur.high - Math.max(cur.open, cur.close);
  const lowerWick = Math.min(cur.open, cur.close) - cur.low;
  const isBull = cur.close > cur.open;
  const isBear = cur.close < cur.open;

  let candlePattern = 'Neutral Consolidation';
  if (isBull && prev.close < prev.open && cur.close > prev.open && cur.open <= prev.close) {
    candlePattern = 'Bullish Engulfing';
  } else if (isBear && prev.close > prev.open && cur.close < prev.open && cur.open >= prev.close) {
    candlePattern = 'Bearish Engulfing';
  } else if (lowerWick > body * 1.9 && upperWick < range * 0.28) {
    candlePattern = 'Hammer / Bullish Pin Bar';
  } else if (upperWick > body * 1.9 && lowerWick < range * 0.28) {
    candlePattern = 'Shooting Star / Rejection Wick';
  } else if (body / range >= 0.72 && isBull) {
    candlePattern = 'Bullish Momentum Marubozu';
  } else if (body / range >= 0.72 && isBear) {
    candlePattern = 'Bearish Momentum Marubozu';
  } else if (cur.high <= prev.high && cur.low >= prev.low) {
    candlePattern = 'Inside Bar Compression';
  } else if (isBull && cur.close > prev.high) {
    candlePattern = 'Bullish Bar Breakout';
  } else if (isBear && cur.close < prev.low) {
    candlePattern = 'Bearish Bar Breakdown';
  }

  // Swing structure across last 12 bars split into two 6-bar windows
  const firstHalf = bars.slice(-12, -6);
  const secondHalf = bars.slice(-6);
  const hi1 = Math.max(...firstHalf.map((b) => b.high));
  const lo1 = Math.min(...firstHalf.map((b) => b.low));
  const hi2 = Math.max(...secondHalf.map((b) => b.high));
  const lo2 = Math.min(...secondHalf.map((b) => b.low));

  let structurePattern = 'Range Consolidation';
  if (hi2 > hi1 && lo2 > lo1) structurePattern = 'Higher Highs / Higher Lows (HH/HL Uptrend)';
  else if (hi2 < hi1 && lo2 < lo1) structurePattern = 'Lower Highs / Lower Lows (LH/LL Downtrend)';
  else if (hi2 > hi1 && lo2 < lo1) structurePattern = 'Broadening Expanding Swing';
  else if (hi2 < hi1 && lo2 > lo1) structurePattern = 'Symmetrical Coil / Volatility Squeeze';

  return { candlePattern, structurePattern };
}

function quickDirectionalBias(bars: OhlcBar[]): 'CE' | 'PE' | 'NEUTRAL' {
  if (bars.length < 30) return 'NEUTRAL';
  const closes = bars.map((b) => b.close);
  const e9 = computeEma(closes, 9);
  const e21 = computeEma(closes, 21);
  const st = computeSuperTrend(bars, 10, 3);
  const rsi = computeRsi(closes, 14);
  const last = bars.length - 1;
  const price = closes[last];

  let score = 0;
  if (e9[last] && e21[last]) {
    if (price > e9[last]! && e9[last]! > e21[last]!) score += 1;
    else if (price < e9[last]! && e9[last]! < e21[last]!) score -= 1;
  }
  if (st.dirs[last] === 1) score += 1;
  else score -= 1;
  if (rsi !== null) {
    if (rsi >= 55) score += 1;
    else if (rsi <= 45) score -= 1;
  }

  if (score >= 2) return 'CE';
  if (score <= -2) return 'PE';
  return 'NEUTRAL';
}

export async function scanIndexChart(
  index: ScannerIndexCode,
  timeframe: ScannerTimeframe,
): Promise<ChartScannerResult> {
  const [tfBarsEntry, bars5mEntry, bars15mEntry, bars60mEntry, dailyEntry, nseBreadth] = await Promise.all([
    fetchYahooOhlc(index, timeframe),
    fetchYahooOhlc(index, '5m'),
    fetchYahooOhlc(index, '15m'),
    fetchYahooOhlc(index, '60m'),
    fetchYahooOhlc(index, '1d'),
    fetchNseBreadth(),
  ]);

  const rawBars = tfBarsEntry.bars;
  const snaps = getLatestIndexSnapshots();
  const dbSnap = snaps.find((s) => s.index === index) || null;
  const nseRow = nseBreadth.byIndex.get(index) || null;
  const chain = getCachedOptionChain(index);
  const weightsMap = getStrategyWeightsMap();
  const calibration = getTraderCalibration();

  const lastBar = rawBars[rawBars.length - 1];
  const spotPrice = Number(
    (chain?.underlyingValue ?? nseRow?.last ?? dbSnap?.lastPrice ?? lastBar?.close ?? 0).toFixed(2),
  );
  const indiaVix = nseBreadth.indiaVix ?? dbSnap?.indiaVix ?? null;
  const dayOpen = nseRow?.open ?? dbSnap?.open ?? null;
  const dayHigh = nseRow?.high ?? dbSnap?.high ?? null;
  const dayLow = nseRow?.low ?? dbSnap?.low ?? null;
  const previousClose = nseRow?.previousClose ?? dbSnap?.previousClose ?? tfBarsEntry.metaPrevClose ?? null;

  // Enrich bars with EMA9, EMA21, EMA50, Session VWAP, SuperTrend
  const closes = rawBars.map((b) => b.close);
  const ema9Series = computeEma(closes, 9);
  const ema21Series = computeEma(closes, 21);
  const ema50Series = computeEma(closes, 50);
  const vwapSeries = computeSessionVwap(rawBars);
  const stSeries = computeSuperTrend(rawBars, 10, 3);
  const atrSeries = computeAtrSeries(rawBars, 14);
  const adx14 = computeAdx14(rawBars, 14);
  const rsi14 = computeRsi(closes, 14);
  const macdHist = computeMacdHistogram(closes);

  const enrichedBars: OhlcBar[] = rawBars.map((b, i) => ({
    ...b,
    ema9: ema9Series[i],
    ema21: ema21Series[i],
    ema50: ema50Series[i],
    vwap: vwapSeries[i],
    supertrend: stSeries.levels[i],
    supertrendDir: stSeries.dirs[i],
  }));

  const lastIdx = enrichedBars.length - 1;
  const ema9 = lastIdx >= 0 ? ema9Series[lastIdx] : null;
  const ema21 = lastIdx >= 0 ? ema21Series[lastIdx] : null;
  const ema50 = lastIdx >= 0 ? ema50Series[lastIdx] : null;
  const vwap = lastIdx >= 0 ? vwapSeries[lastIdx] : null;
  const atr14 = lastIdx >= 0 && atrSeries[lastIdx] !== null ? Number(atrSeries[lastIdx]!.toFixed(2)) : null;
  const supertrendLevel = lastIdx >= 0 ? stSeries.levels[lastIdx] : null;
  const supertrendDir: 'BULLISH' | 'BEARISH' | 'FLAT' =
    lastIdx >= 0 && supertrendLevel !== null ? (stSeries.dirs[lastIdx] === 1 ? 'BULLISH' : 'BEARISH') : 'FLAT';

  // Bollinger Bandwidth (20, 2)
  let bbWidthPct: number | null = null;
  if (closes.length >= 20) {
    const slice = closes.slice(-20);
    const mean = slice.reduce((a, b) => a + b, 0) / 20;
    const variance = slice.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / 20;
    const std = Math.sqrt(variance);
    bbWidthPct = mean > 0 ? Number((((4 * std) / mean) * 100).toFixed(2)) : null;
  }

  // 15-Minute Opening Range Breakout (ORB) from latest trading date in 15m/5m bars
  let orbHigh: number | null = null;
  let orbLow: number | null = null;
  const orbSourceBars = bars5mEntry.bars.length > 0 ? bars5mEntry.bars : enrichedBars;
  if (orbSourceBars.length > 0) {
    const latestDate = getIstDateKey(orbSourceBars[orbSourceBars.length - 1].time);
    const openingBars = orbSourceBars.filter((b) => {
      if (getIstDateKey(b.time) !== latestDate) return false;
      const mins = getIstMinutesOfDay(b.time);
      return mins >= 9 * 60 + 15 && mins < 9 * 60 + 30;
    });
    if (openingBars.length > 0) {
      orbHigh = Number(Math.max(...openingBars.map((b) => b.high)).toFixed(2));
      orbLow = Number(Math.min(...openingBars.map((b) => b.low)).toFixed(2));
    }
  }

  // Floor Pivots & CPR Width Classification from last completed daily candle
  let pivots: ChartScannerResult['pivots'] = null;
  let cprClassification: 'NARROW' | 'MODERATE' | 'WIDE' = 'MODERATE';
  const dBars = dailyEntry.bars;
  if (dBars.length >= 2) {
    const prevDayBar = dBars[dBars.length - 2];
    const pp = (prevDayBar.high + prevDayBar.low + prevDayBar.close) / 3;
    const bc = (prevDayBar.high + prevDayBar.low) / 2;
    const tc = 2 * pp - bc;
    const cprWidthPct = pp > 0 ? (Math.abs(tc - bc) / pp) * 100 : 0.35;
    if (cprWidthPct < 0.22) cprClassification = 'NARROW';
    else if (cprWidthPct > 0.55) cprClassification = 'WIDE';
    const r1 = 2 * pp - prevDayBar.low;
    const s1 = 2 * pp - prevDayBar.high;
    const r2 = pp + (prevDayBar.high - prevDayBar.low);
    const s2 = pp - (prevDayBar.high - prevDayBar.low);
    pivots = {
      pp: Number(pp.toFixed(1)),
      r1: Number(r1.toFixed(1)),
      r2: Number(r2.toFixed(1)),
      s1: Number(s1.toFixed(1)),
      s2: Number(s2.toFixed(1)),
    };
  }

  // Explicit Institutional Market Regime Classification (mirrors walk-forward causal engine)
  const isIntradayTf = timeframe !== '60m';
  const atrPct = spotPrice > 0 && atr14 ? (atr14 / spotPrice) * 100 : 0;
  let marketRegime: NonNullable<ChartScannerResult['marketRegime']> = 'RANGE_BOUND';
  if (atrPct > (isIntradayTf ? 0.32 : 1.75)) {
    marketRegime = 'HIGH_VOL_BREAKOUT';
  } else if ((adx14 ?? 0) >= 20 && (ema9 ?? 0) > (ema21 ?? 0) && spotPrice > (ema50 ?? 0)) {
    marketRegime = 'TRENDING_BULL';
  } else if ((adx14 ?? 0) >= 20 && (ema9 ?? 0) < (ema21 ?? 0) && spotPrice < (ema50 ?? 0)) {
    marketRegime = 'TRENDING_BEAR';
  }

  const { candlePattern, structurePattern } = detectCandleAndStructure(enrichedBars);

  // ===== EVALUATE ALL 7 STRATEGIES WITH GLOBAL + REGIME SELF-LEARNED WEIGHTS =====
  const makeStrategySignal = (
    strategyId: StrategyId,
    strategyName: string,
    category: StrategySignal['category'],
    rawScore: number,
    reading: string,
    reason: string,
  ): StrategySignal => {
    const globalWeight = weightsMap[strategyId]?.weightMultiplier ?? 1.0;
    const regimeWeight = getRegimeWeightMultiplier(strategyName, marketRegime);
    const learnedWeight = Number((0.6 * globalWeight + 0.4 * regimeWeight).toFixed(2));
    const signal: StrategySignal['signal'] = rawScore > 0 ? 'CE' : rawScore < 0 ? 'PE' : 'NEUTRAL';
    return {
      strategyId,
      strategyName,
      category,
      signal,
      rawScore,
      learnedWeight,
      weightedContribution: Number((rawScore * learnedWeight).toFixed(2)),
      reading,
      reason,
    };
  };

  const signals: StrategySignal[] = [];

  // 1. EMA Stack (9 / 21 / 50)
  let emaRaw = 0;
  let emaReading = 'EMAs mixed';
  let emaReason = 'EMA 9/21/50 ribbon lacks clean alignment.';
  if (ema9 !== null && ema21 !== null && ema50 !== null) {
    if (spotPrice > ema9 && ema9 > ema21 && ema21 > ema50) {
      emaRaw = 2;
      emaReading = `${ema9} > ${ema21} > ${ema50}`;
      emaReason = 'Full bullish EMA 9 > 21 > 50 ribbon with spot holding above fast EMA 9.';
    } else if (spotPrice > ema21 && ema9 > ema21) {
      emaRaw = 1;
      emaReading = `9 EMA ${ema9} > 21 EMA ${ema21}`;
      emaReason = 'Bullish short-term EMA crossover above 21 EMA.';
    } else if (spotPrice < ema9 && ema9 < ema21 && ema21 < ema50) {
      emaRaw = -2;
      emaReading = `${ema9} < ${ema21} < ${ema50}`;
      emaReason = 'Full bearish EMA 9 < 21 < 50 stack with spot pinned below EMA 9.';
    } else if (spotPrice < ema21 && ema9 < ema21) {
      emaRaw = -1;
      emaReading = `9 EMA ${ema9} < 21 EMA ${ema21}`;
      emaReason = 'Bearish short-term EMA slope below 21 EMA.';
    } else {
      emaReading = `Spot ${spotPrice} vs 21 EMA ${ema21}`;
    }
  }
  signals.push(makeStrategySignal('EMA_STACK', 'EMA 9/21/50 Ribbon Stack', 'Technical', emaRaw, emaReading, emaReason));

  // 2. Session VWAP Anchor
  let vwapRaw = 0;
  let vwapReading = vwap ? `VWAP ${vwap}` : 'VWAP N/A';
  let vwapReason = 'Price hovering inside neutral band around session VWAP.';
  if (vwap !== null && spotPrice > 0) {
    const distPct = ((spotPrice - vwap) / vwap) * 100;
    vwapReading = `${distPct >= 0 ? '+' : ''}${distPct.toFixed(2)}% vs VWAP (${vwap})`;
    if (distPct > 0.12) {
      vwapRaw = distPct > 0.35 ? 2 : 1;
      vwapReason = `Buyers control session value — spot holds ${distPct.toFixed(2)}% above session VWAP.`;
    } else if (distPct < -0.12) {
      vwapRaw = distPct < -0.35 ? -2 : -1;
      vwapReason = `Sellers control session value — spot remains ${Math.abs(distPct).toFixed(2)}% below VWAP.`;
    }
  }
  signals.push(makeStrategySignal('VWAP_ANCHOR', 'Session VWAP Anchor', 'Technical', vwapRaw, vwapReading, vwapReason));

  // 3. 15m Opening Range Breakout (ORB)
  let orbRaw = 0;
  let orbReading = orbHigh && orbLow ? `ORB ${orbLow}–${orbHigh}` : 'ORB Forming';
  let orbReason = 'Spot trading inside 15-minute opening range — awaiting breakout.';
  if (orbHigh !== null && orbLow !== null && spotPrice > 0) {
    if (spotPrice > orbHigh) {
      orbRaw = 2;
      orbReading = `Breakout > ${orbHigh}`;
      orbReason = `Spot (${spotPrice}) broke above 15m ORB high (${orbHigh}) confirming bullish expansion.`;
    } else if (spotPrice < orbLow) {
      orbRaw = -2;
      orbReading = `Breakdown < ${orbLow}`;
      orbReason = `Spot (${spotPrice}) broke below 15m ORB low (${orbLow}) confirming selling pressure.`;
    }
  }
  signals.push(makeStrategySignal('ORB_BREAKOUT', '15m Opening Range Breakout', 'Price Action', orbRaw, orbReading, orbReason));

  // 4. SuperTrend (10,3) + ATR Regime
  let stRaw = 0;
  let stReading = supertrendLevel ? `${supertrendDir} @ ${supertrendLevel}` : 'N/A';
  let stReason = 'SuperTrend neutral.';
  if (supertrendLevel !== null) {
    if (supertrendDir === 'BULLISH') {
      stRaw = spotPrice > supertrendLevel ? 2 : 1;
      stReason = `SuperTrend(10,3) is bullish with trailing support anchored at ${supertrendLevel}.`;
    } else if (supertrendDir === 'BEARISH') {
      stRaw = spotPrice < supertrendLevel ? -2 : -1;
      stReason = `SuperTrend(10,3) is bearish with overhead trailing resistance at ${supertrendLevel}.`;
    }
  }
  signals.push(makeStrategySignal('SUPERTREND_ATR', 'SuperTrend (10,3) + ATR Regime', 'Technical', stRaw, stReading, stReason));

  // 5. RSI (14) + MACD Momentum
  let momRaw = 0;
  let momReading = `RSI ${rsi14 ?? '—'} | MACD Hist ${macdHist ?? '—'}`;
  let momReason = 'Momentum oscillators neutral.';
  if (rsi14 !== null) {
    if (rsi14 >= 56 && (macdHist === null || macdHist > 0)) {
      momRaw = rsi14 >= 62 ? 2 : 1;
      momReason = `Bullish momentum impulse (RSI ${rsi14}, MACD Hist ${macdHist ?? 'n/a'}).`;
    } else if (rsi14 <= 44 && (macdHist === null || macdHist < 0)) {
      momRaw = rsi14 <= 38 ? -2 : -1;
      momReason = `Bearish momentum pressure (RSI ${rsi14}, MACD Hist ${macdHist ?? 'n/a'}).`;
    } else if (rsi14 > 78) {
      momRaw = 0;
      momReason = `RSI overbought (${rsi14}) — avoid chasing fresh CE without pullback.`;
    } else if (rsi14 < 22) {
      momRaw = 0;
      momReason = `RSI oversold (${rsi14}) — avoid chasing fresh PE into support bounce.`;
    }
  }
  signals.push(makeStrategySignal('RSI_MACD_MOMENTUM', 'RSI (14) + MACD Impulse', 'Technical', momRaw, momReading, momReason));

  // 6. Price Action Candle & Swing Structure
  let paRaw = 0;
  if (candlePattern.includes('Bullish') || candlePattern.includes('Hammer')) paRaw += 1;
  else if (candlePattern.includes('Bearish') || candlePattern.includes('Shooting Star')) paRaw -= 1;

  if (structurePattern.includes('HH/HL')) paRaw += 1;
  else if (structurePattern.includes('LH/LL')) paRaw -= 1;

  signals.push(
    makeStrategySignal(
      'PA_CANDLE_STRUCTURE',
      'Candle Pattern & Swing Structure',
      'Price Action',
      Math.max(-2, Math.min(2, paRaw)),
      candlePattern,
      `${candlePattern} within ${structurePattern}.`,
    ),
  );

  // 7. NSE OI Walls, PCR & Constituent Breadth
  let oiRaw = 0;
  const adv = nseRow?.advances ?? null;
  const dec = nseRow?.declines ?? null;
  const pcr = chain?.pcr ?? null;
  const oiParts: string[] = [];
  if (pcr !== null) {
    oiParts.push(`PCR ${pcr}`);
    if (pcr >= 1.15) oiRaw += 1;
    else if (pcr <= 0.78) oiRaw -= 1;
  }
  if (adv !== null && dec !== null && adv + dec > 0) {
    oiParts.push(`Adv/Dec ${adv}:${dec}`);
    if (adv > dec * 1.4) oiRaw += 1;
    else if (dec > adv * 1.4) oiRaw -= 1;
  }
  if (chain?.maxCeOiStrike && spotPrice >= chain.maxCeOiStrike && oiRaw > 0) {
    oiParts.push(`Near Call Wall ${chain.maxCeOiStrike}`);
  }
  if (chain?.maxPeOiStrike && spotPrice <= chain.maxPeOiStrike && oiRaw < 0) {
    oiParts.push(`Near Put Wall ${chain.maxPeOiStrike}`);
  }

  signals.push(
    makeStrategySignal(
      'OI_PCR_WALL',
      'NSE OI Walls, PCR & Breadth',
      'OI & Breadth',
      Math.max(-2, Math.min(2, oiRaw)),
      oiParts.join(' · ') || 'NSE Breadth Pending',
      oiRaw > 0
        ? `Put writing support (PCR ${pcr ?? '—'}) & positive constituent breadth (${adv ?? '—'}:${dec ?? '—'}).`
        : oiRaw < 0
          ? `Overhead Call writing pressure (PCR ${pcr ?? '—'}) & weak breadth (${adv ?? '—'}:${dec ?? '—'}).`
          : `Balanced OI positioning (PCR ${pcr ?? '—'}, Max Pain ${chain?.maxPainStrike ?? '—'}).`,
    ),
  );

  // Compute composite weighted score across all 7 strategies
  const compositeScore = Number(
    signals.reduce((sum, s) => sum + s.weightedContribution, 0).toFixed(2),
  );

  // Multi-timeframe confluence
  const dir5m = quickDirectionalBias(bars5mEntry.bars);
  const dir15m = quickDirectionalBias(bars15mEntry.bars);
  const dir60m = quickDirectionalBias(bars60mEntry.bars);

  const entryThreshold = calibration.minEntryScoreThreshold;
  let action: 'BUY_CE' | 'BUY_PE' | 'WAIT' = 'WAIT';
  let optionType: 'CE' | 'PE' | 'NONE' = 'NONE';
  if (compositeScore >= entryThreshold) {
    action = 'BUY_CE';
    optionType = 'CE';
  } else if (compositeScore <= -entryThreshold) {
    action = 'BUY_PE';
    optionType = 'PE';
  }

  const targetDir: 'CE' | 'PE' | 'NEUTRAL' = optionType === 'NONE' ? 'NEUTRAL' : optionType;
  const alignedCount = [dir5m, dir15m, dir60m].filter((d) => d !== 'NEUTRAL' && d === (optionType === 'NONE' ? dir15m : optionType)).length;

  // Institutional Multi-Dataset Execution Gate (Heavyweights + MTF + Macro/VIX + Intraday Window)
  const inst = getCachedInstitutionalSnapshot();
  const macro = getCachedMacroFlows();
  const hwScore = index === 'NIFTY_50' ? inst.niftyHeavyweightScore : inst.bankHeavyweightScore;
  const nowIstMins = getIstMinutesOfDay(Math.floor(Date.now() / 1000));
  let institutionalVetoReason: string | null = null;
  if (action !== 'WAIT') {
    if (isIntradayTf && dbSnap?.marketStatus === 'OPEN' && nowIstMins >= 14 * 60 + 45) {
      institutionalVetoReason = `Past 14:45 IST intraday entry cutoff — avoiding late option buyer theta decay before 15:10 IST square-off.`;
    } else if (isIntradayTf && adx14 !== null && adx14 < 15 && Math.abs(compositeScore) < 4.5) {
      institutionalVetoReason = `ADX(14) = ${adx14} < 15 chop regime — option buyers bleed theta in rangebound tape; await trend expansion.`;
    } else if (alignedCount < 2 && Math.abs(compositeScore) < 4.5) {
      institutionalVetoReason = `MTF alignment ${alignedCount}/3 too weak for institutional Profit Factor > 2.0 gate (need 2/3 timeframe alignment or score >= 4.5).`;
    } else if ((optionType === 'CE' && hwScore <= -28) || (optionType === 'PE' && hwScore >= 28)) {
      institutionalVetoReason = `Top-8 index heavyweights strongly diverge (${hwScore >= 0 ? '+' : ''}${hwScore} thrust) against ${optionType} — vetoed to avoid bull/bear trap.`;
    } else if (
      optionType === 'CE' &&
      macro.flowVerdict === 'Headwind (Outflow)' &&
      macro.crudeVerdict === 'Headwind (Spike)' &&
      Math.abs(compositeScore) < 4.5
    ) {
      institutionalVetoReason = `Dual FII Outflow + Crude Spike macro headwind requires stronger breakout score (>= 4.5) for CE.`;
    }
    if (institutionalVetoReason) {
      action = 'WAIT';
      optionType = 'NONE';
    }
  }

  let trendRegime: ChartScannerResult['trendRegime'] = 'Rangebound / Chop';
  if (compositeScore >= 5.5) trendRegime = 'Strong Uptrend';
  else if (compositeScore >= entryThreshold) trendRegime = 'Bullish Bias';
  else if (compositeScore <= -5.5) trendRegime = 'Strong Downtrend';
  else if (compositeScore <= -entryThreshold) trendRegime = 'Bearish Bias';

  // Pick dominant strategy that matches the composite direction
  const sortedStrategies = [...signals].sort((a, b) => {
    const aMatches = optionType === 'NONE' ? Math.abs(a.weightedContribution) : a.signal === optionType ? a.weightedContribution * (optionType === 'CE' ? 1 : -1) : -99;
    const bMatches = optionType === 'NONE' ? Math.abs(b.weightedContribution) : b.signal === optionType ? b.weightedContribution * (optionType === 'CE' ? 1 : -1) : -99;
    return bMatches - aMatches;
  });
  const dominant = sortedStrategies[0];

  // Calculate ATR-anchored Spot Entry Trigger, Target 1, Target 2, Stop Loss (Institutional Asymmetric >= 2.15R payoff)
  const step = STRIKE_STEPS[index];
  const fallbackAtr = spotPrice > 0 ? spotPrice * (timeframe === '5m' ? 0.0018 : timeframe === '15m' ? 0.003 : 0.006) : 50;
  const effectiveAtr = Math.max(step * 0.45, atr14 ?? fallbackAtr);
  const vixSlAdj = inst.indiaVixRankPct !== null && inst.indiaVixRankPct >= 75 ? 1.12 : 0.96;

  const evalDir: 'CE' | 'PE' = optionType === 'PE' ? 'PE' : compositeScore < 0 ? 'PE' : 'CE';
  const riskDist = Number((Math.max(step * 0.55, effectiveAtr * 0.98) * calibration.stopLossScaleFactor * vixSlAdj).toFixed(1));
  const reward1Dist = Number((riskDist * 2.15 * calibration.targetScaleFactor).toFixed(1));
  const reward2Dist = Number((riskDist * 2.95 * calibration.targetScaleFactor).toFixed(1));

  let spotEntryTrigger = spotPrice;
  let spotTarget1 = evalDir === 'CE' ? spotPrice + reward1Dist : spotPrice - reward1Dist;
  let spotTarget2 = evalDir === 'CE' ? spotPrice + reward2Dist : spotPrice - reward2Dist;
  let spotStopLoss = evalDir === 'CE' ? spotPrice - riskDist : spotPrice + riskDist;

  if (evalDir === 'CE') {
    if (supertrendLevel && supertrendLevel < spotPrice && spotPrice - supertrendLevel <= effectiveAtr * 2.0) {
      spotStopLoss = Math.min(spotStopLoss, Number((supertrendLevel - step * 0.15).toFixed(1)));
    }
    if (chain?.maxCeOiStrike && chain.maxCeOiStrike > spotPrice && chain.maxCeOiStrike - spotPrice < reward2Dist * 1.15) {
      spotTarget2 = Math.max(spotTarget1 + step * 0.3, chain.maxCeOiStrike - step * 0.1);
    }
  } else {
    if (supertrendLevel && supertrendLevel > spotPrice && supertrendLevel - spotPrice <= effectiveAtr * 2.0) {
      spotStopLoss = Math.max(spotStopLoss, Number((supertrendLevel + step * 0.15).toFixed(1)));
    }
    if (chain?.maxPeOiStrike && chain.maxPeOiStrike < spotPrice && spotPrice - chain.maxPeOiStrike < reward2Dist * 1.15) {
      spotTarget2 = Math.min(spotTarget1 - step * 0.3, chain.maxPeOiStrike + step * 0.1);
    }
  }

  spotEntryTrigger = Number(spotEntryTrigger.toFixed(1));
  spotTarget1 = Number(spotTarget1.toFixed(1));
  spotTarget2 = Number(spotTarget2.toFixed(1));
  spotStopLoss = Number(spotStopLoss.toFixed(1));

  const actualRiskPts = Math.max(10, Math.abs(spotEntryTrigger - spotStopLoss));
  const actualRewardPts = Math.max(10, Math.abs(spotTarget1 - spotEntryTrigger));
  const riskRewardRatio = `1 : ${(actualRewardPts / actualRiskPts).toFixed(2)}`;

  // Pick executable liquid NSE option contract (prefer 1-step ITM when near expiry or ATM premium < ₹55)
  const atmStrike = Math.round(spotPrice / step) * step;
  const atmRow = chain?.strikes.find((s) => s.strikePrice === atmStrike) || chain?.strikes[Math.floor((chain.strikes.length || 0) / 2)] || null;
  const atmLtp = atmRow ? (evalDir === 'CE' ? atmRow.ceLastPrice : atmRow.peLastPrice) : null;
  const dteDays = parseNseExpiryDaysRemaining(chain?.expiryDate ?? null);

  const itmStrike = evalDir === 'CE' ? atmStrike - step : atmStrike + step;
  const preferItm = dteDays <= 2.5 || (atmLtp !== null && atmLtp < 55);
  const itmRow = chain?.strikes.find((s) => s.strikePrice === itmStrike) || null;
  const strikeRow = preferItm && itmRow ? itmRow : atmRow;
  const contractStrike = strikeRow?.strikePrice ?? (preferItm ? itmStrike : atmStrike);
  const expiryDate = chain?.expiryDate ?? 'Weekly';

  const liveLtp =
    strikeRow ? (evalDir === 'CE' ? strikeRow.ceLastPrice : strikeRow.peLastPrice) : null;
  const bid = strikeRow ? (evalDir === 'CE' ? strikeRow.ceBid : strikeRow.peBid) : null;
  const ask = strikeRow ? (evalDir === 'CE' ? strikeRow.ceAsk : strikeRow.peAsk) : null;
  const iv = strikeRow ? (evalDir === 'CE' ? strikeRow.ceIv : strikeRow.peIv) : indiaVix ?? 13.5;

  const lotSize = LOT_SIZES[index];
  const capitalRequiredInr = liveLtp !== null ? Math.round(liveLtp * lotSize) : null;

  const greeks =
    spotPrice > 0
      ? computeOptionGreeks(spotPrice, contractStrike, dteDays, evalDir, iv ?? indiaVix ?? 13.5)
      : null;

  const absDelta = greeks ? Math.abs(greeks.delta) : 0.55;
  const premiumTargetVal =
    liveLtp !== null ? Number((liveLtp + actualRewardPts * absDelta).toFixed(1)) : null;
  const premiumStopLoss =
    liveLtp !== null ? Number(Math.max(5, liveLtp - actualRiskPts * absDelta).toFixed(1)) : null;

  const contractLabel = `${DISPLAY_NAMES[index]} ${contractStrike} ${evalDir} (${expiryDate})`;

  const conviction: 'High' | 'Medium' | 'Low' =
    action === 'WAIT'
      ? 'Low'
      : Math.abs(compositeScore) >= 5.0 && alignedCount >= 2
        ? 'High'
        : 'Medium';

  const entryRule =
    action === 'WAIT'
      ? institutionalVetoReason ||
        `No immediate entry — composite weighted score (${compositeScore}) is inside the chop band (-${entryThreshold.toFixed(2)} to +${entryThreshold.toFixed(2)}). Wait for breakout above ${orbHigh ?? pivots?.r1 ?? spotPrice} (CE) or below ${orbLow ?? pivots?.s1 ?? spotPrice} (PE).`
      : evalDir === 'CE'
        ? `Institutional Gate Passed (${marketRegime}, ADX ${adx14 ?? '—'}, HW ${hwScore >= 0 ? '+' : ''}${hwScore}, MTF ${alignedCount}/3): Enter ${contractLabel} on ${timeframe} candle hold above ${spotEntryTrigger.toLocaleString('en-IN')} with VWAP (${vwap ?? '—'}) & SuperTrend (${supertrendLevel ?? '—'}) intact.`
        : `Institutional Gate Passed (${marketRegime}, ADX ${adx14 ?? '—'}, HW ${hwScore >= 0 ? '+' : ''}${hwScore}, MTF ${alignedCount}/3): Enter ${contractLabel} on ${timeframe} candle hold below ${spotEntryTrigger.toLocaleString('en-IN')} with spot staying under VWAP (${vwap ?? '—'}) & SuperTrend (${supertrendLevel ?? '—'}).`;

  const invalidationRule =
    evalDir === 'CE'
      ? `Thesis invalidated immediately if ${timeframe} candle closes below Spot SL ${spotStopLoss.toLocaleString('en-IN')} or loses EMA-21 (${ema21 ?? '—'}) / SuperTrend (${supertrendLevel ?? '—'}).`
      : `Thesis invalidated immediately if ${timeframe} candle closes above Spot SL ${spotStopLoss.toLocaleString('en-IN')} or reclaims EMA-21 (${ema21 ?? '—'}) / SuperTrend (${supertrendLevel ?? '—'}).`;

  const timeExitRule =
    timeframe === '60m'
      ? 'Swing hold max 7 trading sessions; exit/roll before final 2 DTE to prevent expiry theta burn.'
      : 'Intraday only: enter before 14:45 IST, arm Breakeven+ at +1.1R, and square off strictly by 15:10 IST.';

  const exitRules: string[] = [
    `Breakeven+ Trail Lock: Once spot travels +48% toward Target 1 (${spotTarget1.toLocaleString('en-IN')}), trail Stop Loss above entry (+12%) so winning trades never turn into full losses.`,
    `Book 50%–75% at Spot Target 1 (${spotTarget1.toLocaleString('en-IN')})${premiumTargetVal ? ` (~₹${premiumTargetVal} premium)` : ''}; trail remainder to Target 2 (${spotTarget2.toLocaleString('en-IN')}).`,
    invalidationRule,
    timeExitRule,
  ];

  // Run The Time Machine (10,000-path intraday bootstrap + 2Y historical setup scan) + apply Empirical Forecast Calibration
  const timeMachine = runTimeMachineSimulation({
    timeframe,
    recentBars: enrichedBars.length >= 25 ? enrichedBars : bars15mEntry.bars,
    dailyBars: dailyEntry.bars,
    spotStart: spotPrice,
    targetSpot: spotTarget1,
    stopLossSpot: spotStopLoss,
    direction: optionType === 'NONE' ? 'NEUTRAL' : targetDir,
    dominantStrategyId: dominant.strategyId,
    dominantStrategyName: dominant.strategyName,
    optionLtp: liveLtp,
    greeks,
  });

  const calShift = getLatestCalibrationShiftPct();
  if (calShift !== 0) {
    timeMachine.honestOddsPct = Number(Math.max(12, Math.min(86, timeMachine.honestOddsPct + calShift)).toFixed(1));
  }

  return {
    index,
    displayName: DISPLAY_NAMES[index],
    timeframe,
    spotPrice,
    dayOpen,
    dayHigh,
    dayLow,
    previousClose,
    indiaVix,
    trendRegime,
    marketRegime,
    cprClassification,
    mtfConfluence: {
      tf5m: dir5m,
      tf15m: dir15m,
      tf60m: dir60m,
      alignedCount,
    },
    indicators: {
      ema9,
      ema21,
      ema50,
      vwap,
      rsi14,
      adx14,
      macdHist,
      atr14,
      supertrendLevel,
      supertrendDir,
      orbHigh,
      orbLow,
      bbWidthPct,
      candlePattern,
      structurePattern,
    },
    pivots,
    breadth: {
      advances: nseRow?.advances ?? null,
      declines: nseRow?.declines ?? null,
      unchanged: nseRow?.unchanged ?? null,
      peRatio: nseRow?.peRatio ?? null,
      pbRatio: nseRow?.pbRatio ?? null,
      maxPainStrike: chain?.maxPainStrike ?? null,
      ceOiChangeTotal: chain?.ceOiChangeTotal ?? null,
      peOiChangeTotal: chain?.peOiChangeTotal ?? null,
    },
    strategySignals: signals,
    tradeTicket: {
      action,
      optionType,
      dominantStrategyId: dominant.strategyId,
      dominantStrategyName: dominant.strategyName,
      conviction,
      compositeScore,
      contractLabel: action === 'WAIT' ? `${contractLabel} (Watchlist)` : contractLabel,
      strikePrice: contractStrike,
      expiryDate,
      lotSize,
      capitalRequiredInr,
      liveLtp,
      bid,
      ask,
      iv: iv !== null ? Number(iv.toFixed(2)) : null,
      greeks,
      spotEntryTrigger,
      spotTarget1,
      spotTarget2,
      spotStopLoss,
      premiumTarget: premiumTargetVal ? `₹${premiumTargetVal} (T1)` : `Spot T1 ${spotTarget1.toLocaleString('en-IN')}`,
      premiumStopLoss,
      riskRewardRatio,
      entryRule,
      exitRules,
      invalidationRule,
      timeExitRule,
    },
    timeMachine,
    bars: enrichedBars.slice(-70),
    scannedAt: new Date().toISOString(),
    dataSourceNote: `Live NSE Spot / Option Chain / Constituent Breadth + Yahoo ${timeframe} & 2Y Daily OHLC`,
  };
}

export async function getMultiIndexScreener(): Promise<{ rows: ScreenerRow[]; scannedAt: string }> {
  const combos: Array<{ index: ScannerIndexCode; tf: ScannerTimeframe }> = [
    { index: 'NIFTY_50', tf: '5m' },
    { index: 'NIFTY_50', tf: '15m' },
    { index: 'NIFTY_50', tf: '60m' },
    { index: 'BANK_NIFTY', tf: '5m' },
    { index: 'BANK_NIFTY', tf: '15m' },
    { index: 'BANK_NIFTY', tf: '60m' },
  ];

  const scans = await Promise.all(combos.map((c) => scanIndexChart(c.index, c.tf)));
  const rows: ScreenerRow[] = scans.map((res) => {
    const domSig = res.strategySignals.find((s) => s.strategyId === res.tradeTicket.dominantStrategyId);
    const changePct =
      res.previousClose && res.previousClose > 0
        ? Number((((res.spotPrice - res.previousClose) / res.previousClose) * 100).toFixed(2))
        : null;

    return {
      index: res.index,
      displayName: res.displayName,
      timeframe: res.timeframe,
      spotPrice: res.spotPrice,
      changePct,
      trendRegime: res.trendRegime,
      candlePattern: res.indicators.candlePattern,
      rsi14: res.indicators.rsi14,
      pcr: getCachedOptionChain(res.index)?.pcr ?? null,
      maxPainStrike: res.breadth.maxPainStrike,
      advances: res.breadth.advances,
      declines: res.breadth.declines,
      action: res.tradeTicket.action,
      contractLabel: res.tradeTicket.contractLabel,
      liveLtp: res.tradeTicket.liveLtp,
      spotEntryTrigger: res.tradeTicket.spotEntryTrigger,
      spotTarget1: res.tradeTicket.spotTarget1,
      spotStopLoss: res.tradeTicket.spotStopLoss,
      riskRewardRatio: res.tradeTicket.riskRewardRatio,
      honestOddsPct: res.timeMachine.honestOddsPct,
      dominantStrategy: res.tradeTicket.dominantStrategyName,
      learnedWeight: domSig?.learnedWeight ?? 1.0,
      conviction: res.tradeTicket.conviction,
    };
  });

  return { rows, scannedAt: new Date().toISOString() };
}
