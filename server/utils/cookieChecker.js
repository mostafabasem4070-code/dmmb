import {
  SUPPORTED_PLATFORMS,
  getCookieHeaderForDomain,
  getCookiesStatus,
  savePlatformCheckResult,
} from './cookies.js';
import { logInfo, logWarn } from './logger.js';

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IG_WEB_APP_ID = '936619743392459';

function extractCookieValue(cookieHeader, name) {
  const re = new RegExp(`(?:^|;\\s*)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=([^;]+)`);
  const m = String(cookieHeader || '').match(re);
  return m ? decodeURIComponent(m[1]) : '';
}

async function checkFacebookCookie(platformDiag) {
  const cookie = getCookieHeaderForDomain('facebook');
  if (!platformDiag.present) {
    return { ok: false, state: 'missing', message: 'لا توجد كوكيز مضافة لفيسبوك.' };
  }
  if (!platformDiag.hasSessionKeys) {
    return {
      ok: false,
      state: 'incomplete',
      message: `ملف فيسبوك ينقصه مفاتيح تسجيل الدخول: ${platformDiag.missingKeys.join('، ')}.`,
    };
  }

  const cUser = extractCookieValue(cookie, 'c_user');

  const res = await fetch('https://www.facebook.com/me', {
    method: 'GET',
    headers: {
      'User-Agent': DESKTOP_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      Cookie: cookie,
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(12000),
  });

  const loc = res.headers.get('location') || '';
  if (/\/checkpoint/i.test(loc)) {
    return {
      ok: false,
      state: 'revoked',
      httpStatus: res.status,
      message: 'فيسبوك يطلب تأكيد الهوية (Checkpoint) لهذا الحساب. افتحه في المتصفح ثم أعد تصدير الكوكيز.',
    };
  }
  if (/\/(login|recover)/i.test(loc)) {
    return {
      ok: false,
      state: 'revoked',
      httpStatus: res.status,
      message: 'انتهت صلاحية جلسة فيسبوك (تم تسجيل الخروج من السيرفر). صدّر كوكيز جديدة.',
    };
  }

  if (res.status >= 300 && res.status < 400 && loc) {
    const cleanTarget = loc.startsWith('http') ? loc : `https://www.facebook.com${loc}`;
    let hint = cUser ? `UID: ${cUser}` : null;
    try {
      const u = new URL(cleanTarget);
      const slug = u.pathname.replace(/^\/+|\/+$/g, '');
      if (slug && slug !== 'profile.php') hint = `@${slug}`;
    } catch {
      // keep UID hint
    }
    return {
      ok: true,
      state: 'ok',
      httpStatus: res.status,
      accountHint: hint,
      message: 'جلسة فيسبوك نشطة وصالحة فعلياً (تم تأكيد الدخول من خادم Meta).',
    };
  }

  if (res.ok) {
    const html = await res.text();
    const userMatch = html.match(/"USER_ID":"(\d+)"/);
    if (userMatch && userMatch[1] !== '0') {
      return {
        ok: true,
        state: 'ok',
        httpStatus: res.status,
        accountHint: `UID: ${userMatch[1]}`,
        message: 'جلسة فيسبوك نشطة وصالحة فعلياً.',
      };
    }
    if (html.includes('/login/') || userMatch?.[1] === '0') {
      return {
        ok: false,
        state: 'revoked',
        httpStatus: res.status,
        message: 'فيسبوك أعاد صفحة غير مسجّلة الدخول — انتهت صلاحية الجلسة أو تم إبطالها.',
      };
    }
  }

  return {
    ok: false,
    state: res.status === 429 ? 'rate_limited' : 'error',
    httpStatus: res.status,
    message:
      res.status === 429
        ? 'فيسبوك فرض تقييداً مؤقتاً للطلبات (HTTP 429) — هذا لا يعني بالضرورة انتهاء الجلسة.'
        : `تعذر تأكيد جلسة فيسبوك (HTTP ${res.status}).`,
  };
}

async function checkInstagramCookie(platformDiag) {
  const cookie = getCookieHeaderForDomain('instagram');
  if (!platformDiag.present) {
    return { ok: false, state: 'missing', message: 'لا توجد كوكيز مضافة لانستجرام.' };
  }
  if (!platformDiag.hasSessionKeys) {
    return {
      ok: false,
      state: 'incomplete',
      message: 'ملف انستجرام ينقصه مفتاح تسجيل الدخول sessionid.',
    };
  }

  const csrf = extractCookieValue(cookie, 'csrftoken') || 'missing';
  const res = await fetch('https://www.instagram.com/api/v1/accounts/current_user/?edit=true', {
    method: 'GET',
    headers: {
      'User-Agent': DESKTOP_UA,
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'X-IG-App-ID': IG_WEB_APP_ID,
      'X-CSRFToken': csrf,
      'X-Requested-With': 'XMLHttpRequest',
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'same-origin',
      Referer: 'https://www.instagram.com/accounts/edit/',
      Cookie: cookie,
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(12000),
  });

  const loc = res.headers.get('location') || '';
  if (/\/(accounts\/login|challenge)/i.test(loc)) {
    return {
      ok: false,
      state: /challenge/i.test(loc) ? 'challenge' : 'revoked',
      httpStatus: res.status,
      message: /challenge/i.test(loc)
        ? 'انستجرام يطلب تأكيد أمني (Challenge) لهذا الحساب من المتصفح.'
        : 'انتهت صلاحية جلسة انستجرام (تم تحويل الطلب لصفحة تسجيل الدخول). صدّر كوكيز جديدة.',
    };
  }

  if (res.status === 429) {
    return {
      ok: false,
      state: 'rate_limited',
      httpStatus: 429,
      message: 'انستجرام فرض تقييداً مؤقتاً للطلبات (HTTP 429) — هذا لا يعني بالضرورة انتهاء الكوكيز.',
    };
  }

  const rawText = await res.text();
  let json = null;
  try {
    json = JSON.parse(rawText.replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;\s*/, ''));
  } catch {
    json = null;
  }

  if (res.ok && json?.user?.username) {
    return {
      ok: true,
      state: 'ok',
      httpStatus: res.status,
      accountHint: `@${json.user.username}`,
      message: `جلسة انستجرام نشطة ومؤكدة (@${json.user.username}).`,
    };
  }

  const msg = String(json?.message || '').toLowerCase();
  if (
    res.status === 401 ||
    res.status === 403 ||
    msg.includes('login_required') ||
    msg.includes('user_has_logged_out') ||
    json?.require_login
  ) {
    return {
      ok: false,
      state: 'revoked',
      httpStatus: res.status,
      message: 'رفض انستجرام الجلسة (login_required) — الكوكيز منتهية أو تم تسجيل الخروج منها.',
    };
  }

  if (msg.includes('checkpoint') || msg.includes('challenge')) {
    return {
      ok: false,
      state: 'challenge',
      httpStatus: res.status,
      message: 'انستجرام يطلب تأكيد الحساب أمنياً (Checkpoint/Challenge).',
    };
  }

  // Fallback check via HTML /accounts/edit/ redirect
  if (!res.ok || !json) {
    const htmlRes = await fetch('https://www.instagram.com/accounts/edit/', {
      method: 'GET',
      headers: {
        'User-Agent': DESKTOP_UA,
        Accept: 'text/html,application/xhtml+xml',
        Cookie: cookie,
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
    const htmlLoc = htmlRes.headers.get('location') || '';
    if (/accounts\/login/i.test(htmlLoc)) {
      return {
        ok: false,
        state: 'revoked',
        httpStatus: htmlRes.status,
        message: 'انتهت صلاحية جلسة انستجرام (accounts/edit حُوّل لصفحة تسجيل الدخول).',
      };
    }
    if (/challenge/i.test(htmlLoc)) {
      return {
        ok: false,
        state: 'challenge',
        httpStatus: htmlRes.status,
        message: 'انستجرام يطلب التحقق الأمني (Challenge) لهذا الحساب.',
      };
    }
    if (htmlRes.status === 429) {
      return {
        ok: false,
        state: 'rate_limited',
        httpStatus: 429,
        message: 'انستجرام فرض تقييداً مؤقتاً للطلبات (HTTP 429).',
      };
    }
  }

  return {
    ok: false,
    state: 'error',
    httpStatus: res.status,
    message: `تعذر تأكيد جلسة انستجرام (HTTP ${res.status}).`,
  };
}

async function checkYoutubeCookie(platformDiag) {
  // Merge both youtube.com and google.com cookies safely without duplicates
  const merged = new Map();
  for (const part of `${getCookieHeaderForDomain('google.com')}; ${getCookieHeaderForDomain('youtube')}`.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) merged.set(k, v);
    }
  }
  const combinedCookie = Array.from(merged.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

  if (!platformDiag.present) {
    return { ok: false, state: 'missing', message: 'لا توجد كوكيز مضافة ليوتيوب.' };
  }
  if (!platformDiag.hasSessionKeys) {
    return {
      ok: false,
      state: 'incomplete',
      message: 'ملف يوتيوب ينقصه مفاتيح تسجيل الدخول الأساسية (LOGIN_INFO أو SID أو __Secure-1PSID).',
    };
  }

  const res = await fetch('https://www.youtube.com/', {
    method: 'GET',
    headers: {
      'User-Agent': DESKTOP_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      Cookie: combinedCookie,
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(14000),
  });

  const loc = res.headers.get('location') || '';
  if (/accounts\.google\.com\/ServiceLogin/i.test(loc)) {
    return {
      ok: false,
      state: 'revoked',
      httpStatus: res.status,
      message: 'انتهت صلاحية جلسة يوتيوب/Google (تم التحويل لصفحة تسجيل الدخول).',
    };
  }

  if (res.status === 429) {
    return {
      ok: false,
      state: 'rate_limited',
      httpStatus: 429,
      message: 'Google فرض تقييداً مؤقتاً للطلبات (HTTP 429) على IP السيرفر.',
    };
  }

  const html = await res.text();
  const loggedInTrue = /"LOGGED_IN"\s*:\s*true/.test(html);
  const loggedInFalse = /"LOGGED_IN"\s*:\s*false/.test(html);

  const hasFreshRot = platformDiag.requiredKeys?.some(
    (k) => k.isRotating && k.present && k.status !== 'expired'
  );

  if (loggedInTrue) {
    if (!hasFreshRot) {
      return {
        ok: true,
        state: 'warning',
        httpStatus: res.status,
        message:
          'مسجّل الدخول على يوتيوب، لكن مفتاح التدوير __Secure-1PSIDTS / __Secure-3PSIDTS مفقود أو منتهي — قد يرفضه yt-dlp مع فيديوهات VPS.',
      };
    }
    return {
      ok: true,
      state: 'ok',
      httpStatus: res.status,
      message: 'جلسة يوتيوب نشطة ومؤكدة فعلياً من خادم Google (LOGGED_IN: true).',
    };
  }

  if (loggedInFalse) {
    return {
      ok: false,
      state: 'revoked',
      httpStatus: res.status,
      message:
        'رفض يوتيوب الجلسة (LOGGED_IN: false) — الكوكيز منتهية أو تم تدويرها/إبطالها عند استخدامها من IP السيرفر.',
    };
  }

  return {
    ok: false,
    state: 'error',
    httpStatus: res.status,
    message: `تعذر قراءة حالة تسجيل الدخول من صفحة يوتيوب (HTTP ${res.status}).`,
  };
}

async function checkTikTokCookie(platformDiag) {
  if (!platformDiag.present) {
    return { ok: false, state: 'missing', message: 'لا توجد كوكيز مضافة لتيك توك (الفيديوهات العامة تعمل بدونها).' };
  }
  if (!platformDiag.hasSessionKeys) {
    return {
      ok: false,
      state: 'incomplete',
      message: 'كوكيز تيك توك مضافة بدون sessionid / sid_tt.',
    };
  }

  const cookie = getCookieHeaderForDomain('tiktok');
  const res = await fetch('https://www.tiktok.com/passport/web/account/info/', {
    method: 'GET',
    headers: {
      'User-Agent': DESKTOP_UA,
      Accept: 'application/json',
      Referer: 'https://www.tiktok.com/',
      Cookie: cookie,
    },
    signal: AbortSignal.timeout(10000),
  });

  if (res.status === 429) {
    return {
      ok: false,
      state: 'rate_limited',
      httpStatus: 429,
      message: 'تيك توك فرض تقييداً مؤقتاً (HTTP 429).',
    };
  }

  const json = await res.json().catch(() => null);
  if (json?.message === 'success' && json?.data?.username) {
    return {
      ok: true,
      state: 'ok',
      httpStatus: res.status,
      accountHint: `@${json.data.username}`,
      message: `جلسة تيك توك نشطة ومؤكدة (@${json.data.username}).`,
    };
  }
  if (json?.data?.error_code === 1006 || json?.data?.description?.toLowerCase?.().includes('login')) {
    return {
      ok: false,
      state: 'revoked',
      httpStatus: res.status,
      message: 'انتهت صلاحية جلسة تيك توك.',
    };
  }

  return {
    ok: false,
    state: 'error',
    httpStatus: res.status,
    message: `تعذر تأكيد جلسة تيك توك (HTTP ${res.status}).`,
  };
}

async function checkTwitterCookie(platformDiag) {
  if (!platformDiag.present) {
    return { ok: false, state: 'missing', message: 'لا توجد كوكيز مضافة لتويتر / X (المنشورات العامة تعمل بدونها).' };
  }
  if (!platformDiag.hasSessionKeys) {
    return {
      ok: false,
      state: 'incomplete',
      message: 'كوكيز تويتر / X ينقصها auth_token.',
    };
  }

  const cookie = getCookieHeaderForDomain('twitter') || getCookieHeaderForDomain('x.com');
  const res = await fetch('https://x.com/home', {
    method: 'GET',
    headers: {
      'User-Agent': DESKTOP_UA,
      Accept: 'text/html,application/xhtml+xml',
      Cookie: cookie,
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  });
  const loc = res.headers.get('location') || '';
  if (/\/(i\/flow\/login|login)/i.test(loc)) {
    return {
      ok: false,
      state: 'revoked',
      httpStatus: res.status,
      message: 'انتهت صلاحية جلسة تويتر / X (auth_token مرفوض).',
    };
  }
  if (res.ok || (res.status >= 300 && res.status < 400)) {
    return {
      ok: true,
      state: 'ok',
      httpStatus: res.status,
      message: 'جلسة تويتر / X تبدو صالحة ونشطة.',
    };
  }
  return {
    ok: false,
    state: res.status === 429 ? 'rate_limited' : 'error',
    httpStatus: res.status,
    message: `تعذر تأكيد جلسة تويتر / X (HTTP ${res.status}).`,
  };
}

export async function checkPlatformCookieLive(platform) {
  const target = String(platform || '').toLowerCase();
  if (!SUPPORTED_PLATFORMS.includes(target)) {
    throw new Error('اسم المنصة غير مدعوم.');
  }

  const before = getCookiesStatus();
  const diag = before.platforms?.[target];
  let result;

  try {
    if (target === 'facebook') result = await checkFacebookCookie(diag);
    else if (target === 'instagram') result = await checkInstagramCookie(diag);
    else if (target === 'youtube') result = await checkYoutubeCookie(diag);
    else if (target === 'tiktok') result = await checkTikTokCookie(diag);
    else result = await checkTwitterCookie(diag);
  } catch (err) {
    result = {
      ok: false,
      state: 'error',
      message: `فشل الاتصال أثناء فحص جلسة ${diag?.label || target}: ${err.message}`,
    };
  }

  const finalResult = { ...result, source: 'manual', checkedAt: new Date().toISOString() };
  savePlatformCheckResult(target, finalResult);

  if (finalResult.ok && finalResult.state === 'ok') {
    logInfo('cookie_check', `[${target}] ${finalResult.message}`, {
      platform: target,
      statusCode: finalResult.httpStatus ?? null,
    });
  } else {
    logWarn('cookie_check', `[${target}] ${finalResult.message}`, {
      platform: target,
      statusCode: finalResult.httpStatus ?? null,
      details: { state: finalResult.state },
    });
  }

  return finalResult;
}

export async function checkAllCookiesLive() {
  const status = getCookiesStatus();
  const targets = SUPPORTED_PLATFORMS.filter((p) => status.platforms?.[p]?.present);
  const results = {};

  await Promise.all(
    targets.map(async (p) => {
      results[p] = await checkPlatformCookieLive(p);
    })
  );

  return {
    results,
    cookies: getCookiesStatus(),
  };
}
