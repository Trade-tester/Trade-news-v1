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

export type ScannerIndexCode = 'NIFTY_50' | 'BANK_NIFTY';
export type ScannerTimeframe = '5m' | '15m' | '60m';

export type StrategyId =
  | 'EMA_STACK'
  | 'VWAP_ANCHOR'
  | 'ORB_BREAKOUT'
  | 'SUPERTREND_ATR'
  | 'RSI_MACD_MOMENTUM'
  | 'PA_CANDLE_STRUCTURE'
  | 'OI_PCR_WALL';

export interface OhlcBar {
  time: number;
  isoTime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ema9?: number | null;
  ema21?: number | null;
  ema50?: number | null;
  vwap?: number | null;
  supertrend?: number | null;
  supertrendDir?: 1 | -1;
}

export interface StrategySignal {
  strategyId: StrategyId;
  strategyName: string;
  category: 'Technical' | 'Price Action' | 'OI & Breadth';
  signal: 'CE' | 'PE' | 'NEUTRAL';
  rawScore: number;
  learnedWeight: number;
  weightedContribution: number;
  reading: string;
  reason: string;
}

export interface TimeMachinePercentileStep {
  step: number;
  label: string;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

export interface HistoricalSetupMatch {
  date: string;
  entrySpot: number;
  maxHigh: number;
  minLow: number;
  closeSpot: number;
  forwardReturnPct: number;
  outcome: 'WIN' | 'LOSS' | 'FLAT';
}

export interface TimeMachineReport {
  simulationsRun: number;
  horizonLabel: string;
  stepsSimulated: number;
  setupSignature: string;
  directionEvaluated: 'CE' | 'PE' | 'NEUTRAL';
  spotStart: number;
  targetSpot: number;
  stopLossSpot: number;
  simTargetFirstPct: number;
  simStopFirstPct: number;
  simNeitherPct: number;
  simExpectedSpotPts: number;
  simExpectedOptionReturnPct: number;
  simMedianClose: number;
  simP10Close: number;
  simP90Close: number;
  percentilePaths: TimeMachinePercentileStep[];
  historicalDaysScanned: number;
  historicalMatchesCount: number;
  historicalWinRatePct: number | null;
  historicalAvgReturnPct: number | null;
  historicalMedianReturnPct: number | null;
  historicalWorstDrawdownPct: number | null;
  recentHistoricalMatches: HistoricalSetupMatch[];
  honestOddsPct: number;
  honestOddsVerdict: 'FAVORABLE_EDGE' | 'MARGINAL_EDGE' | 'NO_EDGE';
  honestCaveat: string;
}

export interface IndexBreadthInfo {
  advances: number | null;
  declines: number | null;
  unchanged: number | null;
  peRatio: number | null;
  pbRatio: number | null;
  maxPainStrike: number | null;
  ceOiChangeTotal: number | null;
  peOiChangeTotal: number | null;
}

export interface ChartScannerResult {
  index: ScannerIndexCode;
  displayName: string;
  timeframe: ScannerTimeframe;
  spotPrice: number;
  dayOpen: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  previousClose: number | null;
  indiaVix: number | null;
  trendRegime: 'Strong Uptrend' | 'Bullish Bias' | 'Rangebound / Chop' | 'Bearish Bias' | 'Strong Downtrend';
  marketRegime?: 'TRENDING_BULL' | 'TRENDING_BEAR' | 'RANGE_BOUND' | 'HIGH_VOL_BREAKOUT';
  cprClassification?: 'NARROW' | 'MODERATE' | 'WIDE';
  mtfConfluence: {
    tf5m: 'CE' | 'PE' | 'NEUTRAL';
    tf15m: 'CE' | 'PE' | 'NEUTRAL';
    tf60m: 'CE' | 'PE' | 'NEUTRAL';
    alignedCount: number;
  };
  indicators: {
    ema9: number | null;
    ema21: number | null;
    ema50: number | null;
    vwap: number | null;
    rsi14: number | null;
    adx14?: number | null;
    macdHist: number | null;
    atr14: number | null;
    supertrendLevel: number | null;
    supertrendDir: 'BULLISH' | 'BEARISH' | 'FLAT';
    orbHigh: number | null;
    orbLow: number | null;
    bbWidthPct: number | null;
    candlePattern: string;
    structurePattern: string;
  };
  pivots: {
    pp: number;
    r1: number;
    r2: number;
    s1: number;
    s2: number;
  } | null;
  breadth: IndexBreadthInfo;
  strategySignals: StrategySignal[];
  tradeTicket: {
    action: 'BUY_CE' | 'BUY_PE' | 'WAIT';
    optionType: 'CE' | 'PE' | 'NONE';
    dominantStrategyId: StrategyId;
    dominantStrategyName: string;
    conviction: 'High' | 'Medium' | 'Low';
    compositeScore: number;
    contractLabel: string | null;
    strikePrice: number | null;
    expiryDate: string | null;
    lotSize?: number;
    capitalRequiredInr?: number | null;
    liveLtp: number | null;
    bid: number | null;
    ask: number | null;
    iv: number | null;
    greeks: OptionGreeks | null;
    spotEntryTrigger: number | null;
    spotTarget1: number | null;
    spotTarget2: number | null;
    spotStopLoss: number | null;
    premiumTarget: string;
    premiumStopLoss: number | null;
    riskRewardRatio: string;
    entryRule: string;
    exitRules: string[];
    invalidationRule?: string;
    timeExitRule?: string;
  };
  timeMachine: TimeMachineReport;
  bars: OhlcBar[];
  scannedAt: string;
  dataSourceNote: string;
}

export interface ScreenerRow {
  index: ScannerIndexCode;
  displayName: string;
  timeframe: ScannerTimeframe;
  spotPrice: number;
  changePct: number | null;
  trendRegime: string;
  candlePattern: string;
  rsi14: number | null;
  pcr: number | null;
  maxPainStrike: number | null;
  advances: number | null;
  declines: number | null;
  action: 'BUY_CE' | 'BUY_PE' | 'WAIT';
  contractLabel: string | null;
  liveLtp: number | null;
  spotEntryTrigger: number | null;
  spotTarget1: number | null;
  spotStopLoss: number | null;
  riskRewardRatio: string;
  honestOddsPct: number;
  dominantStrategy: string;
  learnedWeight: number;
  conviction: 'High' | 'Medium' | 'Low';
}

export type TradeExitCategory =
  | 'ACTIVE'
  | 'TARGET_HIT'
  | 'STOP_LOSS_HIT'
  | 'EARLY_EXIT_CHART'
  | 'EARLY_EXIT_CONDITION'
  | 'EARLY_EXIT_NEWS'
  | 'MANUAL_CLOSE';

export interface JournalTradeRecord {
  id: string;
  indexCode: ScannerIndexCode;
  timeframe: ScannerTimeframe;
  strategyId: StrategyId;
  strategyName: string;
  optionType: 'CE' | 'PE';
  contractLabel: string;
  strikePrice: number;
  spotAtSignal: number;
  entryTriggerSpot: number;
  targetSpot: number;
  stopLossSpot: number;
  entryPremium: number | null;
  targetPremium: number | null;
  stopLossPremium: number | null;
  timeMachineWinOddsPct: number;
  status: 'OPEN' | 'WON' | 'LOST' | 'SCRATCHED' | 'EARLY_EXIT';
  exitCategory: TradeExitCategory;
  exitReason: string;
  targetAchievedPct: number;
  peakTargetPct: number;
  postMortemAnalysis: string;
  selfAdaptationApplied: string;
  source: 'USER_LOGGED' | 'AUTO_SCANNER';
  exitSpot: number | null;
  exitPremium: number | null;
  pnlPct: number | null;
  mfePts: number;
  maePts: number;
  notes: string;
  openedAt: string;
  resolvedAt: string | null;
  lastCheckedAt: string | null;
  learningApplied: boolean;
}

export interface StrategyLearningWeight {
  strategyId: StrategyId;
  strategyName: string;
  totalTrades: number;
  wins: number;
  losses: number;
  scratched: number;
  winRatePct: number;
  avgPnlPct: number;
  profitFactor: number;
  weightMultiplier: number;
  lastUpdatedAt: string;
  insightNote: string;
}

export interface TraderCalibrationState {
  minEntryScoreThreshold: number;
  targetScaleFactor: number;
  stopLossScaleFactor: number;
  earlyExitSensitivity: 'STRICT' | 'BALANCED' | 'PATIENT';
  totalSelfUpdates: number;
  lastCalibratedAt: string;
  calibrationSummary: string;
}

export interface LearningEpisode {
  id: string;
  tradeId: string;
  contractLabel: string;
  strategyId: StrategyId;
  outcomeCategory: TradeExitCategory;
  targetAchievedPct: number;
  failureOrExitReason: string;
  lessonLearned: string;
  parameterChange: string;
  createdAt: string;
}

export interface TargetMeterSummary {
  totalPredictionsGiven: number;
  targetsFullyAchieved: number;
  partialProfitExits: number;
  missedOrStopped: number;
  activeOpenCount: number;
  avgTargetAchievedPct: number;
  avgPeakTargetPct: number;
  exitsByChartChange: number;
  exitsByConditionChange: number;
  exitsByNewsChange: number;
  exitsByStopLoss: number;
}

export interface DataProcurementItem {
  id: string;
  name: string;
  category: 'Order Flow & Derivatives' | 'Index Leadership' | 'Global Macro & Risk' | 'Volatility & Breadth' | 'Event & News Wire';
  source: string;
  cadence: string;
  status: 'LIVE' | 'CACHED' | 'PENDING';
  latestReading: string;
  purposeForTarget: string;
  fetchedAt: string;
}

export interface HeavyweightQuote {
  symbol: string;
  name: string;
  indexMembership: 'NIFTY_50' | 'BOTH';
  weightPct: number;
  lastPrice: number | null;
  changePct: number | null;
}

export interface SectoralBreadthQuote {
  name: string;
  last: number | null;
  changePct: number | null;
}

export interface InstitutionalSnapshot {
  heavyweights: HeavyweightQuote[];
  niftyHeavyweightScore: number;
  bankHeavyweightScore: number;
  heavyweightsAdvancing: number;
  heavyweightsDeclining: number;
  esFuturesChangePct: number | null;
  nqFuturesChangePct: number | null;
  usVix: number | null;
  indiaVix: number | null;
  indiaVixRankPct: number | null;
  indiaVix52wLow: number | null;
  indiaVix52wHigh: number | null;
  sectors: SectoralBreadthQuote[];
  globalRiskRegime: 'Risk-On' | 'Risk-Off' | 'Mixed';
  institutionalBiasNote: string;
  procurementRegistry: DataProcurementItem[];
  fetchedAt: string;
}

export interface HistoricalSimulatedTrade {
  id: string;
  sourceKind: 'HISTORICAL_15M' | 'HISTORICAL_DAILY';
  indexCode: ScannerIndexCode;
  timeframe: ScannerTimeframe;
  openedAt: string;
  closedAt: string;
  optionType: 'CE' | 'PE';
  contractLabel: string;
  strategyName: string;
  marketRegime?: string;
  strikePrice?: number;
  lotSize?: number;
  entryOptionPremium?: number;
  exitOptionPremium?: number;
  sampleSplit?: 'IN_SAMPLE_50' | 'OUT_OF_SAMPLE_50';
  entrySpot: number;
  targetSpot: number;
  stopLossSpot: number;
  exitSpot: number;
  exitCategory: TradeExitCategory;
  exitReason: string;
  predictedWinOddsPct: number;
  targetAchievedPct: number;
  peakTargetPct?: number;
  pnlPct: number;
  profitInrPer1L: number;
  cumulativeProfitInrPer1L: number;
}

export interface ForecastCalibrationBucket {
  bucketLabel: string;
  minProbPct: number;
  maxProbPct: number;
  sampleCount: number;
  avgPredictedPct: number;
  actualWinRatePct: number;
  calibrationGapPct: number;
}

export interface ForecastCalibrationReport {
  totalForecastsEvaluated: number;
  brierScore: number;
  expectedCalibrationErrorPct: number;
  calibrationVerdict: 'Well-Calibrated' | 'Overconfident (Auto-Trimming)' | 'Underconfident (Conservative)' | 'Insufficient Data';
  calibrationShiftPct: number;
  buckets: ForecastCalibrationBucket[];
  summaryNote: string;
}

export interface RegimeStrategyWeight {
  strategyName: string;
  regime: string;
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  profitFactor: number;
  avgPnlPct: number;
  confidenceWeight: number;
  statusNote: string;
}

export interface ProfitPerformanceSummary {
  baselineRawProfitFactor: number;
  institutionalProfitFactor: number;
  inSampleProfitFactor?: number;
  outOfSampleProfitFactor?: number;
  outOfSampleTradesCount?: number;
  outOfSampleWinRatePct?: number;
  executionRealismNote?: string;
  targetPfThreshold: number;
  pfTargetMet: boolean;
  liveNetProfitInrPer1L: number;
  liveGrossProfitInrPer1L: number;
  liveGrossLossInrPer1L: number;
  liveTradesCount: number;
  historicalNetProfitInrPer1L: number;
  historicalGrossProfitInrPer1L: number;
  historicalGrossLossInrPer1L: number;
  historicalTradesCount: number;
  combinedNetProfitInrPer1L: number;
  combinedTotalRoiPct: number;
  combinedWinRatePct: number;
  combinedProfitFactor: number;
  avgWinPct: number;
  avgLossPct: number;
  expectancyPerTradePct: number;
  maxDrawdownPct: number;
  totalTargetsHit: number;
  totalEarlyExits: number;
  totalStopLosses: number;
  optimizationNote: string;
}

export interface LearningDashboardPayload {
  weights: StrategyLearningWeight[];
  regimeWeights?: RegimeStrategyWeight[];
  recentTrades: JournalTradeRecord[];
  calibration: TraderCalibrationState;
  learningEpisodes: LearningEpisode[];
  targetMeter: TargetMeterSummary;
  institutionalSnapshot?: InstitutionalSnapshot;
  profitPerformance?: ProfitPerformanceSummary;
  forecastCalibration?: ForecastCalibrationReport;
  historicalTrades?: HistoricalSimulatedTrade[];
  overallSummary: {
    totalTrades: number;
    openTrades: number;
    resolvedTrades: number;
    overallWinRatePct: number | null;
    avgPnlPct: number | null;
    bestStrategy: string | null;
    weakestStrategy: string | null;
  };
}



