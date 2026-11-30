import { getLatestIndexSnapshots, getNiftyRegionalHighlights, queryNewsItems } from './db.js';
import { getCachedMacroFlows } from './macroFlows.js';
import { getCachedOptionChain } from './nseOptionChain.js';
import type {
  IndexCode,
  IndexLiveSnapshot,
  NewsItem,
  OptionContractRef,
  OptionGreeks,
  OptionScenarioPlaybook,
  SentimentDirection,
  StrategyValidationCheck,
} from './types.js';

const STRIKE_STEPS: Record<IndexCode, number> = {
  NIFTY_50: 50,
  BANK_NIFTY: 100,
  SENSEX: 100,
};

const DISPLAY_NAMES: Record<IndexCode, string> = {
  NIFTY_50: 'NIFTY 50',
  BANK_NIFTY: 'BANK NIFTY',
  SENSEX: 'SENSEX',
};

const RISK_FREE_RATE = 0.065; // RBI repo benchmark proxy

function roundToStrike(price: number, step: number): number {
  return Math.round(price / step) * step;
}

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
  const sigma = Math.max(0.05, ivPct / 100);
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
  const thetaPerDay = thetaAnnual / 365;
  const vegaPerPct = (spot * normPdf(d1) * sqrtT) / 100;

  return {
    delta: Number(delta.toFixed(2)),
    gamma: Number(gamma.toFixed(5)),
    thetaPerDay: Number(thetaPerDay.toFixed(2)),
    vegaPerPct: Number(vegaPerPct.toFixed(2)),
    dteDays,
  };
}

function computeRegionTone(items: NewsItem[], index: IndexCode): SentimentDirection {
  if (items.length === 0) return 'Neutral';
  let bull = 0;
  let bear = 0;
  for (const item of items.slice(0, 10)) {
    const w = (item.priority === 'CRITICAL' ? 3 : item.priority === 'HIGH' ? 2 : 1) * (item.analysisStatus === 'Verified' ? 1.5 : 1);
    const dir = item.indexImpacts[index]?.direction || item.sentiment;
    if (dir === 'Bullish') bull += w;
    else if (dir === 'Bearish') bear += w;
  }
  if (bull >= bear + 2) return 'Bullish';
  if (bear >= bull + 2) return 'Bearish';
  if (bull > 0 && bear > 0) return 'Mixed';
  return 'Neutral';
}

