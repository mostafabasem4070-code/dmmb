import dns from 'node:dns/promises';
import net from 'node:net';

const PRIVATE_IPV4_RANGES = [
  /^127\./,
  /^10\./,
  /^0\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./,
];

export function isPrivateIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    return PRIVATE_IPV4_RANGES.some((re) => re.test(ip));
  }
  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    return (
      normalized === '::1' ||
      normalized === '::' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe80') ||
      normalized.startsWith('::ffff:127.') ||
      normalized.startsWith('::ffff:10.') ||
      normalized.startsWith('::ffff:192.168.')
    );
  }
  return true;
}

/**
 * Validates that a URL is a safe public HTTP/HTTPS URL (SSRF protection for VPS)
 */
export async function validatePublicUrl(rawInput) {
  if (!rawInput || typeof rawInput !== 'string') {
    throw new Error('يرجى إدخال رابط صالح.');
  }

  let trimmed = rawInput.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = 'https://' + trimmed;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('صيغة الرابط غير صحيحة.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('يُسمح فقط بروابط HTTP و HTTPS.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    !hostname.includes('.')
  ) {
    throw new Error('الرابط المدخل غير مسموح به.');
  }

  if (net.isIP(hostname) && isPrivateIp(hostname)) {
    throw new Error('لا يُسمح بالوصول إلى عناوين الشبكة الداخلية.');
  }

  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length || records.some((r) => isPrivateIp(r.address))) {
      throw new Error('النطاق يشير إلى عنوان غير عام.');
    }
  } catch (err) {
    if (err.message.includes('عنوان')) throw err;
    throw new Error('تعذر التحقق من نطاق الرابط. تأكد من صحة الرابط.');
  }

  return parsed.toString();
}

/**
 * Detects social media platform and content subtype from URL
 */
export function detectPlatformInfo(urlStr) {
  const u = new URL(urlStr);
  const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  const path = u.pathname;

  if (host.includes('youtube.com') || host === 'youtu.be') {
    const isShort = path.includes('/shorts/');
    const isChannel =
      path.startsWith('/@') || path.startsWith('/channel/') || path.startsWith('/c/');
    return {
      platform: 'youtube',
      platformLabel: 'يوتيوب (YouTube)',
      subtype: isShort ? 'shorts' : isChannel ? 'profile' : 'video',
    };
  }

  if (host.includes('facebook.com') || host === 'fb.watch' || host === 'fb.com') {
    const isStory = path.includes('/stories/') || u.searchParams.has('story_fbid') && path.includes('stories');
    const isReel = path.includes('/reel/') || path.includes('/reels/');
    const isVideo =
      isReel ||
      host === 'fb.watch' ||
      path.includes('/videos/') ||
      path.includes('/watch') ||
      path.includes('/share/v/') ||
      path.includes('/share/r/');
    return {
      platform: 'facebook',
      platformLabel: 'فيسبوك (Facebook)',
      subtype: isStory ? 'story' : isReel ? 'reel' : isVideo ? 'video' : 'post_or_profile',
    };
  }

  if (host.includes('instagram.com') || host === 'instagr.am') {
    const cleanPath = path.replace(/\/+$/, '');
    const segments = cleanPath.split('/').filter(Boolean);
    const isStory = segments[0] === 'stories' || segments[1] === 'stories';
    const isReel = segments[0] === 'reel' || segments[0] === 'reels';
    const isPost = segments[0] === 'p' || segments[0] === 'tv';
    const isProfile =
      segments.length === 1 &&
      !['p', 'reel', 'reels', 'stories', 'explore', 'tv', 'accounts'].includes(segments[0]);
    return {
      platform: 'instagram',
      platformLabel: 'انستجرام (Instagram)',
      subtype: isStory ? 'story' : isReel ? 'reel' : isPost ? 'post' : isProfile ? 'profile' : 'media',
      username: isProfile ? segments[0] : segments[0] === 'stories' ? segments[1] : null,
    };
  }

  if (host.includes('tiktok.com')) {
    const isStory = path.includes('/story/');
    const isProfile = /^\/@[^/]+\/?$/.test(path);
    return {
      platform: 'tiktok',
      platformLabel: 'تيك توك (TikTok)',
      subtype: isStory ? 'story' : isProfile ? 'profile' : 'video',
    };
  }

  if (host === 'twitter.com' || host === 'x.com' || host.endsWith('.twitter.com') || host.endsWith('.x.com')) {
    const isStatus = path.includes('/status/');
    const segments = path.split('/').filter(Boolean);
    return {
      platform: 'twitter',
      platformLabel: 'تويتر / X',
      subtype: isStatus ? 'video' : segments.length === 1 ? 'profile' : 'media',
      username: segments[0] || null,
    };
  }

  if (host.includes('snapchat.com')) {
    return { platform: 'snapchat', platformLabel: 'سناب شات (Snapchat)', subtype: 'media' };
  }

  if (host.includes('pinterest.com') || host === 'pin.it') {
    return { platform: 'pinterest', platformLabel: 'بنترست (Pinterest)', subtype: 'media' };
  }

  if (host.includes('reddit.com') || host === 'redd.it') {
    return { platform: 'reddit', platformLabel: 'ريديت (Reddit)', subtype: 'media' };
  }

  return {
    platform: 'other',
    platformLabel: host,
    subtype: 'media',
  };
}

/**
 * Normalizes a username or profile URL into a clean target URL for profile/story extraction
 */
export function normalizeProfileOrStoryInput(input, platformHint = 'instagram', targetMode = 'profile') {
  const raw = (input || '').trim();
  if (!raw) throw new Error('يرجى إدخال الرابط أو اسم المستخدم.');

  if (/^https?:\/\//i.test(raw) || raw.includes('.com/') || raw.includes('fb.watch') || raw.includes('youtu.be')) {
    return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  }

  const cleanUser = raw.replace(/^@/, '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(cleanUser)) {
    throw new Error('اسم المستخدم أو الرابط غير صالح.');
  }

  if (platformHint === 'facebook') {
    // For stories we resolve the real story bucket from the profile page (a username is not a valid /stories/ id)
    return /^\d{6,}$/.test(cleanUser)
      ? `https://www.facebook.com/profile.php?id=${cleanUser}`
      : `https://www.facebook.com/${cleanUser}`;
  }
  if (platformHint === 'tiktok') {
    return `https://www.tiktok.com/@${cleanUser}`;
  }
  if (platformHint === 'twitter') {
    return `https://x.com/${cleanUser}`;
  }
  if (platformHint === 'youtube') {
    return `https://www.youtube.com/@${cleanUser}`;
  }

  // Default: Instagram
  return targetMode === 'story'
    ? `https://www.instagram.com/stories/${cleanUser}/`
    : `https://www.instagram.com/${cleanUser}/`;
}
