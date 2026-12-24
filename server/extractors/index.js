import { registerMuxToken } from '../utils/muxer.js';
import {
  detectPlatformInfo,
  normalizeProfileOrStoryInput,
  validatePublicUrl,
} from '../utils/platform.js';
import { extractWithYtDlp } from '../utils/ytdlp.js';
import {
  extractFacebookDirectFallback,
  extractInstagramEmbedFallback,
  extractTikTokFast,
  extractTwitterFast,
} from './specialized.js';
import {
  extractAnonymousStories,
  extractFacebookProfilePicture,
  extractInstagramProfilePicture,
  extractOtherProfilePicture,
} from './storiesAndProfiles.js';

/**
 * Attaches a fallback `forceDownloadUrl` (/api/stream/:token) on every direct format
 * so if a browser's adblocker/Brave Shields or CDN blocks client-side CORS fetch,
 * it still forces `Content-Disposition: attachment` and NEVER opens a video player tab!
 */
function attachForceDownloadTokens(result) {
  if (!result || !Array.isArray(result.items)) return result;

  for (const item of result.items) {
    if (!Array.isArray(item.formats)) continue;
    for (const fmt of item.formats) {
      if (!fmt.url) continue;
      if (fmt.url.startsWith('/api/stream/')) {
        fmt.forceDownloadUrl = fmt.url;
        continue;
      }
      const token = registerMuxToken({
        videoUrl: fmt.url,
        audioUrl: null,
        ext: fmt.ext || (item.type === 'image' ? 'jpg' : 'mp4'),
        title: item.title || result.title || 'snapflow-media',
        filesize: fmt.filesize || null,
      });
      if (token) {
        fmt.forceDownloadUrl = `/api/stream/${token}`;
      }
    }
  }
  return result;
}

/**
 * Main extraction router supporting Auto Media, Anonymous Stories, and HD Profile Pictures
 */
