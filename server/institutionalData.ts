import db, { getAllSources, getLatestIndexSnapshots, queryNewsItems } from './db.js';
import { getCachedMacroFlows } from './macroFlows.js';
import { getCachedOptionChain } from './nseOptionChain.js';
import type {
  DataProcurementItem,
  HeavyweightQuote,
  InstitutionalSnapshot,
  SectoralBreadthQuote,
} from './types.js';
import { fetchYahooChartSafe } from './yahooClient.js';

const HEAVYWEIGHT_BASKET: Array<{
  symbol: string;
  name: string;
  indexMembership: 'NIFTY_50' | 'BOTH';
  niftyWeightPct: number;
  bankWeightPct: number;
}> = [
  { symbol: 'HDFCBANK.NS', name: 'HDFC Bank', indexMembership: 'BOTH', niftyWeightPct: 11.8, bankWeightPct: 28.5 },
  { symbol: 'ICICIBANK.NS', name: 'ICICI Bank', indexMembership: 'BOTH', niftyWeightPct: 8.2, bankWeightPct: 24.0 },
  { symbol: 'RELIANCE.NS', name: 'Reliance Ind', indexMembership: 'NIFTY_50', niftyWeightPct: 9.1, bankWeightPct: 0 },
  { symbol: 'INFY.NS', name: 'Infosys', indexMembership: 'NIFTY_50', niftyWeightPct: 5.9, bankWeightPct: 0 },
  { symbol: 'TCS.NS', name: 'TCS', indexMembership: 'NIFTY_50', niftyWeightPct: 4.1, bankWeightPct: 0 },
  { symbol: 'BHARTIARTL.NS', name: 'Bharti Airtel', indexMembership: 'NIFTY_50', niftyWeightPct: 4.0, bankWeightPct: 0 },
  { symbol: 'SBIN.NS', name: 'SBI', indexMembership: 'BOTH', niftyWeightPct: 3.1, bankWeightPct: 10.5 },
  { symbol: 'AXISBANK.NS', name: 'Axis Bank', indexMembership: 'BOTH', niftyWeightPct: 3.0, bankWeightPct: 9.8 },
];

const SECTOR_NAMES = [
  'NIFTY BANK',
  'NIFTY IT',
  'NIFTY FIN SERVICE',
  'NIFTY AUTO',
  'NIFTY PHARMA',
  'NIFTY METAL',
  'NIFTY ENERGY',
  'NIFTY PSU BANK',
];

let cachedSnapshot: InstitutionalSnapshot | null = loadCachedInstitutionalSnapshot();
let lastPollMs = 0;

function loadCachedInstitutionalSnapshot(): InstitutionalSnapshot | null {
  try {
    const row = db
      .prepare("SELECT value_json FROM settings WHERE key = 'institutional_snapshot_cache'")
      .get() as { value_json: string } | undefined;
    return row ? (JSON.parse(row.value_json) as InstitutionalSnapshot) : null;
  } catch {
    return null;
  }
}

function saveInstitutionalSnapshot(snap: InstitutionalSnapshot): void {
  try {
    db.prepare(`
      INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `).run('institutional_snapshot_cache', JSON.stringify(snap), new Date().toISOString());
  } catch {
    // Non-fatal
  }
}

function computePctFromEntry(
  bars: Array<{ close: number }>,
  metaPrice: number | null,
  metaPrevClose: number | null,
): { lastPrice: number | null; changePct: number | null } {
  const lastPrice =
    metaPrice !== null ? Number(metaPrice.toFixed(2)) : bars.length > 0 ? bars[bars.length - 1].close : null;
  const prev =
    metaPrevClose !== null
      ? metaPrevClose
      : bars.length >= 2
        ? bars[bars.length - 2].close
        : null;
  const changePct =
    lastPrice !== null && prev !== null && prev > 0
      ? Number((((lastPrice - prev) / prev) * 100).toFixed(2))
      : null;
  return { lastPrice, changePct };
}

