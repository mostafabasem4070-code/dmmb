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

// Cached Relay operation signatures for Instagram 1080x1080 Full HD profile picture (auto-refreshes if IG rotates doc_id!)
let igProfileRelayCache = {
  rootDocId: '27981003384861049',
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
 * Self-healing auto-discovery of PolarisProfilePageContentQuery & Root query doc_ids from Instagram's live JS bundles
 */
async function refreshIgProfileRelaySignature(html) {
  const rootInline = html.match(/"queryID"\s*:\s*"(\d{14,24})"[^}]{0,120}?"PolarisLoggedOutDesktopWWWProfileRootContentQuery"/);
  if (rootInline?.[1]) {
    igProfileRelayCache.rootDocId = rootInline[1];
  }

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

          const rootMatch = js.match(
            /__d\("PolarisLoggedOutDesktopWWWProfileRootContentQuery_instagramRelayOperation",\[\],\(function\([^)]*\)\{[^{}]*exports="(\d{14,24})"/
          );
          if (rootMatch?.[1]) {
            igProfileRelayCache.rootDocId = rootMatch[1];
          }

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

/**
 * Stateless Zero-Cookie Instagram GraphQL Gateway (`https://www.instagram.com/api/graphql`)
 * Unlike `/graphql/query` (which throws 403 without cookies or 1357001 "Log in to continue" on VPS sessions),
 * `/api/graphql` works cleanly with ZERO cookies and static LSD token!
 */
async function queryIgStatelessApiGraphql(friendlyName, docId, variables, username, lsdToken = 'AVqbxe3J_YA') {
  const lsd = lsdToken || 'AVqbxe3J_YA';
  const res = await fetch('https://www.instagram.com/api/graphql', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': DESKTOP_UA,
      'X-IG-App-ID': IG_APP_ID,
      'X-FB-LSD': lsd,
      'X-ASBD-ID': '129477',
      'X-FB-Friendly-Name': friendlyName,
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'same-origin',
      Origin: 'https://www.instagram.com',
      Referer: `https://www.instagram.com/${username}/`,
    },
    body: new URLSearchParams({
      av: '0',
      __d: 'www',
      __user: '0',
      __a: '1',
      __req: '1',
      lsd,
      fb_api_caller_class: 'RelayModern',
      fb_api_req_friendly_name: friendlyName,
      variables: JSON.stringify(variables),
      server_timestamps: 'true',
      doc_id: String(docId),
    }),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    return { __httpStatus: res.status };
  }
  const rawText = await res.text();
  const cleanText = rawText.replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;\s*/, '').trim();
  return JSON.parse(cleanText);
}

function buildPolarisProfileVars(pk) {
  const vars = {
    enable_integrity_filters: true,
    id: String(pk),
    render_surface: 'PROFILE',
  };
  for (const p of igProfileRelayCache.providers) {
    vars[`__relay_internal__pv__${p}relayprovider`] = p === 'PolarisCannesGuardianExperienceEnabled';
  }
  return vars;
}

async function queryIgRelayHdProfile(username, pk, { lsd, csrf = '', cookieStr = '', fbDtsg = '', actorId = '0' }) {
  const vars = {
    enable_integrity_filters: true,
    id: String(pk),
    render_surface: 'PROFILE',
  };
  for (const p of igProfileRelayCache.providers) {
    vars[`__relay_internal__pv__${p}relayprovider`] = p === 'PolarisCannesGuardianExperienceEnabled';
  }

  const hasSession = /(?:^|;\s*)sessionid=/.test(cookieStr);
  const effectiveUser = hasSession && actorId && actorId !== '0' ? String(actorId) : '0';

  const paramsObj = {
    av: effectiveUser,
    __d: 'www',
    __user: effectiveUser,
    __a: '1',
    __req: '1',
    lsd,
    fb_api_caller_class: 'RelayModern',
    fb_api_req_friendly_name: 'PolarisProfilePageContentQuery',
    variables: JSON.stringify(vars),
    server_timestamps: 'true',
    doc_id: igProfileRelayCache.docId,
  };
  if (hasSession && fbDtsg) {
    paramsObj.fb_dtsg = fbDtsg;
  }

  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded',
    'User-Agent': DESKTOP_UA,
    'X-IG-App-ID': IG_APP_ID,
    'X-FB-LSD': lsd,
    'X-ASBD-ID': '129477',
    'X-FB-Friendly-Name': 'PolarisProfilePageContentQuery',
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-origin',
    Origin: 'https://www.instagram.com',
    Referer: `https://www.instagram.com/${username}/`,
  };
  if (csrf) headers['X-CSRFToken'] = csrf;
  if (cookieStr) headers.Cookie = cookieStr;

  const res = await fetch('https://www.instagram.com/graphql/query', {
    method: 'POST',
    headers,
    body: new URLSearchParams(paramsObj),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    return { __httpStatus: res.status };
  }
  const rawText = await res.text();
  const cleanText = rawText.replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;\s*/, '').trim();
  return JSON.parse(cleanText);
}

