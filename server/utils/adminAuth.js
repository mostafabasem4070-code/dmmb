import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureDataDir } from './cookies.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SESSIONS_FILE = path.join(DATA_DIR, 'admin_sessions.json');

const SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const SHORT_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours (without Remember Me)
const REMEMBER_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days (with Remember Me)

// Persistent session store (survives container restarts inside Coolify /app/data volume)
const activeSessions = new Map();
let sessionsLoaded = false;

function loadSessions() {
  if (sessionsLoaded) return;
  sessionsLoaded = true;
  try {
    ensureDataDir();
    if (fs.existsSync(SESSIONS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
      const now = Date.now();
      for (const [token, exp] of Object.entries(raw || {})) {
        if (typeof exp === 'number' && exp > now) {
          activeSessions.set(token, exp);
        }
      }
    }
  } catch {
    // Ignore corrupt sessions file
  }
}

function persistSessions() {
  try {
    ensureDataDir();
    const obj = {};
    const now = Date.now();
    for (const [token, exp] of activeSessions.entries()) {
      if (exp > now) obj[token] = exp;
    }
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify(obj), 'utf8');
  } catch {
    // Ignore disk write issues
  }
}

// Periodically purge expired tokens
setInterval(() => {
  loadSessions();
  const now = Date.now();
  let changed = false;
  for (const [token, exp] of activeSessions.entries()) {
    if (exp <= now) {
      activeSessions.delete(token);
      changed = true;
    }
  }
  if (changed) persistSessions();
}, 30 * 60 * 1000).unref?.();

export function isPasswordConfigured() {
  return Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim());
}

export function verifyAdminPassword(password) {
  const configured = process.env.ADMIN_PASSWORD;
  if (!configured || !configured.trim()) {
    // Allow passwordless login ONLY in local development
    return process.env.NODE_ENV !== 'production';
  }
  const input = String(password || '');
  const a = Buffer.from(input);
  const b = Buffer.from(configured);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createAdminSession({ rememberMe = false } = {}) {
  loadSessions();
  const ttlMs = rememberMe ? REMEMBER_TTL_MS : SHORT_TTL_MS;
  const raw = crypto.randomBytes(32).toString('hex');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(raw).digest('hex').slice(0, 16);
  const token = `${raw}.${sig}`;
  activeSessions.set(token, Date.now() + ttlMs);
  persistSessions();
  return { token, expiresInMs: ttlMs, rememberMe: Boolean(rememberMe) };
}

export function extractBearerToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  if (req.headers['x-admin-token']) {
    return String(req.headers['x-admin-token']).trim();
  }
  return '';
}

export function isValidAdminToken(token) {
  if (!token) return false;
  loadSessions();
  const exp = activeSessions.get(token);
  if (!exp || exp <= Date.now()) {
    if (exp) {
      activeSessions.delete(token);
      persistSessions();
    }
    return false;
  }
  return true;
}

export function revokeAdminToken(token) {
  if (!token) return;
  loadSessions();
  if (activeSessions.delete(token)) {
    persistSessions();
  }
}

/**
 * Express middleware protecting all /api/admin/* endpoints
 */
export function requireAdminAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (isValidAdminToken(token)) {
    return next();
  }

  return res.status(401).json({
    ok: false,
    error: 'انتهت جلسة الإدارة أو غير مصرح بالوصول. يرجى تسجيل الدخول من صفحة /admin.',
  });
}
