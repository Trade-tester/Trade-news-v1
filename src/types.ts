export type IndexCode = 'NIFTY_50' | 'BANK_NIFTY' | 'SENSEX';

export type PriorityLevel = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type SentimentDirection = 'Bullish' | 'Bearish' | 'Neutral' | 'Mixed' | 'Uncertain';

export type AnalysisStatus = 'Preliminary' | 'Verified' | 'Updated' | 'Corrected';

export type SourceCategory =
  | 'official_india'
  | 'indian_financial'
  | 'international'
  | 'global_markets';

export type SourceStatus = 'healthy' | 'degraded' | 'failed' | 'paused';

export interface SourceHealth {
  id: string;
  name: string;
  category: SourceCategory;
  url: string;
  method: 'rss' | 'json_api';
  pollingIntervalSec: number;
  freeAccess: boolean;
  realtimeStatus: string;
  authRequired: boolean;
  legalStorageNote: string;
  limitations: string;
  enabled: boolean;
  status: SourceStatus;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastDetectedArticleAt: string | null;
  lastError: string | null;
  rateLimitStatus: string;
  articlesCollected: number;
  avgDetectionDelayMs: number | null;
  lastResponseTimeMs: number | null;
  consecutiveFailures: number;
  etag: string | null;
  lastModified: string | null;
  backoffUntil: string | null;
}

export interface DocumentedUnavailableSource {
  name: string;
  category: SourceCategory;
  reason: string;
  alternative: string;
  testedStatus: string;
}

export interface IndexImpactAssessment {
  index: IndexCode;
  affected: boolean;
  direction: SentimentDirection;
  importance: PriorityLevel;
  volatilityImpact: 'High' | 'Moderate' | 'Low' | 'Unknown';
  relevantSectors: string[];
  timeHorizon: 'Intraday' | '1-3 Sessions' | 'Multi-Week' | 'Uncertain';
  confidenceLabel: 'High' | 'Medium' | 'Low';
  supportingEvidence: string[];
  conflictingEvidence: string[];
  transmissionMechanism: string;
}

export interface UpdateHistoryEntry {
  timestamp: string;
  status: AnalysisStatus;
  note: string;
  previousPriority?: PriorityLevel;
  previousSentiment?: SentimentDirection;
}

export interface NewsItem {
  id: string;
  dedupeKey: string;
  clusterKey: string;
  headline: string;
  url: string;
  sourceId: string;
  sourceName: string;
  sourceCategory: SourceCategory;
  publishedAt: string | null;
  publishedAtReliable: boolean;
  firstDetectedAt: string;
  stageACompletedAt: string;
  stageBStartedAt: string | null;
  stageBCompletedAt: string | null;
  alertDispatchedAt: string | null;
  lastUpdatedAt: string;
  detectionDelayMs: number | null;
  stageADelayMs: number;
  alertDelayMs: number | null;
  deepAnalysisDelayMs: number | null;
  category: string;
  priority: PriorityLevel;
  sentiment: SentimentDirection;
  affectedIndices: IndexCode[];
  summary: string;
  rawSnippet: string;
  analysisStatus: AnalysisStatus;
  confidenceLabel: 'High' | 'Medium' | 'Low';
  confidenceNotes: string;
  evidenceFacts: string[];
  aiInterpretation: string[];
  forecasts: string[];
  unverifiedClaims: string[];
  missingInfo: string[];
  corroboratedBy: string[];
  updateHistory: UpdateHistoryEntry[];
  indexImpacts: Record<IndexCode, IndexImpactAssessment>;
  marketReactionNote: string | null;
  stageBEngine: 'deterministic' | 'gemini' | null;
  marketRegion?: 'INDIA' | 'US_GLOBAL';
}

export interface AlertRecord {
  id: string;
  newsId: string;
  headline: string;
  priority: PriorityLevel;
  channel: 'dashboard' | 'desktop' | 'webhook';
  status: 'sent' | 'skipped' | 'failed';
  reason: string;
  sentAt: string;
  deliveryLatencyMs: number | null;
  formattedBody: string;
}

export interface AlertSettings {
  minPriority: PriorityLevel;
  indexPreferences: IndexCode[];
  minIntervalSec: number;
  quietHoursEnabled: boolean;
  quietStartIst: string;
  quietEndIst: string;
  allowCriticalInQuietHours: boolean;
  desktopNotificationsEnabled: boolean;
  hasWebhookUrl: boolean;
  webhookUrlMasked: string;
}