async function fetchNseSectorsAndVix(): Promise<{
  sectors: SectoralBreadthQuote[];
  nseVix: number | null;
}> {
  const sectors: SectoralBreadthQuote[] = [];
  let nseVix: number | null = null;
  try {
    const resp = await fetch('https://www.nseindia.com/api/allIndices', {
      signal: AbortSignal.timeout(5500),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://www.nseindia.com/',
      },
    });
    if (resp.ok) {
      const json = (await resp.json()) as { data?: Array<Record<string, unknown>> };
      for (const row of json.data || []) {
        const name = String(row.index || '').trim();
        if (name === 'INDIA VIX' && typeof row.last === 'number') {
          nseVix = Number(row.last.toFixed(2));
        }
        if (SECTOR_NAMES.includes(name)) {
          sectors.push({
            name,
            last: typeof row.last === 'number' ? Number(row.last.toFixed(2)) : null,
            changePct: typeof row.percentChange === 'number' ? Number(row.percentChange.toFixed(2)) : null,
          });
        }
      }
    }
  } catch {
    // Keep empty if NSE temporarily blocks
  }
  return { sectors, nseVix };
}

export function buildProcurementRegistry(snap: InstitutionalSnapshot): DataProcurementItem[] {
  const nowIso = snap.fetchedAt;
  const niftyChain = getCachedOptionChain('NIFTY_50');
  const bankChain = getCachedOptionChain('BANK_NIFTY');
  const macro = getCachedMacroFlows();
  const sources = getAllSources();
  const healthyNews = sources.filter((s) => s.status === 'healthy' && s.enabled).length;
  const newsTotal = queryNewsItems({ limit: 1 }).total;
  const liveSnaps = getLatestIndexSnapshots();
  const niftySnap = liveSnaps.find((s) => s.index === 'NIFTY_50');

  return [
    {
      id: 'nse-option-chain',
      name: 'NSE Live Option Chain & OI Walls',
      category: 'Order Flow & Derivatives',
      source: 'NSE India Option Chain v3 API',
      cadence: '45s live poll',
      status: niftyChain || bankChain ? 'LIVE' : 'PENDING',
      latestReading: niftyChain
        ? `NIFTY PCR ${niftyChain.pcr ?? '—'} · MaxPain ${niftyChain.maxPainStrike ?? '—'} · CallWall ${niftyChain.maxCeOiStrike ?? '—'} / PutWall ${niftyChain.maxPeOiStrike ?? '—'}`
        : 'Polling NIFTY & BANKNIFTY option chains...',
      purposeForTarget: 'Prevents buying CE into heavy Call-writing resistance or PE into Put walls; provides live Delta/Theta/IV & bid-ask spreads.',
      fetchedAt: niftyChain?.fetchedAt || nowIso,
    },
    {
      id: 'nse-fii-dii',
      name: 'FII/FPI & DII Institutional Cash Flows',
      category: 'Order Flow & Derivatives',
      source: 'NSE India fiidiiTradeReact API',
      cadence: '45s poll / EOD official',
      status: macro.fiiFlow ? 'LIVE' : 'PENDING',
      latestReading: macro.fiiFlow
        ? `FII ₹${macro.fiiFlow.netValueCr.toLocaleString('en-IN')} Cr · DII ₹${macro.diiFlow?.netValueCr.toLocaleString('en-IN') ?? '—'} Cr (${macro.flowVerdict})`
        : 'Awaiting FII/DII net institutional cash flow',
      purposeForTarget: 'Aligns index option bets with foreign & domestic institutional liquidity rather than fighting sustained FII selling.',
      fetchedAt: macro.fetchedAt,
    },
    {
      id: 'india-heavyweights',
      name: 'NIFTY & BankNifty Top-8 Heavyweights',
      category: 'Index Leadership',
      source: 'NSE Constituent Equities (Yahoo 15m/1d)',
      cadence: '2m live basket poll',
      status: snap.heavyweights.some((h) => h.lastPrice !== null) ? 'LIVE' : 'PENDING',
      latestReading: `${snap.heavyweightsAdvancing}↑ / ${snap.heavyweightsDeclining}↓ · Nifty Thrust ${snap.niftyHeavyweightScore >= 0 ? '+' : ''}${snap.niftyHeavyweightScore} · Bank Thrust ${snap.bankHeavyweightScore >= 0 ? '+' : ''}${snap.bankHeavyweightScore}`,
      purposeForTarget: 'Confirms index breakouts are backed by HDFC Bank, ICICI, Reliance & Infosys (~50% index weight) instead of thin fake-outs.',
      fetchedAt: snap.fetchedAt,
    },
    {
      id: 'india-vix-rank',
      name: 'India VIX 52-Week Percentile (IV Rank)',
      category: 'Volatility & Breadth',
      source: 'NSE INDIA VIX + 1Y Historical ^INDIAVIX',
      cadence: '15m volatility calibration',
      status: snap.indiaVix !== null ? 'LIVE' : 'PENDING',
      latestReading:
        snap.indiaVix !== null
          ? `VIX ${snap.indiaVix} · 52W Rank ${snap.indiaVixRankPct ?? '—'}% (${snap.indiaVix52wLow ?? '—'}–${snap.indiaVix52wHigh ?? '—'})`
          : 'Fetching 1Y India VIX distribution...',
      purposeForTarget: 'Dynamically adjusts option stop-loss width & target distance so options are not stopped out by noise in high-IV regimes.',
      fetchedAt: snap.fetchedAt,
    },
    {
      id: 'nse-sectoral-breadth',
      name: 'NSE Sectoral Breadth & Constituent A/D',
      category: 'Volatility & Breadth',
      source: 'NSE India allIndices (8 Core Sectors)',
      cadence: '45s–2m live poll',
      status: snap.sectors.length > 0 ? 'LIVE' : 'CACHED',
      latestReading:
        snap.sectors.length > 0
          ? snap.sectors
              .slice(0, 4)
              .map((s) => `${s.name.replace('NIFTY ', '')} ${s.changePct !== null ? `${s.changePct >= 0 ? '+' : ''}${s.changePct}%` : '—'}`)
              .join(' · ')
          : `Nifty Spot ${niftySnap?.lastPrice ?? '—'} (awaiting NSE sector snapshot)`,
      purposeForTarget: 'Detects broad sector rotation (Bank, IT, Auto, Metal) and triggers Condition Early Exits when market breadth reverses.',
      fetchedAt: snap.fetchedAt,
    },
    {
      id: 'us-futures-vix',
      name: 'US Index Futures & CBOE VIX Risk Gauge',
      category: 'Global Macro & Risk',
      source: 'CME E-Mini (ES=F, NQ=F) & CBOE (^VIX)',
      cadence: '2m global pulse',
      status: snap.esFuturesChangePct !== null ? 'LIVE' : 'PENDING',
      latestReading: `S&P Fut ${snap.esFuturesChangePct !== null ? `${snap.esFuturesChangePct >= 0 ? '+' : ''}${snap.esFuturesChangePct}%` : '—'} · NQ Fut ${snap.nqFuturesChangePct !== null ? `${snap.nqFuturesChangePct >= 0 ? '+' : ''}${snap.nqFuturesChangePct}%` : '—'} · US VIX ${snap.usVix ?? '—'} (${snap.globalRiskRegime})`,
      purposeForTarget: 'Filters gap/global risk-off shocks from Wall Street futures before taking overnight or late-session directional NIFTY option trades.',
      fetchedAt: snap.fetchedAt,
    },
    {
      id: 'commodities-fx-yields',
      name: 'Brent Crude, USD/INR, DXY & US 10Y Yield',
      category: 'Global Macro & Risk',
      source: 'ICE Brent / NYMEX / US Treasury Feeds',
      cadence: '45s macro poll',
      status: macro.commodities.some((c) => c.price !== null) ? 'LIVE' : 'PENDING',
      latestReading: `${macro.crudeVerdict} · ${macro.fxYieldSummary}`,
      purposeForTarget: 'Guards India-specific inflation/margin risk (Brent > $90 spikes) and rupee depreciation that accelerate FII outflows.',
      fetchedAt: macro.fetchedAt,
    },
    {
      id: 'india-us-news-wire',
      name: 'Verified India + US Catalyst Wire (16 Sources)',
      category: 'Event & News Wire',
      source: 'NSE, RBI, SEBI, PIB, Fed, ET, MC, Mint, CNBC',
      cadence: '20s–30s real-time stream',
      status: healthyNews >= 10 ? 'LIVE' : 'CACHED',
      latestReading: `${healthyNews}/${sources.length} feeds healthy · ${newsTotal} indexed stories`,
      purposeForTarget: 'Triggers immediate News Catalyst Early Exits on CRITICAL/HIGH opposing RBI/Fed/geopolitical headlines.',
      fetchedAt: nowIso,
    },
  ];
}

