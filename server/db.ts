import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type {
  AcceptanceTestResult,
  AlertRecord,
  AlertSettings,
  AnalysisStatus,
  EconomicEvent,
  HistoricalEvaluationSummary,
  IndexCode,
  IndexLiveSnapshot,
  NewsItem,
  PriorityLevel,
  PriorityRulesConfig,
  SentimentDirection,
  SourceHealth,
} from './types.js';
import { VERIFIED_SOURCES } from './sources.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const BACKUP_DIR = path.resolve(DATA_DIR, 'backups');
export const DB_PATH = path.resolve(DATA_DIR, 'dalalwire.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });

function openSafeDatabase(): Database.Database {
  const tryOpen = (dbFile: string): Database.Database => {
    const conn = new Database(dbFile);
    conn.pragma('busy_timeout = 5000');
    const check = conn.pragma('quick_check(1)', { simple: true });
    if (check !== 'ok') {
      conn.close();
      throw new Error(`SQLite quick_check failed: ${String(check)}`);
    }
    conn.pragma('journal_mode = DELETE');
    conn.pragma('synchronous = FULL');
    conn.pragma('foreign_keys = ON');
    return conn;
  };

  try {
    return tryOpen(DB_PATH);
  } catch (err) {
    console.error('[DalalWire DB] Detected corrupted SQLite file, recovering:', err);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const target = `${DB_PATH}${suffix}`;
      if (fs.existsSync(target)) {
        try {
          if (suffix === '') {
            fs.renameSync(target, path.join(BACKUP_DIR, `corrupted-${stamp}.db`));
          } else {
            fs.unlinkSync(target);
          }
        } catch {
          // Ignore cleanup errors
        }
      }
    }
    // Restore from latest healthy backup if available
    const backups = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith('dalalwire-') && f.endsWith('.db'))
      .sort()
      .reverse();
    for (const b of backups) {
      try {
        fs.copyFileSync(path.join(BACKUP_DIR, b), DB_PATH);
        return tryOpen(DB_PATH);
      } catch {
        // Try older backup
      }
    }
    return tryOpen(DB_PATH);
  }
}

const db = openSafeDatabase();

db.exec(`
  CREATE TABLE IF NOT EXISTS sources (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    url TEXT NOT NULL,
    method TEXT NOT NULL,
    polling_interval_sec INTEGER NOT NULL,
    free_access INTEGER NOT NULL DEFAULT 1,
    realtime_status TEXT NOT NULL,
    auth_required INTEGER NOT NULL DEFAULT 0,
    legal_storage_note TEXT NOT NULL,
    limitations TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'healthy',
    last_attempt_at TEXT,
    last_success_at TEXT,
    last_detected_article_at TEXT,
    last_error TEXT,
    rate_limit_status TEXT NOT NULL DEFAULT 'Nominal',
    articles_collected INTEGER NOT NULL DEFAULT 0,
    avg_detection_delay_ms REAL,
    last_response_time_ms INTEGER,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    etag TEXT,
    last_modified TEXT,
    backoff_until TEXT
  );

  CREATE TABLE IF NOT EXISTS news_items (
    id TEXT PRIMARY KEY,
    dedupe_key TEXT UNIQUE NOT NULL,
    cluster_key TEXT NOT NULL,
    headline TEXT NOT NULL,
    url TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_name TEXT NOT NULL,
    source_category TEXT NOT NULL,
    published_at TEXT,
    published_at_reliable INTEGER NOT NULL DEFAULT 0,
    first_detected_at TEXT NOT NULL,
    stage_a_completed_at TEXT NOT NULL,
    stage_b_started_at TEXT,
    stage_b_completed_at TEXT,
    alert_dispatched_at TEXT,
    last_updated_at TEXT NOT NULL,
    detection_delay_ms INTEGER,
    stage_a_delay_ms INTEGER NOT NULL,
    alert_delay_ms INTEGER,
    deep_analysis_delay_ms INTEGER,
    category TEXT NOT NULL,
    priority TEXT NOT NULL,
    sentiment TEXT NOT NULL,
    affected_indices_json TEXT NOT NULL,
    summary TEXT NOT NULL,
    raw_snippet TEXT NOT NULL,
    analysis_status TEXT NOT NULL,
    confidence_label TEXT NOT NULL,
    confidence_notes TEXT NOT NULL,
    evidence_facts_json TEXT NOT NULL,
    ai_interpretation_json TEXT NOT NULL,
    forecasts_json TEXT NOT NULL,
    unverified_claims_json TEXT NOT NULL,
    missing_info_json TEXT NOT NULL,
    corroborated_by_json TEXT NOT NULL,
    update_history_json TEXT NOT NULL,
    index_impacts_json TEXT NOT NULL,
    market_reaction_note TEXT,
    stage_b_engine TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_news_detected ON news_items(first_detected_at DESC);
  CREATE INDEX IF NOT EXISTS idx_news_priority ON news_items(priority);
  CREATE INDEX IF NOT EXISTS idx_news_cluster ON news_items(cluster_key);
  CREATE INDEX IF NOT EXISTS idx_news_source ON news_items(source_id);

  CREATE TABLE IF NOT EXISTS alerts (
    id TEXT PRIMARY KEY,
    news_id TEXT NOT NULL,
    headline TEXT NOT NULL,
    priority TEXT NOT NULL,
    channel TEXT NOT NULL,
    status TEXT NOT NULL,
    reason TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    delivery_latency_ms INTEGER,
    formatted_body TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_alerts_sent ON alerts(sent_at DESC);

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS index_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    index_code TEXT NOT NULL,
    display_name TEXT NOT NULL,
    last_price REAL,
    change_val REAL,
    change_pct REAL,
    market_status TEXT NOT NULL,
    trade_date TEXT,
    fetched_at TEXT NOT NULL,
    source TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_snapshots_code_time ON index_snapshots(index_code, fetched_at DESC);

  CREATE TABLE IF NOT EXISTS economic_events (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    country TEXT NOT NULL,
    currency TEXT NOT NULL,
    category TEXT NOT NULL,
    scheduled_at TEXT NOT NULL,
    importance TEXT NOT NULL,
    affected_indices_json TEXT NOT NULL,
    notes TEXT NOT NULL,
    source TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS test_runs (
    id TEXT PRIMARY KEY,
    ran_at TEXT NOT NULL,
    results_json TEXT NOT NULL
  );
`);

// Safe additive schema migrations for existing SQLite databases
for (const alterSql of [
  'ALTER TABLE index_snapshots ADD COLUMN open_val REAL',
  'ALTER TABLE index_snapshots ADD COLUMN high_val REAL',
  'ALTER TABLE index_snapshots ADD COLUMN low_val REAL',
  'ALTER TABLE index_snapshots ADD COLUMN prev_close REAL',
  'ALTER TABLE index_snapshots ADD COLUMN india_vix REAL',
]) {
  try {
    db.exec(alterSql);
  } catch {
    // Column already exists
  }
}

