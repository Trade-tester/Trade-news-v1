import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { sendTestDashboardAlert } from './server/alerts.js';
import {
  getCollectorStartedAt,
  isCollectorRunning,
  pollSingleSource,
  refreshSourceSchedule,
  setCollectorBroadcast,
  startContinuousCollector,
  stopContinuousCollector,
} from './server/collector.js';
import {
  computeHistoricalEvaluation,
  createDatabaseBackup,
  DB_PATH,
  getAllSources,
  getEconomicEvents,
  getLatencyAggregates,
  getLatestIndexSnapshots,
  getLatestTestRun,
  getNewsById,
  getNiftyRegionalHighlights,
  getPriorityRules,
  getPublicAlertSettings,
  getRecentAlerts,
  getSourceById,
  queryNewsItems,
  updateAlertSettings,
  updatePriorityRules,
  updateSourceHealth,
} from './server/db.js';
import { getMultiIndexScreener, scanIndexChart } from './server/chartScanner.js';
import { getCachedInstitutionalSnapshot, pollInstitutionalSnapshot } from './server/institutionalData.js';
import {
  evaluateOpenJournalTrades,
  getLearningDashboard,
  getLearningDashboardFullAsync,
  logJournalTrade,
  resolveJournalTrade,
} from './server/learningEngine.js';
import { getCachedMacroFlows, pollMacroFlowsAndCommodities } from './server/macroFlows.js';
import { getCachedOptionChain } from './server/nseOptionChain.js';
import { buildOptionScenarioForIndex, getAllOptionPlaybooks } from './server/optionsPlaybook.js';
import { generateAlwaysOnDeploymentBundle } from './server/python_export.js';
import { generateIntelligencePdfBuffer } from './server/reports.js';
import { DOCUMENTED_UNAVAILABLE_SOURCES } from './server/sources.js';
import { getActiveStageBEngineMode, getStageBQueueDepth } from './server/stageB.js';
import { runAcceptanceTestSuite } from './server/tests.js';
import type {
  IndexCode,
  PriorityLevel,
  ScannerIndexCode,
  ScannerTimeframe,
  SentimentDirection,
  StrategyId,
  SystemMetrics,
  TradeExitCategory,
} from './server/types.js';

const PORT = Number(process.env.PORT || 3000);
const app = express();
app.use(express.json({ limit: '512kb' }));

// SSE Client Registry
const sseClients = new Set<Response>();