export async function extractMediaRouter({ input, mode = 'auto', platformHint = 'instagram' }) {
  const normalizedRaw =
    mode === 'story' || mode === 'profile'
      ? normalizeProfileOrStoryInput(input, platformHint, mode)
      : input;

  const safeUrl = await validatePublicUrl(normalizedRaw);
  const info = detectPlatformInfo(safeUrl);

  // Explicit Profile Picture Mode (or auto-detected pure profile URL on IG)
  if (mode === 'profile' || (mode === 'auto' && info.platform === 'instagram' && info.subtype === 'profile')) {
    if (info.platform === 'instagram') {
      return attachForceDownloadTokens(await extractInstagramProfilePicture(safeUrl));
    }
    if (info.platform === 'facebook') {
      return attachForceDownloadTokens(await extractFacebookProfilePicture(safeUrl));
    }
    return attachForceDownloadTokens(await extractOtherProfilePicture(safeUrl, info.platform));
  }

  // Explicit Anonymous Story Mode (or auto-detected story URL)
  if (mode === 'story' || info.subtype === 'story') {
    return attachForceDownloadTokens(await extractAnonymousStories(safeUrl, info));
  }

  // Facebook profile URL pasted in 'auto' mode (not a video/reel/post link)
  if (info.platform === 'facebook' && info.subtype === 'post_or_profile') {
    const u = new URL(safeUrl);
    const isLikelyPost =
      u.pathname.includes('/posts/') ||
      u.pathname.includes('/permalink') ||
      u.pathname.includes('/photo') ||
      u.pathname.includes('/share/') ||
      u.searchParams.has('story_fbid') ||
      u.searchParams.has('fbid') ||
      u.searchParams.has('v');

    if (!isLikelyPost) {
      return attachForceDownloadTokens(await extractFacebookProfilePicture(safeUrl));
    }
  }

  // 1. Twitter / X (Fast direct CDN extractor -> yt-dlp fallback)
  if (info.platform === 'twitter') {
    if (info.subtype === 'profile') {
      return attachForceDownloadTokens(await extractOtherProfilePicture(safeUrl, 'twitter'));
    }
    try {
      const fastRes = await extractTwitterFast(safeUrl);
      if (fastRes) {
        return attachForceDownloadTokens({
          ...fastRes,
          platform: 'twitter',
          platformLabel: info.platformLabel,
          contentType: 'media',
        });
      }
    } catch {
      // Fallback to yt-dlp
    }
  }

  // 2. TikTok (Fast No-Watermark HD & Slideshow extractor -> yt-dlp fallback)
  if (info.platform === 'tiktok') {
    if (info.subtype === 'profile') {
      return attachForceDownloadTokens(await extractOtherProfilePicture(safeUrl, 'tiktok'));
    }
    try {
      const fastTikTok = await extractTikTokFast(safeUrl);
      if (fastTikTok) {
        return attachForceDownloadTokens({
          ...fastTikTok,
          platform: 'tiktok',
          platformLabel: info.platformLabel,
          contentType: 'media',
        });
      }
    } catch {
      // Fallback to yt-dlp
    }
  }

  // 3. Instagram Reels / Posts / Carousels (yt-dlp -> Embed Captioned parser fallback for photos & VPS IPs)
  if (info.platform === 'instagram') {
    try {
      const ytRes = await extractWithYtDlp(safeUrl, { platformLabel: info.platformLabel });
      return attachForceDownloadTokens({
        ...ytRes,
        platform: 'instagram',
        platformLabel: info.platformLabel,
        contentType: info.subtype,
      });
    } catch {
      const embedRes = await extractInstagramEmbedFallback(safeUrl);
      if (embedRes) {
        return attachForceDownloadTokens({
          ...embedRes,
          platform: 'instagram',
          platformLabel: info.platformLabel,
          contentType: info.subtype,
        });
      }
      throw new Error(
        'تعذر استخراج منشور انستجرام. تأكد أن المنشور عام، أو أضف Cookies في إعدادات السيرفر إذا كان IP السيرفر مقيداً.'
      );
    }
  }

  // 4. Facebook Videos / Reels (yt-dlp -> Direct HTML HD/SD parser fallback)
  if (info.platform === 'facebook') {
    try {
      const ytRes = await extractWithYtDlp(safeUrl, { platformLabel: info.platformLabel });
      return attachForceDownloadTokens({
        ...ytRes,
        platform: 'facebook',
        platformLabel: info.platformLabel,
        contentType: info.subtype,
      });
    } catch {
      const fbDirect = await extractFacebookDirectFallback(safeUrl);
      if (fbDirect) {
        return attachForceDownloadTokens({
          ...fbDirect,
          platform: 'facebook',
          platformLabel: info.platformLabel,
          contentType: info.subtype,
        });
      }
      throw new Error('تعذر استخراج الفيديو من فيسبوك. تأكد أن الفيديو عام وليس خاصاً بالأصدقاء فقط.');
    }
  }

  // 5. YouTube (Videos, Shorts, Channels) & 1000+ supported platforms via yt-dlp
  if (info.platform === 'youtube' && info.subtype === 'profile') {
    return attachForceDownloadTokens(await extractOtherProfilePicture(safeUrl, 'youtube'));
  }

  try {
    const genericRes = await extractWithYtDlp(safeUrl, { platformLabel: info.platformLabel });
    return attachForceDownloadTokens({
      ...genericRes,
      platform: info.platform,
      platformLabel: info.platformLabel,
      contentType: info.subtype,
    });
  } catch (err) {
    const msg = String(err.stderr || err.message || '');
    if (msg.includes('Sign in to confirm you’re not a bot') || msg.includes('confirm you')) {
      throw new Error(
        'يوتيوب يطلب التحقق من IP السيرفر (شائع في سيرفرات VPS). يمكنك حل ذلك فوراً بإضافة كوكيز يوتيوب في زر (إعدادات السيرفر) بالأعلى.'
      );
    }
    if (msg.includes('Private video') || msg.includes('login required')) {
      throw new Error('هذا المحتوى خاص أو يتطلب تسجيل الدخول للوصول إليه.');
    }
    throw new Error('تعذر استخراج الوسائط من هذا الرابط. تأكد من صحة الرابط وأن المحتوى عام.');
  }
}