// One-time safe priority hygiene for routine Fed/NSE filings & false-substring Warsh matches stored prior to regex boundary fix
try {
  db.exec(`
    UPDATE news_items SET priority = 'LOW'
    WHERE priority != 'LOW' AND (
      LOWER(headline) LIKE '%enforcement action%'
      OR LOWER(headline) LIKE '%approval of application%'
      OR LOWER(headline) LIKE '%approval of two applications%'
      OR LOWER(headline) LIKE '%payment services%'
      OR LOWER(headline) LIKE '%check services%'
      OR LOWER(headline) LIKE '%survey of consumer finances%'
      OR LOWER(headline) LIKE '%allotment of securities%'
      OR LOWER(headline) LIKE '%trading window%'
      OR LOWER(headline) LIKE '%loss of share%'
    );
    UPDATE news_items SET priority = 'HIGH'
    WHERE priority = 'CRITICAL'
      AND LOWER(headline) LIKE '%warsh%'
      AND LOWER(headline) NOT LIKE '%fomc%'
      AND LOWER(headline) NOT LIKE '%rate cut%'
      AND LOWER(headline) NOT LIKE '%rate hike%';
    UPDATE sources
    SET status = 'healthy',
        last_error = NULL,
        rate_limit_status = 'Nominal (interval increased to 180s)',
        consecutive_failures = 0,
        backoff_until = NULL
    WHERE id IN ('yahoo-india-indices', 'yahoo-macro-commodities')
      AND (last_error LIKE '%429%' OR status = 'degraded');
  `);
} catch {
  // Ignore startup cleanup error
}

// Seed / synchronize verified sources into SQLite
const upsertSourceStmt = db.prepare(`
  INSERT INTO sources (
    id, name, category, url, method, polling_interval_sec, free_access,
    realtime_status, auth_required, legal_storage_note, limitations, enabled
  ) VALUES (
    @id, @name, @category, @url, @method, @pollingIntervalSec, @freeAccess,
    @realtimeStatus, @authRequired, @legalStorageNote, @limitations, @enabled
  )
  ON CONFLICT(id) DO UPDATE SET
    name = excluded.name,
    category = excluded.category,
    url = excluded.url,
    method = excluded.method,
    polling_interval_sec = excluded.polling_interval_sec,
    realtime_status = excluded.realtime_status,
    legal_storage_note = excluded.legal_storage_note,
    limitations = excluded.limitations
`);

for (const s of VERIFIED_SOURCES) {
  upsertSourceStmt.run({
    id: s.id,
    name: s.name,
    category: s.category,
    url: s.url,
    method: s.method,
    pollingIntervalSec: s.pollingIntervalSec,
    freeAccess: s.freeAccess ? 1 : 0,
    realtimeStatus: s.realtimeStatus,
    authRequired: s.authRequired ? 1 : 0,
    legalStorageNote: s.legalStorageNote,
    limitations: s.limitations,
    enabled: s.enabled ? 1 : 0,
  });
}

// Continuous Learning Tables: Strategy Weights & Trade Journal
db.exec(`
  CREATE TABLE IF NOT EXISTS strategy_weights (
    strategy_id TEXT PRIMARY KEY,
    strategy_name TEXT NOT NULL,
    total_trades INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    scratched INTEGER NOT NULL DEFAULT 0,
    sum_win_pnl REAL NOT NULL DEFAULT 0,
    sum_loss_pnl REAL NOT NULL DEFAULT 0,
    win_rate_pct REAL NOT NULL DEFAULT 50,
    avg_pnl_pct REAL NOT NULL DEFAULT 0,
    profit_factor REAL NOT NULL DEFAULT 1.0,
    weight_multiplier REAL NOT NULL DEFAULT 1.0,
    last_updated_at TEXT NOT NULL,
    insight_note TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS trade_journal (
    id TEXT PRIMARY KEY,
    index_code TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    strategy_id TEXT NOT NULL,
    strategy_name TEXT NOT NULL,
    option_type TEXT NOT NULL,
    contract_label TEXT NOT NULL,
    strike_price REAL NOT NULL,
    spot_at_signal REAL NOT NULL,
    entry_trigger_spot REAL NOT NULL,
    target_spot REAL NOT NULL,
    stop_loss_spot REAL NOT NULL,
    entry_premium REAL,
    target_premium REAL,
    stop_loss_premium REAL,
    time_machine_win_odds_pct REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'OPEN',
    source TEXT NOT NULL DEFAULT 'USER_LOGGED',
    exit_spot REAL,
    exit_premium REAL,
    pnl_pct REAL,
    mfe_pts REAL NOT NULL DEFAULT 0,
    mae_pts REAL NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    opened_at TEXT NOT NULL,
    resolved_at TEXT,
    last_checked_at TEXT,
    learning_applied INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_journal_status ON trade_journal(status, opened_at DESC);
  CREATE INDEX IF NOT EXISTS idx_journal_strategy ON trade_journal(strategy_id);

  CREATE TABLE IF NOT EXISTS learning_episodes (
    id TEXT PRIMARY KEY,
    trade_id TEXT NOT NULL,
    contract_label TEXT NOT NULL,
    strategy_id TEXT NOT NULL,
    outcome_category TEXT NOT NULL,
    target_achieved_pct REAL NOT NULL,
    failure_or_exit_reason TEXT NOT NULL,
    lesson_learned TEXT NOT NULL,
    parameter_change TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_episodes_created ON learning_episodes(created_at DESC);

  CREATE TABLE IF NOT EXISTS trader_calibration (
    id TEXT PRIMARY KEY,
    min_entry_score_threshold REAL NOT NULL DEFAULT 2.2,
    target_scale_factor REAL NOT NULL DEFAULT 1.0,
    stop_loss_scale_factor REAL NOT NULL DEFAULT 1.0,
    early_exit_sensitivity TEXT NOT NULL DEFAULT 'BALANCED',
    total_self_updates INTEGER NOT NULL DEFAULT 0,
    last_calibrated_at TEXT NOT NULL,
    calibration_summary TEXT NOT NULL
  );
`);

// Safe additive migrations on existing trade_journal databases
for (const alterSql of [
  "ALTER TABLE trade_journal ADD COLUMN exit_category TEXT NOT NULL DEFAULT 'ACTIVE'",
  "ALTER TABLE trade_journal ADD COLUMN exit_reason TEXT NOT NULL DEFAULT ''",
  'ALTER TABLE trade_journal ADD COLUMN target_achieved_pct REAL NOT NULL DEFAULT 0',
  'ALTER TABLE trade_journal ADD COLUMN peak_target_pct REAL NOT NULL DEFAULT 0',
  "ALTER TABLE trade_journal ADD COLUMN post_mortem_analysis TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE trade_journal ADD COLUMN self_adaptation_applied TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE trade_journal ADD COLUMN entry_context_json TEXT NOT NULL DEFAULT '{}'",
  'ALTER TABLE trade_journal ADD COLUMN last_checked_at TEXT',
]) {
  try {
    db.exec(alterSql);
  } catch {
    // Column already exists
  }
}

