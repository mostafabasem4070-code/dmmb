import crypto from 'node:crypto';

const SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// In-memory active session tokens
const activeSessions = new Map();

// Periodically purge expired tokens
setInterval(() => {
  const now = Date.now();
  for (const [token, exp] of activeSessions.entries()) {
    if (exp <= now) activeSessions.delete(token);
  }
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

export function createAdminSession() {
  const raw = crypto.randomBytes(32).toString('hex');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(raw).digest('hex').slice(0, 16);
  const token = `${raw}.${sig}`;
  activeSessions.set(token, Date.now() + SESSION_TTL_MS);
  return { token, expiresInMs: SESSION_TTL_MS };
}

export function extractBearerToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  // Optional fallback via query or header
  if (req.headers['x-admin-token']) {
    return String(req.headers['x-admin-token']).trim();
  }
  return '';
}

export function isValidAdminToken(token) {
  if (!token) return false;
  const exp = activeSessions.get(token);
  if (!exp || exp <= Date.now()) {
    if (exp) activeSessions.delete(token);
    return false;
  }
  return true;
}

export function revokeAdminToken(token) {
  if (token) activeSessions.delete(token);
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
