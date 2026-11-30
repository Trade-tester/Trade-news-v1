import crypto from 'crypto';
import {
  getNewsByDedupeKey,
  getPriorityRules,
  getRecentNewsForClustering,
} from './db.js';
import type {
  IndexCode,
  IndexImpactAssessment,
  NewsItem,
  PriorityLevel,
  SentimentDirection,
  SourceConfig,
} from './types.js';

export interface RawIngestedArticle {
  headline: string;
  url: string;
  rawSnippet: string;
  publishedAt: string | null;
  publishedAtReliable: boolean;
  externalId?: string;
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'from',
  'as', 'is', 'are', 'was', 'were', 'be', 'been', 'will', 'may', 'can', 'says',
  'said', 'report', 'reports', 'amid', 'after', 'before', 'over', 'under', 'into',
  'india', 'indian', 'market', 'markets', 'stocks', 'shares', 'stock', 'today',
  'here', 'why', 'what', 'how', 'new', 'update', 'latest', 'news',
]);

export function normalizeHeadlineTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w));
}

export function computeClusterKey(headline: string): string {
  const tokens = Array.from(new Set(normalizeHeadlineTokens(headline))).sort().slice(0, 8);
  return crypto.createHash('sha1').update(tokens.join('|')).digest('hex').slice(0, 16);
}

export function computeDedupeKey(sourceId: string, url: string, headline: string, externalId?: string): string {
  const canonicalUrl = url.split('?')[0].split('#')[0].trim().toLowerCase();
  const base = externalId ? `${sourceId}::${externalId}` : `${sourceId}::${canonicalUrl}::${headline.trim().toLowerCase().slice(0, 120)}`;
  return crypto.createHash('sha256').update(base).digest('hex').slice(0, 24);
}

