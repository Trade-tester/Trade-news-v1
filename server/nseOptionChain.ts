import type { IndexCode } from './types.js';

export interface OptionContractQuote {
  strikePrice: number;
  expiryDate: string;
  ceLastPrice: number | null;
  ceBid: number | null;
  ceAsk: number | null;
  ceIv: number | null;
  ceOi: number | null;
  ceChange: number | null;
  peLastPrice: number | null;
  peBid: number | null;
  peAsk: number | null;
  peIv: number | null;
  peOi: number | null;
  peChange: number | null;
}

export interface LiveOptionChainSummary {
  index: 'NIFTY_50' | 'BANK_NIFTY';
  nseSymbol: 'NIFTY' | 'BANKNIFTY';
  expiryDate: string;
  underlyingValue: number;
  atmStrike: number;
  pcr: number | null;
  maxCeOiStrike: number | null;
  maxPeOiStrike: number | null;
  maxPainStrike: number | null;
  ceOiChangeTotal: number | null;
  peOiChangeTotal: number | null;
  strikes: OptionContractQuote[];
  fetchedAt: string;
  source: string;
}

const chainCache = new Map<'NIFTY_50' | 'BANK_NIFTY', LiveOptionChainSummary>();
let cachedCookieHeader = '';

const NSE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.nseindia.com/option-chain',
};

function extractCookiesFromResponse(resp: Response): string {
  const getSetCookie = (resp.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const rawList = typeof getSetCookie === 'function' ? getSetCookie.call(resp.headers) : [];
  const pairs = rawList
    .map((c) => c.split(';')[0]?.trim())
    .filter((p): p is string => Boolean(p && p.includes('=')));
  if (pairs.length > 0) {
    cachedCookieHeader = pairs.join('; ');
  }
  return cachedCookieHeader;
}

async function fetchNseJson<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        ...NSE_HEADERS,
        ...(cachedCookieHeader ? { Cookie: cachedCookieHeader } : {}),
      },
    });
    extractCookiesFromResponse(resp);
    if (!resp.ok) {
      throw new Error(`NSE HTTP ${resp.status}`);
    }
    return (await resp.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

function daysUntilNseExpiry(expiryDate: string): number {
  const parts = expiryDate.split('-');
  if (parts.length !== 3) return 5;
  const months: Record<string, number> = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  };
  const day = Number(parts[0]);
  const mon = months[parts[1].toLowerCase()];
  const year = Number(parts[2]);
  if (!Number.isFinite(day) || mon === undefined || !Number.isFinite(year)) return 5;
  const expiryUtc = Date.UTC(year, mon, day, 10, 0, 0);
  return (expiryUtc - Date.now()) / (1000 * 60 * 60 * 24);
}

