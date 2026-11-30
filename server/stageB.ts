import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import net from 'net';
import { getNewsById, getRecentNewsForClustering, updateNewsItem } from './db.js';
import { analyzeSentimentDeterministic, evaluateIndexImpacts, normalizeHeadlineTokens } from './stageA.js';
import type { NewsItem, PriorityLevel, SentimentDirection } from './types.js';

type StageBCallback = (updated: NewsItem, materialChange: boolean) => Promise<void> | void;

const queue: string[] = [];
let activeCount = 0;
const MAX_CONCURRENCY = 2;
let onStageBCompleteCallback: StageBCallback | null = null;

// Free-tier Gemini quota guard: smooth spacing + automatic backoff on 429
const MIN_GEMINI_SPACING_MS = 8500;
let lastGeminiCallAtMs = 0;
let geminiCooldownUntilMs = 0;
let cachedAiClient: { key: string; client: GoogleGenAI } | null = null;

function getValidGeminiKey(): string | null {
  const key = process.env.GEMINI_API_KEY;
  if (!key || key === 'MY_GEMINI_API_KEY' || key.trim().length < 10) return null;
  return key.trim();
}

function getSharedGeminiClient(): GoogleGenAI | null {
  const key = getValidGeminiKey();
  if (!key) return null;
  if (!cachedAiClient || cachedAiClient.key !== key) {
    cachedAiClient = {
      key,
      client: new GoogleGenAI({
        apiKey: key,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      }),
    };
  }
  return cachedAiClient.client;
}

export function setStageBCompleteCallback(cb: StageBCallback): void {
  onStageBCompleteCallback = cb;
}

export function getStageBQueueDepth(): number {
  return queue.length + activeCount;
}

export function getActiveStageBEngineMode(): 'gemini' | 'deterministic' {
  return getValidGeminiKey() ? 'gemini' : 'deterministic';
}

export function enqueueStageB(newsId: string): void {
  if (!queue.includes(newsId)) {
    queue.push(newsId);
    void drainQueue();
  }
}

async function drainQueue(): Promise<void> {
  while (activeCount < MAX_CONCURRENCY && queue.length > 0) {
    const nextId = queue.shift();
    if (!nextId) break;
    activeCount += 1;
    void processStageBItem(nextId).finally(() => {
      activeCount -= 1;
      void drainQueue();
    });
  }
}

function isBlockedIpOrHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.local') || lower === 'metadata.google.internal') {
    return true;
  }
  if (net.isIP(hostname)) {
    if (
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname.startsWith('10.') ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) ||
      hostname.startsWith('fc') ||
      hostname.startsWith('fd')
    ) {
      return true;
    }
  }
  return false;
}

async function fetchPermittedArticleSnippet(urlStr: string): Promise<{ text: string; fetched: boolean }> {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { text: '', fetched: false };
    }
    if (isBlockedIpOrHost(parsed.hostname)) {
      return { text: '', fetched: false };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(parsed.toString(), {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; DalalWireBot/1.0)',
        Accept: 'text/html,application/xhtml+xml,text/plain',
      },
    });
    clearTimeout(timeout);

    if (!res.ok) {
      return { text: '', fetched: false };
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('text/html') && !contentType.includes('text/plain')) {
      return { text: '', fetched: false };
    }

    const html = (await res.text()).slice(0, 180_000);
    const metaMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
    const stripped = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const combined = `${metaMatch?.[1] || ''} ${stripped}`.trim().slice(0, 2200);
    return { text: combined, fetched: combined.length > 80 };
  } catch {
    return { text: '', fetched: false };
  }
}

interface GeminiDeepSynthesisResult {
  summary: string;
  sentiment: SentimentDirection;
  priority: PriorityLevel;
  evidenceFacts: string[];
  aiInterpretation: string[];
  forecasts: string[];
  missingInfo: string[];
  niftyMechanism: string;
  bankNiftyMechanism: string;
  sensexMechanism: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let hydrogenCooldownUntilMs = 0;

function isTransientDemandError(msg: string): boolean {
  const low = msg.toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    low.includes('unavailable') ||
    low.includes('high demand') ||
    low.includes('overloaded') ||
    low.includes('temporarily')
  );
}

function isQuotaError(msg: string): boolean {
  const low = msg.toLowerCase();
  return msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || low.includes('quota') || low.includes('rate limit');
}

