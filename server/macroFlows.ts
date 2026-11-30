import { getMacroTopicNews, loadMacroFlowsCache, saveMacroFlowsCache } from './db.js';
import type {
  CommodityMacroQuote,
  FiiDiiFlowEntry,
  MacroFlowsAndCommodities,
} from './types.js';

const NSE_FII_URL = 'https://www.nseindia.com/api/fiidiiTradeReact';
const NSE_FII_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.nseindia.com/reports/fii-dii',
};

const COMMODITY_SPECS: Array<{
  id: CommodityMacroQuote['id'];
  symbol: string;
  name: string;
  unit: string;
  decimals: number;
}> = [
  { id: 'brent', symbol: 'BZ=F', name: 'Brent Crude Oil', unit: '$/bbl', decimals: 2 },
  { id: 'wti', symbol: 'CL=F', name: 'WTI Crude Oil', unit: '$/bbl', decimals: 2 },
  { id: 'gold', symbol: 'GC=F', name: 'Gold Futures', unit: '$/oz', decimals: 1 },
  { id: 'usdinr', symbol: 'INR=X', name: 'USD / INR', unit: '₹', decimals: 2 },
  { id: 'dxy', symbol: 'DX-Y.NYB', name: 'US Dollar Index (DXY)', unit: 'pts', decimals: 2 },
  { id: 'us10y', symbol: '^TNX', name: 'US 10Y Treasury Yield', unit: '%', decimals: 2 },
];

type StoredMacroSnapshot = Omit<MacroFlowsAndCommodities, 'flowNews' | 'commodityNews'>;

let cachedMacro: StoredMacroSnapshot | null = loadMacroFlowsCache<StoredMacroSnapshot>();

function evaluateCommodityImpact(
  id: CommodityMacroQuote['id'],
  price: number | null,
  changePct: number | null,
): { niftyImpact: CommodityMacroQuote['niftyImpact']; impactNote: string } {
  if (price === null) {
    return { niftyImpact: 'Neutral', impactNote: 'Live commodity quote pending' };
  }
  const pct = changePct ?? 0;

  if (id === 'brent' || id === 'wti') {
    const spikeThreshold = id === 'brent' ? 92 : 88;
    const coolThreshold = id === 'brent' ? 84 : 80;
    if (pct >= 2.0 || price >= spikeThreshold) {
      return {
        niftyImpact: 'Headwind',
        impactNote: `Elevated/spiking crude (${price.toFixed(2)}, ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) pressures India import bill, OMC/aviation margins & CPI`,
      };
    }
    if (pct <= -1.25 || price <= coolThreshold) {
      return {
        niftyImpact: 'Supportive',
        impactNote: `Cooling crude (${price.toFixed(2)}, ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) eases India CAD, inflation & margin pressure`,
      };
    }
    return {
      niftyImpact: 'Neutral',
      impactNote: `Rangebound crude (${price.toFixed(2)}); watch $90+ Brent threshold for NIFTY headwinds`,
    };
  }

  if (id === 'usdinr') {
    if (pct >= 0.3) {
      return {
        niftyImpact: 'Headwind',
        impactNote: `Rupee weakening (₹${price.toFixed(2)}, +${pct.toFixed(2)}%) warns of FII outflow & imported inflation drag`,
      };
    }
    if (pct <= -0.2) {
      return {
        niftyImpact: 'Supportive',
        impactNote: `Rupee strengthening (₹${price.toFixed(2)}, ${pct.toFixed(2)}%) supports foreign institutional equity inflows`,
      };
    }
    return {
      niftyImpact: 'Neutral',
      impactNote: `Steady USD/INR near ₹${price.toFixed(2)}`,
    };
  }

  if (id === 'dxy' || id === 'us10y') {
    const highLevel = id === 'us10y' ? price >= 4.75 : price >= 105;
    if (highLevel || pct >= 1.2) {
      return {
        niftyImpact: 'Headwind',
        impactNote: `Firm ${id === 'us10y' ? 'US 10Y yields' : 'US Dollar'} (${price.toFixed(2)}) tighten EM liquidity and encourage FII selling`,
      };
    }
    if (pct <= -0.8) {
      return {
        niftyImpact: 'Supportive',
        impactNote: `Cooling ${id === 'us10y' ? 'US 10Y yields' : 'DXY'} (${pct.toFixed(2)}%) eases pressure on emerging-market FII flows`,
      };
    }
    return {
      niftyImpact: 'Neutral',
      impactNote: `${id === 'us10y' ? 'Yields' : 'Dollar'} steady; watch sharp spikes for FII outflow risk`,
    };
  }

  // Gold
  if (pct >= 1.5) {
    return {
      niftyImpact: 'Headwind',
      impactNote: `Gold jump (+${pct.toFixed(2)}%) signals global safe-haven/geopolitical risk-off hedging`,
    };
  }
  return {
    niftyImpact: 'Neutral',
    impactNote: `Gold orderly (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) — no acute risk-off shock`,
  };
}

