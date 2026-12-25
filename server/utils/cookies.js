import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const COOKIES_FILE = path.join(DATA_DIR, 'cookies.txt');

const SUPPORTED_PLATFORMS = ['instagram', 'facebook', 'youtube', 'tiktok', 'twitter'];

export function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function getCookiesFilePath() {
  ensureDataDir();
  if (fs.existsSync(COOKIES_FILE)) {
    const stat = fs.statSync(COOKIES_FILE);
    if (stat.size > 20) return COOKIES_FILE;
  }
  return null;
}

function detectPlatformGroup(domain) {
  const d = String(domain || '').toLowerCase();
  if (d.includes('instagram')) return 'instagram';
  if (d.includes('facebook') || d.includes('fb.com') || d.includes('fbcdn')) return 'facebook';
  if (d.includes('youtube') || d.includes('google.com') || d.includes('youtu.be')) return 'youtube';
  if (d.includes('tiktok')) return 'tiktok';
  if (d.includes('twitter') || d === 'x.com' || d.endsWith('.x.com')) return 'twitter';
  return null;
}

/**
 * Parses either Netscape cookies.txt format OR Cookie-Editor JSON array format.
 * Only extracts cookies belonging to supported social media platforms (privacy-safe!).
 */
function parseAnyCookies(rawText) {
  const entries = new Map();
  if (!rawText || !rawText.trim()) return entries;

  const trimmedAll = rawText.trim();

  // 1. Check if JSON array (e.g. from Cookie-Editor extension)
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
        const expiry = c.expirationDate ? Math.floor(Number(c.expirationDate)) : 0;
        const prefix = c.httpOnly ? '#HttpOnly_' : '';
        const line = `${prefix}${domain}\t${includeSub}\t${cookiePath}\t${secure}\t${expiry}\t${name}\t${value}`;
        const key = `${domain.toLowerCase()}|${cookiePath}|${name}`;
        entries.set(key, line);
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
      const cookiePath = parts[2].trim();
      const name = parts[5].trim();
      // Keep only supported social media platforms (never store unrelated site cookies!)
      if (group && name) {
        const key = `${domain.toLowerCase()}|${cookiePath}|${name}`;
        entries.set(key, isHttpOnly ? `#HttpOnly_${cleanLine}` : cleanLine);
      }
    }
  }
  return entries;
}

/**
 * Smart Cookie Save & Merge:
 * - If content is empty, clears cookies.txt.
 * - Filters strictly to supported social platforms (ignores unrelated sites).
 * - Merges new platform cookies with existing cookies from OTHER platforms so uploading
 *   Facebook cookies never wipes previously saved Instagram or YouTube cookies!
 */
export function saveCookiesContent(content, { replaceAll = false } = {}) {
  ensureDataDir();
  if (!content || !content.trim()) {
    if (fs.existsSync(COOKIES_FILE)) fs.unlinkSync(COOKIES_FILE);
    return { active: false, domains: [], counts: {}, sessions: {} };
  }

  const incomingMap = parseAnyCookies(content);
  if (incomingMap.size === 0) {
    throw new Error(
      'لم يتم العثور على كوكيز لمنصات مدعومة (فيسبوك / انستجرام / يوتيوب / تيك توك / تويتر). تأكد من أن الملف بصيغة Netscape (cookies.txt) أو JSON.'
    );
  }

  const incomingPlatforms = new Set();
  for (const key of incomingMap.keys()) {
    const group = detectPlatformGroup(key.split('|')[0]);
    if (group) incomingPlatforms.add(group);
  }

  const finalMap = new Map();

  // Keep existing cookies from platforms NOT present in this upload
  if (!replaceAll && fs.existsSync(COOKIES_FILE)) {
    const existingRaw = fs.readFileSync(COOKIES_FILE, 'utf8');
    const existingMap = parseAnyCookies(existingRaw);
    for (const [key, line] of existingMap.entries()) {
      const group = detectPlatformGroup(key.split('|')[0]);
      if (group && !incomingPlatforms.has(group)) {
        finalMap.set(key, line);
      }
    }
  }

  for (const [key, line] of incomingMap.entries()) {
    finalMap.set(key, line);
  }

  const output = ['# Netscape HTTP Cookie File', ...finalMap.values(), ''].join('\n');
  fs.writeFileSync(COOKIES_FILE, output, 'utf8');
  return getCookiesStatus();
}

export function getCookiesStatus() {
  const filePath = getCookiesFilePath();
  if (!filePath) {
    return { active: false, domains: [], counts: {}, sessions: {}, updatedAt: null };
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const entries = parseAnyCookies(raw);
  const domains = new Set();
  const counts = {};
  const names = {
    instagram: new Set(),
    facebook: new Set(),
    youtube: new Set(),
    tiktok: new Set(),
    twitter: new Set(),
  };

  for (const [key, line] of entries.entries()) {
    const group = detectPlatformGroup(key.split('|')[0]);
    if (group && SUPPORTED_PLATFORMS.includes(group)) {
      domains.add(group);
      counts[group] = (counts[group] || 0) + 1;
      const cookieName = line.replace(/^#HttpOnly_/, '').split('\t')[5];
      if (cookieName) names[group].add(cookieName);
    }
  }

  const sessions = {
    instagram: names.instagram.has('sessionid'),
    facebook: names.facebook.has('c_user') && names.facebook.has('xs'),
    youtube:
      names.youtube.has('LOGIN_INFO') ||
      names.youtube.has('__Secure-1PSID') ||
      names.youtube.has('__Secure-3PSID') ||
      names.youtube.has('SID'),
    tiktok: names.tiktok.has('sessionid') || names.tiktok.has('sid_tt'),
    twitter: names.twitter.has('auth_token'),
  };

  // Key names only (never values!) to help diagnose expired/incomplete YouTube cookies in /admin logs
  const youtubeKeys = Array.from(names.youtube).filter((k) =>
    ['LOGIN_INFO', 'SID', 'HSID', 'SSID', 'APISID', 'SAPISID', '__Secure-1PSID', '__Secure-3PSID', '__Secure-1PSIDTS', '__Secure-3PSIDTS', 'VISITOR_INFO1_LIVE'].includes(k)
  );

  const stat = fs.statSync(filePath);
  return {
    active: entries.size > 0,
    domains: Array.from(domains),
    counts,
    sessions,
    youtubeKeys,
    updatedAt: stat.mtime.toISOString(),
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
  const entries = parseAnyCookies(raw);
  const pairs = [];
  for (const [key, line] of entries.entries()) {
    const domain = key.split('|')[0];
    if (domain.includes(domainKeyword.toLowerCase())) {
      const cleanLine = line.replace(/^#HttpOnly_/, '');
      const parts = cleanLine.split('\t');
      if (parts.length >= 7 && parts[5]) {
        pairs.push(`${parts[5]}=${parts[6]}`);
      }
    }
  }
  return pairs.join('; ');
}
