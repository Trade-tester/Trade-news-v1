import crypto from 'crypto';
import {
  getInternalAlertSettings,
  hasSentAlertForNews,
  insertAlertRecord,
  updateNewsItem,
} from './db.js';
import type { AlertRecord, IndexCode, NewsItem, PriorityLevel } from './types.js';

const PRIORITY_RANK: Record<PriorityLevel, number> = {
  CRITICAL: 4,
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
};

let lastWebhookDispatchMs = 0;

function formatIst(iso: string | null): string {
  if (!iso) return 'Unavailable';
  try {
    return (
      new Date(iso).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }) + ' IST'
    );
  } catch {
    return iso;
  }
}

function formatDelay(ms: number | null): string {
  if (ms === null || ms < 0) return 'Unavailable (missing/unreliable source timestamp)';
  if (ms < 1000) return `${ms}ms`;
  const sec = (ms / 1000).toFixed(1);
  return `${sec}s`;
}

function isWithinQuietHoursIst(startHHMM: string, endHHMM: string): boolean {
  const nowIst = new Date().toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  if (startHHMM <= endHHMM) {
    return nowIst >= startHHMM && nowIst <= endHHMM;
  }
  return nowIst >= startHHMM || nowIst <= endHHMM;
}

export function formatAlertMessage(item: NewsItem, isUpdate = false): string {
  const prefix = isUpdate ? `NEWS UPDATE (${item.analysisStatus.toUpperCase()})` : 'NEWS ALERT';
  const indicesLabel = item.affectedIndices.map((idx) => idx.replace('_', ' ')).join(' / ');
  const primaryIdx: IndexCode = item.affectedIndices[0] || 'NIFTY_50';
  const primaryImpact = item.indexImpacts[primaryIdx];

  return [
    `${prefix} — ${item.priority}`,
    '',
    `Headline: ${item.headline}`,
    `Source: ${item.sourceName}`,
    `Original publication time: ${item.publishedAtReliable ? formatIst(item.publishedAt) : 'Unavailable / Approximate'}`,
    `Time detected: ${formatIst(item.firstDetectedAt)}`,
    `Detection delay: ${formatDelay(item.detectionDelayMs)}`,
    '',
    `Affected index: ${indicesLabel}`,
    `Initial sentiment: ${item.sentiment}`,
    `Potential market impact: ${primaryImpact.volatilityImpact} volatility (${primaryImpact.direction})`,
    `Expected time horizon: ${primaryImpact.timeHorizon}`,
    `Why this matters: ${primaryImpact.transmissionMechanism}`,
    `AI confidence: ${item.confidenceLabel} — ${item.confidenceNotes}`,
    `Original source link: ${item.url}`,
    `Analysis status: ${item.analysisStatus}`,
  ].join('\n');
}