/**
 * Fetches a clean anonymous LSD + csrftoken from /accounts/login/ (no sessionid),
 * allowing PolarisProfilePageContentQuery to succeed without fb_dtsg even on VPS!
 */
async function fetchCleanAnonIgTokens() {
  const res = await fetch('https://www.instagram.com/accounts/login/', {
    headers: {
      'User-Agent': DESKTOP_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return null;
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const cookieStr = setCookies.map((c) => c.split(';')[0]).join('; ');
  const csrf = cookieStr.match(/csrftoken=([^;]+)/)?.[1] || '';
  const html = await res.text();
  const lsd = html.match(/"LSD",\[\],\{"token":"([^"]+)"\}/)?.[1] || '';
  if (!lsd) return null;
  return { lsd, csrf, cookieStr, html };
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

  // Step 0: Fast Stateless Zero-Cookie `/api/graphql` Lookup (immune to sessionid 1357001 errors & /api/v1/ 429 limits!)
  try {
    const rootJson = await queryIgStatelessApiGraphql(
      'PolarisLoggedOutDesktopWWWProfileRootContentQuery',
      igProfileRelayCache.rootDocId,
      { username },
      username
    );
    const rootUser = rootJson?.data?.xig_user_by_username;
    diag.statelessRootStatus = rootUser
      ? 'ok'
      : rootJson?.error
        ? `async_err_${rootJson.error}`
        : `http_${rootJson?.__httpStatus || 'empty'}`;
    if (rootUser) {
      userId = rootUser.pk || userId;
      if (!isAnonymousOrInvalidIgAvatar(rootUser.profile_pic_url)) {
        stdPicUrl = rootUser.profile_pic_url;
      }
      fullName = rootUser.full_name || fullName;
      bio = rootUser.biography || bio;
      isPrivate = Boolean(rootUser.is_private);
      diag.hasUserId = Boolean(userId);
    }
  } catch (err) {
    diag.statelessRootStatus = err.message;
  }

  const runStatelessHdQuery = async (lsdHint = 'AVqbxe3J_YA') => {
    if (!userId) return null;
    try {
      const hdJson = await queryIgStatelessApiGraphql(
        'PolarisProfilePageContentQuery',
        igProfileRelayCache.docId,
        buildPolarisProfileVars(userId),
        username,
        lsdHint
      );
      diag.statelessHdStatus = hdJson?.data?.user
        ? 'ok'
        : hdJson?.error
          ? `async_err_${hdJson.error}`
          : hdJson?.errors?.[0]?.message || `http_${hdJson?.__httpStatus || 'empty'}`;
      return hdJson;
    } catch (err) {
      diag.statelessHdStatus = err.message;
      return null;
    }
  };

  // Try getting 1080x1080 HD immediately via stateless `/api/graphql` if Step 0 already resolved userId!
  if (userId) {
    const hdJson0 = await runStatelessHdQuery();
    const u0 = hdJson0?.data?.user;
    if (u0) {
      const best0 =
        u0.hd_profile_pic_url_info?.url ||
        u0.hd_profile_pic_versions?.slice(-1)?.[0]?.url ||
        u0.profile_pic_url;
      if (best0 && !isAnonymousOrInvalidIgAvatar(best0) && detectIgAvatarResolution(best0).isTrueHd) {
        hdPicUrl = best0;
        diag.sourceUsed = 'stateless_api_graphql_fast';
      }
      if (u0.full_name) fullName = u0.full_name;
      if (u0.biography) bio = u0.biography;
      if (typeof u0.is_private === 'boolean') isPrivate = u0.is_private;
    }
  }

  // Step 1: Load the profile document ONLY if we still need userId or 1080x1080 HD URL!
  let html = '';
  let mergedCookies = savedCookies || '';
  let csrf = '';
  let lsd = '';
  let fbDtsg = '';
  let actorId = savedCookies.match(/(?:^|;\s*)ds_user_id=(\d+)/)?.[1] || '0';

  if (!hdPicUrl || !detectIgAvatarResolution(hdPicUrl).isTrueHd) {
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
        fbDtsg =
          html.match(/"DTSGInitialData"\s*,\s*\[\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"/)?.[1] ||
          html.match(/"DTSGInitData"\s*,\s*\[\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"/)?.[1] ||
          html.match(/"dtsg"\s*:\s*\{\s*"token"\s*:\s*"([^"]+)"/)?.[1] ||
          '';
        const htmlActor =
          html.match(/"viewerId"\s*:\s*"(\d+)"/)?.[1] ||
          html.match(/"actorID"\s*:\s*"(\d+)"/)?.[1];
        if (htmlActor && htmlActor !== '0') actorId = htmlActor;

        const pkMatch =
          html.match(/"xig_user_by_username"\s*:\s*\{\s*"pk"\s*:\s*"(\d+)"/) ||
          html.match(/"page_id"\s*:\s*"profilePage_(\d+)"/) ||
          html.match(/profilePage_(\d+)/) ||
          html.match(/"profile_id"\s*:\s*"(\d+)"/) ||
          html.match(/"target_id"\s*:\s*"(\d+)"/) ||
          html.match(/"props"\s*:\s*\{[^}]*"id"\s*:\s*"(\d{5,})"/) ||
          html.match(/"user_id"\s*:\s*"(\d+)"/);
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
        diag.hasDtsg = Boolean(fbDtsg);
        if (userId) break;
      } catch (err) {
        diag.pageError = err.message;
      }
    }
  }

  const applyGqlUser = (gqlUser, sourceName) => {
    if (!gqlUser) return false;
    const bestHd =
      gqlUser.hd_profile_pic_url_info?.url ||
      gqlUser.hd_profile_pic_versions?.slice(-1)?.[0]?.url ||
      gqlUser.profile_pic_url;
    if (bestHd && !isAnonymousOrInvalidIgAvatar(bestHd)) {
      const resCheck = detectIgAvatarResolution(bestHd);
      if (!hdPicUrl || resCheck.isTrueHd) {
        hdPicUrl = bestHd;
        diag.sourceUsed = sourceName;
      }
    } else if (bestHd) {
      diag.rejectedPlaceholder = true;
    }
    if (gqlUser.profile_pic_url && !stdPicUrl && !isAnonymousOrInvalidIgAvatar(gqlUser.profile_pic_url)) {
      stdPicUrl = gqlUser.profile_pic_url;
    }
    if (gqlUser.full_name) fullName = gqlUser.full_name;
    if (gqlUser.biography) bio = gqlUser.biography;
    if (typeof gqlUser.is_private === 'boolean') isPrivate = gqlUser.is_private;
    return Boolean(hdPicUrl && detectIgAvatarResolution(hdPicUrl).isTrueHd);
  };

  // Step 2A: Stateless Zero-Cookie `/api/graphql` HD fetch using userId resolved from HTML!
  // (Crucial on VPS when Step 1 got userId via cookies, because `/api/graphql` works WITHOUT sessionid and NEVER throws 1357001!)
  if ((!hdPicUrl || !detectIgAvatarResolution(hdPicUrl).isTrueHd) && userId) {
    let hdJson = await runStatelessHdQuery(lsd || 'AVqbxe3J_YA');
    const missingVar = hdJson?.errors?.some((e) =>
      String(e.message || '').includes('missing_required_variable_value')
    );
    if ((!hdJson?.data?.user?.hd_profile_pic_url_info?.url || missingVar) && html && !hdJson?.error) {
      await refreshIgProfileRelaySignature(html);
      hdJson = await runStatelessHdQuery(lsd || 'AVqbxe3J_YA');
    }
    applyGqlUser(hdJson?.data?.user, 'stateless_api_graphql');
  }

  // Step 2B: Authenticated `/graphql/query` fallback (with fb_dtsg + actorId)
  if ((!hdPicUrl || !detectIgAvatarResolution(hdPicUrl).isTrueHd) && userId && lsd) {
    try {
      let gqlJson = await queryIgRelayHdProfile(username, userId, {
        lsd,
        csrf,
        cookieStr: mergedCookies,
        fbDtsg,
        actorId,
      });

      diag.gqlStatus = gqlJson?.data?.user
        ? 'ok'
        : gqlJson?.error
          ? `async_err_${gqlJson.error}_${gqlJson.errorSummary || ''}`
          : gqlJson?.errors?.[0]?.message || `http_${gqlJson?.__httpStatus || 'empty'}`;

      applyGqlUser(gqlJson?.data?.user, 'relay_graphql_primary');
    } catch (err) {
      diag.gqlStatus = err.message;
    }
  }

  // Step 3A: Web users/{userId}/info/ with MATCHING Desktop UA + Web App-ID + CSRF (fixes the 403 UA/App-ID mismatch!)
  if ((!hdPicUrl || !detectIgAvatarResolution(hdPicUrl).isTrueHd) && userId && savedCookies) {
    const apiCsrf = savedCookies.match(/csrftoken=([^;]+)/)?.[1] || csrf || '';
    for (const host of ['www.instagram.com', 'i.instagram.com']) {
      try {
        const infoRes = await fetch(`https://${host}/api/v1/users/${userId}/info/`, {
          headers: {
            'User-Agent': DESKTOP_UA,
            'X-IG-App-ID': IG_APP_ID,
            'X-CSRFToken': apiCsrf,
            'X-ASBD-ID': '129477',
            'X-IG-WWW-Claim': '0',
            Origin: 'https://www.instagram.com',
            Referer: `https://www.instagram.com/${username}/`,
            Accept: '*/*',
            Cookie: savedCookies,
          },
          signal: AbortSignal.timeout(10000),
        });
        diag[`infoStatus_${host.split('.')[0]}`] = infoRes.status;
        if (infoRes.ok) {
          const infoJson = await infoRes.json();
          if (applyGqlUser(infoJson?.user, `users_info_${host.split('.')[0]}`)) break;
        }
      } catch (err) {
        diag[`infoErr_${host.split('.')[0]}`] = err.message;
      }
    }
  }

  // Step 3B: Android users/{userId}/info/ with MATCHING Android App-ID (567067343352427)
  if ((!hdPicUrl || !detectIgAvatarResolution(hdPicUrl).isTrueHd) && userId && savedCookies) {
    try {
      const infoRes = await fetch(`https://i.instagram.com/api/v1/users/${userId}/info/`, {
        headers: {
          'User-Agent':
            'Instagram 317.0.0.34.109 Android (33/13; 420dpi; 1080x2400; samsung; SM-G991B; o1s; exynos2100; en_US; 561516249)',
          'X-IG-App-ID': '567067343352427',
          Cookie: savedCookies,
        },
        signal: AbortSignal.timeout(10000),
      });
      diag.mobileApiStatus = infoRes.status;
      if (infoRes.ok) {
        const infoJson = await infoRes.json();
        applyGqlUser(infoJson?.user, 'android_users_info');
      }
    } catch (err) {
      diag.mobileApiError = err.message;
    }
  }

  // Step 3C: Fallback logged-in web_profile_info API (only if still missing userId or HD URL)
  if (savedCookies && (!userId || !hdPicUrl || !detectIgAvatarResolution(hdPicUrl).isTrueHd)) {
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
          if (!isAnonymousOrInvalidIgAvatar(u.profile_pic_url_hd)) {
            hdPicUrl = u.profile_pic_url_hd;
            diag.sourceUsed = 'web_profile_info';
          }
          fullName = u.full_name || fullName;
          bio = u.biography || bio;
          isPrivate = Boolean(u.is_private);
        }
      }
    } catch (err) {
      diag.apiError = err.message;
    }
  }

  // Step 4: Scan embedded HD / standard profile pic occurrences in HTML (matching target user's image filename!)
  if ((!hdPicUrl || !detectIgAvatarResolution(hdPicUrl).isTrueHd) && html) {
    const ogImgRaw = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i)?.[1];
    const ogImg = ogImgRaw ? unescapeHtmlAndJson(ogImgRaw) : null;
    const refUrl = stdPicUrl || (ogImg && !isAnonymousOrInvalidIgAvatar(ogImg) ? ogImg : null);
    const refFileName = refUrl ? refUrl.split('?')[0].split('/').pop() : null;

    const allHdMatches = [
      ...html.matchAll(/"hd_profile_pic_url_info"\s*:\s*\{\s*"url"\s*:\s*"([^"]+)"/g),
      ...html.matchAll(/"profile_pic_url_hd"\s*:\s*"([^"]+)"/g),
    ]
      .map((m) => unescapeHtmlAndJson(m[1]))
      .filter((u) => !refFileName || u.includes(refFileName));

    const candidates = [...allHdMatches, stdPicUrl, ogImg].filter(Boolean);

    for (const c of candidates) {
      if (!isAnonymousOrInvalidIgAvatar(c)) {
        if (!hdPicUrl || detectIgAvatarResolution(c).width > detectIgAvatarResolution(hdPicUrl).width) {
          hdPicUrl = c;
        }
        if (detectIgAvatarResolution(hdPicUrl).isTrueHd) break;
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

function isFbSilhouette(url) {
  if (!url || typeof url !== 'string') return true;
  return (
    url.includes('t1.30497-1') ||
    url.includes('84628273_176159830277856') ||
    url.includes('static.xx.fbcdn.net/rsrc.php') ||
    url.includes('fb_icon')
  );
}

function measureFbCandidateResolution(url, fallbackW = 0, fallbackH = 0) {
  if (!url) return { width: 0, height: 0 };
  // If `ctp=s160x160` or `stp=..._s160x160` is present, Facebook CDN downscales delivery to that small box!
  const downscale = url.match(/[?&]ctp=s(\d+)x(\d+)/) || url.match(/_s(\d+)x(\d+)/);
  if (downscale) {
    return { width: Number(downscale[1]), height: Number(downscale[2]) };
  }
  if (fallbackW && fallbackH) {
    return { width: fallbackW, height: fallbackH };
  }
  const orig = url.match(/[?&]cstp=mx(\d+)x(\d+)/);
  if (orig) {
    return { width: Number(orig[1]), height: Number(orig[2]) };
  }
  return { width: 1080, height: 1080 };
}

/**
 * Extracts TRUE Full-Resolution Facebook Profile Picture & Cover Photo
 * Works EVEN FOR LOCKED FACEBOOK PROFILES (حساب مقفل Locked) at full 1080p-2048p!
 */
export async function extractFacebookProfilePicture(targetUrl) {
  const cookieHeader = getCookieHeaderForDomain('facebook');
  const u = new URL(targetUrl);

  // Check if numeric ID is already in profile.php?id=... or share/numeric path
  let userId = u.searchParams.get('id');
  const pathClean = u.pathname.replace(/^\/+|\/+$/g, '');
  if (!userId && /^\d{6,}$/.test(pathClean)) {
    userId = pathClean;
  }

  let profileName = '';
  let isLocked = false;
  let origWidth = 0;
  let origHeight = 0;
  const candidateImages = [];
  let coverUrl = null;
  const diag = { targetUrl, userId: userId || null, isLocked: false, sources: [] };

  // Step 1: Fetch Facebook profile page to extract numeric userID, real owner name, locked status, and original cstp dimensions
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
    diag.pageStatus = res.status;

    if (res.ok) {
      // Also check final redirected URL for profile.php?id=...
      try {
        const finalU = new URL(res.url);
        if (!userId && finalU.searchParams.get('id')) {
          userId = finalU.searchParams.get('id');
        }
      } catch {
        // ignore
      }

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
        diag.isLocked = true;
      }

      // Extract numeric userID of the PROFILE OWNER (never the viewer's c_user!)
      const idMatch =
        html.match(/"selectedID"\s*:\s*"(\d{5,})"/) ||
        html.match(/"profile_owner"\s*:\s*\{\s*"id"\s*:\s*"(\d{5,})"/) ||
        html.match(/"userID"\s*:\s*"(\d{5,})"/) ||
        html.match(/fb:\/\/profile\/(\d{5,})/) ||
        html.match(/"entity_id"\s*:\s*"(\d{5,})"/) ||
        html.match(/"delegate_page_id"\s*:\s*"(\d{5,})"/);

      if (!userId && idMatch?.[1]) {
        userId = idMatch[1];
      }
      diag.userId = userId || null;

      // Extract REAL profile owner name bound to userId in Relay JSON (fixes "<title>Facebook</title>" on logged-in / locked profiles!)
      if (userId) {
        const uidNameMatch =
          html.match(new RegExp(`"id"\\s*:\\s*"${userId}"[^{}]{0,220}?"name"\\s*:\\s*"([^"]+)"`)) ||
          html.match(new RegExp(`"name"\\s*:\\s*"([^"]+)"[^{}]{0,220}?"id"\\s*:\\s*"${userId}"`));
        if (uidNameMatch?.[1]) {
          try {
            profileName = JSON.parse(`"${uidNameMatch[1]}"`).trim();
          } catch {
            profileName = unescapeHtmlAndJson(uidNameMatch[1]).trim();
          }
        }
      }

      if (!profileName) {
        const nameJsonMatch = html.match(/"name"\s*:\s*"([^"]+)"\s*,\s*"profile_url"/);
        if (nameJsonMatch?.[1]) {
          profileName = unescapeHtmlAndJson(nameJsonMatch[1]).trim();
        }
      }

      if (!profileName) {
        const titleMatch =
          html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i) ||
          html.match(/<title>([^<]+)<\/title>/i);
        if (titleMatch?.[1]) {
          const cleanedTitle = unescapeHtmlAndJson(titleMatch[1])
            .replace(/^\(\d+\)\s*/, '')
            .replace(/\s*\|\s*Facebook.*$/i, '')
            .replace(/\s*-\s*Facebook.*$/i, '')
            .replace(/\s*-\s*فيسبوك.*$/i, '')
            .trim();
          if (
            cleanedTitle &&
            !['facebook', 'فيسبوك', 'log in or sign up'].includes(cleanedTitle.toLowerCase()) &&
            !cleanedTitle.toLowerCase().includes('log in')
          ) {
            profileName = cleanedTitle;
          }
        }
      }

      // Extract original upload dimensions from profilePicLarge `cstp=mxWIDTHxHEIGHT`
      const largePicMatches = [
        ...html.matchAll(/"profilePicLarge"\s*:\s*\{\s*"uri"\s*:\s*"([^"]+)"/g),
        ...html.matchAll(/"profilePicMedium"\s*:\s*\{\s*"uri"\s*:\s*"([^"]+)"/g),
        ...html.matchAll(/"profilePic160"\s*:\s*\{\s*"uri"\s*:\s*"([^"]+)"/g),
      ];

      for (const m of largePicMatches) {
        const uri = unescapeHtmlAndJson(m[1]);
        if (uri.startsWith('http') && !isFbSilhouette(uri)) {
          const cstp = uri.match(/[?&]cstp=mx(\d+)x(\d+)/);
          if (cstp && !origWidth) {
            origWidth = Number(cstp[1]);
            origHeight = Number(cstp[2]);
          }
          const dims = measureFbCandidateResolution(uri);
          candidateImages.push({
            url: uri,
            width: dims.width,
            height: dims.height,
            label:
              dims.width >= 720
                ? `صورة البروفايل عالية الدقة (${dims.width}×${dims.height} HD)`
                : `صورة البروفايل المصغرة (${dims.width}×${dims.height})`,
          });
        }
      }

      // Follow profilePhoto fbid page if available (unlocked profiles) for full uncompressed t39.30808-6 JPEG!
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
              ...pHtml.matchAll(
                /"image"\s*:\s*\{\s*"uri"\s*:\s*"(https:[^"]+fbcdn\.net[^"]+)"\s*,\s*"width"\s*:\s*(\d+)\s*,\s*"height"\s*:\s*(\d+)/g
              ),
            ];
            if (fullMatches.length > 0) {
              fullMatches.sort((a, b) => Number(b[2]) - Number(a[2]));
              const best = fullMatches[0];
              const w = Number(best[2]);
              const h = Number(best[3]);
              if (w > origWidth) {
                origWidth = w;
                origHeight = h;
              }
              candidateImages.push({
                url: unescapeHtmlAndJson(best[1]),
                width: w,
                height: h,
                label: `صورة البروفايل الأصلية كاملة الدقة (${w}×${h} Full HD)`,
              });
              diag.sources.push('photo_fbid_page');
            }
          }
        } catch {
          // Continue with Graph API HD unlock
        }
      }

      const ogImg = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);
      if (ogImg?.[1]) {
        const uri = unescapeHtmlAndJson(ogImg[1]);
        if (uri.startsWith('http') && !isFbSilhouette(uri)) {
          const dims = measureFbCandidateResolution(uri);
          candidateImages.push({
            url: uri,
            width: dims.width,
            height: dims.height,
            label: `صورة البروفايل العامة (${dims.width}×${dims.height})`,
          });
        }
      }

      const coverMatch = html.match(/"cover_photo"\s*:\s*\{[\s\S]{0,400}?"uri"\s*:\s*"([^"]+)"/);
      if (coverMatch?.[1]) {
        const cUri = unescapeHtmlAndJson(coverMatch[1]);
        if (cUri.startsWith('http')) coverUrl = cUri;
      }
    }
  } catch (err) {
    diag.pageError = err.message;
  }

  // Step 2: Facebook Graph API 2048x2048 Full-Resolution Uncropped Endpoint!
  // Unlocks TRUE full-size original profile pictures EVEN ON LOCKED PROFILES (حساب مقفل Locked)!
  if (userId) {
    const FB_PUBLIC_CLIENT_TOKEN = '6628568379|c1e620fa708a1d5696fb991c1bde5662';
    try {
      const graphApiUrl = `https://graph.facebook.com/${userId}/picture?width=2048&height=2048&access_token=${encodeURIComponent(FB_PUBLIC_CLIENT_TOKEN)}&redirect=false`;
      const gRes = await fetch(graphApiUrl, {
        headers: { 'User-Agent': DESKTOP_UA },
        signal: AbortSignal.timeout(10000),
      });
      diag.graphTokenStatus = gRes.status;
      if (gRes.ok) {
        const gJson = await gRes.json();
        const directHdUrl = typeof gJson === 'string' ? gJson : gJson?.data?.url;
        if (directHdUrl && directHdUrl.startsWith('http') && !isFbSilhouette(directHdUrl) && !gJson?.data?.is_silhouette) {
          const w = origWidth || gJson?.data?.width || 1080;
          const h = origHeight || gJson?.data?.height || 1080;
          candidateImages.push({
            url: directHdUrl,
            width: w,
            height: h,
            isUncroppedFullHd: true,
            label:
              origWidth && origHeight
                ? `صورة البروفايل الأصلية كاملة الدقة (${origWidth}×${origHeight} Full HD)`
                : 'صورة البروفايل الأصلية كاملة الدقة (Full HD)',
          });
          diag.sources.push('graph_2048_token');
        }
      }
    } catch (err) {
      diag.graphTokenError = err.message;
    }

    // Secondary Graph redirect check (works for Facebook Pages)
    try {
      const largeRedirectUrl = `https://graph.facebook.com/${userId}/picture?type=large&width=2048&height=2048`;
      const headRes = await fetch(largeRedirectUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'User-Agent': DESKTOP_UA },
        signal: AbortSignal.timeout(8000),
      });
      const loc = headRes.headers.get('location');
      if (loc && loc.startsWith('http') && !isFbSilhouette(loc)) {
        const dims = measureFbCandidateResolution(loc, origWidth || 1080, origHeight || 1080);
        candidateImages.push({
          url: loc,
          width: dims.width,
          height: dims.height,
          label: `صورة البروفايل المباشرة (${dims.width}×${dims.height})`,
        });
      }
    } catch {
      // Ignore
    }
  }

  if (!profileName) {
    profileName = pathClean && pathClean !== 'profile.php' ? pathClean : userId || 'مستخدم فيسبوك';
  }

  // Sort HIGHEST resolution first (and prefer uncropped URLs without ctp=s160x160!) BEFORE deduplicating!
  candidateImages.sort((a, b) => {
    if (Boolean(a.isUncroppedFullHd) !== Boolean(b.isUncroppedFullHd)) {
      return a.isUncroppedFullHd ? -1 : 1;
    }
    return (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0);
  });

  // Deduplicate keeping distinct resolution tiers (e.g. Full HD 1638x1653 + quick 160x160 thumbnail if different)
  const uniqueImages = [];
  const seenUrls = new Set();
  for (const item of candidateImages) {
    const dedupKey = `${item.url.split('?')[0]}_${item.width || 0}x${item.height || 0}`;
    if (!seenUrls.has(dedupKey)) {
      seenUrls.add(dedupKey);
      uniqueImages.push(item);
    }
  }

  if (!uniqueImages.length) {
    logError('facebook_profile', `Failed to extract Facebook avatar for ${targetUrl}`, {
      url: targetUrl,
      mode: 'profile',
      platform: 'facebook',
      details: diag,
    });
    throw new Error(
      'تعذر استخراج صورة بروفايل فيسبوك من هذا الرابط. جرب نسخ رابط الحساب المباشر (أو الرابط الذي يحتوي على profile.php?id=...) أو تأكد من صلاحية كوكيز فيسبوك في لوحة /admin.'
    );
  }

  if ((uniqueImages[0].width || 0) < 400) {
    logWarn('facebook_profile', `Low-res (${uniqueImages[0].width}x${uniqueImages[0].height}) Facebook avatar for ${profileName}`, {
      url: targetUrl,
      mode: 'profile',
      platform: 'facebook',
      details: diag,
    });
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
