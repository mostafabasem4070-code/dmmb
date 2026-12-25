import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const COOKIES_FILE = path.join(DATA_DIR, 'cookies.txt');
const COOKIES_META_FILE = path.join(DATA_DIR, 'cookies_meta.json');

export const SUPPORTED_PLATFORMS = ['facebook', 'instagram', 'youtube', 'tiktok', 'twitter'];

const PLATFORM_LABELS = {
  facebook: 'فيسبوك',
  instagram: 'انستجرام',
  youtube: 'يوتيوب',
  tiktok: 'تيك توك',
  twitter: 'تويتر / X',
};

const PLATFORM_KEY_SPECS = {
  facebook: {
    requiredAll: ['c_user', 'xs'],
    requiredAny: [],
    tracked: ['c_user', 'xs', 'datr', 'fr', 'sb'],
    rotating: [],
  },
  instagram: {
    requiredAll: ['sessionid'],
    requiredAny: [],
    tracked: ['sessionid', 'ds_user_id', 'csrftoken', 'mid', 'rur'],
    rotating: [],
  },
  youtube: {
    requiredAll: [],
    requiredAny: ['LOGIN_INFO', 'SID', '__Secure-1PSID', '__Secure-3PSID'],
    tracked: [
      'LOGIN_INFO',
      'SID',
      'SAPISID',
      '__Secure-1PSID',
      '__Secure-3PSID',
      '__Secure-1PSIDTS',
      '__Secure-3PSIDTS',
      'HSID',
      'APISID',
    ],
    rotating: ['__Secure-1PSIDTS', '__Secure-3PSIDTS'],
  },
  tiktok: {
    requiredAll: [],
    requiredAny: ['sessionid', 'sid_tt'],
    tracked: ['sessionid', 'sid_tt', 'ttwid', 'msToken', 'csrf_session_id'],
    rotating: [],
  },
  twitter: {
    requiredAll: ['auth_token'],
    requiredAny: [],
    tracked: ['auth_token', 'ct0', 'twid'],
    rotating: [],
  },
};

const SEVEN_DAYS_SEC = 7 * 24 * 3600;
const FORTY_EIGHT_HOURS_SEC = 48 * 3600;

export function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readCookiesMeta() {
  try {
    if (!fs.existsSync(COOKIES_META_FILE)) {
      return { uploadedAt: {}, lastCheck: {} };
    }
    const parsed = JSON.parse(fs.readFileSync(COOKIES_META_FILE, 'utf8'));
    return {
      uploadedAt: parsed?.uploadedAt && typeof parsed.uploadedAt === 'object' ? parsed.uploadedAt : {},
      lastCheck: parsed?.lastCheck && typeof parsed.lastCheck === 'object' ? parsed.lastCheck : {},
    };
  } catch {
    return { uploadedAt: {}, lastCheck: {} };
  }
}

function writeCookiesMeta(meta) {
  ensureDataDir();
  fs.writeFileSync(COOKIES_META_FILE, JSON.stringify(meta, null, 2), 'utf8');
}

export function getCookiesFilePath() {
  ensureDataDir();
  if (fs.existsSync(COOKIES_FILE)) {
    const stat = fs.statSync(COOKIES_FILE);
    if (stat.size > 20) return COOKIES_FILE;
  }
  return null;
}

export function detectPlatformGroup(domain) {
  const d = String(domain || '').toLowerCase();
  if (d.includes('instagram')) return 'instagram';
  if (d.includes('facebook') || d.includes('fb.com') || d.includes('fbcdn')) return 'facebook';
  if (d.includes('youtube') || d.includes('google.com') || d.includes('youtu.be')) return 'youtube';
  if (d.includes('tiktok')) return 'tiktok';
  if (d.includes('twitter') || d === 'x.com' || d.endsWith('.x.com')) return 'twitter';
  return null;
}

function normalizeExpiryUnix(rawVal) {
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num <= 0) return 0;
  // Handle millisecond timestamps if a tool ever exports them
  if (num > 1e12) return Math.floor(num / 1000);
  return Math.floor(num);
}

