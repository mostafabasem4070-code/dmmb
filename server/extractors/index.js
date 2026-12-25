import { getCookiesStatus, savePlatformCheckResult } from '../utils/cookies.js';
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
    const rawStderr = String(err.ytdlpStderr || err.stderr || err.message || '');
    const cookieStatus = getCookiesStatus();
    const hasYtSession = Boolean(cookieStatus.sessions?.youtube);
    const ytKeys = cookieStatus.youtubeKeys || [];

    const makeError = (message) => {
      const wrapped = new Error(message);
      wrapped.platform = info.platform;
      wrapped.details = {
        detectedPlatform: info.platform,
        hasYoutubeSession: hasYtSession,
        youtubeCookieKeys: ytKeys,
        hasRotationToken: ytKeys.includes('__Secure-1PSIDTS') || ytKeys.includes('__Secure-3PSIDTS'),
        usedIpv4Retry: Boolean(err.usedIpv4),
        usedProxy: Boolean(err.usedProxy),
        ytdlpStderr: rawStderr.slice(0, 700) || null,
      };
      return wrapped;
    };

    if (
      rawStderr.includes('Sign in to confirm you’re not a bot') ||
      rawStderr.includes("Sign in to confirm you're not a bot") ||
      rawStderr.includes('confirm you')
    ) {
      if (hasYtSession) {
        savePlatformCheckResult('youtube', {
          ok: false,
          state: 'revoked',
          source: 'auto_extract',
          message: 'رفض يوتيوب الجلسة تلقائياً أثناء الاستخراج (bot check / تدوير __Secure-1PSIDTS). صدّر كوكيز جديدة من نافذة خفية.',
        });
        throw makeError(
          'رغم وجود كوكيز يوتيوب، رفض يوتيوب الطلب من IP السيرفر (غالباً بسبب تدوير/انتهاء صلاحية __Secure-1PSIDTS أو تقييد IP الداتا سنتر). صدّر كوكيز جديدة من نافذة تصفح خفي (Incognito) وأغلقها فوراً ثم ارفعها في /admin.'
        );
      }
      throw makeError(
        'يوتيوب يطلب التحقق من IP السيرفر (شائع في سيرفرات VPS). أضف كوكيز يوتيوب مسجَّلة الدخول من لوحة الإدارة /admin.'
      );
    }
    if (rawStderr.includes('cookies are no longer valid') || rawStderr.includes('rotated')) {
      savePlatformCheckResult('youtube', {
        ok: false,
        state: 'revoked',
        source: 'auto_extract',
        message: 'اكتُشف تلقائياً أن كوكيز يوتيوب انتهت صلاحيتها أو تم تدويرها (cookies are no longer valid).',
      });
      throw makeError(
        'كوكيز يوتيوب المحفوظة انتهت صلاحيتها أو تم تدويرها. صدّر ملفاً جديداً من نافذة تصفح خفي (Incognito) وارفعه في /admin.'
      );
    }
    if (rawStderr.includes('Private video') || rawStderr.includes('login required')) {
      throw makeError('هذا المحتوى خاص أو يتطلب تسجيل الدخول للوصول إليه.');
    }
    throw makeError('تعذر استخراج الوسائط من هذا الرابط. تأكد من صحة الرابط وأن المحتوى عام.');
  }
}
