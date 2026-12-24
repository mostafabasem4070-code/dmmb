import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ensureDataDir } from './cookies.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const LOGS_FILE = path.join(DATA_DIR, 'logs.json');
const MAX_LOGS = 400;

let memoryLogs = [];
let loaded = false;

function loadLogs() {
  if (loaded) return;
  loaded = true;
  try {
    ensureDataDir();
    if (fs.existsSync(LOGS_FILE)) {
      const raw = fs.readFileSync(LOGS_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        memoryLogs = parsed.slice(0, MAX_LOGS);
      }
    }
  } catch {
    memoryLogs = [];
  }
}

function persistLogs() {
  try {
    ensureDataDir();
    fs.writeFileSync(LOGS_FILE, JSON.stringify(memoryLogs, null, 2), 'utf8');
  } catch {
    // Do not crash server if log persistence fails
  }
}

function safeSerializeDetails(details) {
  if (details === undefined || details === null) return null;
  if (typeof details === 'string') return details.slice(0, 2000);
  try {
    return JSON.parse(JSON.stringify(details));
  } catch {
    return String(details).slice(0, 2000);
  }
}

/**
 * Adds a structured log entry (persisted in data/logs.json so it survives restarts inside Coolify volume)
 */
export function addLog({
  level = 'info',
  source = 'system',
  message = '',
  url = null,
  mode = null,
  platform = null,
  statusCode = null,
  ip = null,
  details = null,
}) {
  loadLogs();
  const entry = {
    id: crypto.randomBytes(6).toString('hex'),
    timestamp: new Date().toISOString(),
    level, // 'error' | 'warn' | 'info'
    source,
    message: String(message || ''),
    url: url ? String(url).slice(0, 500) : null,
    mode: mode || null,
    platform: platform || null,
    statusCode: statusCode || null,
    ip: ip || null,
    details: safeSerializeDetails(details),
  };

  memoryLogs.unshift(entry);
  if (memoryLogs.length > MAX_LOGS) {
    memoryLogs = memoryLogs.slice(0, MAX_LOGS);
  }
  persistLogs();
  return entry;
}

export function logError(source, message, meta = {}) {
  console.error(`[${source}] ${message}`, meta?.details ? JSON.stringify(meta.details).slice(0, 300) : '');
  return addLog({ level: 'error', source, message, ...meta });
}

export function logWarn(source, message, meta = {}) {
  console.warn(`[${source}] ${message}`);
  return addLog({ level: 'warn', source, message, ...meta });
}

export function logInfo(source, message, meta = {}) {
  return addLog({ level: 'info', source, message, ...meta });
}

export function getLogs({ level = 'all', search = '', limit = 150 } = {}) {
  loadLogs();
  let items = memoryLogs;

  if (level && level !== 'all') {
    items = items.filter((l) => l.level === level);
  }

  const q = String(search || '').trim().toLowerCase();
  if (q) {
    items = items.filter((l) => {
      const haystack = [
        l.source,
        l.message,
        l.url,
        l.platform,
        l.mode,
        l.details ? JSON.stringify(l.details) : '',
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }

  const stats = {
    total: memoryLogs.length,
    errors: memoryLogs.filter((l) => l.level === 'error').length,
    warnings: memoryLogs.filter((l) => l.level === 'warn').length,
    info: memoryLogs.filter((l) => l.level === 'info').length,
  };

  return {
    stats,
    logs: items.slice(0, Math.min(Math.max(Number(limit) || 150, 1), MAX_LOGS)),
  };
}

export function clearLogs() {
  loadLogs();
  memoryLogs = [];
  persistLogs();
}