/**
 * Parses either Netscape cookies.txt format OR Cookie-Editor JSON array format.
 * Only extracts cookies belonging to supported social media platforms (privacy-safe!).
 * Returns a Map<key, record> where record includes rawLine and parsed metadata.
 */
function parseAnyCookiesDetailed(rawText) {
  const entries = new Map();
  if (!rawText || !rawText.trim()) return entries;

  const trimmedAll = rawText.trim();

  // 1. JSON array (e.g., Cookie-Editor extension)
  if (trimmedAll.startsWith('[') || trimmedAll.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmedAll);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.cookies) ? parsed.cookies : [];
      for (const c of list) {
        const domain = String(c.domain || '').trim();
        const name = String(c.name || '').trim();
        const value = String(c.value ?? '');
        const group = detectPlatformGroup(domain);
        if (!group || !name) continue;

        const includeSub = domain.startsWith('.') ? 'TRUE' : 'FALSE';
        const cookiePath = String(c.path || '/').trim() || '/';
        const secure = c.secure ? 'TRUE' : 'FALSE';
        const expires = c.expirationDate ? normalizeExpiryUnix(c.expirationDate) : 0;
        const isHttpOnly = Boolean(c.httpOnly);
        const prefix = isHttpOnly ? '#HttpOnly_' : '';
        const rawLine = `${prefix}${domain}\t${includeSub}\t${cookiePath}\t${secure}\t${expires}\t${name}\t${value}`;
        const key = `${domain.toLowerCase()}|${cookiePath}|${name}`;
        entries.set(key, {
          key,
          group,
          domain,
          path: cookiePath,
          secure: Boolean(c.secure),
          expires,
          name,
          value,
          isHttpOnly,
          rawLine,
        });
      }
      if (entries.size > 0) return entries;
    } catch {
      // Fall through to Netscape parser
    }
  }

  // 2. Netscape HTTP Cookie File parser
  for (const line of rawText.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || (trimmed.startsWith('#') && !trimmed.startsWith('#HttpOnly_'))) continue;
    const isHttpOnly = trimmed.startsWith('#HttpOnly_');
    const cleanLine = trimmed.replace(/^#HttpOnly_/, '');
    const parts = cleanLine.split('\t');
    if (parts.length >= 7) {
      const domain = parts[0].trim();
      const group = detectPlatformGroup(domain);
      const cookiePath = parts[2].trim() || '/';
      const secure = parts[3].trim().toUpperCase() === 'TRUE';
      const expires = normalizeExpiryUnix(parts[4].trim());
      const name = parts[5].trim();
      const value = parts[6];
      if (group && name) {
        const key = `${domain.toLowerCase()}|${cookiePath}|${name}`;
        entries.set(key, {
          key,
          group,
          domain,
          path: cookiePath,
          secure,
          expires,
          name,
          value,
          isHttpOnly,
          rawLine: isHttpOnly ? `#HttpOnly_${cleanLine}` : cleanLine,
        });
      }
    }
  }
  return entries;
}

function classifyCookieExpiry(expires, nowSec, isRotating = false) {
  if (!expires || expires <= 0) {
    return { status: 'session', expiresAt: null, secondsLeft: null, daysLeft: null };
  }
  const secondsLeft = expires - nowSec;
  const expiresAt = new Date(expires * 1000).toISOString();
  const daysLeft = Number((secondsLeft / 86400).toFixed(1));
  if (secondsLeft <= 0) {
    return { status: 'expired', expiresAt, secondsLeft, daysLeft };
  }
  const threshold = isRotating ? FORTY_EIGHT_HOURS_SEC : SEVEN_DAYS_SEC;
  if (secondsLeft <= threshold) {
    return { status: 'expiring_soon', expiresAt, secondsLeft, daysLeft };
  }
  return { status: 'valid', expiresAt, secondsLeft, daysLeft };
}

/**
 * Picks the freshest record if the same cookie name appears across multiple paths/subdomains
 * (e.g. .youtube.com and .google.com).
 */
function pickBestRecord(records) {
  if (!records || records.length === 0) return null;
  return records.slice().sort((a, b) => {
    // Prefer non-expired future timestamps, then latest expiry, then session (0)
    const aExp = a.expires || 0;
    const bExp = b.expires || 0;
    return bExp - aExp;
  })[0];
}