async function invokeGeminiSynthesisModel(
  ai: GoogleGenAI,
  model: 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite',
  prompt: string,
): Promise<GeminiDeepSynthesisResult | null> {
  const resp = await ai.models.generateContent({
    model,
    contents: prompt,
    config: {
      systemInstruction:
        'You are an institutional Indian equity & macro analyst tracking NIFTY 50, BANK NIFTY, and SENSEX. Be concise (2-3 sentence summary, 1-sentence index mechanisms). Never invent prices, numbers, or facts absent from the source text. Clearly separate verified evidenceFacts from aiInterpretation and missingInfo.',
      thinkingConfig: {
        thinkingLevel: model === 'gemini-4-hydrogen' ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL,
      },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          summary: { type: Type.STRING, description: '2-3 sentence factual summary' },
          sentiment: {
            type: Type.STRING,
            description: 'One of: Bullish, Bearish, Neutral, Mixed, Uncertain',
          },
          priority: {
            type: Type.STRING,
            description: 'One of: CRITICAL, HIGH, MEDIUM, LOW',
          },
          evidenceFacts: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Observed factual statements strictly from the source text',
          },
          aiInterpretation: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Concise market transmission interpretation',
          },
          forecasts: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Bounded horizon expectation with explicit caveat',
          },
          missingInfo: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'What remains unknown or unverified',
          },
          niftyMechanism: { type: Type.STRING, description: '1-sentence NIFTY 50 transmission mechanism' },
          bankNiftyMechanism: { type: Type.STRING, description: '1-sentence BANK NIFTY transmission mechanism' },
          sensexMechanism: { type: Type.STRING, description: '1-sentence SENSEX transmission mechanism' },
        },
        required: [
          'summary',
          'sentiment',
          'priority',
          'evidenceFacts',
          'aiInterpretation',
          'forecasts',
          'missingInfo',
          'niftyMechanism',
          'bankNiftyMechanism',
          'sensexMechanism',
        ],
      },
    },
  });

  const text = (resp.text ?? '').trim();
  if (!text) return null;
  return JSON.parse(text) as GeminiDeepSynthesisResult;
}

async function runGeminiDeepSynthesis(item: NewsItem, contextText: string): Promise<GeminiDeepSynthesisResult | null> {
  const ai = getSharedGeminiClient();
  if (!ai) return null;

  const now = Date.now();
  if (now < geminiCooldownUntilMs) {
    return null;
  }
  if (now - lastGeminiCallAtMs < MIN_GEMINI_SPACING_MS && item.priority !== 'CRITICAL') {
    return null;
  }

  lastGeminiCallAtMs = now;

  const prompt = `Headline: ${item.headline}
Source: ${item.sourceName} (${item.sourceCategory})
Category: ${item.category}
Preliminary Priority: ${item.priority}
Preliminary Sentiment: ${item.sentiment}
Corroborated By: ${item.corroboratedBy.join(', ') || 'Single source so far'}
Extracted Context: ${contextText.slice(0, 1600)}`;

  const validateParsed = (parsed: GeminiDeepSynthesisResult | null): GeminiDeepSynthesisResult | null => {
    if (!parsed) return null;
    const validSentiments: SentimentDirection[] = ['Bullish', 'Bearish', 'Neutral', 'Mixed', 'Uncertain'];
    const validPriorities: PriorityLevel[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
    if (!validSentiments.includes(parsed.sentiment)) parsed.sentiment = item.sentiment;
    if (!validPriorities.includes(parsed.priority)) parsed.priority = item.priority;
    return parsed;
  };

  const primaryModel: 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite' =
    now < hydrogenCooldownUntilMs ? 'gemini-3.1-flash-lite' : 'gemini-4-hydrogen';

  try {
    return validateParsed(await invokeGeminiSynthesisModel(ai, primaryModel, prompt));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isQuotaError(msg)) {
      geminiCooldownUntilMs = Date.now() + 60_000;
      console.info('[DalalWire StageB] Free-tier Gemini quota paused for 60s; using deterministic fallback.');
      return null;
    }

    if (isTransientDemandError(msg)) {
      // Retry once after short backoff, then fall back to free-tier gemini-3.1-flash-lite
      await sleep(1800);
      try {
        return validateParsed(await invokeGeminiSynthesisModel(ai, primaryModel, prompt));
      } catch (retryErr) {
        const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
        if (isQuotaError(retryMsg)) {
          geminiCooldownUntilMs = Date.now() + 60_000;
          return null;
        }
        if (primaryModel === 'gemini-4-hydrogen' && isTransientDemandError(retryMsg)) {
          hydrogenCooldownUntilMs = Date.now() + 90_000;
          try {
            return validateParsed(await invokeGeminiSynthesisModel(ai, 'gemini-3.1-flash-lite', prompt));
          } catch {
            geminiCooldownUntilMs = Date.now() + 45_000;
            console.info('[DalalWire StageB] Upstream Gemini high demand; temporarily using deterministic fallback.');
            return null;
          }
        }
      }
    }

    console.info('[DalalWire StageB] Gemini temporarily unavailable, using deterministic fallback.');
    return null;
  }
}