export async function pollInstitutionalSnapshot(force = false): Promise<InstitutionalSnapshot> {
  if (!force && cachedSnapshot && Date.now() - lastPollMs < 110_000) {
    // Refresh dynamic procurement registry readings from latest caches without re-hitting Yahoo
    const updated: InstitutionalSnapshot = {
      ...cachedSnapshot,
      procurementRegistry: buildProcurementRegistry(cachedSnapshot),
    };
    return updated;
  }

  lastPollMs = Date.now();
  const fetchedAt = new Date().toISOString();

  // Fetch heavyweights, US risk futures, 1Y India VIX, and NSE sectoral breadth cleanly through throttled queue
  const [hwEntries, esEntry, nqEntry, usVixEntry, indiaVixEntry, nseSec] = await Promise.all([
    Promise.all(
      HEAVYWEIGHT_BASKET.map(async (hw) => {
        const res = await fetchYahooChartSafe(hw.symbol, '1d', '5d', 120_000);
        const { lastPrice, changePct } = computePctFromEntry(res.bars, res.metaPrice, res.metaPrevClose);
        return { hw, lastPrice, changePct };
      }),
    ),
    fetchYahooChartSafe('ES=F', '1d', '5d', 120_000),
    fetchYahooChartSafe('NQ=F', '1d', '5d', 120_000),
    fetchYahooChartSafe('^VIX', '1d', '5d', 180_000),
    fetchYahooChartSafe('^INDIAVIX', '1d', '1y', 900_000),
    fetchNseSectorsAndVix(),
  ]);

  const heavyweights: HeavyweightQuote[] = hwEntries.map(({ hw, lastPrice, changePct }) => {
    const prevCached = cachedSnapshot?.heavyweights.find((c) => c.symbol === hw.symbol);
    return {
      symbol: hw.symbol,
      name: hw.name,
      indexMembership: hw.indexMembership,
      weightPct: hw.niftyWeightPct,
      lastPrice: lastPrice ?? prevCached?.lastPrice ?? null,
      changePct: changePct ?? prevCached?.changePct ?? null,
    };
  });

  // Compute weighted directional thrust (-100 to +100)
  let niftyWeightedMove = 0;
  let niftyWeightSum = 0;
  let bankWeightedMove = 0;
  let bankWeightSum = 0;
  let adv = 0;
  let dec = 0;

  for (let i = 0; i < HEAVYWEIGHT_BASKET.length; i++) {
    const spec = HEAVYWEIGHT_BASKET[i];
    const q = heavyweights[i];
    if (q.changePct !== null) {
      if (q.changePct > 0.05) adv += 1;
      else if (q.changePct < -0.05) dec += 1;
      niftyWeightedMove += q.changePct * spec.niftyWeightPct;
      niftyWeightSum += spec.niftyWeightPct;
      if (spec.bankWeightPct > 0) {
        bankWeightedMove += q.changePct * spec.bankWeightPct;
        bankWeightSum += spec.bankWeightPct;
      }
    }
  }

  const niftyAvgPct = niftyWeightSum > 0 ? niftyWeightedMove / niftyWeightSum : 0;
  const bankAvgPct = bankWeightSum > 0 ? bankWeightedMove / bankWeightSum : 0;
  const niftyHeavyweightScore = Math.round(Math.max(-100, Math.min(100, niftyAvgPct * 48)));
  const bankHeavyweightScore = Math.round(Math.max(-100, Math.min(100, bankAvgPct * 42)));

  const esStats = computePctFromEntry(esEntry.bars, esEntry.metaPrice, esEntry.metaPrevClose);
  const nqStats = computePctFromEntry(nqEntry.bars, nqEntry.metaPrice, nqEntry.metaPrevClose);
  const usVixStats = computePctFromEntry(usVixEntry.bars, usVixEntry.metaPrice, usVixEntry.metaPrevClose);

  const vixCloses = indiaVixEntry.bars.map((b) => b.close).filter((v) => v > 0);
  const currentIndiaVix =
    nseSec.nseVix ??
    indiaVixEntry.metaPrice ??
    (vixCloses.length > 0 ? vixCloses[vixCloses.length - 1] : null) ??
    cachedSnapshot?.indiaVix ??
    null;

  let indiaVix52wLow = vixCloses.length > 0 ? Number(Math.min(...vixCloses).toFixed(2)) : cachedSnapshot?.indiaVix52wLow ?? null;
  let indiaVix52wHigh = vixCloses.length > 0 ? Number(Math.max(...vixCloses).toFixed(2)) : cachedSnapshot?.indiaVix52wHigh ?? null;
  let indiaVixRankPct: number | null = cachedSnapshot?.indiaVixRankPct ?? null;
  if (currentIndiaVix !== null && indiaVix52wLow !== null && indiaVix52wHigh !== null && indiaVix52wHigh > indiaVix52wLow) {
    indiaVix52wLow = Math.min(indiaVix52wLow, currentIndiaVix);
    indiaVix52wHigh = Math.max(indiaVix52wHigh, currentIndiaVix);
    indiaVixRankPct = Number(
      Math.max(0, Math.min(100, ((currentIndiaVix - indiaVix52wLow) / (indiaVix52wHigh - indiaVix52wLow)) * 100)).toFixed(1),
    );
  }

  const esChg = esStats.changePct ?? cachedSnapshot?.esFuturesChangePct ?? null;
  const nqChg = nqStats.changePct ?? cachedSnapshot?.nqFuturesChangePct ?? null;
  const usVix = usVixStats.lastPrice ?? cachedSnapshot?.usVix ?? null;
  const sectors = nseSec.sectors.length > 0 ? nseSec.sectors : cachedSnapshot?.sectors || [];

  let globalRiskRegime: InstitutionalSnapshot['globalRiskRegime'] = 'Mixed';
  if ((esChg ?? 0) >= 0.35 && (nqChg ?? 0) >= 0.35 && (usVix ?? 16) < 20) {
    globalRiskRegime = 'Risk-On';
  } else if ((esChg ?? 0) <= -0.45 || (nqChg ?? 0) <= -0.55 || (usVix ?? 16) >= 24) {
    globalRiskRegime = 'Risk-Off';
  }

  const biasParts: string[] = [];
  if (adv >= 6) biasParts.push(`Strong heavyweight accumulation (${adv}/8 index leaders green)`);
  else if (dec >= 6) biasParts.push(`Heavyweight distribution (${dec}/8 index leaders red)`);
  else biasParts.push(`Mixed heavyweight breadth (${adv}↑ / ${dec}↓)`);

  if (indiaVixRankPct !== null) {
    biasParts.push(
      indiaVixRankPct >= 75
        ? `Elevated IV Rank (${indiaVixRankPct}%) — require high-conviction breakouts & tighter breakeven locks`
        : `Calm VIX Rank (${indiaVixRankPct}%) — clean trending option-buying regime`,
    );
  }
  biasParts.push(`Global futures ${globalRiskRegime}`);

  const base: InstitutionalSnapshot = {
    heavyweights,
    niftyHeavyweightScore,
    bankHeavyweightScore,
    heavyweightsAdvancing: adv,
    heavyweightsDeclining: dec,
    esFuturesChangePct: esChg,
    nqFuturesChangePct: nqChg,
    usVix,
    indiaVix: currentIndiaVix !== null ? Number(currentIndiaVix.toFixed(2)) : null,
    indiaVixRankPct,
    indiaVix52wLow,
    indiaVix52wHigh,
    sectors,
    globalRiskRegime,
    institutionalBiasNote: biasParts.join(' · '),
    procurementRegistry: [],
    fetchedAt,
  };

  base.procurementRegistry = buildProcurementRegistry(base);
  cachedSnapshot = base;
  saveInstitutionalSnapshot(base);
  return base;
}