export interface PriorityRulesConfig {
  criticalKeywords: string[];
  highKeywords: string[];
  mediumKeywords: string[];
  elevateOfficialSources: boolean;
}

export interface IndexLiveSnapshot {
  index: IndexCode;
  displayName: string;
  lastPrice: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  previousClose: number | null;
  indiaVix: number | null;
  change: number | null;
  changePct: number | null;
  marketStatus: string;
  tradeDate: string | null;
  fetchedAt: string;
  source: string;
}

export interface OptionGreeks {
  delta: number;
  gamma: number;
  thetaPerDay: number;
  vegaPerPct: number;
  dteDays: number;
}

export interface StrategyValidationCheck {
  id: string;
  category: 'Greeks' | 'Price Action';
  strategyName: string;
  status: 'PASS' | 'CAUTION' | 'FAIL';
  measuredValue: string;
  verdictDetail: string;
}

export interface SeparateRecommendation {
  stance: 'Buy CE (Bullish)' | 'Buy PE (Bearish)' | 'Wait / Neutral';
  optionType: 'CE' | 'PE' | 'NONE';
  conviction: 'High' | 'Medium' | 'Low';
  rationale: string;
  keySignals: string[];
}

export interface OptionContractRef {
  contractLabel: string;
  strikePrice: number;
  expiryDate: string;
  optionType: 'CE' | 'PE';
  liveLtp: number | null;
  bid: number | null;
  ask: number | null;
  iv: number | null;
  openInterest: number | null;
  greeks: OptionGreeks | null;
  premiumEntryRef: number | null;
  premiumTargetZone: string;
  premiumStopLoss: number | null;
}

export interface OptionScenarioPlaybook {
  index: IndexCode;
  displayName: string;
  spotPrice: number | null;
  dayOpen: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  previousClose: number | null;
  indiaVix: number | null;
  dailyImpliedMovePts: number | null;
  dailyImpliedMovePct: number | null;
  strikeStep: number;
  atmStrike: number | null;
  suggestedScenario: 'CE (Call) Bullish Setup' | 'PE (Put) Bearish Setup' | 'No Directional Option Trade (Wait / Neutral)';
  optionType: 'CE' | 'PE' | 'NONE';
  liveOptionChainAvailable: boolean;
  expiryDate: string | null;
  pcr: number | null;
  maxCeOiStrike: number | null;
  maxPeOiStrike: number | null;
  pivotLevels: {
    pp: number;
    r1: number;
    s1: number;
  } | null;
  primaryContract: OptionContractRef | null;
  newsRecommendation: SeparateRecommendation & {
    indiaNewsTone: SentimentDirection;
    usNewsTone: SentimentDirection;
    topIndiaHeadline: string | null;
    topIndiaStatus: string | null;
    topUsHeadline: string | null;
    topUsStatus: string | null;
  };
  technicalRecommendation: SeparateRecommendation & {
    greeksSummary: string;
    oiSummary: string;
    priceActionSummary: string;
    technicalContractLabel: string | null;
    technicalLiveLtp: number | null;
  };
  comparisonVerdict: {
    status: 'ALIGNED' | 'CONFLICT' | 'PARTIAL_WAIT';
    headline: string;
    actionGuidance: string;
  };
  validationVerdict: 'VALIDATED' | 'CONDITIONAL' | 'REJECTED';
  validationSummary: string;
  greeksScore: string;
  priceActionScore: string;
  validationChecks: StrategyValidationCheck[];
  macroChecks?: {
    fiiNetCr: number | null;
    diiNetCr: number | null;
    fiiDate: string | null;
    flowVerdict: 'Supportive (Inflow)' | 'Headwind (Outflow)' | 'Mixed / Neutral' | 'Pending';
    brentPrice: number | null;
    brentChangePct: number | null;
    crudeVerdict: 'Supportive (Cooling)' | 'Caution (Elevated)' | 'Headwind (Spike)' | 'Pending';
    usdInr: number | null;
    dxy: number | null;
    us10y: number | null;
    fxYieldVerdict: 'Supportive' | 'Headwind' | 'Neutral' | 'Pending';
  };
  nearbyStrikes: Array<{
    strikePrice: number;
    ceLastPrice: number | null;
    peLastPrice: number | null;
    ceIv: number | null;
    peIv: number | null;
  }>;
  referenceStrikes: string[];
  openingConfirmationRule: string;
  spotEntryTrigger: number | null;
  spotTargetZone: string;
  spotStopLoss: number | null;
  immediateExitTriggers: string[];
  catalystHeadline: string | null;
  catalystPriority: PriorityLevel | null;
  catalystConfidence: 'High' | 'Medium' | 'Low' | null;
  premiumDataLimitation: string;
  disclaimer: string;
  generatedAt: string;
}