export function buildOptionScenarioForIndex(
  index: IndexCode,
  snapshot: IndexLiveSnapshot | null,
  relevantNews: NewsItem[],
  focusNews?: NewsItem | null,
): OptionScenarioPlaybook {
  const step = STRIKE_STEPS[index];
  const liveChain = getCachedOptionChain(index);
  const spot = liveChain?.underlyingValue ?? snapshot?.lastPrice ?? null;
  const vix = snapshot?.indiaVix ?? null;
  const dayOpen = snapshot?.open ?? null;
  const dayHigh = snapshot?.high ?? null;
  const dayLow = snapshot?.low ?? null;
  const prevClose = snapshot?.previousClose ?? null;

  const atmStrike = liveChain?.atmStrike ?? (spot !== null ? roundToStrike(spot, step) : null);
  const dailyMovePct = vix !== null ? Number((vix / Math.sqrt(252)).toFixed(2)) : null;
  const dailyMovePts =
    spot !== null && dailyMovePct !== null
      ? Math.round((spot * dailyMovePct) / 100)
      : spot !== null
        ? Math.round(spot * 0.008)
        : null;

  const pivotLevels =
    dayHigh !== null && dayLow !== null && (prevClose !== null || spot !== null)
      ? (() => {
          const refClose = prevClose ?? spot!;
          const pp = Number(((dayHigh + dayLow + refClose) / 3).toFixed(1));
          const r1 = Number((2 * pp - dayLow).toFixed(1));
          const s1 = Number((2 * pp - dayHigh).toFixed(1));
          return { pp, r1, s1 };
        })()
      : null;

  // ===== 1. SEPARATE RECOMMENDATION DUE TO NEWS (VERIFIED INDIA + US MACRO) =====
  const regionalHighlights = getNiftyRegionalHighlights(8);
  const indiaNewsPool = relevantNews.filter((n) => n.marketRegion === 'INDIA');
  const usNewsPool = relevantNews.filter((n) => n.marketRegion === 'US_GLOBAL');

  const combinedIndia = indiaNewsPool.length > 0 ? indiaNewsPool : regionalHighlights.indianNiftyNews;
  const combinedUs = usNewsPool.length > 0 ? usNewsPool : regionalHighlights.usNiftyNews;

  const indiaNewsTone = computeRegionTone(combinedIndia, index);
  const usNewsTone = computeRegionTone(combinedUs, index);

  const topIndia =
    combinedIndia.find((n) => n.analysisStatus !== 'Preliminary' && (n.priority === 'CRITICAL' || n.priority === 'HIGH')) ||
    combinedIndia[0] ||
    null;
  const topUs =
    combinedUs.find((n) => n.analysisStatus !== 'Preliminary' && (n.priority === 'CRITICAL' || n.priority === 'HIGH')) ||
    combinedUs[0] ||
    null;

  const catalyst =
    focusNews ||
    relevantNews.find((n) => n.analysisStatus !== 'Preliminary' && n.priority === 'CRITICAL' && n.indexImpacts[index]?.direction !== 'Neutral') ||
    relevantNews.find((n) => n.priority === 'CRITICAL' && n.indexImpacts[index]?.direction !== 'Neutral') ||
    relevantNews.find((n) => n.priority === 'HIGH' && n.indexImpacts[index]?.direction !== 'Neutral') ||
    relevantNews[0] ||
    null;

  const catalystDirection = catalyst ? catalyst.indexImpacts[index]?.direction || catalyst.sentiment : 'Neutral';

  let bullScore = 0;
  let bearScore = 0;
  for (const item of [...combinedIndia.slice(0, 8), ...combinedUs.slice(0, 8)]) {
    const verifyBoost = item.analysisStatus === 'Verified' || item.analysisStatus === 'Updated' ? 1.4 : 1.0;
    const weight = (item.priority === 'CRITICAL' ? 3 : item.priority === 'HIGH' ? 2 : 1) * verifyBoost;
    const dir = item.indexImpacts[index]?.direction || item.sentiment;
    if (dir === 'Bullish') bullScore += weight;
    else if (dir === 'Bearish') bearScore += weight;
  }

  let optionType: OptionScenarioPlaybook['optionType'] = 'NONE';
  let suggestedScenario: OptionScenarioPlaybook['suggestedScenario'] =
    'No Directional Option Trade (Wait / Neutral)';

  if (focusNews) {
    if (catalystDirection === 'Bullish') {
      optionType = 'CE';
      suggestedScenario = 'CE (Call) Bullish Setup';
    } else if (catalystDirection === 'Bearish') {
      optionType = 'PE';
      suggestedScenario = 'PE (Put) Bearish Setup';
    }
  } else {
    if (bullScore >= bearScore + 2.5 && catalystDirection !== 'Bearish') {
      optionType = 'CE';
      suggestedScenario = 'CE (Call) Bullish Setup';
    } else if (bearScore >= bullScore + 2.5 && catalystDirection !== 'Bullish') {
      optionType = 'PE';
      suggestedScenario = 'PE (Put) Bearish Setup';
    }
  }

  const newsStance: OptionScenarioPlaybook['newsRecommendation']['stance'] =
    optionType === 'CE' ? 'Buy CE (Bullish)' : optionType === 'PE' ? 'Buy PE (Bearish)' : 'Wait / Neutral';
  const newsConviction: 'High' | 'Medium' | 'Low' =
    optionType === 'NONE'
      ? 'Low'
      : indiaNewsTone === usNewsTone && indiaNewsTone !== 'Neutral' && indiaNewsTone !== 'Mixed'
        ? 'High'
        : Math.abs(bullScore - bearScore) >= 6
          ? 'High'
          : 'Medium';

  const newsKeySignals: string[] = [
    `India News (${indiaNewsTone}): ${topIndia ? `${topIndia.headline} [${topIndia.analysisStatus}]` : 'Pending verified Indian catalyst'}`,
    `American / US News (${usNewsTone}): ${topUs ? `${topUs.headline} [${topUs.analysisStatus}]` : 'Pending verified US macro catalyst'}`,
  ];

  const newsRationale =
    optionType === 'NONE'
      ? `Indian (${indiaNewsTone}) and American/US (${usNewsTone}) news flows are balanced or mixed — news alone does not justify a directional CE/PE bet.`
      : `Weighted score across Indian (${indiaNewsTone}) and US (${usNewsTone}) catalysts favors ${newsStance} (Score ${bullScore.toFixed(1)} Bull vs ${bearScore.toFixed(1)} Bear).`;

  // ===== 2. INDEPENDENT RECOMMENDATION DUE TO GREEKS, OI & PRICE ACTION =====
  const dteDays = parseNseExpiryDaysRemaining(liveChain?.expiryDate ?? null);
  let techBullSignals = 0;
  let techBearSignals = 0;
  const techKeySignals: string[] = [];

  // Price Action independent scoring
  const rangeSpan = dayHigh !== null && dayLow !== null ? dayHigh - dayLow : null;
  const rangePos = rangeSpan && rangeSpan > 0 && dayLow !== null && spot !== null ? ((spot - dayLow) / rangeSpan) * 100 : null;

  if (spot !== null && dayOpen !== null && prevClose !== null) {
    if (spot > dayOpen && spot > prevClose) {
      techBullSignals += 2;
      techKeySignals.push(`Price Action Bullish: Spot (${spot.toLocaleString('en-IN')}) holds above Day Open (${dayOpen.toLocaleString('en-IN')}) & Prev Close (${prevClose.toLocaleString('en-IN')}).`);
    } else if (spot < dayOpen && spot < prevClose) {
      techBearSignals += 2;
      techKeySignals.push(`Price Action Bearish: Spot (${spot.toLocaleString('en-IN')}) trades below Day Open (${dayOpen.toLocaleString('en-IN')}) & Prev Close (${prevClose.toLocaleString('en-IN')}).`);
    } else {
      techKeySignals.push(`Price Action Choppy: Spot is trading between Day Open and Prev Close.`);
    }
  }

  if (pivotLevels && spot !== null) {
    if (spot > pivotLevels.pp) {
      techBullSignals += 1;
      techKeySignals.push(`Pivot Bullish: Above Floor Pivot PP (${pivotLevels.pp.toLocaleString('en-IN')}); next resistance R1 (${pivotLevels.r1.toLocaleString('en-IN')}).`);
    } else {
      techBearSignals += 1;
      techKeySignals.push(`Pivot Bearish: Below Floor Pivot PP (${pivotLevels.pp.toLocaleString('en-IN')}); next support S1 (${pivotLevels.s1.toLocaleString('en-IN')}).`);
    }
  }

  if (rangePos !== null) {
    if (rangePos >= 65) {
      techBullSignals += 1;
      techKeySignals.push(`Intraday Range: Strong upper-band breakout (${rangePos.toFixed(0)}% of Day Low–High).`);
    } else if (rangePos <= 35) {
      techBearSignals += 1;
      techKeySignals.push(`Intraday Range: Weak lower-band breakdown (${rangePos.toFixed(0)}% of Day Low–High).`);
    }
  }

  // OI / PCR independent scoring
  let oiSummary = 'Exchange Option Chain OI unavailable';
  if (liveChain) {
    oiSummary = `PCR ${liveChain.pcr ?? '—'} · Support (Max PE OI) ${liveChain.maxPeOiStrike ?? '—'} · Resistance (Max CE OI) ${liveChain.maxCeOiStrike ?? '—'}`;
    if (liveChain.pcr !== null) {
      if (liveChain.pcr >= 1.1) {
        techBullSignals += 1.5;
        techKeySignals.push(`NSE OI / PCR Bullish: PCR ${liveChain.pcr} reflects heavy Put writing support at ${liveChain.maxPeOiStrike}.`);
      } else if (liveChain.pcr <= 0.8) {
        techBearSignals += 1.5;
        techKeySignals.push(`NSE OI / PCR Bearish: PCR ${liveChain.pcr} reflects heavy Call writing resistance at ${liveChain.maxCeOiStrike}.`);
      } else {
        techKeySignals.push(`NSE OI / PCR Neutral: Balanced PCR (${liveChain.pcr}) between ${liveChain.maxPeOiStrike} PE & ${liveChain.maxCeOiStrike} CE walls.`);
      }
    }
  }

  let techOptionType: 'CE' | 'PE' | 'NONE' = 'NONE';
  if (techBullSignals >= techBearSignals + 2) techOptionType = 'CE';
  else if (techBearSignals >= techBullSignals + 2) techOptionType = 'PE';

  // Compute live contract & Greeks for the technical side too!
  let techContractLabel: string | null = null;
  let techLiveLtp: number | null = null;
  let greeksSummary = `Theoretical VIX ${vix ?? '—'} · ${dteDays} DTE`;

  if (liveChain && atmStrike !== null && spot !== null) {
    const techSide: 'CE' | 'PE' = techOptionType === 'PE' ? 'PE' : 'CE';
    const itmStrike = techSide === 'CE' ? atmStrike - step : atmStrike + step;
    const preferItm = dteDays <= 1.2;
    const targetStrike = preferItm ? itmStrike : atmStrike;
    const row = liveChain.strikes.find((r) => r.strikePrice === targetStrike) || liveChain.strikes.find((r) => r.strikePrice === atmStrike);
    if (row) {
      const iv = techSide === 'CE' ? row.ceIv : row.peIv;
      const ltp = techSide === 'CE' ? row.ceLastPrice : row.peLastPrice;
      const g = computeOptionGreeks(spot, row.strikePrice, dteDays, techSide, iv ?? vix ?? 16);
      const decayPct = ltp && ltp > 0 ? ((Math.abs(g.thetaPerDay) / ltp) * 100).toFixed(1) : '—';
      techContractLabel = `${liveChain.nseSymbol} ${liveChain.expiryDate} ${row.strikePrice} ${techSide}`;
      techLiveLtp = ltp;
      greeksSummary = `Δ ${g.delta} · Θ ₹${g.thetaPerDay}/d (${decayPct}% LTP) · IV ${iv ?? '—'}% vs VIX ${vix ?? '—'} · ${dteDays} DTE`;

      // Extreme expiry Theta/IV check can downgrade an unconfirmed technical chase to Wait
      if (ltp && ltp > 0 && (Math.abs(g.thetaPerDay) / ltp) * 100 > 25 && (iv ?? 0) > (vix ?? 16) * 1.45) {
        techKeySignals.push(`Greeks Warning: Very steep 0/1-DTE Theta decay (${decayPct}%/day) & elevated IV (${iv}%) — prefer intraday pullback or next-week expiry.`);
      }
    }
  }

  const techStance: OptionScenarioPlaybook['technicalRecommendation']['stance'] =
    techOptionType === 'CE' ? 'Buy CE (Bullish)' : techOptionType === 'PE' ? 'Buy PE (Bearish)' : 'Wait / Neutral';
  const techConviction: 'High' | 'Medium' | 'Low' =
    techOptionType === 'NONE'
      ? 'Low'
      : Math.abs(techBullSignals - techBearSignals) >= 3.5
        ? 'High'
        : 'Medium';

  const priceActionSummary =
    spot !== null
      ? `Spot ${spot.toLocaleString('en-IN')} · Open ${dayOpen?.toLocaleString('en-IN') ?? '—'} · PrevC ${prevClose?.toLocaleString('en-IN') ?? '—'} · ${rangePos !== null ? `${rangePos.toFixed(0)}% range` : 'Range —'}`
      : 'Awaiting live spot OHLC';

  const techRationale =
    techOptionType === 'NONE'
      ? 'Live Price Action, Floor Pivots, and NSE OI/PCR are mixed or mid-range — technical strategies advise standing aside.'
      : `Independent Price Action (${techBullSignals}B vs ${techBearSignals}S), Floor Pivots, and NSE OI positioning favor ${techStance}${techContractLabel ? ` (${techContractLabel})` : ''}.`;

  // ===== 3. COMPARISON VERDICT (NEWS vs GREEKS/OI/PRICE ACTION) =====
  let comparisonStatus: OptionScenarioPlaybook['comparisonVerdict']['status'] = 'PARTIAL_WAIT';
  let comparisonHeadline = '';
  let comparisonGuidance = '';

  if (optionType !== 'NONE' && optionType === techOptionType) {
    comparisonStatus = 'ALIGNED';
    comparisonHeadline = `ALIGNED: Both News and Greeks/OI/Price Action favor ${newsStance}`;
    comparisonGuidance = `High-conviction alignment — Indian/US news catalyst and live market structure (Price Action + PCR/OI) point in the same ${optionType} direction. Respect stop-loss and Theta rules.`;
  } else if (optionType !== 'NONE' && techOptionType !== 'NONE' && optionType !== techOptionType) {
    comparisonStatus = 'CONFLICT';
    comparisonHeadline = `CONFLICT: News says ${newsStance}, while Greeks/OI/Price Action say ${techStance}`;
    comparisonGuidance = `Do not blindly trade the news against active price momentum. Price Action and NSE OI currently favor ${techOptionType}; wait either for price to break back in the news direction or follow technical breakout rules with strict SL.`;
  } else {
    comparisonStatus = 'PARTIAL_WAIT';
    comparisonHeadline = `DIVERGENCE / WAIT: News (${newsStance}) vs Technicals (${techStance})`;
    comparisonGuidance = `Only one side shows directional conviction. Await confirmation where both News flow and Price Action/OI cross the trigger threshold together.`;
  }

  // ===== 4. LIVE CONTRACT QUOTE & SPOT ENTRY/TARGET/SL =====
  const halfMove = dailyMovePts !== null ? Math.max(step, Math.round(dailyMovePts * 0.5)) : null;
  const fullMove = dailyMovePts !== null ? Math.max(step * 2, dailyMovePts) : null;

  let referenceStrikes: string[] = [];
  let openingConfirmationRule = 'Await market opening 15-minute range confirmation (09:15–09:30 IST) before entering any option.';
  let spotEntryTrigger: number | null = spot;
  let spotTargetZone = 'Unavailable without live spot snapshot';
  let spotStopLoss: number | null = null;
  let primaryContract: OptionContractRef | null = null;

  const chosenOptionSide: 'CE' | 'PE' = optionType === 'PE' ? 'PE' : 'CE';

  if (liveChain && atmStrike !== null && spot !== null && optionType !== 'NONE') {
    const itmStrike = optionType === 'CE' ? atmStrike - step : atmStrike + step;
    const atmRow =
      liveChain.strikes.find((r) => r.strikePrice === atmStrike) ||
      liveChain.strikes[Math.floor(liveChain.strikes.length / 2)];
    const itmRow = liveChain.strikes.find((r) => r.strikePrice === itmStrike);

    const atmLtp = atmRow ? (chosenOptionSide === 'CE' ? atmRow.ceLastPrice : atmRow.peLastPrice) : null;
    const atmIv = atmRow ? (chosenOptionSide === 'CE' ? atmRow.ceIv : atmRow.peIv) : null;
    const atmGreeks =
      atmRow && spot > 0
        ? computeOptionGreeks(spot, atmRow.strikePrice, dteDays, chosenOptionSide, atmIv ?? vix ?? 16)
        : null;

    const thetaRatioAtm =
      atmGreeks && atmLtp && atmLtp > 0 ? Math.abs(atmGreeks.thetaPerDay) / atmLtp : 0;
    const preferItm = Boolean(itmRow && (dteDays <= 1.2 || thetaRatioAtm > 0.09));
    const chosenRow = preferItm && itmRow ? itmRow : atmRow;

    if (chosenRow) {
      const ltp = chosenOptionSide === 'CE' ? chosenRow.ceLastPrice : chosenRow.peLastPrice;
      const bid = chosenOptionSide === 'CE' ? chosenRow.ceBid : chosenRow.peBid;
      const ask = chosenOptionSide === 'CE' ? chosenRow.ceAsk : chosenRow.peAsk;
      const iv = chosenOptionSide === 'CE' ? chosenRow.ceIv : chosenRow.peIv;
      const oi = chosenOptionSide === 'CE' ? chosenRow.ceOi : chosenRow.peOi;
      const greeks = computeOptionGreeks(spot, chosenRow.strikePrice, dteDays, chosenOptionSide, iv ?? vix ?? 16);

      const entryRef = ltp !== null && ltp > 0 ? Number(ltp.toFixed(2)) : null;
      const slPrem = entryRef !== null ? Number((entryRef * 0.75).toFixed(2)) : null;
      const t1Prem = entryRef !== null ? Number((entryRef * 1.35).toFixed(2)) : null;
      const t2Prem = entryRef !== null ? Number((entryRef * 1.6).toFixed(2)) : null;

      primaryContract = {
        contractLabel: `${liveChain.nseSymbol} ${liveChain.expiryDate} ${chosenRow.strikePrice} ${chosenOptionSide}`,
        strikePrice: chosenRow.strikePrice,
        expiryDate: liveChain.expiryDate,
        optionType: chosenOptionSide,
        liveLtp: ltp,
        bid,
        ask,
        iv,
        openInterest: oi,
        greeks,
        premiumEntryRef: entryRef,
        premiumTargetZone:
          t1Prem !== null && t2Prem !== null
            ? `₹${t1Prem.toLocaleString('en-IN')} – ₹${t2Prem.toLocaleString('en-IN')}`
            : 'Pending live LTP',
        premiumStopLoss: slPrem,
      };
    }
  }

  if (spot !== null && atmStrike !== null) {
    if (optionType === 'CE') {
      referenceStrikes = [
        `${atmStrike - step} CE (1-step ITM, higher Delta ~0.62 & lower Theta decay)`,
        `${atmStrike} CE (ATM benchmark strike${primaryContract?.strikePrice === atmStrike && primaryContract.liveLtp ? ` · Live NSE LTP ₹${primaryContract.liveLtp}` : ''})`,
        `${atmStrike + step} CE (1-step OTM, requires strong ORB momentum)`,
      ];
      const confirmLevel =
        dayHigh !== null ? Math.max(spot, Number((dayHigh - step * 0.25).toFixed(1))) : Number((spot + step * 0.2).toFixed(1));
      spotEntryTrigger = Number(confirmLevel.toFixed(1));
      const t1 = fullMove !== null ? Math.round(spotEntryTrigger + halfMove!) : Math.round(spotEntryTrigger + step * 2);
      const t2 = fullMove !== null ? Math.round(spotEntryTrigger + fullMove) : Math.round(spotEntryTrigger + step * 4);
      spotTargetZone = `${t1.toLocaleString('en-IN')} – ${t2.toLocaleString('en-IN')} spot zone`;
      const slBase =
        dayLow !== null
          ? Math.max(dayLow, spotEntryTrigger - (halfMove || step * 2))
          : spotEntryTrigger - (halfMove || step * 2);
      spotStopLoss = Number(slBase.toFixed(1));
      openingConfirmationRule = `Wait for 5–15 min candle close holding above ${spotEntryTrigger.toLocaleString('en-IN')} (avoid chasing an opening gap-up spike into resistance).`;
    } else if (optionType === 'PE') {
      referenceStrikes = [
        `${atmStrike + step} PE (1-step ITM, higher |Delta| ~0.62 & lower Theta decay)`,
        `${atmStrike} PE (ATM benchmark strike${primaryContract?.strikePrice === atmStrike && primaryContract.liveLtp ? ` · Live NSE LTP ₹${primaryContract.liveLtp}` : ''})`,
        `${atmStrike - step} PE (1-step OTM, requires strong breakdown)`,
      ];
      const confirmLevel =
        dayLow !== null ? Math.min(spot, Number((dayLow + step * 0.25).toFixed(1))) : Number((spot - step * 0.2).toFixed(1));
      spotEntryTrigger = Number(confirmLevel.toFixed(1));
      const t1 = fullMove !== null ? Math.round(spotEntryTrigger - halfMove!) : Math.round(spotEntryTrigger - step * 2);
      const t2 = fullMove !== null ? Math.round(spotEntryTrigger - fullMove) : Math.round(spotEntryTrigger - step * 4);
      spotTargetZone = `${t2.toLocaleString('en-IN')} – ${t1.toLocaleString('en-IN')} spot zone`;
      const slBase =
        dayHigh !== null
          ? Math.min(dayHigh, spotEntryTrigger + (halfMove || step * 2))
          : spotEntryTrigger + (halfMove || step * 2);
      spotStopLoss = Number(slBase.toFixed(1));
      openingConfirmationRule = `Wait for 5–15 min candle close breaking below ${spotEntryTrigger.toLocaleString('en-IN')} (avoid shorting into an exhausted gap-down open).`;
    } else {
      referenceStrikes = [
        `${atmStrike} CE / ${atmStrike} PE — Mixed or low-conviction news flow; buying naked options carries negative Theta expectancy.`,
      ];
      spotEntryTrigger = null;
      spotTargetZone =
        dayLow !== null && dayHigh !== null
          ? `Rangebound / Two-sided watch (${dayLow.toLocaleString('en-IN')} – ${dayHigh.toLocaleString('en-IN')})`
          : 'Stand aside until clear directional catalyst confirms.';
      spotStopLoss = null;
      openingConfirmationRule =
        'News sentiment is Mixed, Neutral, or Uncertain. Do not enter directional CE/PE until price breaks cleanly out of the opening range with verified news confirmation.';
    }
  }

  // ===== 5. DETAILED GREEKS & PRICE ACTION CHECKLIST =====
  const validationChecks: StrategyValidationCheck[] = [];

  if (optionType === 'NONE' || spot === null) {
    validationChecks.push(
      {
        id: 'greeks-no-edge',
        category: 'Greeks',
        strategyName: 'Directional Delta & Theta Expectancy',
        status: 'FAIL',
        measuredValue: 'No directional edge',
        verdictDetail: 'Without a clear directional catalyst, buying naked CE or PE bleeds daily Theta against neutral Delta.',
      },
      {
        id: 'pa-no-trend',
        category: 'Price Action',
        strategyName: 'Trend & Opening Range Breakout',
        status: 'FAIL',
        measuredValue: spot !== null ? `Spot ${spot.toLocaleString('en-IN')}` : 'Spot pending',
        verdictDetail: 'Price action & news balance are non-directional; stand aside until an impulsive breakout forms.',
      },
    );
  } else {
    const theoreticalGreeks =
      primaryContract?.greeks ||
      (atmStrike !== null ? computeOptionGreeks(spot, atmStrike, dteDays, chosenOptionSide, vix ?? 16) : null);

    if (theoreticalGreeks) {
      const absDelta = Math.abs(theoreticalGreeks.delta);
      validationChecks.push({
        id: 'greeks-delta',
        category: 'Greeks',
        strategyName: 'Delta Efficiency Gate (|Δ| >= 0.45)',
        status: absDelta >= 0.45 ? 'PASS' : absDelta >= 0.35 ? 'CAUTION' : 'FAIL',
        measuredValue: `Δ ${theoreticalGreeks.delta} · Γ ${theoreticalGreeks.gamma}`,
        verdictDetail:
          absDelta >= 0.45
            ? `Strong spot sensitivity (${(absDelta * 100).toFixed(0)} pts gain per 100-pt index move); suitable for directional buying.`
            : 'Delta below 0.45 exposes buyer to slow option movement; shift 1-step ITM.',
      });

      const refPrem = primaryContract?.liveLtp ?? null;
      const dailyDecayPct = refPrem && refPrem > 0 ? (Math.abs(theoreticalGreeks.thetaPerDay) / refPrem) * 100 : null;
      validationChecks.push({
        id: 'greeks-theta',
        category: 'Greeks',
        strategyName: 'Theta Decay Guard (<= 8% / day)',
        status:
          dailyDecayPct !== null
            ? dailyDecayPct <= 8 && theoreticalGreeks.dteDays > 1.0
              ? 'PASS'
              : dailyDecayPct <= 13
                ? 'CAUTION'
                : 'FAIL'
            : theoreticalGreeks.dteDays > 1.5
              ? 'PASS'
              : 'CAUTION',
        measuredValue:
          dailyDecayPct !== null
            ? `Θ ₹${theoreticalGreeks.thetaPerDay}/day (${dailyDecayPct.toFixed(1)}% of LTP) · ${theoreticalGreeks.dteDays} DTE`
            : `Θ ₹${theoreticalGreeks.thetaPerDay}/day · ${theoreticalGreeks.dteDays} DTE`,
        verdictDetail:
          dailyDecayPct !== null && dailyDecayPct > 10
            ? 'High daily Theta decay relative to option premium; strict 60–90 min intraday time stop required or use next-week expiry.'
            : 'Time-decay burn per session is manageable relative to option premium.',
      });

      const optIv = primaryContract?.iv ?? vix;
      const ivRatio = optIv && vix && vix > 0 ? optIv / vix : null;
      validationChecks.push({
        id: 'greeks-vega-iv',
        category: 'Greeks',
        strategyName: 'Vega & IV Crush Check (IV vs VIX)',
        status:
          ivRatio !== null
            ? ivRatio <= 1.15 && (optIv ?? 0) <= 22
              ? 'PASS'
              : ivRatio <= 1.35
                ? 'CAUTION'
                : 'FAIL'
            : 'CAUTION',
        measuredValue: `IV ${optIv ?? '—'}% vs VIX ${vix ?? '—'} · ν ₹${theoreticalGreeks.vegaPerPct}/1%`,
        verdictDetail:
          ivRatio !== null && ivRatio > 1.25
            ? 'Option IV is pricing an elevated premium over INDIA VIX — high post-news IV crush risk if move stalls.'
            : 'Implied volatility is reasonably priced with minimal post-event IV crush risk.',
      });
    }

    if (liveChain) {
      const pcr = liveChain.pcr;
      const wallStrike = optionType === 'CE' ? liveChain.maxCeOiStrike : liveChain.maxPeOiStrike;
      const roomToWall =
        wallStrike !== null
          ? optionType === 'CE'
            ? wallStrike - spot
            : spot - wallStrike
          : null;
      const pcrAligned =
        pcr !== null
          ? optionType === 'CE'
            ? pcr >= 0.95
            : pcr <= 0.95
          : true;
      const wallClear = roomToWall === null || roomToWall >= step;

      validationChecks.push({
        id: 'greeks-oi-pcr',
        category: 'Greeks',
        strategyName: 'NSE OI Wall & PCR Alignment',
        status: pcrAligned && wallClear ? 'PASS' : !wallClear && !pcrAligned ? 'FAIL' : 'CAUTION',
        measuredValue: `PCR ${pcr ?? '—'} · Max ${optionType === 'CE' ? 'CE' : 'PE'} OI @ ${wallStrike ?? '—'}`,
        verdictDetail: !wallClear
          ? `Spot is very close to heavy ${optionType === 'CE' ? 'Call resistance' : 'Put support'} at ${wallStrike}; await breakout past OI wall before buying.`
          : pcrAligned
            ? `PCR (${pcr}) and nearest OI wall (${wallStrike}) give clear directional runway.`
            : `PCR (${pcr}) diverges from news direction — wait for price confirmation before entry.`,
      });
    } else {
      validationChecks.push({
        id: 'greeks-oi-pcr',
        category: 'Greeks',
        strategyName: 'Exchange Option Chain OI Wall',
        status: 'CAUTION',
        measuredValue: index === 'SENSEX' ? 'BSE API HTTP 403' : 'Awaiting NSE poll',
        verdictDetail: 'Live option-chain OI walls unavailable for this index; validate via spot support/resistance only.',
      });
    }

    const abovePrevClose = prevClose !== null ? spot >= prevClose : null;
    const aboveOpen = dayOpen !== null ? spot >= dayOpen : null;
    const trendAligned =
      optionType === 'CE'
        ? abovePrevClose === true && aboveOpen === true
        : abovePrevClose === false && aboveOpen === false;
    const trendMixed =
      abovePrevClose !== null && aboveOpen !== null && abovePrevClose !== aboveOpen;
    const trendAgainst =
      optionType === 'CE'
        ? abovePrevClose === false && aboveOpen === false
        : abovePrevClose === true && aboveOpen === true;

    validationChecks.push({
      id: 'pa-trend-open',
      category: 'Price Action',
      strategyName: 'Trend Structure (Spot vs Open & Prev Close)',
      status: trendAligned ? 'PASS' : trendAgainst ? 'FAIL' : 'CAUTION',
      measuredValue: `Spot ${spot.toLocaleString('en-IN')} vs Open ${dayOpen?.toLocaleString('en-IN') ?? '—'} / PrevC ${prevClose?.toLocaleString('en-IN') ?? '—'}`,
      verdictDetail: trendAligned
        ? `Price holds firmly on the ${optionType === 'CE' ? 'bullish' : 'bearish'} side of both Today Open and Prev Close.`
        : trendAgainst
          ? `Price is trading COUNTER-TREND to the ${optionType} news bias; do not buy until spot reclaims ${optionType === 'CE' ? 'Day Open' : 'below Day Open'}.`
          : trendMixed
            ? 'Spot is trapped between Prev Close and Today Open; wait for clean breakout.'
            : 'Insufficient OHLC history to confirm trend structure.',
    });

    const gapPts = dayOpen !== null && prevClose !== null ? dayOpen - prevClose : null;
    const gapRatio = gapPts !== null && dailyMovePts ? Math.abs(gapPts) / dailyMovePts : null;
    validationChecks.push({
      id: 'pa-gap-exhaustion',
      category: 'Price Action',
      strategyName: 'Opening Gap Exhaustion Filter',
      status: gapRatio === null ? 'CAUTION' : gapRatio <= 0.65 ? 'PASS' : gapRatio <= 0.95 ? 'CAUTION' : 'FAIL',
      measuredValue:
        gapPts !== null
          ? `Gap ${gapPts >= 0 ? '+' : ''}${gapPts.toFixed(1)} pts (${gapRatio !== null ? `${(gapRatio * 100).toFixed(0)}%` : '—'} of 1D move)`
          : 'Gap unavailable',
      verdictDetail:
        gapRatio !== null && gapRatio > 0.85
          ? 'Large opening gap already priced much of the 1-day VIX move; high risk of mean-reversion/gap-fill against option buyers.'
          : 'Opening gap is within normal bounds, leaving clean intraday expansion room.',
    });

    const rangeAligned =
      rangePos !== null
        ? optionType === 'CE'
          ? rangePos >= 60
          : rangePos <= 40
        : false;
    const rangeCounter =
      rangePos !== null
        ? optionType === 'CE'
          ? rangePos < 35
          : rangePos > 65
        : false;

    validationChecks.push({
      id: 'pa-range-orb',
      category: 'Price Action',
      strategyName: 'Intraday Range & ORB Momentum',
      status: rangePos === null ? 'CAUTION' : rangeAligned ? 'PASS' : rangeCounter ? 'FAIL' : 'CAUTION',
      measuredValue: rangePos !== null ? `${rangePos.toFixed(0)}% of Day Range (L–H)` : 'Range pending',
      verdictDetail:
        rangePos === null
          ? 'Intraday High/Low range still forming.'
          : rangeAligned
            ? `Spot is positioned in the ${optionType === 'CE' ? 'upper breakout zone' : 'lower breakdown zone'} of today's range.`
            : rangeCounter
              ? `Spot is pinned at the opposite extreme (${rangePos.toFixed(0)}% range) — wait for structure flip before buying ${optionType}.`
              : 'Spot is mid-range; wait for breakout above High / below Low.',
    });

    const pivotClear =
      pivotLevels !== null
        ? optionType === 'CE'
          ? spot >= pivotLevels.pp && spot < pivotLevels.r1 - step * 0.25
          : spot <= pivotLevels.pp && spot > pivotLevels.s1 + step * 0.25
        : false;
    const againstPivot =
      pivotLevels !== null
        ? optionType === 'CE'
          ? spot < pivotLevels.pp
          : spot > pivotLevels.pp
        : false;

    validationChecks.push({
      id: 'pa-pivot-sr',
      category: 'Price Action',
      strategyName: 'Floor Pivot (PP / R1 / S1) Runway',
      status: pivotLevels === null ? 'CAUTION' : pivotClear ? 'PASS' : againstPivot ? 'FAIL' : 'CAUTION',
      measuredValue: pivotLevels
        ? `PP ${pivotLevels.pp.toLocaleString('en-IN')} · S1 ${pivotLevels.s1.toLocaleString('en-IN')} · R1 ${pivotLevels.r1.toLocaleString('en-IN')}`
        : 'Pivots pending',
      verdictDetail:
        pivotLevels === null
          ? 'Waiting for OHLC pivot data.'
          : pivotClear
            ? `Spot trades on favorable side of Pivot (${pivotLevels.pp}) with clean runway to ${optionType === 'CE' ? `R1 (${pivotLevels.r1})` : `S1 (${pivotLevels.s1})`}.`
            : againstPivot
              ? `Spot is currently ${optionType === 'CE' ? 'below' : 'above'} Floor Pivot (${pivotLevels.pp}); wait for Pivot reclaim.`
              : `Spot is testing ${optionType === 'CE' ? `R1 resistance (${pivotLevels.r1})` : `S1 support (${pivotLevels.s1})`} — wait for breakout or pullback.`,
    });
  }

  const greeksChecks = validationChecks.filter((c) => c.category === 'Greeks');
  const paChecks = validationChecks.filter((c) => c.category === 'Price Action');
  const greeksPasses = greeksChecks.filter((c) => c.status === 'PASS').length;
  const paPasses = paChecks.filter((c) => c.status === 'PASS').length;
  const paFails = paChecks.filter((c) => c.status === 'FAIL').length;
  const totalFails = validationChecks.filter((c) => c.status === 'FAIL').length;
  const totalPasses = greeksPasses + paPasses;

  let validationVerdict: OptionScenarioPlaybook['validationVerdict'] = 'CONDITIONAL';
  let validationSummary = '';

  if (optionType === 'NONE' || totalFails >= 2 || paFails >= 2) {
    validationVerdict = 'REJECTED';
    validationSummary =
      optionType === 'NONE'
        ? 'Rejected: News tone is neutral or mixed — Greeks & Price Action advise standing aside.'
        : `Rejected (${totalFails} failed checks): News catalyst conflicts with live Price Action / Greeks risk-reward. Do not buy ${optionType} until structure flips.`;
  } else if (totalFails === 0 && totalPasses >= Math.max(5, validationChecks.length - 2)) {
    validationVerdict = 'VALIDATED';
    validationSummary = `Validated (${totalPasses}/${validationChecks.length} strategy checks passed): News catalyst aligns with both Option Greeks and live Price Action structure.`;
  } else {
    validationVerdict = 'CONDITIONAL';
    validationSummary = `Conditional (${totalPasses}/${validationChecks.length} passed, ${totalFails} fail): Trade only after Spot Trigger confirmation and strict stop-loss discipline.`;
  }

  const macro = getCachedMacroFlows();
  const brentQuote = macro.commodities.find((c) => c.id === 'brent');
  const usdInrQuote = macro.commodities.find((c) => c.id === 'usdinr');
  const dxyQuote = macro.commodities.find((c) => c.id === 'dxy');
  const us10yQuote = macro.commodities.find((c) => c.id === 'us10y');

  const immediateExitTriggers: string[] = [
    spotStopLoss !== null
      ? `Spot Stop-Loss Breach: Exit immediately if ${DISPLAY_NAMES[index]} crosses ${
          optionType === 'CE' ? 'below' : 'above'
        } ${spotStopLoss.toLocaleString('en-IN')} on a 5-min close${
          primaryContract?.premiumStopLoss ? ` (or if option premium breaks below ₹${primaryContract.premiumStopLoss})` : ''
        }.`
      : 'Hard Capital Stop: Never hold an unhedged weekly option past your predefined max rupee risk.',
    'News Reversal / Stage B Correction: Close immediately if DalalWire marks the catalyst story "Corrected" or a contradicting RBI/SEBI/NSE/Fed headline breaks.',
    'Crude / FII Flow Shock: If Brent Crude spikes +2% intraday (or breaches $92+) or USD/INR weakens sharply alongside heavy FII outflows, abort CE longs immediately.',
    'Opening Gap / IV Crush Trap: If market gaps > 0.85x daily implied move or fails to hold the first 15-min ORB high/low, exit immediately to prevent IV crush.',
    'Theta Decay / Time Guard: Exit intraday weekly-expiry CE/PE if expected spot move fails to trigger within 60–90 minutes or before 15:15 IST.',
  ];

  const premiumDataLimitation = liveChain
    ? `Live Greeks & OI walls derived from NSE Option Chain v3 (Expiry: ${liveChain.expiryDate}, ${dteDays} DTE, PCR: ${liveChain.pcr ?? 'N/A'}) using Black-Scholes-Merton (r=6.5%) and live NSE OHLC pivots. Verify live bid/ask liquidity in your broker before ordering.`
    : index === 'SENSEX'
      ? 'SENSEX options trade on BSE (BSE public API blocks headless requests with HTTP 403), so SENSEX validates using live Price Action pivots & theoretical INDIA VIX Greeks only. Live NSE option chains are connected for NIFTY 50 and BANK NIFTY.'
      : 'Waiting for next NSE Option Chain v3 refresh cycle; displaying live Price Action & spot trigger validation.';

  return {
    index,
    displayName: DISPLAY_NAMES[index],
    spotPrice: spot,
    dayOpen,
    dayHigh,
    dayLow,
    previousClose: prevClose,
    indiaVix: vix,
    dailyImpliedMovePts: dailyMovePts,
    dailyImpliedMovePct: dailyMovePct,
    strikeStep: step,
    atmStrike,
    suggestedScenario,
    optionType,
    liveOptionChainAvailable: Boolean(liveChain),
    expiryDate: liveChain?.expiryDate ?? null,
    pcr: liveChain?.pcr ?? null,
    maxCeOiStrike: liveChain?.maxCeOiStrike ?? null,
    maxPeOiStrike: liveChain?.maxPeOiStrike ?? null,
    pivotLevels,
    primaryContract,
    newsRecommendation: {
      stance: newsStance,
      optionType,
      conviction: newsConviction,
      rationale: newsRationale,
      keySignals: newsKeySignals,
      indiaNewsTone,
      usNewsTone,
      topIndiaHeadline: topIndia?.headline ?? null,
      topIndiaStatus: topIndia?.analysisStatus ?? null,
      topUsHeadline: topUs?.headline ?? null,
      topUsStatus: topUs?.analysisStatus ?? null,
    },
    technicalRecommendation: {
      stance: techStance,
      optionType: techOptionType,
      conviction: techConviction,
      rationale: techRationale,
      keySignals: techKeySignals,
      greeksSummary,
      oiSummary,
      priceActionSummary,
      technicalContractLabel: techContractLabel,
      technicalLiveLtp: techLiveLtp,
    },
    comparisonVerdict: {
      status: comparisonStatus,
      headline: comparisonHeadline,
      actionGuidance: comparisonGuidance,
    },
    validationVerdict,
    validationSummary,
    greeksScore: `${greeksPasses}/${greeksChecks.length} PASS`,
    priceActionScore: `${paPasses}/${paChecks.length} PASS`,
    validationChecks,
    macroChecks: {
      fiiNetCr: macro.fiiFlow?.netValueCr ?? null,
      diiNetCr: macro.diiFlow?.netValueCr ?? null,
      fiiDate: macro.fiiDiiDate,
      flowVerdict: macro.flowVerdict,
      brentPrice: brentQuote?.price ?? null,
      brentChangePct: brentQuote?.changePct ?? null,
      crudeVerdict: macro.crudeVerdict,
      usdInr: usdInrQuote?.price ?? null,
      dxy: dxyQuote?.price ?? null,
      us10y: us10yQuote?.price ?? null,
      fxYieldVerdict: macro.fxYieldVerdict,
    },
    nearbyStrikes: (liveChain?.strikes || []).map((s) => ({
      strikePrice: s.strikePrice,
      ceLastPrice: s.ceLastPrice,
      peLastPrice: s.peLastPrice,
      ceIv: s.ceIv,
      peIv: s.peIv,
    })),
    referenceStrikes,
    openingConfirmationRule,
    spotEntryTrigger,
    spotTargetZone,
    spotStopLoss,
    immediateExitTriggers,
    catalystHeadline: catalyst?.headline ?? null,
    catalystPriority: catalyst?.priority ?? null,
    catalystConfidence: catalyst?.confidenceLabel ?? null,
    premiumDataLimitation,
    disclaimer:
      'Educational scenario & strategy comparison research only — not investment advice or a guaranteed trade signal. Options carry high risk of capital loss.',
    generatedAt: new Date().toISOString(),
  };
}

export function getAllOptionPlaybooks(): OptionScenarioPlaybook[] {
  const snapshots = getLatestIndexSnapshots();
  const recent = queryNewsItems({ limit: 80 }).items;
  const codes: IndexCode[] = ['NIFTY_50', 'BANK_NIFTY', 'SENSEX'];

  return codes.map((code) => {
    const snap = snapshots.find((s) => s.index === code) || null;
    const rel = recent.filter((n) => n.affectedIndices.includes(code));
    return buildOptionScenarioForIndex(code, snap, rel);
  });
}
