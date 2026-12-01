import type {
  HistoricalSetupMatch,
  OhlcBar,
  OptionGreeks,
  ScannerTimeframe,
  StrategyId,
  TimeMachinePercentileStep,
  TimeMachineReport,
} from './types.js';

function createSeededPrng(seed: number): () => number {
  let state = seed >>> 0 || 123456789;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

function computeEmaSeries(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function computeRsiSeries(closes: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum -= diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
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

export function runTimeMachineSimulation(params: {
  timeframe: ScannerTimeframe;
  recentBars: OhlcBar[];
  dailyBars: OhlcBar[];
  spotStart: number;
  targetSpot: number;
  stopLossSpot: number;
  direction: 'CE' | 'PE' | 'NEUTRAL';
  dominantStrategyId: StrategyId;
  dominantStrategyName: string;
  optionLtp: number | null;
  greeks: OptionGreeks | null;
}): TimeMachineReport {
  const {
    timeframe,
    recentBars,
    dailyBars,
    spotStart,
    targetSpot,
    stopLossSpot,
    direction,
    dominantStrategyId,
    dominantStrategyName,
    optionLtp,
    greeks,
  } = params;

  const evalDirection: 'CE' | 'PE' = direction === 'PE' ? 'PE' : 'CE';
  const SIMULATIONS = 10_000;
  const stepsSimulated = timeframe === '5m' ? 24 : timeframe === '15m' ? 16 : 8;
  const stepMinutes = timeframe === '5m' ? 5 : timeframe === '15m' ? 15 : 60;
  const horizonLabel =
    timeframe === '5m'
      ? 'Next 2 Hours (24 × 5m bars)'
      : timeframe === '15m'
        ? 'Rest of Session (16 × 15m bars)'
        : 'Next 1–2 Sessions (8 × 60m bars)';

  // Build empirical bar return samples (log return + intra-bar high/low wick excursions)
  const samples: Array<{ ret: number; upWick: number; dnWick: number }> = [];
  for (let i = 1; i < recentBars.length; i++) {
    const prev = recentBars[i - 1].close;
    const cur = recentBars[i];
    if (prev > 0 && cur.close > 0 && cur.high >= cur.low) {
      const ret = Math.log(cur.close / prev);
      if (Math.abs(ret) < 0.045) {
        const upWick = Math.max(0, (cur.high - Math.max(cur.open, cur.close)) / cur.close);
        const dnWick = Math.max(0, (Math.min(cur.open, cur.close) - cur.low) / cur.close);
        samples.push({ ret, upWick: Math.min(0.015, upWick), dnWick: Math.min(0.015, dnWick) });
      }
    }
  }

  if (samples.length < 15) {
    // Minimal synthetic fallback only if upstream bars failed
    for (let i = 0; i < 40; i++) {
      const r = (i % 2 === 0 ? 1 : -1) * 0.0012;
      samples.push({ ret: r, upWick: 0.0008, dnWick: 0.0008 });
    }
  }

  const lastBarTime = recentBars[recentBars.length - 1]?.time || Math.floor(Date.now() / 1000);
  const rand = createSeededPrng(Math.round(spotStart * 10) ^ lastBarTime ^ stepsSimulated);

  const blockLen = 3;
  const maxStart = Math.max(1, samples.length - blockLen);

  // Store step distributions in Float64Arrays for percentile fan calculation
  const stepValues: Float64Array[] = Array.from({ length: stepsSimulated }, () => new Float64Array(SIMULATIONS));
  const terminalCloses = new Float64Array(SIMULATIONS);

  let targetFirstCount = 0;
  let stopFirstCount = 0;
  let neitherCount = 0;
  let sumTerminalDeltaPts = 0;

  for (let sim = 0; sim < SIMULATIONS; sim++) {
    let price = spotStart;
    let outcome: 0 | 1 | -1 = 0; // 1 = target first, -1 = stop first
    let stepIdx = 0;

    while (stepIdx < stepsSimulated) {
      const blockStart = Math.floor(rand() * maxStart);
      for (let b = 0; b < blockLen && stepIdx < stepsSimulated; b++) {
        const smp = samples[(blockStart + b) % samples.length];
        const nextPrice = price * Math.exp(smp.ret);
        const barHigh = Math.max(price, nextPrice) * (1 + smp.upWick);
        const barLow = Math.min(price, nextPrice) * (1 - smp.dnWick);
        price = nextPrice;

        if (outcome === 0) {
          if (evalDirection === 'CE') {
            const hitTgt = barHigh >= targetSpot;
            const hitSl = barLow <= stopLossSpot;
            if (hitSl && !hitTgt) outcome = -1;
            else if (hitTgt && !hitSl) outcome = 1;
            else if (hitTgt && hitSl) outcome = smp.ret >= 0 ? 1 : -1;
          } else {
            const hitTgt = barLow <= targetSpot;
            const hitSl = barHigh >= stopLossSpot;
            if (hitSl && !hitTgt) outcome = -1;
            else if (hitTgt && !hitSl) outcome = 1;
            else if (hitTgt && hitSl) outcome = smp.ret <= 0 ? 1 : -1;
          }
        }

        stepValues[stepIdx][sim] = price;
        stepIdx += 1;
      }
    }

    if (outcome === 1) targetFirstCount += 1;
    else if (outcome === -1) stopFirstCount += 1;
    else neitherCount += 1;

    terminalCloses[sim] = price;
    sumTerminalDeltaPts += price - spotStart;
  }

  const percentilePaths: TimeMachinePercentileStep[] = [
    {
      step: 0,
      label: 'Now',
      p10: Number(spotStart.toFixed(1)),
      p25: Number(spotStart.toFixed(1)),
      p50: Number(spotStart.toFixed(1)),
      p75: Number(spotStart.toFixed(1)),
      p90: Number(spotStart.toFixed(1)),
    },
  ];

  for (let s = 0; s < stepsSimulated; s++) {
    const sorted = stepValues[s].sort();
    const minsAhead = (s + 1) * stepMinutes;
    const label = minsAhead >= 60 ? `+${(minsAhead / 60).toFixed(minsAhead % 60 === 0 ? 0 : 1)}h` : `+${minsAhead}m`;
    percentilePaths.push({
      step: s + 1,
      label,
      p10: Number(sorted[Math.floor(SIMULATIONS * 0.1)].toFixed(1)),
      p25: Number(sorted[Math.floor(SIMULATIONS * 0.25)].toFixed(1)),
      p50: Number(sorted[Math.floor(SIMULATIONS * 0.5)].toFixed(1)),
      p75: Number(sorted[Math.floor(SIMULATIONS * 0.75)].toFixed(1)),
      p90: Number(sorted[Math.floor(SIMULATIONS * 0.9)].toFixed(1)),
    });
  }

  const sortedTerminal = terminalCloses.sort();
  const simP10Close = Number(sortedTerminal[Math.floor(SIMULATIONS * 0.1)].toFixed(1));
  const simMedianClose = Number(sortedTerminal[Math.floor(SIMULATIONS * 0.5)].toFixed(1));
  const simP90Close = Number(sortedTerminal[Math.floor(SIMULATIONS * 0.9)].toFixed(1));

  const simTargetFirstPct = Number(((targetFirstCount / SIMULATIONS) * 100).toFixed(1));
  const simStopFirstPct = Number(((stopFirstCount / SIMULATIONS) * 100).toFixed(1));
  const simNeitherPct = Number(((neitherCount / SIMULATIONS) * 100).toFixed(1));
  const simExpectedSpotPts = Number((sumTerminalDeltaPts / SIMULATIONS).toFixed(1));

  // Estimate option expected return across simulated paths (Delta + Gamma - Theta burn)
  const holdDays = (stepsSimulated * stepMinutes) / (375 * 1.0); // 375 NSE trading mins/day
  let simExpectedOptionReturnPct = 0;
  if (optionLtp && optionLtp > 0 && greeks) {
    const thetaBurn = Math.abs(greeks.thetaPerDay) * Math.min(1.2, holdDays * 0.65);
    const directionalPts = evalDirection === 'CE' ? simExpectedSpotPts : -simExpectedSpotPts;
    const estOptionDeltaGain = Math.abs(greeks.delta) * directionalPts - thetaBurn;
    // Also factor barrier payoff skew between target and stop hits
    const winRatio = Math.max(0.4, Math.abs(targetSpot - spotStart) / Math.max(10, Math.abs(spotStart - stopLossSpot)));
    const expectedBarrierEvPct =
      ((simTargetFirstPct / 100) * 32 * Math.min(1.8, winRatio) - (simStopFirstPct / 100) * 24) -
      (thetaBurn / optionLtp) * 100;
    const deltaBasedPct = (estOptionDeltaGain / optionLtp) * 100;
    simExpectedOptionReturnPct = Number((expectedBarrierEvPct * 0.65 + deltaBasedPct * 0.35).toFixed(1));
  } else {
    const riskPts = Math.max(15, Math.abs(spotStart - stopLossSpot));
    const rewardPts = Math.max(15, Math.abs(targetSpot - spotStart));
    const rr = rewardPts / riskPts;
    simExpectedOptionReturnPct = Number(
      ((simTargetFirstPct / 100) * 28 * Math.min(1.8, rr) - (simStopFirstPct / 100) * 24 - 2.5).toFixed(1),
    );
  }

  // ===== HISTORICAL SAME-SETUP REPLAY ACROSS 2-YEAR DAILY BARS =====
  const historicalMatches: HistoricalSetupMatch[] = [];
  const dCloses = dailyBars.map((b) => b.close);
  const dEma9 = computeEmaSeries(dCloses, 9);
  const dEma21 = computeEmaSeries(dCloses, 21);
  const dEma50 = computeEmaSeries(dCloses, 50);
  const dRsi = computeRsiSeries(dCloses, 14);
  const dAtr = computeAtrSeries(dailyBars, 14);

  let lastMatchedIdx = -10;
  const forwardBars = timeframe === '60m' ? 3 : 2;
  const targetPctThreshold = (Math.abs(targetSpot - spotStart) / spotStart) * 100;
  const stopPctThreshold = (Math.abs(spotStart - stopLossSpot) / spotStart) * 100;

  for (let i = 52; i < dailyBars.length - forwardBars; i++) {
    if (i - lastMatchedIdx < 3) continue; // prevent counting duplicate consecutive trend bars

    const bar = dailyBars[i];
    const prev = dailyBars[i - 1];
    const e9 = dEma9[i];
    const e21 = dEma21[i];
    const e50 = dEma50[i];
    const rsi = dRsi[i];
    const atr = dAtr[i];
    if (e9 === null || e21 === null || e50 === null || rsi === null || atr === null || atr <= 0) continue;

    let setupFired = false;

    if (dominantStrategyId === 'EMA_STACK') {
      const prev9 = dEma9[i - 1];
      const prev21 = dEma21[i - 1];
      if (evalDirection === 'CE') {
        setupFired = bar.close > e9 && e9 > e21 && e21 > e50 && (prev.low <= (prev21 ?? e21) * 1.003 || (prev9 ?? e9) <= (prev21 ?? e21));
      } else {
        setupFired = bar.close < e9 && e9 < e21 && e21 < e50 && (prev.high >= (prev21 ?? e21) * 0.997 || (prev9 ?? e9) >= (prev21 ?? e21));
      }
    } else if (dominantStrategyId === 'VWAP_ANCHOR') {
      const ma5 = dCloses.slice(i - 4, i + 1).reduce((a, b) => a + b, 0) / 5;
      if (evalDirection === 'CE') {
        setupFired = prev.close < ma5 && bar.close > ma5 && bar.close > bar.open;
      } else {
        setupFired = prev.close > ma5 && bar.close < ma5 && bar.close < bar.open;
      }
    } else if (dominantStrategyId === 'ORB_BREAKOUT') {
      const prior3High = Math.max(dailyBars[i - 1].high, dailyBars[i - 2].high, dailyBars[i - 3].high);
      const prior3Low = Math.min(dailyBars[i - 1].low, dailyBars[i - 2].low, dailyBars[i - 3].low);
      if (evalDirection === 'CE') {
        setupFired = bar.close > prior3High && bar.close - bar.open > atr * 0.35;
      } else {
        setupFired = bar.close < prior3Low && bar.open - bar.close > atr * 0.35;
      }
    } else if (dominantStrategyId === 'SUPERTREND_ATR') {
      const midBand = (bar.high + bar.low) / 2;
      if (evalDirection === 'CE') {
        setupFired = bar.close > e21 + atr * 0.4 && prev.close <= (dEma21[i - 1] ?? e21) + atr * 0.4 && midBand > e21;
      } else {
        setupFired = bar.close < e21 - atr * 0.4 && prev.close >= (dEma21[i - 1] ?? e21) - atr * 0.4 && midBand < e21;
      }
    } else if (dominantStrategyId === 'RSI_MACD_MOMENTUM') {
      const prevRsi = dRsi[i - 1] ?? rsi;
      if (evalDirection === 'CE') {
        setupFired = rsi >= 54 && rsi <= 70 && prevRsi < 55 && bar.close > e21;
      } else {
        setupFired = rsi <= 46 && rsi >= 30 && prevRsi > 45 && bar.close < e21;
      }
    } else if (dominantStrategyId === 'PA_CANDLE_STRUCTURE') {
      const body = Math.abs(bar.close - bar.open);
      const range = Math.max(1, bar.high - bar.low);
      const lowerWick = Math.min(bar.open, bar.close) - bar.low;
      const upperWick = bar.high - Math.max(bar.open, bar.close);
      if (evalDirection === 'CE') {
        const engulf = bar.close > bar.open && prev.close < prev.open && bar.close > prev.open && bar.open <= prev.close;
        const hammer = lowerWick > body * 1.8 && upperWick < range * 0.25 && bar.close > e50 * 0.98;
        setupFired = engulf || hammer;
      } else {
        const engulf = bar.close < bar.open && prev.close > prev.open && bar.close < prev.open && bar.open >= prev.close;
        const star = upperWick > body * 1.8 && lowerWick < range * 0.25 && bar.close < e50 * 1.02;
        setupFired = engulf || star;
      }
    } else {
      // OI_PCR_WALL / Trend persistence breakout after tight volatility day
      const prevRange = prev.high - prev.low;
      if (evalDirection === 'CE') {
        setupFired = prevRange < atr * 0.7 && bar.close > prev.high && bar.close > e21;
      } else {
        setupFired = prevRange < atr * 0.7 && bar.close < prev.low && bar.close < e21;
      }
    }

    if (!setupFired) continue;
    lastMatchedIdx = i;

    const entrySpot = bar.close;
    let maxHigh = entrySpot;
    let minLow = entrySpot;
    let outcome: 'WIN' | 'LOSS' | 'FLAT' = 'FLAT';

    const tgtSpotHist = evalDirection === 'CE'
      ? entrySpot * (1 + Math.min(0.025, Math.max(0.0045, targetPctThreshold / 100)))
      : entrySpot * (1 - Math.min(0.025, Math.max(0.0045, targetPctThreshold / 100)));
    const slSpotHist = evalDirection === 'CE'
      ? entrySpot * (1 - Math.min(0.02, Math.max(0.0035, stopPctThreshold / 100)))
      : entrySpot * (1 + Math.min(0.02, Math.max(0.0035, stopPctThreshold / 100)));

    for (let f = 1; f <= forwardBars; f++) {
      const fb = dailyBars[i + f];
      if (fb.high > maxHigh) maxHigh = fb.high;
      if (fb.low < minLow) minLow = fb.low;
      if (outcome === 'FLAT') {
        if (evalDirection === 'CE') {
          if (fb.low <= slSpotHist && fb.high < tgtSpotHist) outcome = 'LOSS';
          else if (fb.high >= tgtSpotHist) outcome = 'WIN';
        } else {
          if (fb.high >= slSpotHist && fb.low > tgtSpotHist) outcome = 'LOSS';
          else if (fb.low <= tgtSpotHist) outcome = 'WIN';
        }
      }
    }

    const closeSpot = dailyBars[i + forwardBars].close;
    const rawPct = ((closeSpot - entrySpot) / entrySpot) * 100;
    const directionalPct = evalDirection === 'CE' ? rawPct : -rawPct;

    if (outcome === 'FLAT') {
      if (directionalPct >= 0.25) outcome = 'WIN';
      else if (directionalPct <= -0.25) outcome = 'LOSS';
    }

    historicalMatches.push({
      date: bar.isoTime.slice(0, 10),
      entrySpot: Number(entrySpot.toFixed(1)),
      maxHigh: Number(maxHigh.toFixed(1)),
      minLow: Number(minLow.toFixed(1)),
      closeSpot: Number(closeSpot.toFixed(1)),
      forwardReturnPct: Number(directionalPct.toFixed(2)),
      outcome,
    });
  }

  const historicalDaysScanned = Math.max(0, dailyBars.length - 52);
  const historicalMatchesCount = historicalMatches.length;
  const histWins = historicalMatches.filter((m) => m.outcome === 'WIN').length;
  const histLosses = historicalMatches.filter((m) => m.outcome === 'LOSS').length;
  const decidedHist = histWins + histLosses;

  const historicalWinRatePct =
    decidedHist > 0
      ? Number(((histWins / decidedHist) * 100).toFixed(1))
      : historicalMatchesCount > 0
        ? Number(((histWins / historicalMatchesCount) * 100).toFixed(1))
        : null;

  const returns = historicalMatches.map((m) => m.forwardReturnPct).sort((a, b) => a - b);
  const historicalAvgReturnPct =
    returns.length > 0 ? Number((returns.reduce((a, b) => a + b, 0) / returns.length).toFixed(2)) : null;
  const historicalMedianReturnPct =
    returns.length > 0 ? Number(returns[Math.floor(returns.length / 2)].toFixed(2)) : null;

  const drawdowns = historicalMatches.map((m) =>
    evalDirection === 'CE'
      ? ((m.minLow - m.entrySpot) / m.entrySpot) * 100
      : ((m.entrySpot - m.maxHigh) / m.entrySpot) * 100,
  );
  const historicalWorstDrawdownPct = drawdowns.length > 0 ? Number(Math.min(...drawdowns).toFixed(2)) : null;

  // Compute honest blended odds between 10,000-path intraday MC and 2-year historical setup edge
  const mcDecisionDenominator = Math.max(1, simTargetFirstPct + simStopFirstPct);
  const mcBarrierEdgePct = (simTargetFirstPct / mcDecisionDenominator) * 100;

  let honestOddsPct = mcBarrierEdgePct;
  if (historicalWinRatePct !== null && historicalMatchesCount >= 8) {
    honestOddsPct = mcBarrierEdgePct * 0.55 + historicalWinRatePct * 0.45;
  } else if (historicalWinRatePct !== null && historicalMatchesCount > 0) {
    honestOddsPct = mcBarrierEdgePct * 0.75 + historicalWinRatePct * 0.25;
  }

  if (direction === 'NEUTRAL') {
    honestOddsPct = Math.min(48, honestOddsPct);
  }
  honestOddsPct = Number(Math.max(10, Math.min(88, honestOddsPct)).toFixed(1));

  let honestOddsVerdict: TimeMachineReport['honestOddsVerdict'] = 'MARGINAL_EDGE';
  if (direction === 'NEUTRAL' || honestOddsPct < 46 || simStopFirstPct > simTargetFirstPct + 4) {
    honestOddsVerdict = 'NO_EDGE';
  } else if (honestOddsPct >= 56 && simTargetFirstPct > simStopFirstPct + 5) {
    honestOddsVerdict = 'FAVORABLE_EDGE';
  }

  const setupSignature = `${dominantStrategyName} (${evalDirection})`;
  const caveatParts: string[] = [];
  if (direction === 'NEUTRAL') {
    caveatParts.push('Scanner shows no clean directional consensus right now; Time Machine tested hypothetical upside/downside symmetry and advises standing aside.');
  }
  if (historicalMatchesCount < 10) {
    caveatParts.push(`Only ${historicalMatchesCount} clean past matches found in 2Y daily history — small historical sample, rely cautiously on intraday probabilities.`);
  }
  if (simExpectedOptionReturnPct <= 0 && honestOddsVerdict !== 'NO_EDGE') {
    caveatParts.push('Theta burn vs target distance leaves slim net option premium expectancy — demand strict breakout confirmation before entering.');
  }
  if (caveatParts.length === 0) {
    caveatParts.push(
      `Honest odds blend ${SIMULATIONS.toLocaleString('en-IN')} block-bootstrap paths from recent ${timeframe} bars (${simTargetFirstPct}% target-first vs ${simStopFirstPct}% stop-first) with ${historicalMatchesCount} historical ${dominantStrategyName} dates (${historicalWinRatePct ?? 'N/A'}% past win rate).`,
    );
  }

  return {
    simulationsRun: SIMULATIONS,
    horizonLabel,
    stepsSimulated,
    setupSignature,
    directionEvaluated: direction,
    spotStart: Number(spotStart.toFixed(2)),
    targetSpot: Number(targetSpot.toFixed(2)),
    stopLossSpot: Number(stopLossSpot.toFixed(2)),
    simTargetFirstPct,
    simStopFirstPct,
    simNeitherPct,
    simExpectedSpotPts,
    simExpectedOptionReturnPct,
    simMedianClose,
    simP10Close,
    simP90Close,
    percentilePaths,
    historicalDaysScanned,
    historicalMatchesCount,
    historicalWinRatePct,
    historicalAvgReturnPct,
    historicalMedianReturnPct,
    historicalWorstDrawdownPct,
    recentHistoricalMatches: historicalMatches.slice(-10).reverse(),
    honestOddsPct,
    honestOddsVerdict,
    honestCaveat: caveatParts.join(' '),
  };
}