export interface FiiDiiFlowEntry {
  category: 'FII/FPI' | 'DII';
  tradeDate: string;
  buyValueCr: number;
  sellValueCr: number;
  netValueCr: number;
}

export interface CommodityMacroQuote {
  id: 'brent' | 'wti' | 'gold' | 'usdinr' | 'dxy' | 'us10y';
  symbol: string;
  name: string;
  unit: string;
  price: number | null;
  prevClose: number | null;
  change: number | null;
  changePct: number | null;
  niftyImpact: 'Supportive' | 'Headwind' | 'Neutral';
  impactNote: string;
  fetchedAt: string;
}

export interface MacroFlowsAndCommodities {
  fiiDiiDate: string | null;
  fiiFlow: FiiDiiFlowEntry | null;
  diiFlow: FiiDiiFlowEntry | null;
  combinedNetCr: number | null;
  flowVerdict: 'Supportive (Inflow)' | 'Headwind (Outflow)' | 'Mixed / Neutral' | 'Pending';
  flowSummary: string;
  commodities: CommodityMacroQuote[];
  crudeVerdict: 'Supportive (Cooling)' | 'Caution (Elevated)' | 'Headwind (Spike)' | 'Pending';
  crudeSummary: string;
  fxYieldVerdict: 'Supportive' | 'Headwind' | 'Neutral' | 'Pending';
  fxYieldSummary: string;
  overallMacroVerdict: 'Supportive' | 'Headwind' | 'Mixed';
  flowNews: NewsItem[];
  commodityNews: NewsItem[];
  fetchedAt: string;
  sourceNote: string;
}

export interface EconomicEvent {
  id: string;
  title: string;
  country: string;
  currency: string;
  category: string;
  scheduledAt: string;
  importance: PriorityLevel;
  affectedIndices: IndexCode[];
  notes: string;
  source: string;
}

export interface HistoricalEvaluationSummary {
  totalEvaluated: number;
  insufficientDataCount: number;
  directionalMatchCount: number;
  directionalMismatchCount: number;
  volatilityOnlyCount: number;
  falseBullishCount: number;
  falseBearishCount: number;
  byCategory: Array<{
    category: string;
    total: number;
    matched: number;
    volatilityOnly: number;
    insufficientData: number;
  }>;
  bySource: Array<{
    sourceName: string;
    total: number;
    matched: number;
    avgDetectionDelayMs: number | null;
  }>;
  byHorizon: Array<{
    horizon: string;
    total: number;
    matched: number;
  }>;
  disclaimer: string;
}

export interface AcceptanceTestResult {
  id: string;
  name: string;
  passed: boolean;
  measuredValue: string;
  details: string;
  timestamp: string;
}

export interface SystemMetrics {
  collectorRunning: boolean;
  startedAt: string;
  uptimeSec: number;
  totalArticles: number;
  criticalCount: number;
  highCount: number;
  alertsSentCount: number;
  stageBQueueDepth: number;
  avgDetectionDelayMs: number | null;
  avgStageALatencyMs: number | null;
  avgAlertLatencyMs: number | null;
  avgStageBLatencyMs: number | null;
  healthySourcesCount: number;
  degradedSourcesCount: number;
  failedSourcesCount: number;
  pausedSourcesCount: number;
  stageBMode: 'gemini' | 'deterministic';
  dbPath: string;
}

export interface OverviewPayload {
  metrics: SystemMetrics;
  snapshots: IndexLiveSnapshot[];
  recentNews: NewsItem[];
  indianNiftyNews: NewsItem[];
  usNiftyNews: NewsItem[];
  macroFlows?: MacroFlowsAndCommodities;
  sources: SourceHealth[];
  unavailableSources: DocumentedUnavailableSource[];
  events: EconomicEvent[];
  alerts: AlertRecord[];
  evaluation: HistoricalEvaluationSummary;
  settings: AlertSettings;
  priorityRules: PriorityRulesConfig;
  latestTestRun: { id: string; ranAt: string; results: AcceptanceTestResult[] } | null;
}