export async function pollNseOptionChain(): Promise<void> {
  const targets: Array<{ index: 'NIFTY_50' | 'BANK_NIFTY'; nseSymbol: 'NIFTY' | 'BANKNIFTY'; step: number }> = [
    { index: 'NIFTY_50', nseSymbol: 'NIFTY', step: 50 },
    { index: 'BANK_NIFTY', nseSymbol: 'BANKNIFTY', step: 100 },
  ];

  for (const t of targets) {
    try {
      const info = await fetchNseJson<{ expiryDates?: string[] }>(
        `https://www.nseindia.com/api/option-chain-contract-info?symbol=${t.nseSymbol}`,
      );
      const expiries = info.expiryDates || [];
      if (expiries.length === 0) continue;
      // Avoid 0-DTE / < 1.25 DTE expiring contracts where options decay into illiquid lottery tickets; roll to next weekly expiry
      const frontExpiry = expiries[0];
      const nearestExpiry =
        daysUntilNseExpiry(frontExpiry) < 1.25 && expiries[1] ? expiries[1] : frontExpiry;
      if (!nearestExpiry) continue;

      const oc = await fetchNseJson<{
        records?: {
          underlyingValue?: number;
          data?: Array<{
            strikePrice: number;
            CE?: Record<string, unknown>;
            PE?: Record<string, unknown>;
          }>;
        };
      }>(
        `https://www.nseindia.com/api/option-chain-v3?type=Indices&symbol=${t.nseSymbol}&expiry=${encodeURIComponent(nearestExpiry)}`,
      );

      const underlyingValue = Number(oc.records?.underlyingValue || 0);
      const rows = oc.records?.data || [];
      if (!underlyingValue || rows.length === 0) continue;

      const atmStrike = Math.round(underlyingValue / t.step) * t.step;
      const nearby = rows
        .filter((r) => Math.abs(r.strikePrice - atmStrike) <= t.step * 3)
        .sort((a, b) => a.strikePrice - b.strikePrice);

      let totalCeOi = 0;
      let totalPeOi = 0;
      let ceOiChangeTotal = 0;
      let peOiChangeTotal = 0;
      let maxCeOi = -1;
      let maxCeOiStrike: number | null = null;
      let maxPeOi = -1;
      let maxPeOiStrike: number | null = null;

      for (const r of rows) {
        if (typeof r.CE?.openInterest === 'number') {
          totalCeOi += r.CE.openInterest;
          if (r.CE.openInterest > maxCeOi) {
            maxCeOi = r.CE.openInterest;
            maxCeOiStrike = r.strikePrice;
          }
        }
        if (typeof r.CE?.changeinOpenInterest === 'number') {
          ceOiChangeTotal += r.CE.changeinOpenInterest;
        }
        if (typeof r.PE?.openInterest === 'number') {
          totalPeOi += r.PE.openInterest;
          if (r.PE.openInterest > maxPeOi) {
            maxPeOi = r.PE.openInterest;
            maxPeOiStrike = r.strikePrice;
          }
        }
        if (typeof r.PE?.changeinOpenInterest === 'number') {
          peOiChangeTotal += r.PE.changeinOpenInterest;
        }
      }

      // Compute Max Pain strike across strikes within +-10 steps of ATM
      const painCandidates = rows.filter((r) => Math.abs(r.strikePrice - atmStrike) <= t.step * 12);
      let maxPainStrike: number | null = null;
      let minTotalPain = Infinity;
      for (const cand of painCandidates) {
        let pain = 0;
        for (const r of painCandidates) {
          const ceOi = typeof r.CE?.openInterest === 'number' ? r.CE.openInterest : 0;
          const peOi = typeof r.PE?.openInterest === 'number' ? r.PE.openInterest : 0;
          if (cand.strikePrice > r.strikePrice) pain += (cand.strikePrice - r.strikePrice) * ceOi;
          if (cand.strikePrice < r.strikePrice) pain += (r.strikePrice - cand.strikePrice) * peOi;
        }
        if (pain < minTotalPain) {
          minTotalPain = pain;
          maxPainStrike = cand.strikePrice;
        }
      }

      const strikes: OptionContractQuote[] = nearby.map((r) => ({
        strikePrice: r.strikePrice,
        expiryDate: nearestExpiry,
        ceLastPrice: typeof r.CE?.lastPrice === 'number' ? Number(r.CE.lastPrice) : null,
        ceBid: typeof r.CE?.buyPrice1 === 'number' ? Number(r.CE.buyPrice1) : null,
        ceAsk: typeof r.CE?.sellPrice1 === 'number' ? Number(r.CE.sellPrice1) : null,
        ceIv: typeof r.CE?.impliedVolatility === 'number' ? Number(r.CE.impliedVolatility) : null,
        ceOi: typeof r.CE?.openInterest === 'number' ? Number(r.CE.openInterest) : null,
        ceChange: typeof r.CE?.change === 'number' ? Number(Number(r.CE.change).toFixed(2)) : null,
        peLastPrice: typeof r.PE?.lastPrice === 'number' ? Number(r.PE.lastPrice) : null,
        peBid: typeof r.PE?.buyPrice1 === 'number' ? Number(r.PE.buyPrice1) : null,
        peAsk: typeof r.PE?.sellPrice1 === 'number' ? Number(r.PE.sellPrice1) : null,
        peIv: typeof r.PE?.impliedVolatility === 'number' ? Number(r.PE.impliedVolatility) : null,
        peOi: typeof r.PE?.openInterest === 'number' ? Number(r.PE.openInterest) : null,
        peChange: typeof r.PE?.change === 'number' ? Number(Number(r.PE.change).toFixed(2)) : null,
      }));

      chainCache.set(t.index, {
        index: t.index,
        nseSymbol: t.nseSymbol,
        expiryDate: nearestExpiry,
        underlyingValue,
        atmStrike,
        pcr: totalCeOi > 0 ? Number((totalPeOi / totalCeOi).toFixed(2)) : null,
        maxCeOiStrike,
        maxPeOiStrike,
        maxPainStrike,
        ceOiChangeTotal,
        peOiChangeTotal,
        strikes,
        fetchedAt: new Date().toISOString(),
        source: 'NSE India Option Chain v3 (Live)',
      });
    } catch {
      // Keep last cached snapshot if NSE temporarily rate-limits
    }
  }
}

export function getCachedOptionChain(index: IndexCode): LiveOptionChainSummary | null {
  if (index === 'NIFTY_50' || index === 'BANK_NIFTY') {
    return chainCache.get(index) || null;
  }
  return null;
}