export async function dispatchAlertsForNews(
  item: NewsItem,
  options: { isUpdate?: boolean; broadcastFn?: (event: string, payload: unknown) => void } = {},
): Promise<void> {
  const settings = getInternalAlertSettings();
  const isUpdate = Boolean(options.isUpdate);

  const minRank = PRIORITY_RANK[settings.minPriority];
  const itemRank = PRIORITY_RANK[item.priority];

  const indexMatched = item.affectedIndices.some((idx) => settings.indexPreferences.includes(idx));
  const shouldAlert = itemRank >= minRank && indexMatched;

  if (!shouldAlert) return;

  const formattedBody = formatAlertMessage(item, isUpdate);
  const inQuietHours =
    settings.quietHoursEnabled &&
    isWithinQuietHoursIst(settings.quietStartIst, settings.quietEndIst) &&
    !(settings.allowCriticalInQuietHours && item.priority === 'CRITICAL');

  const alreadyDashboard = !isUpdate && hasSentAlertForNews(item.id, 'dashboard');
  if (!alreadyDashboard) {
    const nowIso = new Date().toISOString();
    const deliveryLatencyMs = Math.max(1, Date.now() - new Date(item.firstDetectedAt).getTime());
    const dashRecord: AlertRecord = {
      id: `al_${crypto.randomUUID().slice(0, 12)}`,
      newsId: item.id,
      headline: item.headline,
      priority: item.priority,
      channel: 'dashboard',
      status: 'sent',
      reason: isUpdate ? `Material ${item.analysisStatus} update` : 'Met priority & index criteria',
      sentAt: nowIso,
      deliveryLatencyMs,
      formattedBody,
    };
    insertAlertRecord(dashRecord);

    if (!item.alertDispatchedAt) {
      item.alertDispatchedAt = nowIso;
      item.alertDelayMs = deliveryLatencyMs;
      updateNewsItem(item);
    }

    if (options.broadcastFn) {
      options.broadcastFn('news:alert', {
        alert: dashRecord,
        news: item,
        desktopNotification: settings.desktopNotificationsEnabled && !inQuietHours,
      });
    }
  }

  // Optional HTTPS Webhook forwarding
  if (!settings.webhookUrl || !settings.webhookUrl.startsWith('https://')) {
    return;
  }
  const alreadyWebhook = !isUpdate && hasSentAlertForNews(item.id, 'webhook');
  if (alreadyWebhook) return;

  if (inQuietHours) {
    insertAlertRecord({
      id: `al_${crypto.randomUUID().slice(0, 12)}`,
      newsId: item.id,
      headline: item.headline,
      priority: item.priority,
      channel: 'webhook',
      status: 'skipped',
      reason: 'Suppressed during configured IST quiet hours',
      sentAt: new Date().toISOString(),
      deliveryLatencyMs: null,
      formattedBody,
    });
    return;
  }

  const nowMs = Date.now();
  if (item.priority !== 'CRITICAL' && nowMs - lastWebhookDispatchMs < settings.minIntervalSec * 1000) {
    return;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(settings.webhookUrl, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: isUpdate ? 'news_update' : 'news_alert',
        priority: item.priority,
        headline: item.headline,
        affectedIndices: item.affectedIndices,
        sentiment: item.sentiment,
        formattedBody,
        url: item.url,
      }),
    });
    clearTimeout(timer);

    const deliveryLatencyMs = Math.max(1, Date.now() - new Date(item.firstDetectedAt).getTime());
    if (resp.ok) {
      lastWebhookDispatchMs = Date.now();
      insertAlertRecord({
        id: `al_${crypto.randomUUID().slice(0, 12)}`,
        newsId: item.id,
        headline: item.headline,
        priority: item.priority,
        channel: 'webhook',
        status: 'sent',
        reason: 'Delivered via HTTPS Webhook',
        sentAt: new Date().toISOString(),
        deliveryLatencyMs,
        formattedBody,
      });
    } else {
      insertAlertRecord({
        id: `al_${crypto.randomUUID().slice(0, 12)}`,
        newsId: item.id,
        headline: item.headline,
        priority: item.priority,
        channel: 'webhook',
        status: 'failed',
        reason: `Webhook HTTP ${resp.status}`,
        sentAt: new Date().toISOString(),
        deliveryLatencyMs,
        formattedBody,
      });
    }
  } catch (err) {
    insertAlertRecord({
      id: `al_${crypto.randomUUID().slice(0, 12)}`,
      newsId: item.id,
      headline: item.headline,
      priority: item.priority,
      channel: 'webhook',
      status: 'failed',
      reason: err instanceof Error ? err.message : 'Webhook network error',
      sentAt: new Date().toISOString(),
      deliveryLatencyMs: null,
      formattedBody,
    });
  }
}

export async function sendTestDashboardAlert(
  broadcastFn: (event: string, payload: unknown) => void,
): Promise<{ ok: boolean; detail: string }> {
  const settings = getInternalAlertSettings();
  const nowIso = new Date().toISOString();
  const formattedBody = [
    'DALALWIRE TEST ALERT — LIVE STREAM VERIFIED',
    '',
    `Timestamp: ${formatIst(nowIso)}`,
    `Configured Priority Floor: ${settings.minPriority}`,
    `Monitored Indices: ${settings.indexPreferences.map((i) => i.replace('_', ' ')).join(', ')}`,
    'Dashboard SSE & browser desktop notification pipeline active.',
  ].join('\n');

  const testAlert: AlertRecord = {
    id: `al_${crypto.randomUUID().slice(0, 12)}`,
    newsId: 'test-alert',
    headline: 'DalalWire Live Dashboard & Desktop Alert Verification',
    priority: 'HIGH',
    channel: 'dashboard',
    status: 'sent',
    reason: 'Manual test notification',
    sentAt: nowIso,
    deliveryLatencyMs: 1,
    formattedBody,
  };
  insertAlertRecord(testAlert);

  broadcastFn('news:alert', {
    alert: testAlert,
    desktopNotification: settings.desktopNotificationsEnabled,
    news: {
      id: 'test-alert',
      headline: testAlert.headline,
      sourceName: 'DalalWire System',
      priority: 'HIGH',
    },
  });

  return {
    ok: true,
    detail: settings.desktopNotificationsEnabled
      ? 'Test alert pushed to live SSE stream and browser desktop notifications.'
      : 'Test alert pushed to live SSE stream (browser desktop notifications disabled in settings).',
  };
}