function buildPlatformDiagnostics(platform, records, meta, fileMtimeIso, nowSec) {
  const spec = PLATFORM_KEY_SPECS[platform];
  const label = PLATFORM_LABELS[platform] || platform;
  const count = records.length;

  const uploadedAt = meta.uploadedAt?.[platform] || (count > 0 ? fileMtimeIso : null);
  const rawLastCheck = meta.lastCheck?.[platform] || null;
  // Ignore stale check results from BEFORE the latest cookie upload for this platform
  const lastCheck =
    rawLastCheck &&
    (!uploadedAt || !rawLastCheck.checkedAt || new Date(rawLastCheck.checkedAt) >= new Date(uploadedAt))
      ? rawLastCheck
      : null;

  if (count === 0) {
    return {
      platform,
      label,
      present: false,
      count: 0,
      state: 'missing',
      sessionReady: false,
      verified: false,
      hasSessionKeys: false,
      missingKeys: [],
      requiredKeys: spec.tracked.map((name) => ({
        name,
        isRequired: spec.requiredAll.includes(name) || spec.requiredAny.includes(name),
        isRotating: spec.rotating.includes(name),
        present: false,
        status: 'missing',
        expiresAt: null,
        secondsLeft: null,
        daysLeft: null,
        domain: null,
        isHttpOnly: false,
      })),
      earliestExpiry: null,
      earliestExpiryKey: null,
      earliestSecondsLeft: null,
      latestExpiry: null,
      expiredCount: 0,
      expiringSoonCount: 0,
      sessionCount: 0,
      validCount: 0,
      uploadedAt: null,
      lastCheck: null,
      warnings: [],
    };
  }

  const byName = new Map();
  let expiredCount = 0;
  let expiringSoonCount = 0;
  let sessionCount = 0;
  let validCount = 0;

  for (const rec of records) {
    if (!byName.has(rec.name)) byName.set(rec.name, []);
    byName.get(rec.name).push(rec);

    const isRotating = spec.rotating.includes(rec.name);
    const info = classifyCookieExpiry(rec.expires, nowSec, isRotating);
    if (info.status === 'expired') expiredCount++;
    else if (info.status === 'expiring_soon') expiringSoonCount++;
    else if (info.status === 'session') sessionCount++;
    else validCount++;
  }

  const hasAllRequired = spec.requiredAll.every((k) => byName.has(k));
  const hasAnyRequired = spec.requiredAny.length === 0 || spec.requiredAny.some((k) => byName.has(k));
  const hasSessionKeys = hasAllRequired && hasAnyRequired;

  const missingKeys = [];
  for (const k of spec.requiredAll) {
    if (!byName.has(k)) missingKeys.push(k);
  }
  if (!hasAnyRequired && spec.requiredAny.length > 0) {
    missingKeys.push(spec.requiredAny.join(' أو '));
  }

  // Track key cookies metadata ONLY (never values!)
  const requiredKeys = spec.tracked.map((name) => {
    const best = pickBestRecord(byName.get(name));
    const isRequired = spec.requiredAll.includes(name) || spec.requiredAny.includes(name);
    const isRotating = spec.rotating.includes(name);
    if (!best) {
      return {
        name,
        isRequired,
        isRotating,
        present: false,
        status: 'missing',
        expiresAt: null,
        secondsLeft: null,
        daysLeft: null,
        domain: null,
        isHttpOnly: false,
      };
    }
    const exp = classifyCookieExpiry(best.expires, nowSec, isRotating);
    return {
      name,
      isRequired,
      isRotating,
      present: true,
      status: exp.status,
      expiresAt: exp.expiresAt,
      secondsLeft: exp.secondsLeft,
      daysLeft: exp.daysLeft,
      domain: best.domain,
      isHttpOnly: best.isHttpOnly,
    };
  });

  // Compute earliest & latest expiry focusing on tracked critical/session keys first, then all keys
  const criticalRecords = requiredKeys.filter((k) => k.present && k.isRequired);
  const poolForExpiry =
    criticalRecords.some((k) => k.expiresAt)
      ? criticalRecords.filter((k) => k.expiresAt)
      : requiredKeys.filter((k) => k.present && k.expiresAt);

  let earliestExpiry = null;
  let earliestExpiryKey = null;
  let earliestSecondsLeft = null;
  let latestExpiry = null;

  for (const item of poolForExpiry) {
    if (earliestSecondsLeft === null || item.secondsLeft < earliestSecondsLeft) {
      earliestSecondsLeft = item.secondsLeft;
      earliestExpiry = item.expiresAt;
      earliestExpiryKey = item.name;
    }
    if (!latestExpiry || item.expiresAt > latestExpiry) {
      latestExpiry = item.expiresAt;
    }
  }

  // Determine exact expiry health for critical session cookies
  const expiredRequired = requiredKeys.filter((k) => k.present && k.isRequired && k.status === 'expired');
  const allAnyRequiredExpired =
    spec.requiredAll.length === 0 &&
    spec.requiredAny.length > 0 &&
    criticalRecords.length > 0 &&
    expiredRequired.length === criticalRecords.length;
  const anyRequiredAllExpired =
    spec.requiredAll.length > 0 && expiredRequired.some((k) => spec.requiredAll.includes(k.name));
  const criticalExpired = anyRequiredAllExpired || allAnyRequiredExpired;

  const criticalExpiringSoon = requiredKeys.filter(
    (k) => k.present && (k.isRequired || k.isRotating) && k.status === 'expiring_soon'
  );

  const warnings = [];
  if (!hasSessionKeys) {
    warnings.push(`ينقص ${label} مفاتيح تسجيل الدخول الأساسية: ${missingKeys.join('، ')}.`);
  }
  if (criticalExpired) {
    warnings.push(
      `انتهت صلاحية مفتاح جلسة أساسي (${expiredRequired.map((k) => k.name).join('، ')}) حسب تاريخ الصلاحية.`
    );
  }
  if (platform === 'youtube' && hasSessionKeys) {
    const rotKeys = requiredKeys.filter((k) => k.isRotating);
    const hasFreshRot = rotKeys.some((k) => k.present && k.status !== 'expired');
    if (!hasFreshRot) {
      warnings.push(
        'مفتاح التدوير __Secure-1PSIDTS / __Secure-3PSIDTS مفقود أو منتهي — قد يرفض يوتيوب الطلبات من IP السيرفر.'
      );
    }
  }
  if (criticalExpiringSoon.length > 0) {
    warnings.push(
      `مفاتيح ستنتهي قريباً: ${criticalExpiringSoon.map((k) => k.name).join('، ')}.`
    );
  }
  if (expiredCount > 0 && !criticalExpired) {
    warnings.push(`يوجد ${expiredCount} كوكيز فرعي منتهي الصلاحية داخل ملف ${label}.`);
  }

  // Final smart state calculation (combines keys + expiry timestamps + real live check result!)
  let state = 'active';
  if (!hasSessionKeys) {
    state = 'incomplete';
  } else if (criticalExpired) {
    state = 'expired';
  } else if (lastCheck?.state === 'revoked') {
    state = 'revoked';
  } else if (lastCheck?.state === 'challenge' || lastCheck?.state === 'rate_limited' || lastCheck?.state === 'error') {
    state = 'warning';
  } else if (criticalExpiringSoon.length > 0) {
    state = 'expiring_soon';
  } else if (platform === 'youtube' && warnings.some((w) => w.includes('__Secure-1PSIDTS'))) {
    state = 'warning';
  }

  const verified = Boolean(lastCheck && lastCheck.ok && (lastCheck.state === 'ok' || lastCheck.state === 'warning'));
  const sessionReady = hasSessionKeys && !criticalExpired && state !== 'revoked';

  return {
    platform,
    label,
    present: true,
    count,
    state,
    sessionReady,
    verified,
    hasSessionKeys,
    missingKeys,
    requiredKeys,
    earliestExpiry,
    earliestExpiryKey,
    earliestSecondsLeft,
    latestExpiry,
    expiredCount,
    expiringSoonCount,
    sessionCount,
    validCount,
    uploadedAt,
    lastCheck,
    warnings,
  };
}