export function getCachedInstitutionalSnapshot(): InstitutionalSnapshot {
  if (cachedSnapshot) {
    return {
      ...cachedSnapshot,
      procurementRegistry: buildProcurementRegistry(cachedSnapshot),
    };
  }
  const empty: InstitutionalSnapshot = {
    heavyweights: HEAVYWEIGHT_BASKET.map((h) => ({
      symbol: h.symbol,
      name: h.name,
      indexMembership: h.indexMembership,
      weightPct: h.niftyWeightPct,
      lastPrice: null,
      changePct: null,
    })),
    niftyHeavyweightScore: 0,
    bankHeavyweightScore: 0,
    heavyweightsAdvancing: 0,
    heavyweightsDeclining: 0,
    esFuturesChangePct: null,
    nqFuturesChangePct: null,
    usVix: null,
    indiaVix: null,
    indiaVixRankPct: null,
    indiaVix52wLow: null,
    indiaVix52wHigh: null,
    sectors: [],
    globalRiskRegime: 'Mixed',
    institutionalBiasNote: 'Procuring institutional heavyweights, India VIX rank, sectoral breadth & US futures...',
    procurementRegistry: [],
    fetchedAt: new Date().toISOString(),
  };
  empty.procurementRegistry = buildProcurementRegistry(empty);
  return empty;
}
