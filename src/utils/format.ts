import type { IndexCode, PriorityLevel, SentimentDirection, SourceStatus } from '../types';

export function formatIstTime(iso: string | null): string {
  if (!iso) return 'Unavailable';
  try {
    return (
      new Date(iso).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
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

export function formatIstShort(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return '—';
  }
}

export function formatLatency(ms: number | null): string {
  if (ms === null || ms < 0) return 'Unavailable';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return `${mins}m ${secs}s`;
}

export function formatIndexLabel(code: IndexCode): string {
  if (code === 'NIFTY_50') return 'NIFTY 50';
  if (code === 'BANK_NIFTY') return 'BANK NIFTY';
  return 'SENSEX';
}

export function priorityTextClass(p: PriorityLevel): string {
  switch (p) {
    case 'CRITICAL':
      return 'text-red-700 dark:text-red-400 font-semibold';
    case 'HIGH':
      return 'text-amber-700 dark:text-amber-400 font-semibold';
    case 'MEDIUM':
      return 'text-blue-700 dark:text-blue-400 font-medium';
    default:
      return 'text-slate-500 dark:text-slate-400 font-normal';
  }
}

export function sentimentTextClass(s: SentimentDirection): string {
  switch (s) {
    case 'Bullish':
      return 'text-emerald-700 dark:text-emerald-400 font-medium';
    case 'Bearish':
      return 'text-red-700 dark:text-red-400 font-medium';
    case 'Mixed':
      return 'text-amber-700 dark:text-amber-400 font-medium';
    default:
      return 'text-slate-600 dark:text-slate-400 font-normal';
  }
}

export function sourceStatusTextClass(status: SourceStatus): string {
  switch (status) {
    case 'healthy':
      return 'text-emerald-700 dark:text-emerald-400 font-medium';
    case 'degraded':
      return 'text-amber-700 dark:text-amber-400 font-medium';
    case 'failed':
      return 'text-red-700 dark:text-red-400 font-medium';
    default:
      return 'text-slate-500 dark:text-slate-400';
  }
}

export function safeExternalUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return '#';
  } catch {
    return '#';
  }
}