/**
 * Smart Cookie Save & Merge:
 * - If content is empty, clears cookies.txt and metadata.
 * - Filters strictly to supported social platforms (ignores unrelated sites).
 * - Merges new platform cookies with existing cookies from OTHER platforms so uploading
 *   Facebook cookies never wipes previously saved Instagram or YouTube cookies!
 */
export function saveCookiesContent(content, { replaceAll = false } = {}) {
  ensureDataDir();
  if (!content || !content.trim()) {
    if (fs.existsSync(COOKIES_FILE)) fs.unlinkSync(COOKIES_FILE);
    if (fs.existsSync(COOKIES_META_FILE)) fs.unlinkSync(COOKIES_META_FILE);
    return getCookiesStatus();
  }

  const incomingMap = parseAnyCookiesDetailed(content);
  if (incomingMap.size === 0) {
    throw new Error(
      'لم يتم العثور على كوكيز لمنصات مدعومة (فيسبوك / انستجرام / يوتيوب / تيك توك / تويتر). تأكد من أن الملف بصيغة Netscape (cookies.txt) أو JSON.'
    );
  }

  const incomingPlatforms = new Set();
  for (const rec of incomingMap.values()) {
    incomingPlatforms.add(rec.group);
  }

  const finalMap = new Map();

  // Keep existing cookies from platforms NOT present in this upload
  if (!replaceAll && fs.existsSync(COOKIES_FILE)) {
    const existingRaw = fs.readFileSync(COOKIES_FILE, 'utf8');
    const existingMap = parseAnyCookiesDetailed(existingRaw);
    for (const [key, rec] of existingMap.entries()) {
      if (rec.group && !incomingPlatforms.has(rec.group)) {
        finalMap.set(key, rec);
      }
    }
  }

  for (const [key, rec] of incomingMap.entries()) {
    finalMap.set(key, rec);
  }

  const output = ['# Netscape HTTP Cookie File', ...Array.from(finalMap.values()).map((r) => r.rawLine), ''].join('\n');
  fs.writeFileSync(COOKIES_FILE, output, 'utf8');

  // Update per-platform upload timestamp and clear stale check results for newly replaced platforms
  const nowIso = new Date().toISOString();
  const meta = replaceAll ? { uploadedAt: {}, lastCheck: {} } : readCookiesMeta();
  for (const platform of incomingPlatforms) {
    meta.uploadedAt[platform] = nowIso;
    delete meta.lastCheck[platform];
  }
  writeCookiesMeta(meta);

  return getCookiesStatus();
}

