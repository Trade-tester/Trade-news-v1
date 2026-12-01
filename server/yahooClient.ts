import type { OhlcBar, ScannerTimeframe } from './types.js';

export interface YahooChartCacheEntry {
  bars: OhlcBar[];
  metaPrice: number | null;
  metaPrevClose: number | null;
  fetchedAtMs: number;
}

const barCache = new Map<string, YahooChartCacheEntry>();
const inFlightOhlc = new Map<string, Promise<YahooChartCacheEntry>>();
let yahooQueueTail: Promise<void> = Promise.resolve();

export function scheduleYahooSlot<T>(task: () => Promise<T>): Promise<T> {
  const run = yahooQueueTail.then(async () => {
    await new Promise((r) => setTimeout(r, 170));
    return task();
  });
  yahooQueueTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function fetchYahooChartSafe(
  symbol: string,
  interval: ScannerTimeframe | '1d' | '1m',
  range: string,
  ttlMs = 90_000,
): Promise<YahooChartCacheEntry> {
  const key = `${symbol}:${interval}:${range}`;
  const cached = barCache.get(key);
  if (cached && Date.now() - cached.fetchedAtMs < ttlMs && cached.bars.length > 0) {
    return cached;
  }

  const pending = inFlightOhlc.get(key);
  if (pending) return pending;

  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];

  const promise = scheduleYahooSlot(async () => {
    for (const host of hosts) {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`;
      try {
        const resp = await fetch(url, {
          signal: AbortSignal.timeout(7500),
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Accept: '*/*',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        });
        if (resp.status === 429) {
          await new Promise((r) => setTimeout(r, 450));
          continue;
        }
        if (!resp.ok) continue;

        const json = (await resp.json()) as {
          chart?: {
            result?: Array<{
              meta?: { regularMarketPrice?: number; chartPreviousClose?: number };
              timestamp?: number[];
              indicators?: {
                quote?: Array<{
                  open?: Array<number | null>;
                  high?: Array<number | null>;
                  low?: Array<number | null>;
                  close?: Array<number | null>;
                  volume?: Array<number | null>;
                }>;
              };
            }>;
          };
        };

        const res0 = json.chart?.result?.[0];
        const ts = res0?.timestamp || [];
        const quote = res0?.indicators?.quote?.[0];
        const bars: OhlcBar[] = [];

        if (quote && ts.length > 0) {
          for (let i = 0; i < ts.length; i++) {
            const o = quote.open?.[i];
            const h = quote.high?.[i];
            const l = quote.low?.[i];
            const c = quote.close?.[i];
            const v = quote.volume?.[i] ?? 0;
            if (
              typeof o === 'number' &&
              typeof h === 'number' &&
              typeof l === 'number' &&
              typeof c === 'number' &&
              o > 0 &&
              h > 0 &&
              l > 0 &&
              c > 0
            ) {
              bars.push({
                time: ts[i],
                isoTime: new Date(ts[i] * 1000).toISOString(),
                open: Number(o.toFixed(2)),
                high: Number(h.toFixed(2)),
                low: Number(l.toFixed(2)),
                close: Number(c.toFixed(2)),
                volume: typeof v === 'number' && v > 0 ? v : 0,
              });
            }
          }
        }

        const entry: YahooChartCacheEntry = {
          bars,
          metaPrice: res0?.meta?.regularMarketPrice ?? (bars.length > 0 ? bars[bars.length - 1].close : null),
          metaPrevClose: res0?.meta?.chartPreviousClose ?? null,
          fetchedAtMs: Date.now(),
        };
        if (bars.length > 0 || entry.metaPrice !== null) {
          barCache.set(key, entry);
          return entry;
        }
      } catch {
        // Fallback to next Yahoo host
      }
    }

    if (cached) return cached;
    return { bars: [], metaPrice: null, metaPrevClose: null, fetchedAtMs: Date.now() };
  }).finally(() => {
    inFlightOhlc.delete(key);
  });

  inFlightOhlc.set(key, promise);
  return promise;
}