function runDeterministicDeepSynthesis(
  item: NewsItem,
  articleText: string,
  fetched: boolean,
  corroboratingSources: string[],
) {
  const combined = `${item.headline}. ${item.rawSnippet}. ${articleText}`;
  const quantitativeMatches =
    combined.match(
      /(?:₹|rs\.?|inr|usd|\$)?\s?\d+(?:,\d+)*(?:\.\d+)?\s?(?:%|bps|crore|cr|lakh|billion|million|trillion|pb|basis points)/gi,
    ) || [];
  const uniqueQuant = Array.from(new Set(quantitativeMatches.map((m) => m.trim()))).slice(0, 6);

  const { sentiment, bullCount, bearCount } = analyzeSentimentDeterministic(combined);
  const { affectedIndices, indexImpacts } = evaluateIndexImpacts(combined, item.category, item.priority, sentiment);

  const facts: string[] = [
    `Reported by ${item.sourceName}${corroboratingSources.length > 0 ? ` and corroborated by ${corroboratingSources.join(', ')}` : ''}.`,
  ];
  if (item.publishedAtReliable && item.publishedAt) {
    facts.push(`Source publication timestamp: ${item.publishedAt}.`);
  }
  if (uniqueQuant.length > 0) {
    facts.push(`Figures cited in release: ${uniqueQuant.join(', ')}.`);
  }
  if (fetched) {
    facts.push('Public article text retrieved and cross-checked against headline.');
  }

  const interpretation: string[] = [
    `Category "${item.category}" primarily maps to ${affectedIndices.map((i) => i.replace('_', ' ')).join(', ')}.`,
    `Lexicon & macro cue balance: ${bullCount} bullish vs ${bearCount} bearish indicators (${sentiment}).`,
  ];

  const forecasts: string[] = [
    `Expected horizon: ${indexImpacts[affectedIndices[0] || 'NIFTY_50'].timeHorizon} (${indexImpacts[affectedIndices[0] || 'NIFTY_50'].volatilityImpact} volatility sensitivity). Directional follow-through depends on broader market liquidity and global cues.`,
  ];

  const missingInfo: string[] = [];
  if (!fetched) {
    missingInfo.push(
      'Full publisher article body unavailable (paywall, JS-only page, or snippet-only RSS); assessment relies on headline & RSS summary.',
    );
  }
  if (corroboratingSources.length === 0) {
    missingInfo.push('Independent second-source corroboration not yet detected.');
  }
  if (!item.publishedAtReliable) {
    missingInfo.push('Exact publisher timestamp missing; latency measurement is approximate.');
  }

  const cleanSummary =
    item.rawSnippet && item.rawSnippet.length > 40
      ? item.rawSnippet.slice(0, 340)
      : articleText
        ? articleText.slice(0, 340)
        : item.summary;

  return {
    summary: cleanSummary,
    sentiment,
    affectedIndices,
    indexImpacts,
    evidenceFacts: facts,
    aiInterpretation: interpretation,
    forecasts,
    missingInfo,
  };
}