/**
 * Deletes cookies belonging to ONE platform without touching the others.
 */
export function deletePlatformCookies(platform) {
  const target = String(platform || '').toLowerCase();
  if (!SUPPORTED_PLATFORMS.includes(target)) {
    throw new Error('اسم المنصة غير مدعوم.');
  }

  ensureDataDir();
  if (fs.existsSync(COOKIES_FILE)) {
    const existingRaw = fs.readFileSync(COOKIES_FILE, 'utf8');
    const existingMap = parseAnyCookiesDetailed(existingRaw);
    const remaining = [];
    for (const rec of existingMap.values()) {
      if (rec.group !== target) {
        remaining.push(rec.rawLine);
      }
    }
    if (remaining.length === 0) {
      fs.unlinkSync(COOKIES_FILE);
    } else {
      fs.writeFileSync(COOKIES_FILE, ['# Netscape HTTP Cookie File', ...remaining, ''].join('\n'), 'utf8');
    }
  }

  const meta = readCookiesMeta();
  delete meta.uploadedAt[target];
  delete meta.lastCheck[target];
  writeCookiesMeta(meta);

  return getCookiesStatus();
}

/**
 * Persists the latest live verification result (from /admin check or auto-detected extraction failure).
 */
export function savePlatformCheckResult(platform, result) {
  const target = String(platform || '').toLowerCase();
  if (!SUPPORTED_PLATFORMS.includes(target)) return;

  const meta = readCookiesMeta();
  meta.lastCheck[target] = {
    ok: Boolean(result?.ok),
    state: String(result?.state || (result?.ok ? 'ok' : 'error')),
    message: String(result?.message || '').slice(0, 400),
    httpStatus: result?.httpStatus ?? null,
    accountHint: result?.accountHint ? String(result.accountHint).slice(0, 80) : null,
    source: result?.source === 'auto_extract' ? 'auto_extract' : 'manual',
    checkedAt: result?.checkedAt || new Date().toISOString(),
  };
  writeCookiesMeta(meta);
}