async function fetchNseFiiDii(): Promise<{
  fiiDiiDate: string | null;
  fiiFlow: FiiDiiFlowEntry | null;
  diiFlow: FiiDiiFlowEntry | null;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const resp = await fetch(NSE_FII_URL, { signal: controller.signal, headers: NSE_FII_HEADERS });
    if (!resp.ok) throw new Error(`NSE FII/DII HTTP ${resp.status}`);
    const rows = (await resp.json()) as Array<{
      category?: string;
      date?: string;
      buyValue?: string | number;
      sellValue?: string | number;
      netValue?: string | number;
    }>;
    if (!Array.isArray(rows) || rows.length === 0) {
      return { fiiDiiDate: null, fiiFlow: null, diiFlow: null };
    }

    let fiiFlow: FiiDiiFlowEntry | null = null;
    let diiFlow: FiiDiiFlowEntry | null = null;
    let fiiDiiDate: string | null = null;

    for (const r of rows) {
      const cat = String(r.category || '').toUpperCase();
      const dateStr = String(r.date || '');
      const buyValueCr = Number(r.buyValue || 0);
      const sellValueCr = Number(r.sellValue || 0);
      const netValueCr = Number(r.netValue || 0);
      if (!fiiDiiDate && dateStr) fiiDiiDate = dateStr;

      if (cat.includes('FII') || cat.includes('FPI')) {
        fiiFlow = {
          category: 'FII/FPI',
          tradeDate: dateStr,
          buyValueCr: Number(buyValueCr.toFixed(2)),
          sellValueCr: Number(sellValueCr.toFixed(2)),
          netValueCr: Number(netValueCr.toFixed(2)),
        };
      } else if (cat.includes('DII')) {
        diiFlow = {
          category: 'DII',
          tradeDate: dateStr,
          buyValueCr: Number(buyValueCr.toFixed(2)),
          sellValueCr: Number(sellValueCr.toFixed(2)),
          netValueCr: Number(netValueCr.toFixed(2)),
        };
      }
    }

    return { fiiDiiDate, fiiFlow, diiFlow };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchYahooCommodityQuote(spec: (typeof COMMODITY_SPECS)[number], fetchedAt: string): Promise<CommodityMacroQuote> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const resp = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(spec.symbol)}?interval=1d&range=5d`,
      { signal: controller.signal, headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36' } },
    );
    if (!resp.ok) throw new Error(`Yahoo HTTP ${resp.status}`);
    const data = (await resp.json()) as {
      chart?: {
        result?: Array<{
          meta?: {
            regularMarketPrice?: number;
            chartPreviousClose?: number;
          };
          indicators?: {
            quote?: Array<{
              close?: Array<number | null>;
            }>;
          };
        }>;
      };
    };

    const res = data.chart?.result?.[0];
    const meta = res?.meta;
    const closes = (res?.indicators?.quote?.[0]?.close || []).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const rawPrice = meta?.regularMarketPrice ?? (closes.length > 0 ? closes[closes.length - 1] : null);
    const rawPrev = closes.length >= 2 ? closes[closes.length - 2] : meta?.chartPreviousClose ?? null;

    const price = rawPrice !== null ? Number(rawPrice.toFixed(spec.decimals)) : null;
    const prevClose = rawPrev !== null ? Number(rawPrev.toFixed(spec.decimals)) : null;
    const change = price !== null && prevClose !== null ? Number((price - prevClose).toFixed(spec.decimals)) : null;
    const changePct =
      price !== null && prevClose !== null && prevClose !== 0
        ? Number((((price - prevClose) / prevClose) * 100).toFixed(2))
        : null;

    const impact = evaluateCommodityImpact(spec.id, price, changePct);
    return {
      id: spec.id,
      symbol: spec.symbol,
      name: spec.name,
      unit: spec.unit,
      price,
      prevClose,
      change,
      changePct,
      niftyImpact: impact.niftyImpact,
      impactNote: impact.impactNote,
      fetchedAt,
    };
  } catch {
    return {
      id: spec.id,
      symbol: spec.symbol,
      name: spec.name,
      unit: spec.unit,
      price: null,
      prevClose: null,
      change: null,
      changePct: null,
      niftyImpact: 'Neutral',
      impactNote: 'Quote temporarily unavailable',
      fetchedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function pollMacroFlowsAndCommodities(): Promise<MacroFlowsAndCommodities> {
  const fetchedAt = new Date().toISOString();

  const [fiiResult, commodityResults] = await Promise.all([
    fetchNseFiiDii().catch(() => null),
    Promise.all(COMMODITY_SPECS.map((spec) => fetchYahooCommodityQuote(spec, fetchedAt))),
  ]);

  const fiiDiiDate = fiiResult?.fiiDiiDate ?? cachedMacro?.fiiDiiDate ?? null;
  const fiiFlow = fiiResult?.fiiFlow ?? cachedMacro?.fiiFlow ?? null;
  const diiFlow = fiiResult?.diiFlow ?? cachedMacro?.diiFlow ?? null;

  // Preserve previously cached commodity price if a single Yahoo call briefly failed
  const commodities: CommodityMacroQuote[] = commodityResults.map((fresh) => {
    if (fresh.price !== null) return fresh;
    const prevCached = cachedMacro?.commodities.find((c) => c.id === fresh.id);
    return prevCached && prevCached.price !== null ? prevCached : fresh;
  });

  const combinedNetCr =
    fiiFlow && diiFlow
      ? Number((fiiFlow.netValueCr + diiFlow.netValueCr).toFixed(2))
      : fiiFlow?.netValueCr ?? diiFlow?.netValueCr ?? null;

  let flowVerdict: MacroFlowsAndCommodities['flowVerdict'] = 'Pending';
  let flowSummary = 'Awaiting NSE FII/FPI & DII institutional cash report.';

  if (fiiFlow) {
    const fiiNet = fiiFlow.netValueCr;
    const diiNet = diiFlow?.netValueCr ?? 0;
    if (fiiNet >= 500 || (fiiNet > 0 && (combinedNetCr ?? 0) > 500)) {
      flowVerdict = 'Supportive (Inflow)';
      flowSummary = `Foreign Inflow: FII/FPI bought net ₹${fiiNet.toLocaleString('en-IN')} Cr${diiFlow ? ` (DII net ₹${diiNet.toLocaleString('en-IN')} Cr)` : ''} — supportive liquidity for NIFTY heavyweights.`;
    } else if (fiiNet <= -500 && (combinedNetCr ?? 0) < 0) {
      flowVerdict = 'Headwind (Outflow)';
      flowSummary = `Foreign Outflow: FII/FPI sold net ₹${Math.abs(fiiNet).toLocaleString('en-IN')} Cr with combined institutional net ₹${(combinedNetCr ?? fiiNet).toLocaleString('en-IN')} Cr — overhead supply risk.`;
    } else if (fiiNet <= -500 && diiNet > Math.abs(fiiNet) * 0.7) {
      flowVerdict = 'Mixed / Neutral';
      flowSummary = `FII outflow (₹${fiiNet.toLocaleString('en-IN')} Cr) largely cushioned by DII buying (+₹${diiNet.toLocaleString('en-IN')} Cr).`;
    } else {
      flowVerdict = 'Mixed / Neutral';
      flowSummary = `Modest institutional cash flow: FII net ₹${fiiNet.toLocaleString('en-IN')} Cr · DII net ₹${diiNet.toLocaleString('en-IN')} Cr.`;
    }
  }

  const brent = commodities.find((c) => c.id === 'brent');
  const wti = commodities.find((c) => c.id === 'wti');
  let crudeVerdict: MacroFlowsAndCommodities['crudeVerdict'] = 'Pending';
  let crudeSummary = 'Awaiting Brent & WTI crude oil quotes.';

  if (brent && brent.price !== null) {
    const pct = brent.changePct ?? 0;
    if (pct >= 2.0 || brent.price >= 92) {
      crudeVerdict = 'Headwind (Spike)';
      crudeSummary = `Brent $${brent.price}${wti?.price ? ` / WTI $${wti.price}` : ''} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) is elevated/spiking — negative for India inflation, CAD & oil-sensitive NIFTY sectors.`;
    } else if (pct <= -1.25 || brent.price <= 84) {
      crudeVerdict = 'Supportive (Cooling)';
      crudeSummary = `Brent $${brent.price}${wti?.price ? ` / WTI $${wti.price}` : ''} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) is cooling — supportive for Indian corporate margins & RBI rate room.`;
    } else {
      crudeVerdict = 'Caution (Elevated)';
      crudeSummary = `Brent $${brent.price}${wti?.price ? ` / WTI $${wti.price}` : ''} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) — watch $90+ or +2% spikes for NIFTY downside pressure.`;
    }
  }

  const usdinr = commodities.find((c) => c.id === 'usdinr');
  const dxy = commodities.find((c) => c.id === 'dxy');
  const us10y = commodities.find((c) => c.id === 'us10y');

  const fxHeadwinds = [usdinr, dxy, us10y].filter((q) => q?.niftyImpact === 'Headwind').length;
  const fxSupport = [usdinr, dxy, us10y].filter((q) => q?.niftyImpact === 'Supportive').length;
  let fxYieldVerdict: MacroFlowsAndCommodities['fxYieldVerdict'] = 'Neutral';
  if (usdinr?.price === null && dxy?.price === null && us10y?.price === null) {
    fxYieldVerdict = 'Pending';
  } else if (fxHeadwinds >= 2 || (us10y?.niftyImpact === 'Headwind' && dxy?.niftyImpact === 'Headwind')) {
    fxYieldVerdict = 'Headwind';
  } else if (fxSupport >= 2 && fxHeadwinds === 0) {
    fxYieldVerdict = 'Supportive';
  }

  const fxYieldSummary = `USD/INR ₹${usdinr?.price ?? '—'} · DXY ${dxy?.price ?? '—'} · US 10Y ${us10y?.price !== null && us10y?.price !== undefined ? `${us10y.price}%` : '—'}`;

  let bullPoints = 0;
  let bearPoints = 0;
  if (flowVerdict === 'Supportive (Inflow)') bullPoints += 1;
  if (flowVerdict === 'Headwind (Outflow)') bearPoints += 1;
  if (crudeVerdict === 'Supportive (Cooling)') bullPoints += 1;
  if (crudeVerdict === 'Headwind (Spike)') bearPoints += 1;
  if (fxYieldVerdict === 'Supportive') bullPoints += 1;
  if (fxYieldVerdict === 'Headwind') bearPoints += 1;

  const overallMacroVerdict: MacroFlowsAndCommodities['overallMacroVerdict'] =
    bullPoints > bearPoints ? 'Supportive' : bearPoints > bullPoints ? 'Headwind' : 'Mixed';

  const snapshot: StoredMacroSnapshot = {
    fiiDiiDate,
    fiiFlow,
    diiFlow,
    combinedNetCr,
    flowVerdict,
    flowSummary,
    commodities,
    crudeVerdict,
    crudeSummary,
    fxYieldVerdict,
    fxYieldSummary,
    overallMacroVerdict,
    fetchedAt,
    sourceNote: 'NSE India Official FII/DII Cash Activity + Yahoo Finance Live Commodities, FX & US Treasury Yields',
  };

  cachedMacro = snapshot;
  saveMacroFlowsCache(snapshot);

  const topics = getMacroTopicNews(4);
  return {
    ...snapshot,
    flowNews: topics.flowNews,
    commodityNews: topics.commodityNews,
  };
}

export function getCachedMacroFlows(): MacroFlowsAndCommodities {
  const topics = getMacroTopicNews(4);
  if (cachedMacro) {
    return {
      ...cachedMacro,
      flowNews: topics.flowNews,
      commodityNews: topics.commodityNews,
    };
  }
  return {
    fiiDiiDate: null,
    fiiFlow: null,
    diiFlow: null,
    combinedNetCr: null,
    flowVerdict: 'Pending',
    flowSummary: 'Polling NSE FII/FPI & DII institutional cash report...',
    commodities: [],
    crudeVerdict: 'Pending',
    crudeSummary: 'Polling Brent Crude, WTI, Gold, USD/INR, DXY & US 10Y...',
    fxYieldVerdict: 'Pending',
    fxYieldSummary: 'Polling global currency and yield benchmarks...',
    overallMacroVerdict: 'Mixed',
    flowNews: topics.flowNews,
    commodityNews: topics.commodityNews,
    fetchedAt: new Date().toISOString(),
    sourceNote: 'NSE India Official FII/DII Cash Activity + Yahoo Finance Live Commodities, FX & US Treasury Yields',
  };
}