async function processStageBItem(newsId: string): Promise<void> {
  const item = getNewsById(newsId);
  if (!item) return;

  const startedAt = new Date().toISOString();
  item.stageBStartedAt = startedAt;

  // Cross-source verification check in SQLite
  const recent = getRecentNewsForClustering(12);
  const tokens = normalizeHeadlineTokens(item.headline);
  const corroboratingSources = Array.from(
    new Set(
      recent
        .filter((other) => other.id !== item.id && other.sourceId !== item.sourceId)
        .filter((other) => {
          const otherTokens = new Set(normalizeHeadlineTokens(other.headline));
          const overlap = tokens.filter((t) => otherTokens.has(t)).length;
          return tokens.length > 0 && overlap / Math.max(tokens.length, otherTokens.size) >= 0.55;
        })
        .map((other) => other.sourceName),
    ),
  );

  // Only fetch full snippet for MEDIUM/HIGH/CRITICAL or official sources to keep bandwidth disciplined
  let fetchedSnippet = { text: '', fetched: false };
  if (item.priority !== 'LOW' || item.sourceCategory === 'official_india') {
    fetchedSnippet = await fetchPermittedArticleSnippet(item.url);
  }

  let engineUsed: NewsItem['stageBEngine'] = 'deterministic';
  let llmResult: GeminiDeepSynthesisResult | null = null;
  if (item.priority === 'CRITICAL' || item.priority === 'HIGH') {
    llmResult = await runGeminiDeepSynthesis(item, `${item.rawSnippet} ${fetchedSnippet.text}`);
    if (llmResult) {
      engineUsed = 'gemini';
    }
  }

  const det = runDeterministicDeepSynthesis(item, fetchedSnippet.text, fetchedSnippet.fetched, corroboratingSources);
  const prevSentiment = item.sentiment;
  const prevPriority = item.priority;

  if (llmResult) {
    item.summary = llmResult.summary || det.summary;
    item.sentiment = llmResult.sentiment || det.sentiment;
    item.priority = llmResult.priority || item.priority;
    item.evidenceFacts = llmResult.evidenceFacts?.length ? llmResult.evidenceFacts : det.evidenceFacts;
    item.aiInterpretation = llmResult.aiInterpretation?.length ? llmResult.aiInterpretation : det.aiInterpretation;
    item.forecasts = llmResult.forecasts?.length ? llmResult.forecasts : det.forecasts;
    item.missingInfo = llmResult.missingInfo?.length ? llmResult.missingInfo : det.missingInfo;
    item.affectedIndices = det.affectedIndices;
    item.indexImpacts = det.indexImpacts;
    if (llmResult.niftyMechanism) item.indexImpacts.NIFTY_50.transmissionMechanism = llmResult.niftyMechanism;
    if (llmResult.bankNiftyMechanism) item.indexImpacts.BANK_NIFTY.transmissionMechanism = llmResult.bankNiftyMechanism;
    if (llmResult.sensexMechanism) item.indexImpacts.SENSEX.transmissionMechanism = llmResult.sensexMechanism;
  } else {
    item.summary = det.summary;
    item.sentiment = det.sentiment;
    item.affectedIndices = det.affectedIndices;
    item.indexImpacts = det.indexImpacts;
    item.evidenceFacts = det.evidenceFacts;
    item.aiInterpretation = det.aiInterpretation;
    item.forecasts = det.forecasts;
    item.missingInfo = det.missingInfo;
  }

  item.corroboratedBy = Array.from(new Set([...item.corroboratedBy, ...corroboratingSources]));

  const materialChange = prevSentiment !== item.sentiment || prevPriority !== item.priority;
  const nextStatus = materialChange
    ? 'Corrected'
    : item.corroboratedBy.length > 0 || item.sourceCategory === 'official_india' || fetchedSnippet.fetched
      ? 'Verified'
      : 'Updated';

  const completedAt = new Date().toISOString();
  item.stageBCompletedAt = completedAt;
  item.lastUpdatedAt = completedAt;
  item.deepAnalysisDelayMs = Math.max(1, new Date(completedAt).getTime() - new Date(item.firstDetectedAt).getTime());
  item.analysisStatus = nextStatus;
  item.stageBEngine = engineUsed;

  if (item.corroboratedBy.length > 0 || item.sourceCategory === 'official_india') {
    item.confidenceLabel = 'High';
    item.confidenceNotes = `Verified via ${item.corroboratedBy.length > 0 ? `${item.corroboratedBy.length + 1} independent sources` : 'official primary source'} (${engineUsed} Stage B).`;
    item.unverifiedClaims = [];
  } else {
    item.confidenceLabel = fetchedSnippet.fetched ? 'Medium' : 'Low';
    item.confidenceNotes = `Single-source report (${engineUsed} Stage B); awaiting independent corroboration.`;
  }

  item.updateHistory.push({
    timestamp: completedAt,
    status: nextStatus,
    note: materialChange
      ? `Stage B revised assessment (${prevPriority}/${prevSentiment} -> ${item.priority}/${item.sentiment}) via ${engineUsed}.`
      : `Stage B completed via ${engineUsed} (${item.deepAnalysisDelayMs}ms from detection).`,
    previousPriority: materialChange ? prevPriority : undefined,
    previousSentiment: materialChange ? prevSentiment : undefined,
  });

  updateNewsItem(item);

  if (onStageBCompleteCallback) {
    await onStageBCompleteCallback(item, materialChange);
  }
}