/**
 * Privacy-safe detailed cookie status (NEVER exposes cookie values!).
 */
export function getCookiesStatus() {
  const filePath = getCookiesFilePath();
  const meta = readCookiesMeta();
  const nowSec = Math.floor(Date.now() / 1000);

  const grouped = {
    facebook: [],
    instagram: [],
    youtube: [],
    tiktok: [],
    twitter: [],
  };

  let fileMtimeIso = null;
  let totalEntries = 0;

  if (filePath) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const entries = parseAnyCookiesDetailed(raw);
    totalEntries = entries.size;
    fileMtimeIso = fs.statSync(filePath).mtime.toISOString();
    for (const rec of entries.values()) {
      if (grouped[rec.group]) grouped[rec.group].push(rec);
    }
  }

  const platforms = {};
  const counts = {};
  const sessions = {};
  const domains = [];
  const warnings = [];
  const summary = {
    configured: 0,
    active: 0,
    verified: 0,
    expiringSoon: 0,
    expired: 0,
    revoked: 0,
    incomplete: 0,
    warning: 0,
    issuesCount: 0,
  };

  for (const p of SUPPORTED_PLATFORMS) {
    const diag = buildPlatformDiagnostics(p, grouped[p], meta, fileMtimeIso, nowSec);
    platforms[p] = diag;
    if (diag.present) {
      domains.push(p);
      counts[p] = diag.count;
      summary.configured++;
    }
    sessions[p] = diag.sessionReady;

    if (diag.sessionReady) summary.active++;
    if (diag.verified) summary.verified++;
    if (diag.state === 'expiring_soon') summary.expiringSoon++;
    if (diag.state === 'expired') summary.expired++;
    if (diag.state === 'revoked') summary.revoked++;
    if (diag.state === 'incomplete') summary.incomplete++;
    if (diag.state === 'warning') summary.warning++;

    for (const w of diag.warnings) {
      warnings.push({ platform: p, label: diag.label, message: w });
    }
  }

  summary.issuesCount = summary.expired + summary.revoked + summary.incomplete + summary.expiringSoon + summary.warning;

  const youtubeKeys = grouped.youtube
    .map((r) => r.name)
    .filter((k) =>
      [
        'LOGIN_INFO',
        'SID',
        'HSID',
        'SSID',
        'APISID',
        'SAPISID',
        '__Secure-1PSID',
        '__Secure-3PSID',
        '__Secure-1PSIDTS',
        '__Secure-3PSIDTS',
        'VISITOR_INFO1_LIVE',
      ].includes(k)
    );

  return {
    active: totalEntries > 0,
    domains,
    counts,
    sessions,
    youtubeKeys: [...new Set(youtubeKeys)],
    updatedAt: fileMtimeIso,
    platforms,
    summary,
    warnings,
  };
}

/**
 * Creates a disposable copy of cookies.txt inside os.tmpdir() for a single yt-dlp invocation.
 * Prevents yt-dlp from overwriting/corrupting/clearing the saved data/cookies.txt on disk!
 */
export function createTempCookiesCopy() {
  const src = getCookiesFilePath();
  if (!src) return null;
  const tmpPath = path.join(os.tmpdir(), `snapflow-cookies-${crypto.randomBytes(6).toString('hex')}.txt`);
  fs.copyFileSync(src, tmpPath);
  return tmpPath;
}

export function getCookieHeaderForDomain(domainKeyword) {
  const filePath = getCookiesFilePath();
  if (!filePath) return '';

  const raw = fs.readFileSync(filePath, 'utf8');
  const entries = parseAnyCookiesDetailed(raw);
  const pairs = [];
  for (const rec of entries.values()) {
    if (rec.domain.toLowerCase().includes(domainKeyword.toLowerCase()) && rec.name) {
      pairs.push(`${rec.name}=${rec.value}`);
    }
  }
  return pairs.join('; ');
}