function jaccardSimilarity(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export type DedupeDecision =
  | { action: 'duplicate_skip'; existing: NewsItem }
  | { action: 'story_update'; existing: NewsItem }
  | { action: 'corroboration'; existing: NewsItem }
  | { action: 'new_story' };

export function evaluateDuplication(sourceId: string, raw: RawIngestedArticle): DedupeDecision {
  const dedupeKey = computeDedupeKey(sourceId, raw.url, raw.headline, raw.externalId);
  const exact = getNewsByDedupeKey(dedupeKey);
  if (exact) {
    // Check if headline or snippet materially changed on same URL
    const cleanNew = raw.headline.trim().toLowerCase();
    const cleanOld = exact.headline.trim().toLowerCase();
    if (cleanNew !== cleanOld && jaccardSimilarity(normalizeHeadlineTokens(cleanNew), normalizeHeadlineTokens(cleanOld)) < 0.9) {
      return { action: 'story_update', existing: exact };
    }
    return { action: 'duplicate_skip', existing: exact };
  }

  // Same source + same canonical URL with updated headline -> update!
  const canonicalUrl = raw.url.split('?')[0].split('#')[0].trim().toLowerCase();
  const recent = getRecentNewsForClustering(12);
  const sameUrlSameSource = recent.find(
    (item) => item.sourceId === sourceId && item.url.split('?')[0].split('#')[0].trim().toLowerCase() === canonicalUrl,
  );
  if (sameUrlSameSource) {
    if (sameUrlSameSource.headline.trim().toLowerCase() !== raw.headline.trim().toLowerCase()) {
      return { action: 'story_update', existing: sameUrlSameSource };
    }
    return { action: 'duplicate_skip', existing: sameUrlSameSource };
  }

  // Cross-source similarity check
  const newTokens = normalizeHeadlineTokens(raw.headline);
  for (const candidate of recent) {
    const sim = jaccardSimilarity(newTokens, normalizeHeadlineTokens(candidate.headline));
    if (sim >= 0.68) {
      if (candidate.sourceId === sourceId) {
        return { action: 'duplicate_skip', existing: candidate };
      }
      return { action: 'corroboration', existing: candidate };
    }
  }

  return { action: 'new_story' };
}

const BULLISH_TERMS = [
  'rally', 'surge', 'surges', 'jumps', 'gains', 'rises', 'rose', 'soars', 'climbs',
  'beats', 'beat', 'outperforms', 'upgrade', 'upgraded', 'rate cut', 'easing', 'accommodative',
  'inflow', 'inflows', 'fii buying', 'dii buying', 'strong growth', 'expansion', 'record high',
  'all-time high', 'profit jumps', 'profit rises', 'margin expands', 'order win', 'buyback',
  'dividend', 'cooling inflation', 'disinflation', 'stimulus', 'rebound', 'recovery', 'bullish',
];

const BEARISH_TERMS = [
  'fall', 'falls', 'fell', 'drop', 'drops', 'plunges', 'slumps', 'tumbles', 'slides', 'declines',
  'crash', 'selloff', 'sell-off', 'rate hike', 'hawkish', 'tightening', 'outflow', 'outflows',
  'fii selling', 'misses', 'missed', 'downgrade', 'downgraded', 'loss widens', 'npa rises',
  'default', 'insolvency', 'fraud', 'penalty', 'ban', 'sanction', 'tariff', 'war', 'conflict',
  'escalation', 'inflation spikes', 'oil surges', 'crude jumps', 'rupee hits low', 'bearish',
  'recession', 'slowdown', 'contraction', 'warning', 'probe', 'raid',
];

export function classifyCategory(text: string, source: SourceConfig): string {
  const lower = text.toLowerCase();
  if (source.id === 'rbi-press' || /\b(rbi|repo rate|mpc|monetary policy|crr|slr|liquidity|reverse repo)\b/.test(lower)) {
    return 'Monetary Policy & RBI';
  }
  if (source.id === 'sebi-press' || /\b(sebi|regulatory|circular|compliance|insider trading|exchange rule)\b/.test(lower)) {
    return 'Regulation & Compliance';
  }
  if (/\b(fed|fomc|powell|us treasury|ecb|boj|us cpi|non-farm|payroll|us gdp)\b/.test(lower)) {
    return 'Global Central Banks & US Macro';
  }
  if (/\b(crude|brent|wti|opec|rupee|usd\/inr|inr|forex|dollar index|dxy)\b/.test(lower)) {
    return 'Commodities & Currency';
  }
  if (/\b(bank|npa|credit growth|deposit|hdfc bank|icici bank|sbi|axis bank|kotak|indusind|nbfc|bond yield)\b/.test(lower)) {
    return 'Banking & Financial System';
  }
  if (/\b(cpi|wpi|inflation|gdp|iip|pmi|fiscal|gst|budget|cabinet|ministry of finance|tariff|trade deficit)\b/.test(lower)) {
    return 'Macro & Government Policy';
  }
  if (/\b(fii|fpi|dii|mutual fund|foreign institutional|block deal)\b/.test(lower)) {
    return 'Institutional Flows (FII/DII)';
  }
  if (/\b(q1|q2|q3|q4|earnings|results|profit|revenue|ebitda|guidance|dividend|buyback|merger|acquisition|nse)\b/.test(lower) || source.id === 'nse-announcements') {
    return 'Corporate Earnings & Filings';
  }
  if (/\b(war|missile|strike|sanction|geopolit|middle east|china|russia|ukraine|border)\b/.test(lower)) {
    return 'Geopolitics & Global Risk';
  }
  return 'General Market Commentary';
}

export function analyzeSentimentDeterministic(text: string): {
  sentiment: SentimentDirection;
  bullCount: number;
  bearCount: number;
} {
  const lower = text.toLowerCase();
  let bullCount = 0;
  let bearCount = 0;

  for (const term of BULLISH_TERMS) {
    if (matchesKeywordBoundary(lower, term)) bullCount += 1;
  }
  for (const term of BEARISH_TERMS) {
    if (matchesKeywordBoundary(lower, term)) bearCount += 1;
  }

  // Crude oil surge is typically bearish for India (net importer) unless offset
  if (/\b(crude|brent|oil)\b.*\b(surge|jump|spike|rally)\b/.test(lower)) {
    bearCount += 1;
  }
  if (/\b(crude|brent|oil)\b.*\b(fall|drop|slide|cool|decline)\b/.test(lower)) {
    bullCount += 1;
  }

  if (bullCount > 0 && bearCount > 0) {
    if (Math.abs(bullCount - bearCount) <= 1) return { sentiment: 'Mixed', bullCount, bearCount };
    return { sentiment: bullCount > bearCount ? 'Bullish' : 'Bearish', bullCount, bearCount };
  }
  if (bullCount > 0) return { sentiment: 'Bullish', bullCount, bearCount };
  if (bearCount > 0) return { sentiment: 'Bearish', bullCount, bearCount };
  return { sentiment: 'Neutral', bullCount, bearCount };
}

export function getMarketRegion(sourceId: string, sourceCategory: SourceConfig['category']): 'INDIA' | 'US_GLOBAL' {
  if (sourceCategory === 'official_india' || sourceCategory === 'indian_financial' || sourceId === 'yahoo-india-indices') {
    return 'INDIA';
  }
  return 'US_GLOBAL';
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesKeywordBoundary(lowerText: string, kw: string): boolean {
  const clean = kw.trim().toLowerCase();
  if (!clean) return false;
  return new RegExp(`\\b${escapeRegExp(clean)}\\b`, 'i').test(lowerText);
}

export function classifyPriority(text: string, source: SourceConfig, category: string): PriorityLevel {
  const lower = text.toLowerCase();
  const rules = getPriorityRules();

  // Exclude routine regulatory/auction/Fed-admin/NSE-housekeeping filings from CRITICAL/HIGH
  const isRoutineFiling =
    /\b(state government securities|sdl auction|treasury bill|t-bill|recovery certificate|adjudication order|settlement order|corrigendum|holiday list|internship|tender|recruitment|enforcement action|termination of enforcement|approval of application|approval of two applications|payment services|check services|comment period|survey of consumer finances|tentative schedule|allotment of securities|trading window|loss of share|postal ballot|esop|esos|newspaper publication)\b/.test(
      lower,
    );
  if (isRoutineFiling) {
    return 'LOW';
  }

  // Word-boundary match so "ban" does not match "bank"/"bancshares" and "war" does not match "Warsh"
  const hasCriticalKeyword = rules.criticalKeywords.some((kw) => matchesKeywordBoundary(lower, kw));
  const isSystemicOfficial =
    (source.id === 'rbi-press' &&
      /\b(monetary policy|mpc|repo rate|reverse repo|crr|slr|governor statement|fx intervention|bank moratorium)\b/.test(lower)) ||
    (source.id === 'fed-press' &&
      /\b(fomc|federal funds|rate decision|monetary policy statement|interest rate|emergency lending)\b/.test(lower)) ||
    (source.id === 'sebi-press' &&
      /\b(trading halt|circuit|margin framework|fno|derivatives|index eligibility|market-wide)\b/.test(lower));

  if (hasCriticalKeyword || isSystemicOfficial) {
    return 'CRITICAL';
  }

  const hasHighKeyword = rules.highKeywords.some((kw) => matchesKeywordBoundary(lower, kw));
  if (
    hasHighKeyword ||
    (rules.elevateOfficialSources && source.category === 'official_india' && category !== 'General Market Commentary')
  ) {
    return 'HIGH';
  }

  const hasMediumKeyword = rules.mediumKeywords.some((kw) => matchesKeywordBoundary(lower, kw));
  if (hasMediumKeyword || source.id === 'nse-announcements') {
    return 'MEDIUM';
  }

  return 'LOW';
}

export function evaluateIndexImpacts(
  text: string,
  category: string,
  priority: PriorityLevel,
  overallSentiment: SentimentDirection,
): {
  affectedIndices: IndexCode[];
  indexImpacts: Record<IndexCode, IndexImpactAssessment>;
} {
  const lower = text.toLowerCase();

  const isBanking =
    category === 'Banking & Financial System' ||
    category === 'Monetary Policy & RBI' ||
    /\b(bank|rbi|repo|crr|slr|npa|credit|deposit|bond yield|nbfc|hdfc bank|icici|sbi|axis bank|kotak)\b/.test(lower);

  const isBroadIndia =
    /\b(nifty|sensex|india|gdp|cpi|inflation|fii|dii|budget|gst|crude|oil|rupee|fed|fomc|tariff|geopolit|sebi|reliance|tcs|infosys|it sector)\b/.test(lower) ||
    priority === 'CRITICAL' ||
    priority === 'HIGH';

  const isSensexLargeCap =
    isBroadIndia ||
    /\b(sensex|bse|reliance|tcs|infosys|hdfc|icici|bharti|itc|l&t|tatamotors|bajaj|maruti)\b/.test(lower);

  const affectedIndices: IndexCode[] = [];
  if (isBroadIndia || isBanking) affectedIndices.push('NIFTY_50');
  if (isBanking) affectedIndices.push('BANK_NIFTY');
  if (isSensexLargeCap || isBanking) affectedIndices.push('SENSEX');
  if (affectedIndices.length === 0) {
    affectedIndices.push('NIFTY_50', 'SENSEX');
  }

  const sectors: string[] = [];
  if (isBanking) sectors.push('Banking & Financials');
  if (/\b(it|software|tcs|infosys|wipro|hcl|tech mahindra|us recession|fed)\b/.test(lower)) sectors.push('IT Services');
  if (/\b(crude|oil|ongc|bpcl|hpcl|ioc|aviation|paint)\b/.test(lower)) sectors.push('Oil, Gas & Downstream');
  if (/\b(auto|ev|maruti|tata motors|mahindra|bajaj)\b/.test(lower)) sectors.push('Automobiles');
  if (/\b(pharma|usfda|sun pharma|dr reddy|cipla)\b/.test(lower)) sectors.push('Pharma & Healthcare');
  if (/\b(infra|power|steel|cement|l&t|ntpc|adani)\b/.test(lower)) sectors.push('Infrastructure & Industrials');
  if (sectors.length === 0) sectors.push('Broad Market / Multi-Sector');

  const timeHorizon: IndexImpactAssessment['timeHorizon'] =
    priority === 'CRITICAL'
      ? '1-3 Sessions'
      : category.includes('Monetary Policy') || category.includes('Macro')
        ? 'Multi-Week'
        : 'Intraday';

  const volatilityImpact: IndexImpactAssessment['volatilityImpact'] =
    priority === 'CRITICAL' ? 'High' : priority === 'HIGH' ? 'Moderate' : 'Low';

  const buildImpact = (idx: IndexCode, affected: boolean): IndexImpactAssessment => {
    let mechanism = 'Limited direct index transmission identified from headline alone; monitor sector breadth.';
    if (idx === 'BANK_NIFTY') {
      mechanism = isBanking
        ? 'Impacts net interest margins (NIMs), funding costs, sovereign bond yields, or systemic credit/asset quality sentiment across heavyweight lenders.'
        : 'Indirect spillover only via broad FII risk appetite and NIFTY financial weightage (~33%).';
    } else if (idx === 'NIFTY_50') {
      mechanism =
        category === 'Commodities & Currency'
          ? 'Crude & USD/INR shifts directly alter India current account expectations, input margins, and FII equity allocation.'
          : category.includes('Global')
            ? 'Global rates and risk sentiment drive FII flows into NIFTY 50 heavyweights (Financials, IT, Energy).'
            : 'Affects broad Indian large-cap earnings expectations, institutional positioning, and index breadth.';
    } else if (idx === 'SENSEX') {
      mechanism =
        'Concentrated 30-stock large-cap bellwether sensitivity to FII flows, Banking/IT/Reliance weightings, and macro policy.';
    }

    return {
      index: idx,
      affected,
      direction: affected ? overallSentiment : 'Neutral',
      importance: affected ? priority : 'LOW',
      volatilityImpact: affected ? volatilityImpact : 'Low',
      relevantSectors: sectors,
      timeHorizon,
      confidenceLabel: priority === 'CRITICAL' || priority === 'HIGH' ? 'Medium' : 'Low',
      supportingEvidence: [`Source classification: ${category}`, `Preliminary directional cues: ${overallSentiment}`],
      conflictingEvidence: ['Full article verification & multi-source corroboration pending in Stage B.'],
      transmissionMechanism: mechanism,
    };
  };

  return {
    affectedIndices: Array.from(new Set(affectedIndices)),
    indexImpacts: {
      NIFTY_50: buildImpact('NIFTY_50', affectedIndices.includes('NIFTY_50')),
      BANK_NIFTY: buildImpact('BANK_NIFTY', affectedIndices.includes('BANK_NIFTY')),
      SENSEX: buildImpact('SENSEX', affectedIndices.includes('SENSEX')),
    },
  };
}

export function runStageAProcessing(
  source: SourceConfig,
  raw: RawIngestedArticle,
  firstDetectedAtIso: string,
): NewsItem {
  const startMs = Date.now();
  const combinedText = `${raw.headline}. ${raw.rawSnippet}`;

  const category = classifyCategory(combinedText, source);
  const { sentiment, bullCount, bearCount } = analyzeSentimentDeterministic(combinedText);
  const priority = classifyPriority(combinedText, source, category);
  const { affectedIndices, indexImpacts } = evaluateIndexImpacts(combinedText, category, priority, sentiment);

  const detectedMs = new Date(firstDetectedAtIso).getTime();
  let detectionDelayMs: number | null = null;
  if (raw.publishedAt && raw.publishedAtReliable) {
    const pubMs = new Date(raw.publishedAt).getTime();
    if (!Number.isNaN(pubMs)) {
      const diff = detectedMs - pubMs;
      // Guard against bad future timestamps or stale RSS archives > 7 days
      if (diff >= -5000 && diff <= 7 * 86400 * 1000) {
        detectionDelayMs = Math.max(0, diff);
      }
    }
  }

  const stageACompletedAtIso = new Date().toISOString();
  const stageADelayMs = Math.max(1, Date.now() - startMs);

  const missingInfo: string[] = [
    'Full article body & context still undergoing Stage B background verification.',
  ];
  if (!raw.publishedAtReliable) {
    missingInfo.push('Publisher timestamp was missing or unparseable; detection delay marked unavailable.');
  }
  missingInfo.push('Realized post-news index price reaction requires subsequent market window.');

  return {
    id: `nw_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
    dedupeKey: computeDedupeKey(source.id, raw.url, raw.headline, raw.externalId),
    clusterKey: computeClusterKey(raw.headline),
    headline: raw.headline.trim(),
    url: raw.url.trim(),
    sourceId: source.id,
    sourceName: source.name,
    sourceCategory: source.category,
    publishedAt: raw.publishedAt,
    publishedAtReliable: raw.publishedAtReliable,
    firstDetectedAt: firstDetectedAtIso,
    stageACompletedAt: stageACompletedAtIso,
    stageBStartedAt: null,
    stageBCompletedAt: null,
    alertDispatchedAt: null,
    lastUpdatedAt: stageACompletedAtIso,
    detectionDelayMs,
    stageADelayMs,
    alertDelayMs: null,
    deepAnalysisDelayMs: null,
    category,
    priority,
    sentiment,
    affectedIndices,
    summary: raw.rawSnippet ? raw.rawSnippet.slice(0, 320) : `Detected from ${source.name}; undergoing Stage B deep verification.`,
    rawSnippet: raw.rawSnippet,
    analysisStatus: 'Preliminary',
    confidenceLabel: source.category === 'official_india' || source.id === 'fed-press' ? 'Medium' : 'Low',
    confidenceNotes: `Preliminary Stage A deterministic classification (${bullCount} bullish / ${bearCount} bearish lexicon cues).`,
    evidenceFacts: [
      `Published by ${source.name} (${source.method.toUpperCase()}).`,
      raw.publishedAtReliable && raw.publishedAt
        ? `Publisher timestamp: ${raw.publishedAt}`
        : 'Publisher timestamp unavailable or approximate.',
    ],
    aiInterpretation: [
      `Preliminary classification: ${priority} priority ${category} with ${sentiment} tone.`,
    ],
    forecasts: [
      'Awaiting Stage B synthesis before issuing refined horizon outlook.',
    ],
    unverifiedClaims: [
      'Initial headline sentiment and market impact assessment are preliminary until verified against full text and independent sources.',
    ],
    missingInfo,
    corroboratedBy: [],
    updateHistory: [
      {
        timestamp: stageACompletedAtIso,
        status: 'Preliminary',
        note: `Stage A fast classification completed in ${stageADelayMs}ms.`,
      },
    ],
    indexImpacts,
    marketReactionNote: null,
    stageBEngine: null,
    marketRegion: getMarketRegion(source.id, source.category),
  };
}
