import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const COOKIES_FILE = path.join(DATA_DIR, 'cookies.txt');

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

function parseNetscapeLines(rawText) {
  const entries = new Map();
  if (!rawText) return entries;

  for (const line of rawText.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || (trimmed.startsWith('#') && !trimmed.startsWith('#HttpOnly_'))) continue;
    const isHttpOnly = trimmed.startsWith('#HttpOnly_');
    const cleanLine = trimmed.replace(/^#HttpOnly_/, '');
    const parts = cleanLine.split('\t');
    if (parts.length >= 7) {
      const domain = parts[0].trim();
      const cookiePath = parts[2].trim();
      const name = parts[5].trim();
      if (domain && name) {
        const key = `${domain.toLowerCase()}|${cookiePath}|${name}`;
        entries.set(key, isHttpOnly ? `#HttpOnly_${cleanLine}` : cleanLine);
      }
    }
  }
  return entries;
}

function detectPlatformGroup(domain) {
  const d = domain.toLowerCase();
  if (d.includes('instagram')) return 'instagram';
  if (d.includes('facebook') || d.includes('fb.com')) return 'facebook';
  if (d.includes('youtube') || d.includes('google')) return 'youtube';
  if (d.includes('tiktok')) return 'tiktok';
  if (d.includes('twitter') || d.includes('x.com')) return 'twitter';
  return d;
}

/**
 * Smart Cookie Save & Merge:
 * - If content is empty, clears cookies.txt.
 * - Otherwise, merges new platform cookies with existing cookies from OTHER platforms
 *   so pasting Facebook cookies never wipes previously saved Instagram or YouTube cookies!
 */
export function saveCookiesContent(content, { replaceAll = false } = {}) {
  ensureDataDir();
  if (!content || !content.trim()) {
    if (fs.existsSync(COOKIES_FILE)) fs.unlinkSync(COOKIES_FILE);
    return { active: false, domains: [] };
  }

  const incomingMap = parseNetscapeLines(content);
  if (incomingMap.size === 0) {
    throw new Error(
      'صيغة الكوكيز غير صحيحة. يرجى تصديرها بصيغة Netscape (cookies.txt) باستخدام إضافة مثل Get cookies.txt LOCALLY.'
    );
  }

  const incomingPlatforms = new Set();
  for (const key of incomingMap.keys()) {
    const domain = key.split('|')[0];
    incomingPlatforms.add(detectPlatformGroup(domain));
  }

  const finalMap = new Map();

  // Keep existing cookies from platforms NOT being updated right now
  if (!replaceAll && fs.existsSync(COOKIES_FILE)) {
    const existingRaw = fs.readFileSync(COOKIES_FILE, 'utf8');
    const existingMap = parseNetscapeLines(existingRaw);
    for (const [key, line] of existingMap.entries()) {
      const domain = key.split('|')[0];
      const platform = detectPlatformGroup(domain);
      if (!incomingPlatforms.has(platform)) {
        finalMap.set(key, line);
      }
    }
  }

  // Add/update incoming cookies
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
    return { active: false, domains: [], updatedAt: null };
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const entries = parseNetscapeLines(raw);
  const domains = new Set();
  for (const key of entries.keys()) {
    const d = key.split('|')[0];
    const group = detectPlatformGroup(d);
    if (['instagram', 'facebook', 'youtube', 'tiktok', 'twitter'].includes(group)) {
      domains.add(group);
    }
  }
  const stat = fs.statSync(filePath);
  const names = { instagram: new Set(), facebook: new Set(), youtube: new Set() };
  for (const [key, line] of entries.entries()) {
    const group = detectPlatformGroup(key.split('|')[0]);
    if (names[group]) names[group].add(line.replace(/^#HttpOnly_/, '').split('\t')[5]);
  }
  // A platform counts as "logged in" only if it has its real session cookies
  const sessions = {
    instagram: names.instagram.has('sessionid'),
    facebook: names.facebook.has('c_user') && names.facebook.has('xs'),
    youtube: names.youtube.has('SID') || names.youtube.has('__Secure-3PSID') || names.youtube.has('LOGIN_INFO'),
  };
  return {
    active: entries.size > 0,
    domains: Array.from(domains),
    sessions,
    updatedAt: stat.mtime.toISOString(),
  };
}

export function getCookieHeaderForDomain(domainKeyword) {
  const filePath = getCookiesFilePath();
  if (!filePath) return '';

  const raw = fs.readFileSync(filePath, 'utf8');
  const entries = parseNetscapeLines(raw);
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
