import { XMLParser } from 'fast-xml-parser';
import {
  createDatabaseBackup,
  getAllSources,
  getSourceById,
  insertNewsItem,
  queryNewsItems,
  saveIndexSnapshot,
  updateNewsItem,
  updateSourceHealth,
} from './db.js';
import { dispatchAlertsForNews } from './alerts.js';
import { scanIndexChart } from './chartScanner.js';
import { getWalkForwardHistoricalBundle } from './historicalBacktest.js';
import { pollInstitutionalSnapshot } from './institutionalData.js';
import { evaluateOpenJournalTrades, getLearningDashboard, logJournalTrade } from './learningEngine.js';
import { pollMacroFlowsAndCommodities } from './macroFlows.js';
import { getCachedOptionChain, pollNseOptionChain } from './nseOptionChain.js';
import { evaluateDuplication, runStageAProcessing, type RawIngestedArticle } from './stageA.js';
import { enqueueStageB, setStageBCompleteCallback } from './stageB.js';
import type { IndexCode, IndexLiveSnapshot, ScannerIndexCode, SourceHealth } from './types.js';

type BroadcastFn = (event: string, payload: unknown) => void;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: true,
});

let broadcast: BroadcastFn = () => {};
let running = false;
const startedAtIso = new Date().toISOString();
const sourceTimers = new Map<string, NodeJS.Timeout>();
let quoteTimer: NodeJS.Timeout | null = null;
let backupTimer: NodeJS.Timeout | null = null;

export function getCollectorStartedAt(): string {
  return startedAtIso;
}

export function isCollectorRunning(): boolean {
  return running;
}

export function setCollectorBroadcast(fn: BroadcastFn): void {
  broadcast = fn;
}