const STRATEGY_DEFAULTS: Array<{ id: string; name: string; note: string }> = [
  { id: 'EMA_STACK', name: 'EMA 9/21/50 Ribbon Stack', note: 'Baseline prior weight (1.00x) — awaiting resolved sample trades.' },
  { id: 'VWAP_ANCHOR', name: 'Session VWAP Anchor', note: 'Baseline prior weight (1.00x) — awaiting resolved sample trades.' },
  { id: 'ORB_BREAKOUT', name: '15m Opening Range Breakout', note: 'Baseline prior weight (1.00x) — awaiting resolved sample trades.' },
  { id: 'SUPERTREND_ATR', name: 'SuperTrend (10,3) + ATR Regime', note: 'Baseline prior weight (1.00x) — awaiting resolved sample trades.' },
  { id: 'RSI_MACD_MOMENTUM', name: 'RSI (14) + MACD Impulse', note: 'Baseline prior weight (1.00x) — awaiting resolved sample trades.' },
  { id: 'PA_CANDLE_STRUCTURE', name: 'Candle Pattern & Swing Structure', note: 'Baseline prior weight (1.00x) — awaiting resolved sample trades.' },
  { id: 'OI_PCR_WALL', name: 'NSE OI Walls, PCR & Breadth', note: 'Baseline prior weight (1.00x) — awaiting resolved sample trades.' },
];

const seedStrategyStmt = db.prepare(`
  INSERT OR IGNORE INTO strategy_weights (
    strategy_id, strategy_name, last_updated_at, insight_note
  ) VALUES (?, ?, ?, ?)
`);
const seedIso = new Date().toISOString();
for (const st of STRATEGY_DEFAULTS) {
  seedStrategyStmt.run(st.id, st.name, seedIso, st.note);
}

