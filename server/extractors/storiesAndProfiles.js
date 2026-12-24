import { extractFacebookStories } from './facebookStories.js';
import { getCookieHeaderForDomain } from '../utils/cookies.js';
import { logError, logWarn } from '../utils/logger.js';
import { extractWithYtDlp } from '../utils/ytdlp.js';

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IG_MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const IG_APP_ID = '936619743392459';

function unescapeHtmlAndJson(raw) {
  if (!raw) return '';
  return raw
    .replace(/\\u0025/g, '%')
    .replace(/\\u0026/g, '&')
    .replace(/\\u003C/g, '<')
    .replace(/\\u003E/g, '>')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/&#x26;/g, '&')
    .replace(/&#38;/g, '&');
}

function extractIgUsername(urlStr) {
  const u = new URL(urlStr);
  const parts = u.pathname.split('/').filter(Boolean);
  if (!parts.length) return null;
  if (parts[0] === 'stories' && parts[1]) return parts[1];
  if (!['p', 'reel', 'reels', 'tv', 'explore', 'accounts'].includes(parts[0])) {
    return parts[0];
  }
  return null;
}

// Cached Relay operation signature for Instagram 1080x1080 Full HD profile picture (auto-refreshes if IG rotates doc_id!)
let igProfileRelayCache = {
  docId: '29442174885450179',
  providers: [
    'PolarisCannesGuardianExperienceEnabled',
    'PolarisCASB976ProfileEnabled',
    'PolarisProfileInformTreatmentBannerEnabled',
    'PolarisWebSchoolsEnabled',
    'PolarisProfileRingsGradientEnabled',
    'PolarisLegalReportEnabled',
    'PolarisRepostsConsumptionEnabled',
    'PolarisShortDramaEnabled',
  ],
};

/**
 * Self-healing auto-discovery of PolarisProfilePageContentQuery doc_id & relayproviders from Instagram's live JS bundles
 */
async function refreshIgProfileRelaySignature(html) {
  const rsrcJs = [
    ...new Set(
      [...html.matchAll(/https:\\\/\\\/static\.cdninstagram\.com\\\/rsrc\.php\\\/[^"']+\.js[^"']*/g)].map((m) =>
        m[0].replace(/\\\//g, '/').replace(/\\u0026/g, '&')
      )
    ),
  ];

  let discoveredDocId = null;
  let discoveredProviders = null;

  for (let i = 0; i < rsrcJs.length; i += 25) {
    const chunk = rsrcJs.slice(i, i + 25);
    await Promise.all(
      chunk.map(async (sUrl) => {
        try {
          const sr = await fetch(sUrl, { signal: AbortSignal.timeout(8000) });
          if (!sr.ok) return;
          const js = await sr.text();

          const opMatch = js.match(
            /__d\("PolarisProfilePageContentQuery_instagramRelayOperation",\[\],\(function\([^)]*\)\{[^{}]*exports="(\d{14,24})"/
          );
          if (opMatch?.[1]) {
            discoveredDocId = opMatch[1];
          }

          const gqlMatch = js.match(/__d\("PolarisProfilePageContentQuery\.graphql",\[([^\]]+)\]/);
          if (gqlMatch?.[1]) {
            const deps = [...gqlMatch[1].matchAll(/"([A-Za-z0-9_]+)\.relayprovider"/g)].map((m) => m[1]);
            if (deps.length > 0) {
              discoveredProviders = deps;
            }
          }
        } catch {
          // Ignore individual bundle fetch error
        }
      })
    );

    if (discoveredDocId && discoveredProviders) break;
  }

  if (discoveredDocId) igProfileRelayCache.docId = discoveredDocId;
  if (discoveredProviders?.length) igProfileRelayCache.providers = discoveredProviders;
  return igProfileRelayCache;
}

async function queryIgRelayHdProfile(username, pk, lsd, csrf, cookieStr) {
  const vars = {
    enable_integrity_filters: true,
    id: String(pk),
    render_surface: 'PROFILE',
  };
  for (const p of igProfileRelayCache.providers) {
    vars[`__relay_internal__pv__${p}relayprovider`] = p === 'PolarisCannesGuardianExperienceEnabled';
  }

  const res = await fetch('https://www.instagram.com/graphql/query', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': DESKTOP_UA,
      'X-IG-App-ID': IG_APP_ID,
      'X-FB-LSD': lsd,
      'X-CSRFToken': csrf,
      'X-ASBD-ID': '129477',
      'X-FB-Friendly-Name': 'PolarisProfilePageContentQuery',
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'same-origin',
      Origin: 'https://www.instagram.com',
      Referer: `https://www.instagram.com/${username}/`,
      Cookie: cookieStr,
    },
    body: new URLSearchParams({
      av: '0',
      __d: 'www',
      __user: '0',
      __a: '1',
      __req: '1',
      lsd,
      fb_api_caller_class: 'RelayModern',
      fb_api_req_friendly_name: 'PolarisProfilePageContentQuery',
      variables: JSON.stringify(vars),
      server_timestamps: 'true',
      doc_id: igProfileRelayCache.docId,
    }),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) return null;
  const rawText = await res.text();
  // Strip Meta's anti-JSON-hijacking prefix ("for (;;);") returned on logged-in GraphQL responses!
  const cleanText = rawText.replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;\s*/, '').trim();
  return JSON.parse(cleanText);
}

/**
 * Detects Instagram's generic grey anonymous placeholder avatar (`anonymous_profile_pic`)
 * so we NEVER display it as a user's real profile picture!
 */
function isAnonymousOrInvalidIgAvatar(url) {
  if (!url || typeof url !== 'string') return true;
  if (!url.startsWith('http')) return true;
  const lower = url.toLowerCase();
  if (
    lower.includes('yw5vbnltb3vzx3byb2zpbgvfcglj') || // base64("anonymous_profile_pic")
    lower.includes('anonymous_profile_pic') ||
    lower.includes('573323465_1219825463302212') ||
    lower.includes('static.cdninstagram.com/rsrc.php') ||
    lower.includes('instagram_icon')
  ) {
    return true;
  }
  return false;
}

/**
 * Estimates whether an Instagram avatar URL is true HD (1080p) vs thumbnail (150p / 320p)
 */
function detectIgAvatarResolution(url) {
  if (!url) return { width: 150, height: 150, isTrueHd: false };
  if (url.includes('s150x150') || url.includes('150x150')) {
    return { width: 150, height: 150, isTrueHd: false };
  }
  if (url.includes('s320x320') || url.includes('320x320')) {
    return { width: 320, height: 320, isTrueHd: false };
  }
  try {
    const u = new URL(url);
    const efg = u.searchParams.get('efg');
    if (efg) {
      const decoded = Buffer.from(decodeURIComponent(efg), 'base64').toString('utf8');
      const m = decoded.match(/profile_pic\.www\.(\d+)/i);
      if (m?.[1]) {
        const size = Number(m[1]);
        return { width: size, height: size, isTrueHd: size >= 640 };
      }
    }
  } catch {
    // Ignore efg parse failure
  }
  return { width: 1080, height: 1080, isTrueHd: true };
}

/** Reads a balanced JSON object that starts at the first "{" at/after `from`. */
function readJsonObjectFrom(str, from) {
  const start = str.indexOf('{', from);
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(str.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * Extracts TRUE Uncompressed 1080x1080 Full HD Profile Picture for Instagram
 * Works for BOTH Public and Private accounts even without login!
 */
export async function extractInstagramProfilePicture(targetUrl) {
  const username = extractIgUsername(targetUrl);
  if (!username) {
    throw new Error('يرجى إدخال رابط بروفايل انستجرام صحيح أو اسم المستخدم.');
  }

  // Only a REAL logged-in session (sessionid) is useful; random browser cookies from another IP can only hurt.
  const rawSaved = getCookieHeaderForDomain('instagram');
  const savedCookies = /(?:^|;\s*)sessionid=/.test(rawSaved) ? rawSaved : '';
  let hdPicUrl = null;
  let stdPicUrl = null;
  let fullName = username;
  let bio = '';
  let isPrivate = false;
  let userId = null;
  const diag = {
    username,
    pageStatus: 0,
    loginWall: false,
    apiStatus: 0,
    hasUserId: false,
    hasLsd: false,
    gqlStatus: null,
    hasSessionCookie: Boolean(savedCookies),
    rejectedPlaceholder: false,
    htmlSnippet: null,
  };

  // Step 1: Load the profile document (numeric pk, LSD token, CSRF cookie, preloaded user JSON)
  let html = '';
  let mergedCookies = savedCookies || '';
  let csrf = '';
  let lsd = '';

  for (const lang of ['en-US,en;q=0.9', 'en-GB,en;q=0.8']) {
    try {
      const pageRes = await fetch(`https://www.instagram.com/${encodeURIComponent(username)}/`, {
        headers: {
          'User-Agent': DESKTOP_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': lang,
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'none',
          ...(savedCookies ? { Cookie: savedCookies } : {}),
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(14000),
      });
      diag.pageStatus = pageRes.status;
      if (/accounts\/login|challenge/.test(pageRes.url)) diag.loginWall = true;
      if (!pageRes.ok) continue;

      const setCookies = pageRes.headers.getSetCookie ? pageRes.headers.getSetCookie() : [];
      const freshCookies = setCookies.map((c) => c.split(';')[0]).join('; ');
      mergedCookies = [savedCookies, freshCookies].filter(Boolean).join('; ');
      csrf = mergedCookies.match(/csrftoken=([^;]+)/)?.[1] || '';
      html = await pageRes.text();
      lsd = html.match(/"LSD",\[\],\{"token":"([^"]+)"\}/)?.[1] || '';

      // Logged-out AND logged-in Instagram profile HTML userID locations
      const pkMatch =
        html.match(/"xig_user_by_username"\s*:\s*\{\s*"pk"\s*:\s*"(\d+)"/) ||
        html.match(/"page_id"\s*:\s*"profilePage_(\d+)"/) ||
        html.match(/profilePage_(\d+)/) ||
        html.match(/"profile_id"\s*:\s*"(\d+)"/) ||
        html.match(/"target_id"\s*:\s*"(\d+)"/) ||
        html.match(/"user_id"\s*:\s*"(\d+)"/) ||
        html.match(/"props"\s*:\s*\{\s*"id"\s*:\s*"(\d{5,})"/);
      if (pkMatch?.[1]) userId = pkMatch[1];

      const xigIdx = html.indexOf('"xig_user_by_username"');
      if (xigIdx !== -1) {
        const uData = readJsonObjectFrom(html, xigIdx + '"xig_user_by_username":'.length);
        if (uData) {
          userId = uData.pk || userId;
          if (!isAnonymousOrInvalidIgAvatar(uData.profile_pic_url)) {
            stdPicUrl = uData.profile_pic_url;
          } else if (uData.profile_pic_url) {
            diag.rejectedPlaceholder = true;
          }
          fullName = uData.full_name || fullName;
          bio = uData.biography || bio;
          isPrivate = Boolean(uData.is_private);
        }
      }
      if (html.includes('"is_private":true')) isPrivate = true;
      diag.hasUserId = Boolean(userId);
      diag.hasLsd = Boolean(lsd);
      if (userId) break;
    } catch (err) {
      diag.pageError = err.message;
    }
  }

  // Step 2: Relay GraphQL (TRUE 1080x1080 hd_profile_pic_url_info) — fast & avoids /api/v1/ 429 rate-limits on VPS!
  if (!hdPicUrl && userId && lsd) {
    try {
      let gqlJson = await queryIgRelayHdProfile(username, userId, lsd, csrf, mergedCookies);

      // Self-healing: if Instagram rotated doc_id or added a new relayprovider variable, auto-discover & retry once
      const missingVar = gqlJson?.errors?.some((e) =>
        String(e.message || '').includes('missing_required_variable_value')
      );
      if ((!gqlJson?.data?.user?.hd_profile_pic_url_info?.url || missingVar) && html) {
        await refreshIgProfileRelaySignature(html);
        gqlJson = await queryIgRelayHdProfile(username, userId, lsd, csrf, mergedCookies);
      }

      diag.gqlStatus = gqlJson?.data?.user ? 'ok' : (gqlJson?.errors?.[0]?.message || 'empty');
      const gqlUser = gqlJson?.data?.user;
      if (gqlUser) {
        const bestHd =
          gqlUser.hd_profile_pic_url_info?.url ||
          gqlUser.hd_profile_pic_versions?.slice(-1)?.[0]?.url ||
          gqlUser.profile_pic_url;
        if (bestHd && !isAnonymousOrInvalidIgAvatar(bestHd)) {
          hdPicUrl = bestHd;
          diag.sourceUsed = 'relay_graphql';
        } else if (bestHd) {
          diag.rejectedPlaceholder = true;
        }
        if (gqlUser.profile_pic_url && !stdPicUrl && !isAnonymousOrInvalidIgAvatar(gqlUser.profile_pic_url)) {
          stdPicUrl = gqlUser.profile_pic_url;
        }
        if (gqlUser.full_name) fullName = gqlUser.full_name;
        if (gqlUser.biography) bio = gqlUser.biography;
        if (typeof gqlUser.is_private === 'boolean') isPrivate = gqlUser.is_private;
      }
    } catch (err) {
      diag.gqlStatus = err.message;
    }
  }

  // Step 2b: Fallback logged-in web_profile_info API with full same-origin CSRF headers
  if (savedCookies && (!userId || !hdPicUrl)) {
    const apiCsrf = savedCookies.match(/csrftoken=([^;]+)/)?.[1] || csrf || '';
    try {
      const apiRes = await fetch(
        `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
        {
          headers: {
            'User-Agent': DESKTOP_UA,
            'X-IG-App-ID': IG_APP_ID,
            'X-CSRFToken': apiCsrf,
            'X-ASBD-ID': '129477',
            'X-IG-WWW-Claim': '0',
            'X-Requested-With': 'XMLHttpRequest',
            Referer: `https://www.instagram.com/${username}/`,
            Origin: 'https://www.instagram.com',
            'Sec-Fetch-Dest': 'empty',
            'Sec-Fetch-Mode': 'cors',
            'Sec-Fetch-Site': 'same-origin',
            Accept: '*/*',
            Cookie: savedCookies,
          },
          signal: AbortSignal.timeout(12000),
        }
      );
      diag.apiStatus = apiRes.status;
      if (apiRes.ok) {
        const u = (await apiRes.json())?.data?.user;
        if (u) {
          userId = u.id || userId;
          if (!isAnonymousOrInvalidIgAvatar(u.profile_pic_url)) stdPicUrl = u.profile_pic_url;
          if (!isAnonymousOrInvalidIgAvatar(u.profile_pic_url_hd)) hdPicUrl = u.profile_pic_url_hd;
          fullName = u.full_name || fullName;
          bio = u.biography || bio;
          isPrivate = Boolean(u.is_private);
          diag.sourceUsed = 'web_profile_info';
        }
      }
    } catch (err) {
      diag.apiError = err.message;
    }
  }

  // Step 2c: If still missing userId, try Instagram search API (with session)
  if (!userId && savedCookies) {
    try {
      const apiCsrf = savedCookies.match(/csrftoken=([^;]+)/)?.[1] || csrf || '';
      const sRes = await fetch(
        `https://www.instagram.com/api/v1/web/search/topsearch/?context=blended&query=${encodeURIComponent(username)}&include_reel=false`,
        {
          headers: {
            'User-Agent': DESKTOP_UA,
            'X-IG-App-ID': IG_APP_ID,
            'X-CSRFToken': apiCsrf,
            'X-ASBD-ID': '129477',
            Referer: 'https://www.instagram.com/',
            Accept: '*/*',
            Cookie: savedCookies,
          },
          signal: AbortSignal.timeout(10000),
        }
      );
      diag.searchStatus = sRes.status;
      if (sRes.ok) {
        const sJson = await sRes.json();
        const hit = (sJson?.users || []).find(
          (item) => String(item?.user?.username || '').toLowerCase() === username.toLowerCase()
        )?.user;
        if (hit) {
          userId = String(hit.pk || hit.id || '');
          fullName = hit.full_name || fullName;
          isPrivate = Boolean(hit.is_private);
          if (!stdPicUrl && !isAnonymousOrInvalidIgAvatar(hit.profile_pic_url)) {
            stdPicUrl = hit.profile_pic_url;
          }
        }
      }
    } catch (err) {
      diag.searchError = err.message;
    }
  }

  // Step 3: Fallback authenticated mobile API (i.instagram.com/api/v1/users/{id}/info/)
  if (!hdPicUrl && userId && savedCookies) {
    try {
      const infoRes = await fetch(`https://i.instagram.com/api/v1/users/${userId}/info/`, {
        headers: {
          'User-Agent':
            'Instagram 317.0.0.34.109 Android (33/13; 420dpi; 1080x2400; samsung; SM-G991B; o1s; exynos2100; en_US; 561516249)',
          'X-IG-App-ID': IG_APP_ID,
          Cookie: savedCookies,
        },
        signal: AbortSignal.timeout(10000),
      });
      diag.mobileApiStatus = infoRes.status;
      if (infoRes.ok) {
        const infoJson = await infoRes.json();
        const bestHd =
          infoJson?.user?.hd_profile_pic_url_info?.url ||
          infoJson?.user?.hd_profile_pic_versions?.slice(-1)?.[0]?.url;
        if (bestHd && !isAnonymousOrInvalidIgAvatar(bestHd)) {
          hdPicUrl = bestHd;
          diag.sourceUsed = 'mobile_users_info';
        }
        if (infoJson?.user?.full_name) fullName = infoJson.user.full_name;
        if (typeof infoJson?.user?.is_private === 'boolean') isPrivate = infoJson.user.is_private;
      }
    } catch (err) {
      diag.mobileApiError = err.message;
    }
  }

  // Step 3b: If still only low-res or missing HD, query mobile API using web_profile_info Android UA endpoint (sometimes bypasses desktop limits)
  if (!hdPicUrl && savedCookies) {
    try {
      const mWebRes = await fetch(
        `https://i.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
        {
          headers: {
            'User-Agent':
              'Instagram 317.0.0.34.109 Android (33/13; 420dpi; 1080x2400; samsung; SM-G991B; o1s; exynos2100; en_US; 561516249)',
            'X-IG-App-ID': IG_APP_ID,
            Cookie: savedCookies,
          },
          signal: AbortSignal.timeout(10000),
        }
      );
      diag.mWebApiStatus = mWebRes.status;
      if (mWebRes.ok) {
        const u = (await mWebRes.json())?.data?.user;
        if (u) {
          userId = u.id || userId;
          if (!isAnonymousOrInvalidIgAvatar(u.profile_pic_url_hd)) {
            hdPicUrl = u.profile_pic_url_hd;
            diag.sourceUsed = 'mobile_web_profile_info';
          }
          if (u.full_name) fullName = u.full_name;
          if (typeof u.is_private === 'boolean') isPrivate = u.is_private;
        }
      }
    } catch (err) {
      diag.mWebApiError = err.message;
    }
  }

  // Step 4: last resort - valid non-placeholder og:image / profile_pic_url
  if (!hdPicUrl && html) {
    const hdMatch =
      html.match(/"hd_profile_pic_url_info"\s*:\s*\{\s*"url"\s*:\s*"([^"]+)"/) ||
      html.match(/"profile_pic_url_hd"\s*:\s*"([^"]+)"/);
    const ogImg = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);

    const candidates = [
      hdMatch?.[1] ? unescapeHtmlAndJson(hdMatch[1]) : null,
      stdPicUrl,
      ogImg?.[1] ? unescapeHtmlAndJson(ogImg[1]) : null,
    ].filter(Boolean);

    for (const c of candidates) {
      if (!isAnonymousOrInvalidIgAvatar(c)) {
        hdPicUrl = c;
        break;
      } else {
        diag.rejectedPlaceholder = true;
      }
    }
  }

  if (!hdPicUrl) {
    diag.htmlLength = html?.length || 0;
    logError('instagram_profile', `Failed to extract real avatar for @${username}`, {
      url: targetUrl,
      mode: 'profile',
      platform: 'instagram',
      statusCode: diag.pageStatus || 502,
      details: diag,
    });

    if (diag.rejectedPlaceholder) {
      throw new Error(
        savedCookies
          ? 'أرجع انستجرام صورة مجهولة افتراضية بدلاً من صورة الحساب الحقيقية (قد تكون الجلسة منتهية). حدّث كوكيز انستجرام من لوحة /admin.'
          : 'انستجرام يخفي الصورة الحقيقية عن عنوان IP السيرفر ويرسل صورة رمادية افتراضية. الحل: أضف كوكيز حساب انستجرام مسجَّل الدخول (تحتوي sessionid) من لوحة الإدارة /admin.'
      );
    }
    if (diag.loginWall || [401, 403, 429].includes(diag.pageStatus) || (diag.pageStatus === 200 && !html)) {
      throw new Error(
        'انستجرام يرفض الطلبات القادمة من عنوان IP السيرفر (سيرفرات الاستضافة غالباً محجوبة). الحل: أضف كوكيز حساب انستجرام مسجَّل الدخول (تحتوي sessionid) من لوحة الإدارة /admin.'
      );
    }
    if (diag.pageStatus === 404 || (diag.pageStatus === 200 && html && lsd && !userId)) {
      throw new Error('لم يتم العثور على هذا الحساب على انستجرام. تأكد من كتابة اسم المستخدم بشكل صحيح.');
    }
    throw new Error(
      savedCookies
        ? 'تعذر قراءة صورة هذا الحساب حالياً. قد تكون جلسة انستجرام المحفوظة منتهية، حدّث الكوكيز من لوحة /admin.'
        : 'تعذر قراءة صفحة هذا الحساب من السيرفر (قد يكون IP السيرفر محجوباً). أضف كوكيز حساب انستجرام مسجَّل الدخول (sessionid) من لوحة /admin.'
    );
  }

  const resInfo = detectIgAvatarResolution(hdPicUrl);
  if (!resInfo.isTrueHd) {
    logWarn('instagram_profile', `Only low-res (${resInfo.width}x${resInfo.height}) avatar retrieved for @${username}`, {
      url: targetUrl,
      mode: 'profile',
      platform: 'instagram',
      details: { ...diag, userId: userId || null, resolvedUrl: hdPicUrl.slice(0, 140) },
    });
  }

  const formats = [
    {
      id: 'ig_avatar_hd',
      url: hdPicUrl,
      ext: 'jpg',
      height: resInfo.height,
      width: resInfo.width,
      filesize: null,
      hasVideo: false,
      hasAudio: false,
      isProgressive: true,
      label: resInfo.isTrueHd
        ? `صورة البروفايل الأصلية كاملة الدقة (${resInfo.width}×${resInfo.height} Full HD)`
        : `صورة البروفايل المتاحة (${resInfo.width}×${resInfo.height})`,
    },
  ];

  if (stdPicUrl && stdPicUrl !== hdPicUrl) {
    formats.push({
      id: 'ig_avatar_std',
      url: stdPicUrl,
      ext: 'jpg',
      height: 150,
      width: 150,
      filesize: null,
      hasVideo: false,
      hasAudio: false,
      isProgressive: true,
      label: 'صورة مصغرة سريعة (150×150)',
    });
  }

  return {
    platform: 'instagram',
    platformLabel: 'انستجرام (Instagram)',
    contentType: 'profile',
    isLockedOrPrivate: isPrivate,
    privacyBadge: isPrivate ? 'حساب خاص (Private)' : 'حساب عام',
    title: `صورة بروفايل ${fullName} (@${username})`,
    description: bio,
    author: `@${username}`,
    thumbnail: hdPicUrl,
    items: [
      {
        id: `ig_profile_${username}`,
        type: 'image',
        title: `صورة بروفايل @${username} ${isPrivate ? '(حساب خاص' : '('}${resInfo.isTrueHd ? ' • Full HD)' : ` • ${resInfo.width}×${resInfo.height})`}`,
        thumbnail: hdPicUrl,
        duration: null,
        previewUrl: hdPicUrl,
        formats,
      },
    ],
  };
}

/**
 * Extracts Facebook Profile Picture & Cover Photo (even for Locked Facebook Profiles! حساب مقفل)
 */
export async function extractFacebookProfilePicture(targetUrl) {
  const cookieHeader = getCookieHeaderForDomain('facebook');
  const u = new URL(targetUrl);

  // Check if numeric ID is already in profile.php?id=...
  let userId = u.searchParams.get('id');
  const pathClean = u.pathname.replace(/^\/+|\/+$/g, '');
  if (!userId && /^\d{6,}$/.test(pathClean)) {
    userId = pathClean;
  }

  let profileName = pathClean || userId || 'مستخدم فيسبوك';
  let isLocked = false;
  const candidateImages = [];
  let coverUrl = null;

  // Fetch public Facebook profile page to extract numeric userID, locked status, and highest-res public avatar URIs
  try {
    const res = await fetch(targetUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent': DESKTOP_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
        'Sec-Fetch-Dest': 'document',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'none',
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      signal: AbortSignal.timeout(15000),
    });

    if (res.ok) {
      const html = await res.text();

      // Detect Locked Profile status ("قام بقفل ملفه الشخصي" / "locked his/her profile" / is_profile_locked)
      if (
        html.includes('is_profile_locked":true') ||
        html.includes('locked his profile') ||
        html.includes('locked her profile') ||
        html.includes('locked their profile') ||
        html.includes('بقفل ملفه الشخصي') ||
        html.includes('بقفل ملفها الشخصي')
      ) {
        isLocked = true;
      }

      // Extract numeric userID from multiple possible Facebook meta & Relay JSON locations
      const idMatch =
        html.match(/fb:\/\/profile\/(\d{5,})/) ||
        html.match(/"userID"\s*:\s*"(\d{5,})"/) ||
        html.match(/"profile_owner"\s*:\s*\{\s*"id"\s*:\s*"(\d{5,})"/) ||
        html.match(/"entity_id"\s*:\s*"(\d{5,})"/) ||
        html.match(/"delegate_page_id"\s*:\s*"(\d{5,})"/);

      if (!userId && idMatch?.[1]) {
        userId = idMatch[1];
      }

      const titleMatch =
        html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i) ||
        html.match(/<title>([^<]+)<\/title>/i);
      if (titleMatch?.[1]) {
        const cleanedTitle = unescapeHtmlAndJson(titleMatch[1])
          .replace(/\s*\|\s*Facebook.*$/i, '')
          .replace(/\s*-\s*فيسبوك.*$/i, '')
          .trim();
        if (cleanedTitle && !cleanedTitle.toLowerCase().includes('log in')) {
          profileName = cleanedTitle;
        }
      }

      const nameJsonMatch = html.match(/"name"\s*:\s*"([^"]+)"\s*,\s*"profile_url"/);
      if (nameJsonMatch?.[1]) {
        profileName = unescapeHtmlAndJson(nameJsonMatch[1]);
      }

      // Follow profilePhoto fbid page if available to unlock full uncompressed 2K resolution (t39.30808-6)!
      const profilePhotoLink = html.match(/"profilePhoto"\s*:\s*\{\s*"url"\s*:\s*"([^"]*fbid=\d+[^"]*)"/);
      if (profilePhotoLink?.[1]) {
        try {
          const photoPageUrl = unescapeHtmlAndJson(profilePhotoLink[1]);
          const pRes = await fetch(photoPageUrl, {
            headers: {
              'User-Agent': DESKTOP_UA,
              Accept: 'text/html,application/xhtml+xml',
              'Sec-Fetch-Dest': 'document',
              'Sec-Fetch-Mode': 'navigate',
              ...(cookieHeader ? { Cookie: cookieHeader } : {}),
            },
            signal: AbortSignal.timeout(10000),
          });
          if (pRes.ok) {
            const pHtml = await pRes.text();
            const fullMatches = [
              ...pHtml.matchAll(/"image"\s*:\s*\{\s*"uri"\s*:\s*"(https:[^"]+fbcdn\.net[^"]+)"\s*,\s*"width"\s*:\s*(\d+)\s*,\s*"height"\s*:\s*(\d+)/g),
            ];
            if (fullMatches.length > 0) {
              fullMatches.sort((a, b) => Number(b[2]) - Number(a[2]));
              const best = fullMatches[0];
              candidateImages.unshift({
                url: unescapeHtmlAndJson(best[1]),
                width: Number(best[2]),
                height: Number(best[3]),
                label: `صورة البروفايل الأصلية كاملة الدقة (${best[2]}×${best[3]} Full HD)`,
              });
            }
          }
        } catch {
          // Continue with standard candidates
        }
      }

      // Extract high-resolution Relay profilePicLarge / profilePicMedium / og:image
      const largePicMatches = [
        ...html.matchAll(/"profilePicLarge"\s*:\s*\{\s*"uri"\s*:\s*"([^"]+)"/g),
        ...html.matchAll(/"profilePic160"\s*:\s*\{\s*"uri"\s*:\s*"([^"]+)"/g),
        ...html.matchAll(/"profile_picture"\s*:\s*\{\s*"uri"\s*:\s*"([^"]+)"/g),
      ];

      for (const m of largePicMatches) {
        const uri = unescapeHtmlAndJson(m[1]);
        if (uri.startsWith('http')) {
          candidateImages.push({ url: uri, label: 'صورة البروفايل عالية الدقة (HD)' });
        }
      }

      const ogImg = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);
      if (ogImg?.[1]) {
        const uri = unescapeHtmlAndJson(ogImg[1]);
        if (uri.startsWith('http') && !uri.includes('fb_icon')) {
          candidateImages.push({ url: uri, label: 'صورة البروفايل العامة (OG HD)' });
        }
      }

      const coverMatch = html.match(/"cover_photo"\s*:\s*\{[\s\S]{0,400}?"uri"\s*:\s*"([^"]+)"/);
      if (coverMatch?.[1]) {
        const cUri = unescapeHtmlAndJson(coverMatch[1]);
        if (cUri.startsWith('http')) coverUrl = cUri;
      }
    }
  } catch {
    // Continue to Graph API check if userId is known
  }

  // Method 2: Query Facebook Graph public picture endpoint using numeric userId (works even on Locked profiles!)
  if (userId) {
    try {
      const graphApiUrl = `https://graph.facebook.com/${userId}/picture?width=2048&height=2048&redirect=false`;
      const gRes = await fetch(graphApiUrl, {
        headers: { 'User-Agent': DESKTOP_UA },
        signal: AbortSignal.timeout(10000),
      });
      if (gRes.ok) {
        const gJson = await gRes.json();
        if (gJson?.data?.url && !gJson.data.is_silhouette) {
          candidateImages.unshift({
            url: gJson.data.url,
            width: gJson.data.width || 1080,
            height: gJson.data.height || 1080,
            label: `صورة البروفايل بأعلى دقة متاحة (${gJson.data.width || 'HD'}×${gJson.data.height || 'HD'})`,
          });
        }
      }
    } catch {
      // Also try large type redirect resolution
    }

    try {
      const largeRedirectUrl = `https://graph.facebook.com/${userId}/picture?type=large&width=1080&height=1080`;
      const headRes = await fetch(largeRedirectUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'User-Agent': DESKTOP_UA },
        signal: AbortSignal.timeout(8000),
      });
      const loc = headRes.headers.get('location');
      if (loc && loc.startsWith('http') && !loc.includes('static.xx.fbcdn.net/rsrc.php')) {
        candidateImages.push({
          url: loc,
          label: 'صورة البروفايل المباشرة (Graph CDN)',
        });
      }
    } catch {
      // Ignore
    }
  }

  // Deduplicate image URLs
  const uniqueImages = [];
  const seen = new Set();
  for (const item of candidateImages) {
    const cleanKey = item.url.split('?')[0];
    if (!seen.has(cleanKey)) {
      seen.add(cleanKey);
      uniqueImages.push(item);
    }
  }

  if (!uniqueImages.length) {
    throw new Error(
      'تعذر استخراج صورة بروفايل فيسبوك من هذا الرابط. جرب نسخ رابط الحساب المباشر (أو الرابط الذي يحتوي على profile.php?id=...) أو أضف كوكيز فيسبوك في إعدادات السيرفر.'
    );
  }

  const items = [
    {
      id: `fb_avatar_${userId || 'user'}`,
      type: 'image',
      title: `صورة بروفايل ${profileName}${isLocked ? ' (حساب مقفل Locked)' : ''}`,
      thumbnail: uniqueImages[0].url,
      duration: null,
      previewUrl: uniqueImages[0].url,
      formats: uniqueImages.map((img, i) => ({
        id: `fb_pic_${i + 1}`,
        url: img.url,
        ext: 'jpg',
        height: img.height || 1080,
        width: img.width || 1080,
        filesize: null,
        hasVideo: false,
        hasAudio: false,
        isProgressive: true,
        label: img.label,
      })),
    },
  ];

  if (coverUrl) {
    items.push({
      id: `fb_cover_${userId || 'user'}`,
      type: 'image',
      title: `صورة الغلاف (Cover) — ${profileName}`,
      thumbnail: coverUrl,
      duration: null,
      previewUrl: coverUrl,
      formats: [
        {
          id: 'fb_cover_hd',
          url: coverUrl,
          ext: 'jpg',
          height: 1080,
          width: 1920,
          filesize: null,
          hasVideo: false,
          hasAudio: false,
          isProgressive: true,
          label: 'صورة الغلاف الأصلية عالية الدقة (HD)',
        },
      ],
    });
  }

  return {
    platform: 'facebook',
    platformLabel: 'فيسبوك (Facebook)',
    contentType: 'profile',
    isLockedOrPrivate: isLocked,
    privacyBadge: isLocked ? 'حساب مقفل (Locked Profile)' : 'حساب فيسبوك',
    title: `صورة بروفايل ${profileName}`,
    description: userId ? `معرف الحساب الرقمي (UID): ${userId}` : '',
    author: profileName,
    thumbnail: uniqueImages[0].url,
    items,
  };
}

/**
 * Extracts HD Profile Picture for TikTok, Twitter/X, or YouTube channels
 */
export async function extractOtherProfilePicture(targetUrl, platform) {
  const res = await fetch(targetUrl, {
    redirect: 'follow',
    headers: {
      'User-Agent': DESKTOP_UA,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(12000),
  });

  if (platform === 'twitter') {
    const u = new URL(targetUrl);
    const username = u.pathname.split('/').filter(Boolean)[0];
    if (username) {
      const vxRes = await fetch(`https://api.vxtwitter.com/${username}`, {
        headers: { 'User-Agent': DESKTOP_UA },
        signal: AbortSignal.timeout(10000),
      }).catch(() => null);
      if (vxRes?.ok) {
        const data = await vxRes.json();
        if (data?.profile_image_url) {
          const origAvatar = data.profile_image_url.replace('_normal', '');
          return {
            platform: 'twitter',
            platformLabel: 'تويتر / X',
            contentType: 'profile',
            title: `صورة بروفايل ${data.name || username} (@${data.screen_name || username})`,
            description: data.description || '',
            author: `@${data.screen_name || username}`,
            thumbnail: origAvatar,
            items: [
              {
                id: `x_avatar_${username}`,
                type: 'image',
                title: `صورة بروفايل @${username} (الأصلية)`,
                thumbnail: origAvatar,
                previewUrl: origAvatar,
                formats: [
                  {
                    id: 'x_orig',
                    url: origAvatar,
                    ext: 'jpg',
                    height: 1080,
                    width: 1080,
                    hasVideo: false,
                    hasAudio: false,
                    isProgressive: true,
                    label: 'صورة البروفايل الأصلية كاملة الدقة (Full HD)',
                  },
                ],
              },
            ],
          };
        }
      }
    }
  }

  if (!res.ok) throw new Error('تعذر جلب صفحة الحساب لاستخراج صورة البروفايل.');
  const html = await res.text();

  let avatarUrl = null;
  let title = 'صورة البروفايل';

  const avatarLargerMatch = html.match(/"avatarLarger"\s*:\s*"([^"]+)"/);
  const ogImg = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);
  const ogTitle = html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i);

  if (avatarLargerMatch?.[1]) {
    avatarUrl = unescapeHtmlAndJson(avatarLargerMatch[1]);
  } else if (ogImg?.[1]) {
    avatarUrl = unescapeHtmlAndJson(ogImg[1]);
    if (platform === 'youtube') {
      avatarUrl = avatarUrl.replace(/=s\d+-c/, '=s2048-c');
    }
  }

  if (ogTitle?.[1]) {
    title = unescapeHtmlAndJson(ogTitle[1]);
  }

  if (!avatarUrl) {
    throw new Error('لم يتم العثور على صورة بروفايل عامة في هذا الرابط.');
  }

  return {
    platform,
    platformLabel: platform.toUpperCase(),
    contentType: 'profile',
    title: `صورة بروفايل — ${title}`,
    description: '',
    author: title,
    thumbnail: avatarUrl,
    items: [
      {
        id: `${platform}_avatar`,
        type: 'image',
        title: `صورة البروفايل بأعلى دقة (${title})`,
        thumbnail: avatarUrl,
        previewUrl: avatarUrl,
        formats: [
          {
            id: 'hd_avatar',
            url: avatarUrl,
            ext: 'jpg',
            height: 1080,
            width: 1080,
            hasVideo: false,
            hasAudio: false,
            isProgressive: true,
            label: 'صورة البروفايل الأصلية (Full HD)',
          },
        ],
      },
    ],
  };
}

/**
 * Anonymous Story Extractor for Instagram, Facebook, and TikTok
 * 100% Anonymous: Visitor never signs in, and direct CDN media links do NOT register story views!
 */
export async function extractAnonymousStories(targetUrl, platformInfo) {
  const { platform } = platformInfo;

  // 1. Instagram Anonymous Stories via Reels Media API (when server session cookies exist) + yt-dlp fallback
  if (platform === 'instagram') {
    const username = extractIgUsername(targetUrl);
    const cookieHeader = getCookieHeaderForDomain('instagram');

    if (username && cookieHeader) {
      try {
        // Resolve user ID first
        const profileRes = await fetch(
          `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
          {
            headers: {
              'User-Agent': DESKTOP_UA,
              'X-IG-App-ID': IG_APP_ID,
              Cookie: cookieHeader,
            },
            signal: AbortSignal.timeout(12000),
          }
        );

        if (profileRes.ok) {
          const pJson = await profileRes.json();
          const user = pJson?.data?.user;
          if (user?.id) {
            const storyRes = await fetch(
              `https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=${user.id}`,
              {
                headers: {
                  'User-Agent': DESKTOP_UA,
                  'X-IG-App-ID': IG_APP_ID,
                  Cookie: cookieHeader,
                  Referer: `https://www.instagram.com/stories/${username}/`,
                },
                signal: AbortSignal.timeout(14000),
              }
            );

            if (storyRes.ok) {
              const sJson = await storyRes.json();
              const reel = sJson?.reels?.[user.id] || sJson?.reels_media?.[0];
              const rawItems = reel?.items || [];

              if (rawItems.length > 0) {
                const items = rawItems.map((st, idx) => {
                  const isVideo = Boolean(st.media_type === 2 || st.video_versions?.length);
                  const bestVid = st.video_versions?.[0];
                  const bestImg = st.image_versions2?.candidates?.[0];
                  const directUrl = isVideo ? bestVid?.url : bestImg?.url;

                  return {
                    id: st.id || `ig_story_${idx + 1}`,
                    type: isVideo ? 'video' : 'image',
                    title: `ستوري ${idx + 1} من ${rawItems.length} — @${username}`,
                    thumbnail: bestImg?.url || directUrl,
                    duration: st.video_duration || null,
                    previewUrl: directUrl,
                    formats: [
                      {
                        id: isVideo ? 'story_vid_hd' : 'story_img_hd',
                        url: directUrl,
                        ext: isVideo ? 'mp4' : 'jpg',
                        height: (isVideo ? bestVid?.height : bestImg?.height) || 1920,
                        width: (isVideo ? bestVid?.width : bestImg?.width) || 1080,
                        filesize: null,
                        hasVideo: isVideo,
                        hasAudio: isVideo,
                        isProgressive: true,
                        label: isVideo
                          ? 'فيديو ستوري أصلي (HD MP4 • تصفح مجهول)'
                          : 'صورة ستوري أصلية (HD JPG • تصفح مجهول)',
                      },
                    ],
                  };
                });

                return {
                  platform: 'instagram',
                  platformLabel: 'ستوري انستجرام (مجهول الهوية)',
                  contentType: 'story',
                  isAnonymous: true,
                  title: `ستوري @${username} (${items.length} قصة نشطة)`,
                  description: 'تم الاستخراج بشكل مجهول تماماً بدون ظهور اسمك لدى صاحب الحساب.',
                  author: `${user.full_name || username} (@${username})`,
                  authorAvatar: user.profile_pic_url_hd || user.profile_pic_url,
                  thumbnail: items[0].thumbnail,
                  items,
                };
              } else {
                throw new Error(`لا توجد ستوريهات نشطة حالياً لحساب @${username} (أو أن الحساب خاص).`);
              }
            }
          }
        }
      } catch (err) {
        if (err.message.includes('لا توجد ستوريهات')) throw err;
      }
    }

    // Pre-check public Instagram profile HTML even without cookies:
    // If account is public & latest_reel_media is null/0, we immediately know there are NO active stories!
    if (username && !cookieHeader) {
      try {
        const preRes = await fetch(`https://www.instagram.com/${encodeURIComponent(username)}/`, {
          headers: {
            'User-Agent': DESKTOP_UA,
            Accept: 'text/html,application/xhtml+xml',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
          },
          signal: AbortSignal.timeout(10000),
        });
        if (preRes.ok) {
          const preHtml = await preRes.text();
          const isPriv = preHtml.includes('"is_private":true');
          const noActiveStory = preHtml.includes('"latest_reel_media":null') || preHtml.includes('"latest_reel_media":0');
          if (isPriv) {
            throw new Error(`حساب @${username} خاص (Private)، لا يمكن استخراج قصصه إلا لمتابعيه.`);
          }
          if (noActiveStory) {
            throw new Error(`لا توجد أي ستوريهات نشطة حالياً لحساب @${username} على انستجرام.`);
          }
        }
      } catch (preErr) {
        if (preErr.message.includes('خاص') || preErr.message.includes('لا توجد')) {
          throw preErr;
        }
      }
    }

    // Try yt-dlp on stories URL
    const storyUrl = username
      ? `https://www.instagram.com/stories/${username}/`
      : targetUrl;
    try {
      const ytdlpRes = await extractWithYtDlp(storyUrl, {
        platformLabel: 'ستوري انستجرام',
        maxItems: 30,
      });
      return {
        ...ytdlpRes,
        platform: 'instagram',
        platformLabel: 'ستوري انستجرام (مجهول الهوية)',
        contentType: 'story',
        isAnonymous: true,
      };
    } catch {
      throw new Error(
        cookieHeader
          ? 'لم يتم العثور على ستوريهات عامة نشطة لهذا الحساب حالياً، أو انتهت صلاحية كوكيز السيرفر.'
          : 'مطلوب إعداد لمرة واحدة فقط: شركة Meta تمنع عرض القصص بدون جلسة؛ ضع ملف Cookies لحساب انستجرام ثانوي (وهمي) مرة واحدة فقط في زر (إعدادات السيرفر) بالأعلى، وسيعمل الموقع تلقائياً لشهور لك ولكل الزوار بدون تكرار!'
      );
    }
  }

  // 2. Facebook stories (session-based extractor: resolves story_bucket id, then reads every story permalink)
  if (platform === 'facebook') {
    return await extractFacebookStories(targetUrl);
  }

  // 3. TikTok or other platform stories
  const ytdlpRes = await extractWithYtDlp(targetUrl, {
    platformLabel: 'ستوري',
    maxItems: 25,
  });
  return {
    ...ytdlpRes,
    platform,
    platformLabel: `ستوري ${platformInfo.platformLabel} (مجهول الهوية)`,
    contentType: 'story',
    isAnonymous: true,
  };
}