function stripHtml(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseNseTimestampIst(dtStr: string): { iso: string | null; reliable: boolean } {
  // Format: "30-Nov-2026 14:41:54" in IST (+05:30)
  const m = dtStr.trim().match(/^(\d{2})-([A-Za-z]{3})-(\d{4})\s+(\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return { iso: null, reliable: false };
  const months: Record<string, string> = {
    Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
    Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12',
  };
  const mon = months[m[2]];
  if (!mon) return { iso: null, reliable: false };
  const parsed = new Date(`${m[3]}-${mon}-${m[1]}T${m[4]}:${m[5]}:${m[6]}+05:30`);
  if (Number.isNaN(parsed.getTime())) return { iso: null, reliable: false };
  return { iso: parsed.toISOString(), reliable: true };
}

function parseRssTimestamp(rawDate: unknown): { iso: string | null; reliable: boolean } {
  if (!rawDate || typeof rawDate !== 'string') return { iso: null, reliable: false };
  const trimmed = rawDate.trim();
  if (!trimmed) return { iso: null, reliable: false };

  // Handle IST suffix if present (common on some Indian feeds)
  const normalized = trimmed.replace(/\bIST\b/i, '+05:30');
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return { iso: null, reliable: false };
  // Guard against epoch-zero or absurdly old/future dates
  if (d.getUTCFullYear() < 2020 || d.getTime() > Date.now() + 6 * 3600 * 1000) {
    return { iso: null, reliable: false };
  }
  return { iso: d.toISOString(), reliable: true };
}

function extractRssText(field: unknown): string {
  if (typeof field === 'string') return stripHtml(field);
  if (typeof field === 'number') return String(field);
  if (field && typeof field === 'object') {
    const obj = field as Record<string, unknown>;
    if (typeof obj['#text'] === 'string') return stripHtml(obj['#text']);
    if (typeof obj['@_href'] === 'string') return obj['@_href'];
  }
  return '';
}

function parseRssOrAtomItems(xmlText: string): RawIngestedArticle[] {
  const cleanedXml = xmlText.replace(/^\uFEFF/, '');
  const doc = xmlParser.parse(cleanedXml) as Record<string, unknown>;
  const results: RawIngestedArticle[] = [];

  // RSS 2.0
  const rssChannel = (doc.rss as Record<string, unknown> | undefined)?.channel as Record<string, unknown> | undefined;
  const rawItems = rssChannel?.item || (doc['rdf:RDF'] as Record<string, unknown> | undefined)?.item;
  if (rawItems) {
    const list = Array.isArray(rawItems) ? rawItems : [rawItems];
    for (const entry of list.slice(0, 25)) {
      const e = entry as Record<string, unknown>;
      const headline = extractRssText(e.title);
      const url = extractRssText(e.link) || extractRssText(e.guid);
      const rawSnippet = extractRssText(e.description || e['content:encoded'] || '');
      const pub = parseRssTimestamp(e.pubDate || e['dc:date'] || e.published || e.updated);
      const externalId = extractRssText(e.guid);
      if (headline && url && url.startsWith('http')) {
        results.push({
          headline,
          url,
          rawSnippet,
          publishedAt: pub.iso,
          publishedAtReliable: pub.reliable,
          externalId: externalId || undefined,
        });
      }
    }
    return results;
  }

  // Atom
  const feed = doc.feed as Record<string, unknown> | undefined;
  if (feed?.entry) {
    const list = Array.isArray(feed.entry) ? feed.entry : [feed.entry];
    for (const entry of list.slice(0, 25)) {
      const e = entry as Record<string, unknown>;
      const headline = extractRssText(e.title);
      let url = '';
      if (Array.isArray(e.link)) {
        const alt = e.link.find((l) => (l as Record<string, unknown>)['@_rel'] === 'alternate') || e.link[0];
        url = extractRssText(alt);
      } else {
        url = extractRssText(e.link);
      }
      const rawSnippet = extractRssText(e.summary || e.content || '');
      const pub = parseRssTimestamp(e.published || e.updated);
      const externalId = extractRssText(e.id);
      if (headline && url && url.startsWith('http')) {
        results.push({
          headline,
          url,
          rawSnippet,
          publishedAt: pub.iso,
          publishedAtReliable: pub.reliable,
          externalId: externalId || undefined,
        });
      }
    }
  }

  return results;
}

function parseNseAnnouncementsJson(jsonText: string): RawIngestedArticle[] {
  const arr = JSON.parse(jsonText) as Array<Record<string, unknown>>;
  if (!Array.isArray(arr)) return [];
  const items: RawIngestedArticle[] = [];
  for (const row of arr.slice(0, 25)) {
    const symbol = String(row.symbol || '').trim();
    const company = String(row.sm_name || symbol).trim();
    const desc = String(row.desc || '').trim();
    const details = String(row.attchmntText || desc).trim();
    const dt = String(row.an_dt || row.sort_date || '');
    const seqId = String(row.seq_id || '');
    const attFile = row.attchmntFile ? String(row.attchmntFile) : '';
    const url = attFile.startsWith('http')
      ? attFile
      : `https://www.nseindia.com/companies-listing/corporate-filings-announcements?symbol=${encodeURIComponent(symbol)}`;

    const pub = parseNseTimestampIst(dt);
    const headline = symbol ? `${company} (${symbol}): ${desc}` : desc;
    if (headline) {
      items.push({
        headline,
        url,
        rawSnippet: details.slice(0, 500),
        publishedAt: pub.iso,
        publishedAtReliable: pub.reliable,
        externalId: seqId || `${symbol}-${dt}`,
      });
    }
  }
  return items;
}

export async function pollSingleSource(sourceId: string): Promise<{ newCount: number; updatedCount: number; ok: boolean; statusText: string }> {
  const source = getSourceById(sourceId);
  if (!source || !source.enabled) {
    return { newCount: 0, updatedCount: 0, ok: false, statusText: 'Source disabled or missing' };
  }

  const nowIso = new Date().toISOString();
  const startMs = Date.now();
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: source.method === 'json_api' ? 'application/json, text/plain, */*' : 'application/rss+xml, application/xml, text/xml, */*',
    'Accept-Language': 'en-US,en;q=0.9',
  };
  if (source.etag) headers['If-None-Match'] = source.etag;
  if (source.lastModified) headers['If-Modified-Since'] = source.lastModified;
  if (source.id === 'nse-announcements') {
    headers['Referer'] = 'https://www.nseindia.com/';
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    let resp = await fetch(source.url, { signal: controller.signal, headers });
    clearTimeout(timer);
    if (resp.status === 429) {
      await new Promise((r) => setTimeout(r, 2500));
      resp = await fetch(source.url, { signal: AbortSignal.timeout(9000), headers });
    }
    const responseTimeMs = Date.now() - startMs;

    if (resp.status === 304) {
      const updated = updateSourceHealth(source.id, {
        status: 'healthy',
        lastAttemptAt: nowIso,
        lastSuccessAt: nowIso,
        lastError: null,
        rateLimitStatus: '304 Not Modified (ETag/LM cache hit)',
        lastResponseTimeMs: responseTimeMs,
        consecutiveFailures: 0,
        backoffUntil: null,
      });
      if (updated) broadcast('source:health', updated);
      return { newCount: 0, updatedCount: 0, ok: true, statusText: '304 Not Modified' };
    }

    if (resp.status === 429) {
      const failures = source.consecutiveFailures + 1;
      const backoffSec = Math.min(300, source.pollingIntervalSec * Math.pow(2, failures));
      const updated = updateSourceHealth(source.id, {
        status: 'degraded',
        lastAttemptAt: nowIso,
        lastError: 'HTTP 429 Too Many Requests',
        rateLimitStatus: `Rate limited; backing off ${backoffSec}s`,
        lastResponseTimeMs: responseTimeMs,
        consecutiveFailures: failures,
        backoffUntil: new Date(Date.now() + backoffSec * 1000).toISOString(),
      });
      if (updated) broadcast('source:health', updated);
      return { newCount: 0, updatedCount: 0, ok: false, statusText: 'HTTP 429' };
    }

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
    }

    const bodyText = await resp.text();
    const newEtag = resp.headers.get('etag') || source.etag;
    const newLm = resp.headers.get('last-modified') || source.lastModified;

    const rawItems = source.method === 'json_api'
      ? parseNseAnnouncementsJson(bodyText)
      : parseRssOrAtomItems(bodyText);

    let newCount = 0;
    let updatedCount = 0;
    let latestArticleIso = source.lastDetectedArticleAt;
    const delays: number[] = [];

    for (const raw of rawItems) {
      const decision = evaluateDuplication(source.id, raw);
      if (decision.action === 'duplicate_skip') {
        continue;
      }

      if (decision.action === 'corroboration') {
        const existing = decision.existing;
        if (!existing.corroboratedBy.includes(source.name)) {
          existing.corroboratedBy.push(source.name);
          existing.analysisStatus = 'Verified';
          existing.confidenceLabel = 'High';
          existing.confidenceNotes = `Corroborated across ${existing.corroboratedBy.length + 1} independent sources.`;
          existing.unverifiedClaims = [];
          existing.lastUpdatedAt = new Date().toISOString();
          existing.updateHistory.push({
            timestamp: existing.lastUpdatedAt,
            status: 'Verified',
            note: `Corroborated by ${source.name}.`,
          });
          updateNewsItem(existing);
          broadcast('news:update', existing);
          updatedCount += 1;
        }
        continue;
      }

      if (decision.action === 'story_update') {
        const existing = decision.existing;
        existing.headline = raw.headline;
        existing.rawSnippet = raw.rawSnippet || existing.rawSnippet;
        existing.analysisStatus = 'Updated';
        existing.lastUpdatedAt = new Date().toISOString();
        existing.updateHistory.push({
          timestamp: existing.lastUpdatedAt,
          status: 'Updated',
          note: `Source updated story headline/details.`,
        });
        updateNewsItem(existing);
        broadcast('news:update', existing);
        await dispatchAlertsForNews(existing, { isUpdate: true, broadcastFn: broadcast });
        enqueueStageB(existing.id);
        updatedCount += 1;
        continue;
      }

      // Brand new story -> Stage A synchronous processing
      const detectedAt = new Date().toISOString();
      const processed = runStageAProcessing(source, raw, detectedAt);
      insertNewsItem(processed);
      newCount += 1;

      if (processed.detectionDelayMs !== null) {
        delays.push(processed.detectionDelayMs);
      }
      if (!latestArticleIso || detectedAt > latestArticleIso) {
        latestArticleIso = detectedAt;
      }

      broadcast('news:new', processed);
      // Immediate Stage A alert delivery (never blocked by Stage B!)
      await dispatchAlertsForNews(processed, { isUpdate: false, broadcastFn: broadcast });
      // Enqueue Stage B background analysis
      enqueueStageB(processed.id);
    }

    const prevAvg = source.avgDetectionDelayMs;
    const batchAvg = delays.length > 0 ? delays.reduce((a, b) => a + b, 0) / delays.length : null;
    const nextAvg =
      batchAvg !== null
        ? prevAvg !== null
          ? Math.round(prevAvg * 0.7 + batchAvg * 0.3)
          : Math.round(batchAvg)
        : prevAvg;

    const updated = updateSourceHealth(source.id, {
      status: 'healthy',
      lastAttemptAt: nowIso,
      lastSuccessAt: nowIso,
      lastDetectedArticleAt: latestArticleIso,
      lastError: null,
      rateLimitStatus: newEtag || newLm ? 'Conditional ETag/LM active' : 'Nominal',
      articlesCollected: source.articlesCollected + newCount,
      avgDetectionDelayMs: nextAvg,
      lastResponseTimeMs: responseTimeMs,
      consecutiveFailures: 0,
      etag: newEtag,
      lastModified: newLm,
      backoffUntil: null,
    });
    if (updated) broadcast('source:health', updated);

    return { newCount, updatedCount, ok: true, statusText: `200 OK (${rawItems.length} parsed, ${newCount} new)` };
  } catch (err) {
    const failures = source.consecutiveFailures + 1;
    const backoffSec = Math.min(300, source.pollingIntervalSec * Math.pow(2, Math.min(failures, 4)));
    const errMsg = err instanceof Error ? err.message : 'Network error';
    const updated = updateSourceHealth(source.id, {
      status: failures >= 3 ? 'failed' : 'degraded',
      lastAttemptAt: nowIso,
      lastError: errMsg,
      rateLimitStatus: `Retry backoff ${backoffSec}s`,
      lastResponseTimeMs: Date.now() - startMs,
      consecutiveFailures: failures,
      backoffUntil: new Date(Date.now() + backoffSec * 1000).toISOString(),
    });
    if (updated) broadcast('source:health', updated);
    return { newCount: 0, updatedCount: 0, ok: false, statusText: errMsg };
  }
}

export async function pollLiveIndexQuotes(): Promise<IndexLiveSnapshot[]> {
  const results: IndexLiveSnapshot[] = [];
  const nowIso = new Date().toISOString();

  // 1) NSE marketStatus + allIndices for live NIFTY 50, BANK NIFTY OHLC, and INDIA VIX
  let nseMarketStatus = 'Unknown';
  let nseTradeDate: string | null = null;
  let indiaVix: number | null = null;
  const nseIndexMap = new Map<IndexCode, { last: number; open: number; high: number; low: number; previousClose: number; change: number; changePct: number }>();

  try {
    const [statusResp, allIdxResp] = await Promise.all([
      fetch('https://www.nseindia.com/api/marketStatus', {
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
          Referer: 'https://www.nseindia.com/',
        },
      }),
      fetch('https://www.nseindia.com/api/allIndices', {
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
          Referer: 'https://www.nseindia.com/',
        },
      }),
    ]);

    if (statusResp.ok) {
      const json = (await statusResp.json()) as { marketState?: Array<Record<string, unknown>> };
      const cap = json.marketState?.find((m) => m.market === 'Capital Market');
      if (cap) {
        nseMarketStatus = String(cap.marketStatus || 'Unknown');
        nseTradeDate = cap.tradeDate ? String(cap.tradeDate) : null;
      }
    }

    if (allIdxResp.ok) {
      const json = (await allIdxResp.json()) as { data?: Array<Record<string, unknown>> };
      for (const row of json.data || []) {
        const idxName = String(row.index || '');
        if (idxName === 'INDIA VIX' && typeof row.last === 'number') {
          indiaVix = Number(row.last.toFixed(2));
        } else if (idxName === 'NIFTY 50' || idxName === 'NIFTY BANK') {
          const code: IndexCode = idxName === 'NIFTY 50' ? 'NIFTY_50' : 'BANK_NIFTY';
          nseIndexMap.set(code, {
            last: Number(row.last),
            open: Number(row.open),
            high: Number(row.high),
            low: Number(row.low),
            previousClose: Number(row.previousClose),
            change: Number(Number(row.variation).toFixed(2)),
            changePct: Number(Number(row.percentChange).toFixed(2)),
          });
        }
      }
    }
  } catch {
    // Non-fatal; fallback to Yahoo Finance
  }

  const yahooSymbols: Array<{ code: IndexCode; name: string; symbol: string }> = [
    { code: 'NIFTY_50', name: 'NIFTY 50', symbol: '^NSEI' },
    { code: 'BANK_NIFTY', name: 'BANK NIFTY', symbol: '^NSEBANK' },
    { code: 'SENSEX', name: 'SENSEX', symbol: '^BSESN' },
  ];

  for (const item of yahooSymbols) {
    const nseRow = nseIndexMap.get(item.code);
    try {
      const resp = await fetch(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(item.symbol)}?interval=1m&range=1d`,
        { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36' } },
      );
      if (resp.ok) {
        const data = (await resp.json()) as {
          chart?: {
            result?: Array<{
              meta?: {
                regularMarketPrice?: number;
                chartPreviousClose?: number;
                regularMarketDayHigh?: number;
                regularMarketDayLow?: number;
              };
            }>;
          };
        };
        const meta = data.chart?.result?.[0]?.meta;
        const price = nseRow?.last ?? meta?.regularMarketPrice ?? null;
        const prev = nseRow?.previousClose ?? meta?.chartPreviousClose ?? null;
        const openVal = nseRow?.open ?? null;
        const highVal = nseRow?.high ?? meta?.regularMarketDayHigh ?? null;
        const lowVal = nseRow?.low ?? meta?.regularMarketDayLow ?? null;
        const change = nseRow?.change ?? (price !== null && prev !== null ? Number((price - prev).toFixed(2)) : null);
        const changePct =
          nseRow?.changePct ?? (price !== null && prev ? Number((((price - prev) / prev) * 100).toFixed(2)) : null);

        const snap: IndexLiveSnapshot = {
          index: item.code,
          displayName: item.name,
          lastPrice: price,
          open: openVal,
          high: highVal,
          low: lowVal,
          previousClose: prev,
          indiaVix,
          change,
          changePct,
          marketStatus: nseMarketStatus,
          tradeDate: nseTradeDate,
          fetchedAt: nowIso,
          source: nseRow ? 'NSE allIndices + Yahoo Finance' : 'Yahoo Finance + NSE MarketStatus',
        };
        saveIndexSnapshot(snap);
        results.push(snap);
      } else if (nseRow) {
        const snap: IndexLiveSnapshot = {
          index: item.code,
          displayName: item.name,
          lastPrice: nseRow.last,
          open: nseRow.open,
          high: nseRow.high,
          low: nseRow.low,
          previousClose: nseRow.previousClose,
          indiaVix,
          change: nseRow.change,
          changePct: nseRow.changePct,
          marketStatus: nseMarketStatus,
          tradeDate: nseTradeDate,
          fetchedAt: nowIso,
          source: 'NSE allIndices',
        };
        saveIndexSnapshot(snap);
        results.push(snap);
      }
    } catch {
      if (nseRow) {
        const snap: IndexLiveSnapshot = {
          index: item.code,
          displayName: item.name,
          lastPrice: nseRow.last,
          open: nseRow.open,
          high: nseRow.high,
          low: nseRow.low,
          previousClose: nseRow.previousClose,
          indiaVix,
          change: nseRow.change,
          changePct: nseRow.changePct,
          marketStatus: nseMarketStatus,
          tradeDate: nseTradeDate,
          fetchedAt: nowIso,
          source: 'NSE allIndices',
        };
        saveIndexSnapshot(snap);
        results.push(snap);
      }
    }
  }

  await pollNseOptionChain().catch(() => {});
  const macroFlows = await pollMacroFlowsAndCommodities().catch(() => null);
  await pollInstitutionalSnapshot(false).catch(() => null);

  // Continuous Learning loop: recheck open predictions against live NSE spot, chart structure, breadth, and breaking news
  try {
    const liveScans: Partial<Record<ScannerIndexCode, Awaited<ReturnType<typeof scanIndexChart>> | null>> = {};
    for (const idx of ['NIFTY_50', 'BANK_NIFTY'] as ScannerIndexCode[]) {
      liveScans[idx] = await scanIndexChart(idx, '15m').catch(() => null);
    }
    await getWalkForwardHistoricalBundle().catch(() => null);
    const recentNewsItems = queryNewsItems({ limit: 35 }).items;
    const resolvedTrades = evaluateOpenJournalTrades(results, getCachedOptionChain, liveScans, recentNewsItems);
    let anyLogged = false;
    for (const idx of ['NIFTY_50', 'BANK_NIFTY'] as ScannerIndexCode[]) {
      const scan = liveScans[idx];
      if (
        scan &&
        scan.tradeTicket.action !== 'WAIT' &&
        scan.tradeTicket.optionType !== 'NONE' &&
        scan.tradeTicket.strikePrice !== null &&
        scan.tradeTicket.spotEntryTrigger !== null &&
        scan.tradeTicket.spotTarget1 !== null &&
        scan.tradeTicket.spotStopLoss !== null &&
        scan.mtfConfluence.alignedCount >= 2 &&
        scan.timeMachine.honestOddsPct >= 54
      ) {
        const res = logJournalTrade({
          indexCode: idx,
          timeframe: '15m',
          strategyId: scan.tradeTicket.dominantStrategyId,
          strategyName: scan.tradeTicket.dominantStrategyName,
          optionType: scan.tradeTicket.optionType,
          contractLabel: scan.tradeTicket.contractLabel || `${scan.displayName} ${scan.tradeTicket.strikePrice} ${scan.tradeTicket.optionType}`,
          strikePrice: scan.tradeTicket.strikePrice,
          spotAtSignal: scan.spotPrice,
          entryTriggerSpot: scan.tradeTicket.spotEntryTrigger,
          targetSpot: scan.tradeTicket.spotTarget1,
          stopLossSpot: scan.tradeTicket.spotStopLoss,
          entryPremium: scan.tradeTicket.liveLtp,
          targetPremium: null,
          stopLossPremium: scan.tradeTicket.premiumStopLoss,
          timeMachineWinOddsPct: scan.timeMachine.honestOddsPct,
          source: 'AUTO_SCANNER',
          notes: `Autonomous Institutional 15m ${scan.trendRegime} (${scan.mtfConfluence.alignedCount}/3 MTF, ${scan.timeMachine.honestOddsPct}% calibrated odds).`,
          entryContext: {
            rsi14: scan.indicators.rsi14,
            compositeScore: scan.tradeTicket.compositeScore,
            supertrendDir: scan.indicators.supertrendDir,
            indiaVix: scan.indiaVix,
            advances: scan.breadth.advances,
            declines: scan.breadth.declines,
          },
        });
        if (res.created) anyLogged = true;
      }
    }
    if (resolvedTrades.length > 0 || anyLogged) {
      broadcast('learning:update', getLearningDashboard());
    }
  } catch {
    // Non-fatal
  }

  if (results.length > 0) {
    broadcast('index:quotes', results);
  }
  if (macroFlows) {
    broadcast('macro:flows', macroFlows);
  }
  return results;
}

function scheduleNextSourcePoll(source: SourceHealth, immediate = false): void {
  const existingTimer = sourceTimers.get(source.id);
  if (existingTimer) clearTimeout(existingTimer);
  if (!running || !source.enabled) return;

  let delayMs = immediate ? Math.floor(Math.random() * 1500) : source.pollingIntervalSec * 1000;
  if (immediate && source.id === 'yahoo-india-indices') delayMs = 12000;
  if (immediate && source.id === 'yahoo-macro-commodities') delayMs = 28000;
  if (!immediate && source.backoffUntil) {
    const remaining = new Date(source.backoffUntil).getTime() - Date.now();
    if (remaining > delayMs) delayMs = remaining;
  }

  const timer = setTimeout(async () => {
    if (!running) return;
    const latest = getSourceById(source.id);
    if (!latest || !latest.enabled) return;
    await pollSingleSource(source.id);
    const refreshed = getSourceById(source.id);
    if (refreshed && refreshed.enabled && running) {
      scheduleNextSourcePoll(refreshed, false);
    }
  }, delayMs);

  sourceTimers.set(source.id, timer);
}

export function startContinuousCollector(): void {
  if (running) return;
  running = true;

  setStageBCompleteCallback(async (updated, materialChange) => {
    broadcast('news:update', updated);
    if (materialChange) {
      await dispatchAlertsForNews(updated, { isUpdate: true, broadcastFn: broadcast });
    }
  });

  const sources = getAllSources();
  for (const s of sources) {
    if (s.enabled) {
      scheduleNextSourcePoll(s, true);
    }
  }

  // Ensure top recent Indian and American (US) NIFTY catalysts run through Stage B verification
  void import('./db.js').then(({ getNiftyRegionalHighlights }) => {
    const { indianNiftyNews, usNiftyNews } = getNiftyRegionalHighlights(5);
    for (const item of [...indianNiftyNews, ...usNiftyNews]) {
      if (item.analysisStatus === 'Preliminary') {
        enqueueStageB(item.id);
      }
    }
  });

  // Initial index snapshot + 45s loop
  void pollLiveIndexQuotes();
  quoteTimer = setInterval(() => {
    void pollLiveIndexQuotes();
  }, 45_000);

  // Automatic SQLite backup every 6 hours
  backupTimer = setInterval(() => {
    void createDatabaseBackup().catch(() => {});
  }, 6 * 3600 * 1000);
}

export function stopContinuousCollector(): void {
  running = false;
  for (const timer of sourceTimers.values()) {
    clearTimeout(timer);
  }
  sourceTimers.clear();
  if (quoteTimer) {
    clearInterval(quoteTimer);
    quoteTimer = null;
  }
  if (backupTimer) {
    clearInterval(backupTimer);
    backupTimer = null;
  }
}

export function refreshSourceSchedule(sourceId: string): void {
  const s = getSourceById(sourceId);
  if (!s) return;
  const existing = sourceTimers.get(sourceId);
  if (existing) clearTimeout(existing);
  if (s.enabled && running) {
    scheduleNextSourcePoll(s, true);
  } else {
    updateSourceHealth(sourceId, { status: 'paused' });
    const paused = getSourceById(sourceId);
    if (paused) broadcast('source:health', paused);
  }
}