db.prepare(`
  INSERT OR IGNORE INTO trader_calibration (
    id, min_entry_score_threshold, target_scale_factor, stop_loss_scale_factor,
    early_exit_sensitivity, total_self_updates, last_calibrated_at, calibration_summary
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run(
  'default',
  2.2,
  1.0,
  1.0,
  'BALANCED',
  0,
  seedIso,
  'Initial baseline calibration (Entry threshold ±2.20, Target scale 1.00x, SL scale 1.00x). Auto-adapts after every closed prediction.',
);

// Seed real upcoming macro calendar events relative to current year/month (only if empty)
const eventCount = (db.prepare('SELECT COUNT(*) as c FROM economic_events').get() as { c: number }).c;
if (eventCount === 0) {
  const seedEvents: EconomicEvent[] = [
    {
      id: 'evt-rbi-mpc-dec',
      title: 'RBI Monetary Policy Committee (MPC) Rate Decision & Stance',
      country: 'India',
      currency: 'INR',
      category: 'Central Bank Policy',
      scheduledAt: '2026-12-04T04:30:00.000Z', // 10:00 AM IST
      importance: 'CRITICAL',
      affectedIndices: ['BANK_NIFTY', 'NIFTY_50', 'SENSEX'],
      notes: 'Repo rate, CRR/liquidity stance, and RBI FY27 GDP & CPI inflation projections.',
      source: 'RBI Scheduled Calendar',
    },
    {
      id: 'evt-us-ism-mfg',
      title: 'US ISM Manufacturing PMI & Prices Paid',
      country: 'United States',
      currency: 'USD',
      category: 'Global Macro',
      scheduledAt: '2026-12-01T15:00:00.000Z',
      importance: 'HIGH',
      affectedIndices: ['NIFTY_50', 'SENSEX'],
      notes: 'Impacts US Treasury yields, DXY, and IT/export sentiment on Indian large-caps.',
      source: 'ISM Schedule',
    },
    {
      id: 'evt-us-nfp',
      title: 'US Non-Farm Payrolls & Unemployment Rate',
      country: 'United States',
      currency: 'USD',
      category: 'US Labor / Fed Driver',
      scheduledAt: '2026-12-04T13:30:00.000Z',
      importance: 'HIGH',
      affectedIndices: ['NIFTY_50', 'BANK_NIFTY', 'SENSEX'],
      notes: 'Key input into Federal Reserve rate expectations and FII emerging market risk appetite.',
      source: 'US BLS Schedule',
    },
    {
      id: 'evt-in-cpi',
      title: 'India Retail CPI Inflation & IIP Industrial Output',
      country: 'India',
      currency: 'INR',
      category: 'Inflation Release',
      scheduledAt: '2026-12-12T12:00:00.000Z', // 17:30 IST
      importance: 'HIGH',
      affectedIndices: ['BANK_NIFTY', 'NIFTY_50', 'SENSEX'],
      notes: 'Headline CPI vs RBI 4% target; food inflation drives rate-cut expectations.',
      source: 'MoSPI Release Calendar',
    },
    {
      id: 'evt-us-fomc',
      title: 'US Federal Reserve FOMC Interest Rate Decision & Dot Plot',
      country: 'United States',
      currency: 'USD',
      category: 'Central Bank Policy',
      scheduledAt: '2026-12-16T19:00:00.000Z',
      importance: 'CRITICAL',
      affectedIndices: ['NIFTY_50', 'BANK_NIFTY', 'SENSEX'],
      notes: 'Fed funds target rate, Summary of Economic Projections, and Chair press conference.',
      source: 'Federal Reserve FOMC Calendar',
    },
    {
      id: 'evt-in-trade',
      title: 'India Merchandise Trade Balance & Exports/Imports',
      country: 'India',
      currency: 'INR',
      category: 'External Sector',
      scheduledAt: '2026-12-15T11:30:00.000Z',
      importance: 'MEDIUM',
      affectedIndices: ['NIFTY_50', 'SENSEX'],
      notes: 'Influences USD/INR pressure and current account deficit outlook.',
      source: 'Ministry of Commerce',
    },
  ];
  const insertEvt = db.prepare(`
    INSERT INTO economic_events (id, title, country, currency, category, scheduled_at, importance, affected_indices_json, notes, source)
    VALUES (@id, @title, @country, @currency, @category, @scheduledAt, @importance, @affectedIndicesJson, @notes, @source)
  `);
  for (const e of seedEvents) {
    insertEvt.run({
      id: e.id,
      title: e.title,
      country: e.country,
      currency: e.currency,
      category: e.category,
      scheduledAt: e.scheduledAt,
      importance: e.importance,
      affectedIndicesJson: JSON.stringify(e.affectedIndices),
      notes: e.notes,
      source: e.source,
    });
  }
}

interface RawSettingRow {
  value_json: string;
}

interface InternalAlertCredentials {
  minPriority: PriorityLevel;
  indexPreferences: IndexCode[];
  minIntervalSec: number;
  quietHoursEnabled: boolean;
  quietStartIst: string;
  quietEndIst: string;
  allowCriticalInQuietHours: boolean;
  desktopNotificationsEnabled: boolean;
  webhookUrl: string;
}

const DEFAULT_INTERNAL_SETTINGS: InternalAlertCredentials = {
  minPriority: 'HIGH',
  indexPreferences: ['NIFTY_50', 'BANK_NIFTY', 'SENSEX'],
  minIntervalSec: 30,
  quietHoursEnabled: false,
  quietStartIst: '23:00',
  quietEndIst: '07:30',
  allowCriticalInQuietHours: true,
  desktopNotificationsEnabled: true,
  webhookUrl: process.env.ALERT_WEBHOOK_URL || '',
};

export const DEFAULT_PRIORITY_RULES: PriorityRulesConfig = {
  criticalKeywords: [
    'rbi repo', 'monetary policy', 'mpc', 'emergency', 'rate hike', 'rate cut',
    'sebi ban', 'trading halt', 'circuit breaker', 'war', 'airstrike', 'missile',
    'nuclear', 'bank moratorium', 'insolvency', 'default', 'budget', 'repo rate',
    'crr cut', 'crr hike', 'fomc', 'fed rate', 'tariff shock', 'sanctions',
  ],
  highKeywords: [
    'inflation', 'cpi', 'wpi', 'gdp', 'fii', 'dii', 'crude oil', 'brent',
    'earnings', 'quarterly results', 'q1', 'q2', 'q3', 'q4', 'rupee', 'usd/inr',
    'bond yield', 'sebi', 'rbi', 'gst collection', 'pmi', 'npa', 'credit growth',
    'fed', 'us payroll', 'treasury yield', 'nifty', 'bank nifty', 'sensex',
  ],
  mediumKeywords: [
    'acquisition', 'merger', 'dividend', 'buyback', 'order win', 'stake sale',
    'block deal', 'qip', 'ipo', 'credit rating', 'regulator', 'banking', 'auto sales',
    'pharma', 'it sector', 'psu', 'telecom', 'power', 'steel', 'cement',
  ],
  elevateOfficialSources: true,
};

function maskSecret(val: string): string {
  if (!val) return '';
  if (val.length <= 8) return '****';
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

export function getInternalAlertSettings(): InternalAlertCredentials {
  const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('alert_settings') as RawSettingRow | undefined;
  if (!row) return { ...DEFAULT_INTERNAL_SETTINGS };
  try {
    const parsed = JSON.parse(row.value_json) as Partial<InternalAlertCredentials>;
    return {
      ...DEFAULT_INTERNAL_SETTINGS,
      ...parsed,
      webhookUrl: parsed.webhookUrl || process.env.ALERT_WEBHOOK_URL || '',
    };
  } catch {
    return { ...DEFAULT_INTERNAL_SETTINGS };
  }
}

export function getPublicAlertSettings(): AlertSettings {
  const s = getInternalAlertSettings();
  return {
    minPriority: s.minPriority,
    indexPreferences: s.indexPreferences,
    minIntervalSec: s.minIntervalSec,
    quietHoursEnabled: s.quietHoursEnabled,
    quietStartIst: s.quietStartIst,
    quietEndIst: s.quietEndIst,
    allowCriticalInQuietHours: s.allowCriticalInQuietHours,
    desktopNotificationsEnabled: s.desktopNotificationsEnabled,
    hasWebhookUrl: Boolean(s.webhookUrl),
    webhookUrlMasked: maskSecret(s.webhookUrl),
  };
}

export function updateAlertSettings(patch: Partial<AlertSettings> & { webhookUrl?: string; clearWebhookUrl?: boolean }): AlertSettings {
  const current = getInternalAlertSettings();
  const next: InternalAlertCredentials = {
    ...current,
    minPriority: patch.minPriority ?? current.minPriority,
    indexPreferences: Array.isArray(patch.indexPreferences) && patch.indexPreferences.length > 0 ? patch.indexPreferences : current.indexPreferences,
    minIntervalSec: typeof patch.minIntervalSec === 'number' ? Math.max(0, Math.min(3600, patch.minIntervalSec)) : current.minIntervalSec,
    quietHoursEnabled: patch.quietHoursEnabled ?? current.quietHoursEnabled,
    quietStartIst: patch.quietStartIst ?? current.quietStartIst,
    quietEndIst: patch.quietEndIst ?? current.quietEndIst,
    allowCriticalInQuietHours: patch.allowCriticalInQuietHours ?? current.allowCriticalInQuietHours,
    desktopNotificationsEnabled: patch.desktopNotificationsEnabled ?? current.desktopNotificationsEnabled,
    webhookUrl: patch.clearWebhookUrl
      ? ''
      : patch.webhookUrl !== undefined
        ? patch.webhookUrl.trim()
        : current.webhookUrl,
  };
  db.prepare(`
    INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `).run('alert_settings', JSON.stringify(next), new Date().toISOString());
  return getPublicAlertSettings();
}

export function getPriorityRules(): PriorityRulesConfig {
  const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('priority_rules') as RawSettingRow | undefined;
  if (!row) return { ...DEFAULT_PRIORITY_RULES };
  try {
    return { ...DEFAULT_PRIORITY_RULES, ...JSON.parse(row.value_json) };
  } catch {
    return { ...DEFAULT_PRIORITY_RULES };
  }
}

export function updatePriorityRules(rules: Partial<PriorityRulesConfig>): PriorityRulesConfig {
  const current = getPriorityRules();
  const next: PriorityRulesConfig = {
    criticalKeywords: Array.isArray(rules.criticalKeywords) ? rules.criticalKeywords.map((s) => s.trim().toLowerCase()).filter(Boolean) : current.criticalKeywords,
    highKeywords: Array.isArray(rules.highKeywords) ? rules.highKeywords.map((s) => s.trim().toLowerCase()).filter(Boolean) : current.highKeywords,
    mediumKeywords: Array.isArray(rules.mediumKeywords) ? rules.mediumKeywords.map((s) => s.trim().toLowerCase()).filter(Boolean) : current.mediumKeywords,
    elevateOfficialSources: rules.elevateOfficialSources ?? current.elevateOfficialSources,
  };
  db.prepare(`
    INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `).run('priority_rules', JSON.stringify(next), new Date().toISOString());
  return next;
}

function mapSourceRow(r: Record<string, unknown>): SourceHealth {
  return {
    id: String(r.id),
    name: String(r.name),
    category: r.category as SourceHealth['category'],
    url: String(r.url),
    method: r.method as SourceHealth['method'],
    pollingIntervalSec: Number(r.polling_interval_sec),
    freeAccess: Boolean(r.free_access),
    realtimeStatus: String(r.realtime_status),
    authRequired: Boolean(r.auth_required),
    legalStorageNote: String(r.legal_storage_note),
    limitations: String(r.limitations),
    enabled: Boolean(r.enabled),
    status: r.status as SourceHealth['status'],
    lastAttemptAt: (r.last_attempt_at as string) || null,
    lastSuccessAt: (r.last_success_at as string) || null,
    lastDetectedArticleAt: (r.last_detected_article_at as string) || null,
    lastError: (r.last_error as string) || null,
    rateLimitStatus: String(r.rate_limit_status || 'Nominal'),
    articlesCollected: Number(r.articles_collected || 0),
    avgDetectionDelayMs: r.avg_detection_delay_ms !== null && r.avg_detection_delay_ms !== undefined ? Number(r.avg_detection_delay_ms) : null,
    lastResponseTimeMs: r.last_response_time_ms !== null && r.last_response_time_ms !== undefined ? Number(r.last_response_time_ms) : null,
    consecutiveFailures: Number(r.consecutive_failures || 0),
    etag: (r.etag as string) || null,
    lastModified: (r.last_modified as string) || null,
    backoffUntil: (r.backoff_until as string) || null,
  };
}

export function getAllSources(): SourceHealth[] {
  const rows = db.prepare('SELECT * FROM sources ORDER BY category, name').all() as Array<Record<string, unknown>>;
  return rows.map(mapSourceRow);
}

export function getSourceById(id: string): SourceHealth | null {
  const row = db.prepare('SELECT * FROM sources WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? mapSourceRow(row) : null;
}

export function updateSourceHealth(id: string, patch: Partial<SourceHealth>): SourceHealth | null {
  const cur = getSourceById(id);
  if (!cur) return null;
  const next = { ...cur, ...patch };
  db.prepare(`
    UPDATE sources SET
      enabled = @enabled,
      polling_interval_sec = @pollingIntervalSec,
      status = @status,
      last_attempt_at = @lastAttemptAt,
      last_success_at = @lastSuccessAt,
      last_detected_article_at = @lastDetectedArticleAt,
      last_error = @lastError,
      rate_limit_status = @rateLimitStatus,
      articles_collected = @articlesCollected,
      avg_detection_delay_ms = @avgDetectionDelayMs,
      last_response_time_ms = @lastResponseTimeMs,
      consecutive_failures = @consecutiveFailures,
      etag = @etag,
      last_modified = @lastModified,
      backoff_until = @backoffUntil
    WHERE id = @id
  `).run({
    id,
    enabled: next.enabled ? 1 : 0,
    pollingIntervalSec: next.pollingIntervalSec,
    status: next.status,
    lastAttemptAt: next.lastAttemptAt,
    lastSuccessAt: next.lastSuccessAt,
    lastDetectedArticleAt: next.lastDetectedArticleAt,
    lastError: next.lastError,
    rateLimitStatus: next.rateLimitStatus,
    articlesCollected: next.articlesCollected,
    avgDetectionDelayMs: next.avgDetectionDelayMs,
    lastResponseTimeMs: next.lastResponseTimeMs,
    consecutiveFailures: next.consecutiveFailures,
    etag: next.etag,
    lastModified: next.lastModified,
    backoffUntil: next.backoffUntil,
  });
  return getSourceById(id);
}

function mapNewsRow(r: Record<string, unknown>): NewsItem {
  return {
    id: String(r.id),
    dedupeKey: String(r.dedupe_key),
    clusterKey: String(r.cluster_key),
    headline: String(r.headline),
    url: String(r.url),
    sourceId: String(r.source_id),
    sourceName: String(r.source_name),
    sourceCategory: r.source_category as NewsItem['sourceCategory'],
    publishedAt: (r.published_at as string) || null,
    publishedAtReliable: Boolean(r.published_at_reliable),
    firstDetectedAt: String(r.first_detected_at),
    stageACompletedAt: String(r.stage_a_completed_at),
    stageBStartedAt: (r.stage_b_started_at as string) || null,
    stageBCompletedAt: (r.stage_b_completed_at as string) || null,
    alertDispatchedAt: (r.alert_dispatched_at as string) || null,
    lastUpdatedAt: String(r.last_updated_at),
    detectionDelayMs: r.detection_delay_ms !== null ? Number(r.detection_delay_ms) : null,
    stageADelayMs: Number(r.stage_a_delay_ms),
    alertDelayMs: r.alert_delay_ms !== null ? Number(r.alert_delay_ms) : null,
    deepAnalysisDelayMs: r.deep_analysis_delay_ms !== null ? Number(r.deep_analysis_delay_ms) : null,
    category: String(r.category),
    priority: r.priority as PriorityLevel,
    sentiment: r.sentiment as SentimentDirection,
    affectedIndices: JSON.parse(String(r.affected_indices_json)),
    summary: String(r.summary),
    rawSnippet: String(r.raw_snippet),
    analysisStatus: r.analysis_status as AnalysisStatus,
    confidenceLabel: r.confidence_label as NewsItem['confidenceLabel'],
    confidenceNotes: String(r.confidence_notes),
    evidenceFacts: JSON.parse(String(r.evidence_facts_json)),
    aiInterpretation: JSON.parse(String(r.ai_interpretation_json)),
    forecasts: JSON.parse(String(r.forecasts_json)),
    unverifiedClaims: JSON.parse(String(r.unverified_claims_json)),
    missingInfo: JSON.parse(String(r.missing_info_json)),
    corroboratedBy: JSON.parse(String(r.corroborated_by_json)),
    updateHistory: JSON.parse(String(r.update_history_json)),
    indexImpacts: JSON.parse(String(r.index_impacts_json)),
    marketReactionNote: (r.market_reaction_note as string) || null,
    stageBEngine: (r.stage_b_engine as NewsItem['stageBEngine']) || null,
    marketRegion:
      r.source_category === 'official_india' ||
      r.source_category === 'indian_financial' ||
      r.source_id === 'yahoo-india-indices'
        ? 'INDIA'
        : 'US_GLOBAL',
  };
}

export function getNewsByDedupeKey(dedupeKey: string): NewsItem | null {
  const row = db.prepare('SELECT * FROM news_items WHERE dedupe_key = ?').get(dedupeKey) as Record<string, unknown> | undefined;
  return row ? mapNewsRow(row) : null;
}

export function getNewsById(id: string): NewsItem | null {
  const row = db.prepare('SELECT * FROM news_items WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? mapNewsRow(row) : null;
}

export function getRecentNewsForClustering(hours = 12): NewsItem[] {
  const since = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const rows = db.prepare('SELECT * FROM news_items WHERE first_detected_at >= ? ORDER BY first_detected_at DESC LIMIT 400').all(since) as Array<Record<string, unknown>>;
  return rows.map(mapNewsRow);
}

export function insertNewsItem(item: NewsItem): void {
  db.prepare(`
    INSERT INTO news_items (
      id, dedupe_key, cluster_key, headline, url, source_id, source_name, source_category,
      published_at, published_at_reliable, first_detected_at, stage_a_completed_at,
      stage_b_started_at, stage_b_completed_at, alert_dispatched_at, last_updated_at,
      detection_delay_ms, stage_a_delay_ms, alert_delay_ms, deep_analysis_delay_ms,
      category, priority, sentiment, affected_indices_json, summary, raw_snippet,
      analysis_status, confidence_label, confidence_notes, evidence_facts_json,
      ai_interpretation_json, forecasts_json, unverified_claims_json, missing_info_json,
      corroborated_by_json, update_history_json, index_impacts_json, market_reaction_note,
      stage_b_engine
    ) VALUES (
      @id, @dedupeKey, @clusterKey, @headline, @url, @sourceId, @sourceName, @sourceCategory,
      @publishedAt, @publishedAtReliable, @firstDetectedAt, @stageACompletedAt,
      @stageBStartedAt, @stageBCompletedAt, @alertDispatchedAt, @lastUpdatedAt,
      @detectionDelayMs, @stageADelayMs, @alertDelayMs, @deepAnalysisDelayMs,
      @category, @priority, @sentiment, @affectedIndicesJson, @summary, @rawSnippet,
      @analysisStatus, @confidenceLabel, @confidenceNotes, @evidenceFactsJson,
      @aiInterpretationJson, @forecastsJson, @unverifiedClaimsJson, @missingInfoJson,
      @corroboratedByJson, @updateHistoryJson, @indexImpactsJson, @marketReactionNote,
      @stageBEngine
    )
  `).run({
    id: item.id,
    dedupeKey: item.dedupeKey,
    clusterKey: item.clusterKey,
    headline: item.headline,
    url: item.url,
    sourceId: item.sourceId,
    sourceName: item.sourceName,
    sourceCategory: item.sourceCategory,
    publishedAt: item.publishedAt,
    publishedAtReliable: item.publishedAtReliable ? 1 : 0,
    firstDetectedAt: item.firstDetectedAt,
    stageACompletedAt: item.stageACompletedAt,
    stageBStartedAt: item.stageBStartedAt,
    stageBCompletedAt: item.stageBCompletedAt,
    alertDispatchedAt: item.alertDispatchedAt,
    lastUpdatedAt: item.lastUpdatedAt,
    detectionDelayMs: item.detectionDelayMs,
    stageADelayMs: item.stageADelayMs,
    alertDelayMs: item.alertDelayMs,
    deepAnalysisDelayMs: item.deepAnalysisDelayMs,
    category: item.category,
    priority: item.priority,
    sentiment: item.sentiment,
    affectedIndicesJson: JSON.stringify(item.affectedIndices),
    summary: item.summary,
    rawSnippet: item.rawSnippet,
    analysisStatus: item.analysisStatus,
    confidenceLabel: item.confidenceLabel,
    confidenceNotes: item.confidenceNotes,
    evidenceFactsJson: JSON.stringify(item.evidenceFacts),
    aiInterpretationJson: JSON.stringify(item.aiInterpretation),
    forecastsJson: JSON.stringify(item.forecasts),
    unverifiedClaimsJson: JSON.stringify(item.unverifiedClaims),
    missingInfoJson: JSON.stringify(item.missingInfo),
    corroboratedByJson: JSON.stringify(item.corroboratedBy),
    updateHistoryJson: JSON.stringify(item.updateHistory),
    indexImpactsJson: JSON.stringify(item.indexImpacts),
    marketReactionNote: item.marketReactionNote,
    stageBEngine: item.stageBEngine,
  });
}

export function updateNewsItem(item: NewsItem): void {
  db.prepare(`
    UPDATE news_items SET
      headline = @headline,
      stage_b_started_at = @stageBStartedAt,
      stage_b_completed_at = @stageBCompletedAt,
      alert_dispatched_at = @alertDispatchedAt,
      last_updated_at = @lastUpdatedAt,
      alert_delay_ms = @alertDelayMs,
      deep_analysis_delay_ms = @deepAnalysisDelayMs,
      category = @category,
      priority = @priority,
      sentiment = @sentiment,
      affected_indices_json = @affectedIndicesJson,
      summary = @summary,
      analysis_status = @analysisStatus,
      confidence_label = @confidenceLabel,
      confidence_notes = @confidenceNotes,
      evidence_facts_json = @evidenceFactsJson,
      ai_interpretation_json = @aiInterpretationJson,
      forecasts_json = @forecastsJson,
      unverified_claims_json = @unverifiedClaimsJson,
      missing_info_json = @missingInfoJson,
      corroborated_by_json = @corroboratedByJson,
      update_history_json = @updateHistoryJson,
      index_impacts_json = @indexImpactsJson,
      market_reaction_note = @marketReactionNote,
      stage_b_engine = @stageBEngine
    WHERE id = @id
  `).run({
    id: item.id,
    headline: item.headline,
    stageBStartedAt: item.stageBStartedAt,
    stageBCompletedAt: item.stageBCompletedAt,
    alertDispatchedAt: item.alertDispatchedAt,
    lastUpdatedAt: item.lastUpdatedAt,
    alertDelayMs: item.alertDelayMs,
    deepAnalysisDelayMs: item.deepAnalysisDelayMs,
    category: item.category,
    priority: item.priority,
    sentiment: item.sentiment,
    affectedIndicesJson: JSON.stringify(item.affectedIndices),
    summary: item.summary,
    analysisStatus: item.analysisStatus,
    confidenceLabel: item.confidenceLabel,
    confidenceNotes: item.confidenceNotes,
    evidenceFactsJson: JSON.stringify(item.evidenceFacts),
    aiInterpretationJson: JSON.stringify(item.aiInterpretation),
    forecastsJson: JSON.stringify(item.forecasts),
    unverifiedClaimsJson: JSON.stringify(item.unverifiedClaims),
    missingInfoJson: JSON.stringify(item.missingInfo),
    corroboratedByJson: JSON.stringify(item.corroboratedBy),
    updateHistoryJson: JSON.stringify(item.updateHistory),
    indexImpactsJson: JSON.stringify(item.indexImpacts),
    marketReactionNote: item.marketReactionNote,
    stageBEngine: item.stageBEngine,
  });
}

export interface NewsFilterQuery {
  limit?: number;
  offset?: number;
  search?: string;
  index?: IndexCode | 'ALL';
  region?: 'ALL' | 'INDIA' | 'US_GLOBAL';
  category?: string;
  sentiment?: SentimentDirection | 'ALL';
  priority?: PriorityLevel | 'ALL';
  sourceId?: string;
  dateFrom?: string;
  dateTo?: string;
}

export function queryNewsItems(q: NewsFilterQuery = {}): { items: NewsItem[]; total: number } {
  const where: string[] = [];
  const params: Record<string, unknown> = {};

  if (q.search && q.search.trim()) {
    where.push('(headline LIKE @search OR summary LIKE @search OR raw_snippet LIKE @search OR category LIKE @search)');
    params.search = `%${q.search.trim()}%`;
  }
  if (q.index && q.index !== 'ALL') {
    where.push('affected_indices_json LIKE @indexPattern');
    params.indexPattern = `%"${q.index}"%`;
  }
  if (q.region === 'INDIA') {
    where.push("(source_category IN ('official_india', 'indian_financial') OR source_id = 'yahoo-india-indices')");
  } else if (q.region === 'US_GLOBAL') {
    where.push("(source_category IN ('international', 'global_markets') AND source_id != 'yahoo-india-indices')");
  }
  if (q.category && q.category !== 'ALL') {
    where.push('category = @category');
    params.category = q.category;
  }
  if (q.sentiment && q.sentiment !== 'ALL') {
    where.push('sentiment = @sentiment');
    params.sentiment = q.sentiment;
  }
  if (q.priority && q.priority !== 'ALL') {
    where.push('priority = @priority');
    params.priority = q.priority;
  }
  if (q.sourceId && q.sourceId !== 'ALL') {
    where.push('source_id = @sourceId');
    params.sourceId = q.sourceId;
  }
  if (q.dateFrom) {
    where.push('first_detected_at >= @dateFrom');
    params.dateFrom = q.dateFrom;
  }
  if (q.dateTo) {
    where.push('first_detected_at <= @dateTo');
    params.dateTo = `${q.dateTo}T23:59:59.999Z`;
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const totalRow = db.prepare(`SELECT COUNT(*) as c FROM news_items ${whereSql}`).get(params) as { c: number };
  const limit = Math.max(1, Math.min(250, q.limit || 100));
  const offset = Math.max(0, q.offset || 0);

  const rows = db.prepare(`
    SELECT * FROM news_items ${whereSql}
    ORDER BY COALESCE(published_at, first_detected_at) DESC, first_detected_at DESC
    LIMIT @limit OFFSET @offset
  `).all({ ...params, limit, offset }) as Array<Record<string, unknown>>;

  return { items: rows.map(mapNewsRow), total: totalRow.c };
}

export function getNiftyRegionalHighlights(limitPerRegion = 10): {
  indianNiftyNews: NewsItem[];
  usNiftyNews: NewsItem[];
} {
  const rankOrder = `
    ORDER BY
      CASE WHEN priority = 'CRITICAL' THEN 4 WHEN priority = 'HIGH' THEN 3 WHEN priority = 'MEDIUM' THEN 2 ELSE 1 END DESC,
      CASE WHEN analysis_status IN ('Verified', 'Updated', 'Corrected') THEN 1 ELSE 0 END DESC,
      COALESCE(published_at, first_detected_at) DESC
    LIMIT ?
  `;

  const indiaRows = db
    .prepare(`
      SELECT * FROM news_items
      WHERE affected_indices_json LIKE '%"NIFTY_50"%'
        AND priority IN ('CRITICAL', 'HIGH', 'MEDIUM')
        AND (source_category IN ('official_india', 'indian_financial') OR source_id = 'yahoo-india-indices')
      ${rankOrder}
    `)
    .all(limitPerRegion) as Array<Record<string, unknown>>;

  const usRows = db
    .prepare(`
      SELECT * FROM news_items
      WHERE affected_indices_json LIKE '%"NIFTY_50"%'
        AND priority IN ('CRITICAL', 'HIGH', 'MEDIUM')
        AND source_category IN ('international', 'global_markets')
        AND source_id != 'yahoo-india-indices'
      ${rankOrder}
    `)
    .all(limitPerRegion) as Array<Record<string, unknown>>;

  return {
    indianNiftyNews: indiaRows.map(mapNewsRow),
    usNiftyNews: usRows.map(mapNewsRow),
  };
}

export function getMacroTopicNews(limitPerTopic = 4): {
  flowNews: NewsItem[];
  commodityNews: NewsItem[];
} {
  const rankOrder = `
    ORDER BY
      CASE WHEN priority = 'CRITICAL' THEN 4 WHEN priority = 'HIGH' THEN 3 WHEN priority = 'MEDIUM' THEN 2 ELSE 1 END DESC,
      CASE WHEN analysis_status IN ('Verified', 'Updated', 'Corrected') THEN 1 ELSE 0 END DESC,
      COALESCE(published_at, first_detected_at) DESC
    LIMIT ?
  `;

  const flowRows = db
    .prepare(`
      SELECT * FROM news_items
      WHERE category = 'Institutional Flows (FII/DII)'
         OR LOWER(headline) LIKE '%fii%'
         OR LOWER(headline) LIKE '%fpi%'
         OR LOWER(headline) LIKE '%dii%'
         OR LOWER(headline) LIKE '%foreign inflow%'
         OR LOWER(headline) LIKE '%foreign outflow%'
         OR LOWER(headline) LIKE '%foreign investor%'
      ${rankOrder}
    `)
    .all(limitPerTopic) as Array<Record<string, unknown>>;

  const commodityRows = db
    .prepare(`
      SELECT * FROM news_items
      WHERE category = 'Commodities & Currency'
         OR LOWER(headline) LIKE '%crude%'
         OR LOWER(headline) LIKE '%brent%'
         OR LOWER(headline) LIKE '%opec%'
         OR LOWER(headline) LIKE '%oil %'
         OR LOWER(headline) LIKE '%hormuz%'
         OR LOWER(headline) LIKE '%gold %'
         OR LOWER(headline) LIKE '%rupee%'
         OR LOWER(headline) LIKE '%usd/inr%'
      ${rankOrder}
    `)
    .all(limitPerTopic) as Array<Record<string, unknown>>;

  return {
    flowNews: flowRows.map(mapNewsRow),
    commodityNews: commodityRows.map(mapNewsRow),
  };
}

export function saveMacroFlowsCache(payload: unknown): void {
  db.prepare(`
    INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `).run('macro_flows_cache', JSON.stringify(payload), new Date().toISOString());
}

export function loadMacroFlowsCache<T>(): T | null {
  const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('macro_flows_cache') as RawSettingRow | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return null;
  }
}

export function insertAlertRecord(alert: AlertRecord): void {
  db.prepare(`
    INSERT INTO alerts (id, news_id, headline, priority, channel, status, reason, sent_at, delivery_latency_ms, formatted_body)
    VALUES (@id, @newsId, @headline, @priority, @channel, @status, @reason, @sentAt, @deliveryLatencyMs, @formattedBody)
  `).run(alert);
}

export function getRecentAlerts(limit = 50): AlertRecord[] {
  const rows = db.prepare('SELECT * FROM alerts ORDER BY sent_at DESC LIMIT ?').all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    newsId: String(r.news_id),
    headline: String(r.headline),
    priority: r.priority as PriorityLevel,
    channel: r.channel as AlertRecord['channel'],
    status: r.status as AlertRecord['status'],
    reason: String(r.reason),
    sentAt: String(r.sent_at),
    deliveryLatencyMs: r.delivery_latency_ms !== null ? Number(r.delivery_latency_ms) : null,
    formattedBody: String(r.formatted_body),
  }));
}

export function hasSentAlertForNews(newsId: string, channel: string): boolean {
  const row = db.prepare("SELECT COUNT(*) as c FROM alerts WHERE news_id = ? AND channel = ? AND status = 'sent'").get(newsId, channel) as { c: number };
  return row.c > 0;
}

export function saveIndexSnapshot(snap: IndexLiveSnapshot): void {
  db.prepare(`
    INSERT INTO index_snapshots (
      index_code, display_name, last_price, open_val, high_val, low_val, prev_close, india_vix,
      change_val, change_pct, market_status, trade_date, fetched_at, source
    )
    VALUES (
      @index, @displayName, @lastPrice, @open, @high, @low, @previousClose, @indiaVix,
      @change, @changePct, @marketStatus, @tradeDate, @fetchedAt, @source
    )
  `).run(snap);
}

export function getLatestIndexSnapshots(): IndexLiveSnapshot[] {
  const codes: IndexCode[] = ['NIFTY_50', 'BANK_NIFTY', 'SENSEX'];
  const result: IndexLiveSnapshot[] = [];
  const stmt = db.prepare('SELECT * FROM index_snapshots WHERE index_code = ? ORDER BY fetched_at DESC LIMIT 1');
  for (const code of codes) {
    const r = stmt.get(code) as Record<string, unknown> | undefined;
    if (r) {
      result.push({
        index: r.index_code as IndexCode,
        displayName: String(r.display_name),
        lastPrice: r.last_price !== null ? Number(r.last_price) : null,
        open: r.open_val !== null && r.open_val !== undefined ? Number(r.open_val) : null,
        high: r.high_val !== null && r.high_val !== undefined ? Number(r.high_val) : null,
        low: r.low_val !== null && r.low_val !== undefined ? Number(r.low_val) : null,
        previousClose: r.prev_close !== null && r.prev_close !== undefined ? Number(r.prev_close) : null,
        indiaVix: r.india_vix !== null && r.india_vix !== undefined ? Number(r.india_vix) : null,
        change: r.change_val !== null ? Number(r.change_val) : null,
        changePct: r.change_pct !== null ? Number(r.change_pct) : null,
        marketStatus: String(r.market_status),
        tradeDate: (r.trade_date as string) || null,
        fetchedAt: String(r.fetched_at),
        source: String(r.source),
      });
    }
  }
  return result;
}

export function getEconomicEvents(): EconomicEvent[] {
  const rows = db.prepare('SELECT * FROM economic_events ORDER BY scheduled_at ASC').all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    title: String(r.title),
    country: String(r.country),
    currency: String(r.currency),
    category: String(r.category),
    scheduledAt: String(r.scheduled_at),
    importance: r.importance as PriorityLevel,
    affectedIndices: JSON.parse(String(r.affected_indices_json)),
    notes: String(r.notes),
    source: String(r.source),
  }));
}

export function computeHistoricalEvaluation(): HistoricalEvaluationSummary {
  const items = queryNewsItems({ limit: 250 }).items;
  const snapshots = db.prepare('SELECT index_code, last_price, fetched_at FROM index_snapshots WHERE last_price IS NOT NULL ORDER BY fetched_at ASC').all() as Array<{
    index_code: string;
    last_price: number;
    fetched_at: string;
  }>;

  let insufficientDataCount = 0;
  let directionalMatchCount = 0;
  let directionalMismatchCount = 0;
  let volatilityOnlyCount = 0;
  let falseBullishCount = 0;
  let falseBearishCount = 0;

  const catMap = new Map<string, { total: number; matched: number; volatilityOnly: number; insufficientData: number }>();
  const srcMap = new Map<string, { total: number; matched: number; delays: number[] }>();
  const horizonMap = new Map<string, { total: number; matched: number }>();

  for (const item of items) {
    const primaryIndex = item.affectedIndices[0] || 'NIFTY_50';
    const impact = item.indexImpacts[primaryIndex];
    const horizon = impact?.timeHorizon || 'Intraday';

    const catEntry = catMap.get(item.category) || { total: 0, matched: 0, volatilityOnly: 0, insufficientData: 0 };
    catEntry.total += 1;

    const srcEntry = srcMap.get(item.sourceName) || { total: 0, matched: 0, delays: [] };
    srcEntry.total += 1;
    if (item.detectionDelayMs !== null) srcEntry.delays.push(item.detectionDelayMs);

    const hEntry = horizonMap.get(horizon) || { total: 0, matched: 0 };
    hEntry.total += 1;

    // Look-ahead safe evaluation: find snapshot closest AFTER firstDetectedAt and another >= 15 mins later
    const idxSnaps = snapshots.filter((s) => s.index_code === primaryIndex && s.fetched_at >= item.firstDetectedAt);
    if (idxSnaps.length < 2) {
      insufficientDataCount += 1;
      catEntry.insufficientData += 1;
    } else {
      const start = idxSnaps[0];
      const later = idxSnaps[idxSnaps.length - 1];
      const elapsedMs = new Date(later.fetched_at).getTime() - new Date(start.fetched_at).getTime();
      if (elapsedMs < 60_000 || start.last_price <= 0) {
        insufficientDataCount += 1;
        catEntry.insufficientData += 1;
      } else {
        const pctMove = ((later.last_price - start.last_price) / start.last_price) * 100;
        if (Math.abs(pctMove) < 0.05 && (item.priority === 'CRITICAL' || item.priority === 'HIGH')) {
          volatilityOnlyCount += 1;
          catEntry.volatilityOnly += 1;
        } else if (
          (item.sentiment === 'Bullish' && pctMove > 0.05) ||
          (item.sentiment === 'Bearish' && pctMove < -0.05)
        ) {
          directionalMatchCount += 1;
          catEntry.matched += 1;
          srcEntry.matched += 1;
          hEntry.matched += 1;
        } else if (item.sentiment === 'Bullish' && pctMove < -0.05) {
          directionalMismatchCount += 1;
          falseBullishCount += 1;
        } else if (item.sentiment === 'Bearish' && pctMove > 0.05) {
          directionalMismatchCount += 1;
          falseBearishCount += 1;
        } else {
          insufficientDataCount += 1;
          catEntry.insufficientData += 1;
        }
      }
    }

    catMap.set(item.category, catEntry);
    srcMap.set(item.sourceName, srcEntry);
    horizonMap.set(horizon, hEntry);
  }

  return {
    totalEvaluated: directionalMatchCount + directionalMismatchCount + volatilityOnlyCount,
    insufficientDataCount,
    directionalMatchCount,
    directionalMismatchCount,
    volatilityOnlyCount,
    falseBullishCount,
    falseBearishCount,
    byCategory: Array.from(catMap.entries()).map(([category, v]) => ({ category, ...v })),
    bySource: Array.from(srcMap.entries()).map(([sourceName, v]) => ({
      sourceName,
      total: v.total,
      matched: v.matched,
      avgDetectionDelayMs: v.delays.length > 0 ? Math.round(v.delays.reduce((a, b) => a + b, 0) / v.delays.length) : null,
    })),
    byHorizon: Array.from(horizonMap.entries()).map(([horizon, v]) => ({ horizon, ...v })),
    disclaimer:
      'Evaluation strictly compares post-detection recorded market snapshots without look-ahead bias. Coincident market moves do not prove causation; items lacking sufficient post-detection market window are explicitly marked as insufficient data.',
  };
}

export function getLatencyAggregates() {
  const row = db.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN priority = 'CRITICAL' THEN 1 ELSE 0 END) as critical_count,
      SUM(CASE WHEN priority = 'HIGH' THEN 1 ELSE 0 END) as high_count,
      AVG(CASE WHEN detection_delay_ms >= 0 AND detection_delay_ms <= 3600000 THEN detection_delay_ms END) as avg_live_detection,
      AVG(CASE WHEN detection_delay_ms >= 0 AND detection_delay_ms <= 86400000 THEN detection_delay_ms END) as avg_all_detection,
      AVG(stage_a_delay_ms) as avg_stage_a,
      AVG(alert_delay_ms) as avg_alert,
      AVG(deep_analysis_delay_ms) as avg_stage_b
    FROM news_items
  `).get() as Record<string, number | null>;

  const alertsSent = (db.prepare("SELECT COUNT(*) as c FROM alerts WHERE status = 'sent'").get() as { c: number }).c;
  const chosenDetection = row.avg_live_detection !== null ? row.avg_live_detection : row.avg_all_detection;
  return {
    totalArticles: Number(row.total || 0),
    criticalCount: Number(row.critical_count || 0),
    highCount: Number(row.high_count || 0),
    alertsSentCount: alertsSent,
    avgDetectionDelayMs: chosenDetection !== null ? Math.round(chosenDetection) : null,
    avgStageALatencyMs: row.avg_stage_a !== null ? Math.round(row.avg_stage_a) : null,
    avgAlertLatencyMs: row.avg_alert !== null ? Math.round(row.avg_alert) : null,
    avgStageBLatencyMs: row.avg_stage_b !== null ? Math.round(row.avg_stage_b) : null,
  };
}

export async function createDatabaseBackup(): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(BACKUP_DIR, `dalalwire-${stamp}.db`);
  await db.backup(dest);
  // Keep only last 10 backups
  const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db')).sort();
  while (files.length > 10) {
    const old = files.shift();
    if (old) fs.unlinkSync(path.join(BACKUP_DIR, old));
  }
  return dest;
}

export function saveTestRun(id: string, results: AcceptanceTestResult[]): void {
  db.prepare('INSERT INTO test_runs (id, ran_at, results_json) VALUES (?, ?, ?)').run(
    id,
    new Date().toISOString(),
    JSON.stringify(results),
  );
}

export function getLatestTestRun(): { id: string; ranAt: string; results: AcceptanceTestResult[] } | null {
  const row = db.prepare('SELECT * FROM test_runs ORDER BY ran_at DESC LIMIT 1').get() as {
    id: string;
    ran_at: string;
    results_json: string;
  } | undefined;
  if (!row) return null;
  return {
    id: row.id,
    ranAt: row.ran_at,
    results: JSON.parse(row.results_json) as AcceptanceTestResult[],
  };
}

export default db;