function broadcastSse(event: string, payload: unknown): void {
  const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

setCollectorBroadcast(broadcastSse);

function buildSystemMetrics(): SystemMetrics {
  const sources = getAllSources();
  const agg = getLatencyAggregates();
  return {
    collectorRunning: isCollectorRunning(),
    startedAt: getCollectorStartedAt(),
    uptimeSec: Math.floor((Date.now() - new Date(getCollectorStartedAt()).getTime()) / 1000),
    totalArticles: agg.totalArticles,
    criticalCount: agg.criticalCount,
    highCount: agg.highCount,
    alertsSentCount: agg.alertsSentCount,
    stageBQueueDepth: getStageBQueueDepth(),
    avgDetectionDelayMs: agg.avgDetectionDelayMs,
    avgStageALatencyMs: agg.avgStageALatencyMs,
    avgAlertLatencyMs: agg.avgAlertLatencyMs,
    avgStageBLatencyMs: agg.avgStageBLatencyMs,
    healthySourcesCount: sources.filter((s) => s.status === 'healthy' && s.enabled).length,
    degradedSourcesCount: sources.filter((s) => s.status === 'degraded' && s.enabled).length,
    failedSourcesCount: sources.filter((s) => s.status === 'failed' && s.enabled).length,
    pausedSourcesCount: sources.filter((s) => !s.enabled || s.status === 'paused').length,
    stageBMode: getActiveStageBEngineMode(),
    dbPath: DB_PATH,
  };
}

// SSE Endpoint
app.get('/api/stream', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  sseClients.add(res);
  res.write(`event: system:metrics\ndata: ${JSON.stringify(buildSystemMetrics())}\n\n`);

  const heartbeat = setInterval(() => {
    try {
      res.write(`event: system:metrics\ndata: ${JSON.stringify(buildSystemMetrics())}\n\n`);
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 15_000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, metrics: buildSystemMetrics() });
});

app.get('/api/overview', (_req: Request, res: Response) => {
  const metrics = buildSystemMetrics();
  const snapshots = getLatestIndexSnapshots();
  const recent = queryNewsItems({ limit: 45 }).items;
  const { indianNiftyNews, usNiftyNews } = getNiftyRegionalHighlights(10);
  const sources = getAllSources();
  const events = getEconomicEvents();
  const alerts = getRecentAlerts(25);
  const evaluation = computeHistoricalEvaluation();

  res.json({
    metrics,
    snapshots,
    recentNews: recent,
    indianNiftyNews,
    usNiftyNews,
    macroFlows: getCachedMacroFlows(),
    sources,
    unavailableSources: DOCUMENTED_UNAVAILABLE_SOURCES,
    events,
    alerts,
    evaluation,
    settings: getPublicAlertSettings(),
    priorityRules: getPriorityRules(),
    latestTestRun: getLatestTestRun(),
  });
});

app.get('/api/macro-flows', async (req: Request, res: Response) => {
  if (req.query.refresh === '1') {
    const fresh = await pollMacroFlowsAndCommodities();
    res.json(fresh);
    return;
  }
  res.json(getCachedMacroFlows());
});

app.get('/api/options/playbook', (_req: Request, res: Response) => {
  res.json({ playbooks: getAllOptionPlaybooks() });
});

app.get('/api/scanner', async (req: Request, res: Response) => {
  const rawIdx = typeof req.query.index === 'string' ? req.query.index : 'NIFTY_50';
  const index: ScannerIndexCode = rawIdx === 'BANK_NIFTY' ? 'BANK_NIFTY' : 'NIFTY_50';
  const rawTf = typeof req.query.timeframe === 'string' ? req.query.timeframe : '15m';
  const timeframe: ScannerTimeframe = rawTf === '5m' || rawTf === '60m' ? rawTf : '15m';
  try {
    const result = await scanIndexChart(index, timeframe);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Chart scanner failed' });
  }
});

app.get('/api/screener', async (_req: Request, res: Response) => {
  try {
    const screener = await getMultiIndexScreener();
    res.json(screener);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Screener scan failed' });
  }
});

app.get('/api/institutional', async (req: Request, res: Response) => {
  try {
    const snap = req.query.refresh === '1' ? await pollInstitutionalSnapshot(true) : getCachedInstitutionalSnapshot();
    res.json(snap);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Institutional data unavailable' });
  }
});

app.get('/api/learning', async (_req: Request, res: Response) => {
  try {
    const dashboard = await getLearningDashboardFullAsync();
    res.json(dashboard);
  } catch {
    res.json(getLearningDashboard());
  }
});

app.post('/api/journal', (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const indexCode: ScannerIndexCode = body.indexCode === 'BANK_NIFTY' ? 'BANK_NIFTY' : 'NIFTY_50';
  const rawTf = String(body.timeframe || '15m');
  const timeframe: ScannerTimeframe = rawTf === '5m' || rawTf === '60m' ? rawTf : '15m';
  const optionType: 'CE' | 'PE' = body.optionType === 'PE' ? 'PE' : 'CE';
  const strategyId = String(body.strategyId || 'EMA_STACK') as StrategyId;
  const strategyName = String(body.strategyName || strategyId);
  const contractLabel = String(body.contractLabel || `${indexCode} ${body.strikePrice || ''} ${optionType}`);
  const strikePrice = Number(body.strikePrice || 0);
  const spotAtSignal = Number(body.spotAtSignal || 0);
  const entryTriggerSpot = Number(body.entryTriggerSpot || spotAtSignal);
  const targetSpot = Number(body.targetSpot || 0);
  const stopLossSpot = Number(body.stopLossSpot || 0);
  const timeMachineWinOddsPct = Number(body.timeMachineWinOddsPct || 50);

  if (!spotAtSignal || !targetSpot || !stopLossSpot) {
    res.status(400).json({ error: 'spotAtSignal, targetSpot, and stopLossSpot are required' });
    return;
  }

  const created = logJournalTrade({
    indexCode,
    timeframe,
    strategyId,
    strategyName,
    optionType,
    contractLabel,
    strikePrice,
    spotAtSignal,
    entryTriggerSpot,
    targetSpot,
    stopLossSpot,
    entryPremium: typeof body.entryPremium === 'number' ? body.entryPremium : null,
    targetPremium: typeof body.targetPremium === 'number' ? body.targetPremium : null,
    stopLossPremium: typeof body.stopLossPremium === 'number' ? body.stopLossPremium : null,
    timeMachineWinOddsPct,
    source: 'USER_LOGGED',
    notes: typeof body.notes === 'string' ? body.notes : undefined,
    entryContext:
      body.entryContext && typeof body.entryContext === 'object'
        ? (body.entryContext as Record<string, unknown>)
        : undefined,
  });

  const dashboard = getLearningDashboard();
  broadcastSse('learning:update', dashboard);
  res.json({ ...created, dashboard });
});

app.post('/api/journal/recheck', async (_req: Request, res: Response) => {
  try {
    const snapshots = getLatestIndexSnapshots();
    const [nScan, bScan] = await Promise.all([
      scanIndexChart('NIFTY_50', '15m').catch(() => null),
      scanIndexChart('BANK_NIFTY', '15m').catch(() => null),
      pollInstitutionalSnapshot(true).catch(() => null),
    ]);
    const recentNews = queryNewsItems({ limit: 35 }).items;
    const resolved = evaluateOpenJournalTrades(
      snapshots,
      getCachedOptionChain,
      { NIFTY_50: nScan, BANK_NIFTY: bScan },
      recentNews,
    );
    const dashboard = await getLearningDashboardFullAsync();
    broadcastSse('learning:update', dashboard);
    res.json({ recheckedAt: new Date().toISOString(), resolvedCount: resolved.length, resolved, dashboard });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Recheck failed' });
  }
});

app.post('/api/journal/:id/resolve', (req: Request, res: Response) => {
  const id = String(req.params.id);
  const body = (req.body || {}) as Record<string, unknown>;
  const rawStatus = String(body.status || '').toUpperCase();
  if (rawStatus !== 'WON' && rawStatus !== 'LOST' && rawStatus !== 'SCRATCHED' && rawStatus !== 'EARLY_EXIT') {
    res.status(400).json({ error: 'status must be WON, LOST, SCRATCHED, or EARLY_EXIT' });
    return;
  }
  const outcome = resolveJournalTrade(id, rawStatus, {
    exitSpot: typeof body.exitSpot === 'number' ? body.exitSpot : null,
    exitPremium: typeof body.exitPremium === 'number' ? body.exitPremium : null,
    exitCategory: typeof body.exitCategory === 'string' ? (body.exitCategory as TradeExitCategory) : undefined,
    exitReason: typeof body.exitReason === 'string' ? body.exitReason : undefined,
    notes: typeof body.notes === 'string' ? body.notes : undefined,
  });
  if (!outcome) {
    res.status(404).json({ error: 'Journal trade not found' });
    return;
  }
  const dashboard = getLearningDashboard();
  broadcastSse('learning:update', dashboard);
  res.json({ ...outcome, dashboard });
});

app.get('/api/options/playbook/:newsId', (req: Request, res: Response) => {
  const item = getNewsById(String(req.params.newsId));
  if (!item) {
    res.status(404).json({ error: 'News item not found' });
    return;
  }
  const snapshots = getLatestIndexSnapshots();
  const codes: IndexCode[] = item.affectedIndices.length > 0 ? item.affectedIndices : ['NIFTY_50'];
  const playbooks = codes.map((code) =>
    buildOptionScenarioForIndex(
      code,
      snapshots.find((s) => s.index === code) || null,
      [item],
      item,
    ),
  );
  res.json({ playbooks });
});

app.get('/api/news', (req: Request, res: Response) => {
  const result = queryNewsItems({
    limit: req.query.limit ? Number(req.query.limit) : 100,
    offset: req.query.offset ? Number(req.query.offset) : 0,
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    index: typeof req.query.index === 'string' ? (req.query.index as IndexCode | 'ALL') : 'ALL',
    region:
      req.query.region === 'INDIA' || req.query.region === 'US_GLOBAL'
        ? req.query.region
        : 'ALL',
    category: typeof req.query.category === 'string' ? req.query.category : 'ALL',
    sentiment: typeof req.query.sentiment === 'string' ? (req.query.sentiment as SentimentDirection | 'ALL') : 'ALL',
    priority: typeof req.query.priority === 'string' ? (req.query.priority as PriorityLevel | 'ALL') : 'ALL',
    sourceId: typeof req.query.sourceId === 'string' ? req.query.sourceId : 'ALL',
    dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
    dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
  });
  res.json(result);
});

app.get('/api/news/:id', (req: Request, res: Response) => {
  const item = getNewsById(String(req.params.id));
  if (!item) {
    res.status(404).json({ error: 'News item not found' });
    return;
  }
  res.json(item);
});

app.get('/api/sources', (_req: Request, res: Response) => {
  res.json({
    sources: getAllSources(),
    unavailableSources: DOCUMENTED_UNAVAILABLE_SOURCES,
  });
});

app.post('/api/sources/:id/toggle', (req: Request, res: Response) => {
  const id = String(req.params.id);
  const src = getSourceById(id);
  if (!src) {
    res.status(404).json({ error: 'Source not found' });
    return;
  }
  const enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : !src.enabled;
  const updated = updateSourceHealth(id, {
    enabled,
    status: enabled ? 'healthy' : 'paused',
  });
  refreshSourceSchedule(id);
  res.json(updated);
});

app.post('/api/sources/:id/poll', async (req: Request, res: Response) => {
  const id = String(req.params.id);
  const result = await pollSingleSource(id);
  res.json({ source: getSourceById(id), result });
});

app.post('/api/sources/poll-all', async (_req: Request, res: Response) => {
  const sources = getAllSources().filter((s) => s.enabled);
  const settled = await Promise.allSettled(sources.map((s) => pollSingleSource(s.id)));
  res.json({
    polledCount: sources.length,
    results: settled.map((r, idx) => ({
      sourceId: sources[idx].id,
      ...(r.status === 'fulfilled' ? r.value : { ok: false, newCount: 0, updatedCount: 0, statusText: 'Error' }),
    })),
  });
});

app.get('/api/alerts', (_req: Request, res: Response) => {
  res.json({ alerts: getRecentAlerts(100) });
});

app.get('/api/settings', (_req: Request, res: Response) => {
  res.json({
    alertSettings: getPublicAlertSettings(),
    priorityRules: getPriorityRules(),
  });
});

app.put('/api/settings', (req: Request, res: Response) => {
  const { alertSettings, priorityRules } = req.body || {};
  const nextAlert = alertSettings ? updateAlertSettings(alertSettings) : getPublicAlertSettings();
  const nextRules = priorityRules ? updatePriorityRules(priorityRules) : getPriorityRules();
  res.json({ alertSettings: nextAlert, priorityRules: nextRules });
});

app.post('/api/alerts/test-desktop', async (_req: Request, res: Response) => {
  const outcome = await sendTestDashboardAlert(broadcastSse);
  res.json(outcome);
});

app.get('/api/historical/evaluation', (_req: Request, res: Response) => {
  res.json(computeHistoricalEvaluation());
});

app.get('/api/events', (_req: Request, res: Response) => {
  res.json({ events: getEconomicEvents() });
});

app.get('/api/reports/pdf', async (req: Request, res: Response) => {
  const range = req.query.range === 'weekly' ? 'weekly' : 'daily';
  try {
    const buf = await generateIntelligencePdfBuffer(range);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="dalalwire-${range}-report.pdf"`);
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'PDF generation failed' });
  }
});

app.get('/api/tests/latest', (_req: Request, res: Response) => {
  res.json({ latestTestRun: getLatestTestRun() });
});

app.post('/api/tests/run', async (_req: Request, res: Response) => {
  const run = await runAcceptanceTestSuite();
  res.json(run);
});

app.get('/api/deployment/bundle', (_req: Request, res: Response) => {
  res.json(generateAlwaysOnDeploymentBundle());
});

app.post('/api/backup', async (_req: Request, res: Response) => {
  try {
    const dest = await createDatabaseBackup();
    res.json({ ok: true, backupFile: path.basename(dest) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Backup failed' });
  }
});

async function bootstrap(): Promise<void> {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`[DalalWire] Server listening on http://0.0.0.0:${PORT}`);
    startContinuousCollector();
  });

  const shutdown = () => {
    console.log('[DalalWire] Graceful shutdown initiated...');
    stopContinuousCollector();
    server.close(() => {
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void bootstrap();
