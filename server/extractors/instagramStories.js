import { getCookieHeaderForDomain, savePlatformCheckResult } from '../utils/cookies.js';
import { logError, logWarn } from '../utils/logger.js';
import { extractWithYtDlp } from '../utils/ytdlp.js';

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ANDROID_UA =
  'Instagram 317.0.0.34.109 Android (33/13; 420dpi; 1080x2400; samsung; SM-G991B; o1s; exynos2100; en_US; 561516249)';
const WEB_APP_ID = '936619743392459';
const ANDROID_APP_ID = '567067343352427';

// Cached Relay doc_ids (auto-refreshes if Instagram rotates them)
const relayCache = {
  rootDocId: '27981003384861049',
  standaloneDocId: '29794010376906065',
  galleryDocId: '29558612610465144',
  standaloneProviders: [
    'PolarisCommunityNoteStoriesLabelEnabled',
    'PolarisLegalReportEnabled',
  ],
};

/**
 * Extracts username and optional specific story media_id from:
 * - https://www.instagram.com/samer__elmedany/?hl=ar
 * - https://www.instagram.com/stories/samer__elmedany/
 * - https://www.instagram.com/stories/samer__elmedany/3530123456789012345/
 */
function parseIgStoryTarget(urlStr) {
  const u = new URL(urlStr);
  const parts = u.pathname.split('/').filter(Boolean);
  if (!parts.length) return { username: null, mediaId: null };

  if (parts[0].toLowerCase() === 'stories' && parts[1]) {
    if (parts[1].toLowerCase() === 'highlights') {
      return { username: null, mediaId: null, highlightId: parts[2] || null };
    }
    return {
      username: parts[1].replace(/^@/, ''),
      mediaId: parts[2] && /^\d+/.test(parts[2]) ? parts[2] : null,
    };
  }

  const reserved = ['p', 'reel', 'reels', 'tv', 'explore', 'accounts', 'direct', 'about'];
  if (!reserved.includes(parts[0].toLowerCase())) {
    return { username: parts[0].replace(/^@/, ''), mediaId: null };
  }

  return { username: null, mediaId: null };
}

function stripMetaPrefix(rawText) {
  return String(rawText || '')
    .replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;\s*/, '')
    .trim();
}

function safeParseMetaJson(rawText) {
  const cleaned = stripMetaPrefix(rawText);
  if (!cleaned || cleaned.startsWith('<')) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

/** Reads a balanced JSON object starting at the first "{" at/after `from`. */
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
 * Self-healing auto-discovery of Instagram Story Relay doc_ids from live JS bundles
 */
async function refreshStoryRelaySignature(html) {
  if (!html) return relayCache;

  const rootInline = html.match(
    /"queryID"\s*:\s*"(\d{14,24})"[^}]{0,140}?"PolarisLoggedOutDesktopWWWProfileRootContentQuery"/
  );
  if (rootInline?.[1]) relayCache.rootDocId = rootInline[1];

  const rsrcJs = [
    ...new Set(
      [...html.matchAll(/https:\\\/\\\/static\.cdninstagram\.com\\\/rsrc\.php\\\/[^"']+\.js[^"']*/g)].map((m) =>
        m[0].replace(/\\\//g, '/').replace(/\\u0026/g, '&')
      )
    ),
  ];

  let foundStandalone = false;
  for (let i = 0; i < rsrcJs.length && !foundStandalone; i += 25) {
    await Promise.all(
      rsrcJs.slice(i, i + 25).map(async (sUrl) => {
        try {
          const sr = await fetch(sUrl, { signal: AbortSignal.timeout(7000) });
          if (!sr.ok) return;
          const js = await sr.text();

          const sOp = js.match(
            /__d\("PolarisStoriesV3ReelPageStandaloneQuery_instagramRelayOperation",\[\],\(function\([^)]*\)\{[^{}]*exports="(\d{14,24})"/
          );
          if (sOp?.[1]) {
            relayCache.standaloneDocId = sOp[1];
            foundStandalone = true;
          }

          const gOp = js.match(
            /__d\("PolarisStoriesV3ReelPageGalleryQuery_instagramRelayOperation",\[\],\(function\([^)]*\)\{[^{}]*exports="(\d{14,24})"/
          );
          if (gOp?.[1]) relayCache.galleryDocId = gOp[1];

          const paramsMatch = js.match(
            /__d\("PolarisStoriesV3ReelPageStandaloneQuery\$Parameters",\[([^\]]+)\]/
          );
          if (paramsMatch?.[1]) {
            const deps = [...paramsMatch[1].matchAll(/"([A-Za-z0-9_]+)\.relayprovider"/g)].map((m) => m[1]);
            if (deps.length) relayCache.standaloneProviders = deps;
          }
        } catch {
          // ignore individual bundle errors
        }
      })
    );
  }

  return relayCache;
}

/**
 * Resolves username -> numeric pk, profile info, and active-story indicator (`latest_reel_media`)
 * Uses the proven stateless zero-cookie `/api/graphql` gateway (works on VPS IPs without 429 or 1357001!).
 */
async function resolveIgProfileMeta(username, savedCookies) {
  const meta = {
    userId: null,
    fullName: username,
    avatar: null,
    isPrivate: false,
    latestReelMedia: undefined,
    notFound: false,
  };

  // 1. Stateless zero-cookie `/api/graphql` (fast ~400ms, works cleanly from VPS IPs)
  try {
    const lsd = 'AVqbxe3J_YA';
    const res = await fetch('https://www.instagram.com/api/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': DESKTOP_UA,
        'X-IG-App-ID': WEB_APP_ID,
        'X-FB-LSD': lsd,
        'X-ASBD-ID': '129477',
        'X-FB-Friendly-Name': 'PolarisLoggedOutDesktopWWWProfileRootContentQuery',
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
        fb_api_req_friendly_name: 'PolarisLoggedOutDesktopWWWProfileRootContentQuery',
        variables: JSON.stringify({ username }),
        server_timestamps: 'true',
        doc_id: relayCache.rootDocId,
      }),
      signal: AbortSignal.timeout(12000),
    });

    if (res.ok) {
      const json = safeParseMetaJson(await res.text());
      if (json?.data && Object.prototype.hasOwnProperty.call(json.data, 'xig_user_by_username')) {
        const u = json.data.xig_user_by_username;
        if (u === null) {
          meta.notFound = true;
        } else if (u?.pk) {
          meta.userId = String(u.pk);
          meta.fullName = u.full_name || username;
          meta.avatar = u.profile_pic_url || null;
          meta.isPrivate = Boolean(u.is_private);
          meta.latestReelMedia = u.latest_reel_media ?? null;
          return meta;
        }
      }
    }
  } catch {
    // Fall through to HTML lookup
  }

  // 2. Fallback: load profile HTML (supports logged-in session when stateless query misses)
  try {
    const res = await fetch(`https://www.instagram.com/${encodeURIComponent(username)}/`, {
      headers: {
        'User-Agent': DESKTOP_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Sec-Fetch-Dest': 'document',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'none',
        ...(savedCookies ? { Cookie: savedCookies } : {}),
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(14000),
    });

    if (res.status === 404) {
      meta.notFound = true;
      return meta;
    }

    if (res.ok) {
      const html = await res.text();
      const pkMatch =
        html.match(/"xig_user_by_username"\s*:\s*\{\s*"pk"\s*:\s*"(\d+)"/) ||
        html.match(/"page_id"\s*:\s*"profilePage_(\d+)"/) ||
        html.match(/profilePage_(\d+)/) ||
        html.match(/"profile_id"\s*:\s*"(\d+)"/) ||
        html.match(/"target_id"\s*:\s*"(\d+)"/) ||
        html.match(/"props"\s*:\s*\{[^}]*"id"\s*:\s*"(\d{5,})"/) ||
        html.match(/"user_id"\s*:\s*"(\d+)"/);
      if (pkMatch?.[1]) meta.userId = pkMatch[1];

      const xigIdx = html.indexOf('"xig_user_by_username"');
      if (xigIdx !== -1) {
        const uData = readJsonObjectFrom(html, xigIdx + '"xig_user_by_username":'.length);
        if (uData) {
          meta.userId = uData.pk ? String(uData.pk) : meta.userId;
          meta.fullName = uData.full_name || meta.fullName;
          meta.avatar = uData.profile_pic_url || meta.avatar;
          meta.isPrivate = Boolean(uData.is_private);
          if (Object.prototype.hasOwnProperty.call(uData, 'latest_reel_media')) {
            meta.latestReelMedia = uData.latest_reel_media;
          }
        }
      }

      if (html.includes('"is_private":true')) meta.isPrivate = true;
      if (meta.latestReelMedia === undefined) {
        const lr = html.match(/"latest_reel_media"\s*:\s*(\d+|null)/);
        if (lr) meta.latestReelMedia = lr[1] === 'null' ? null : Number(lr[1]);
      }
    }
  } catch {
    // Fall through
  }

  // 3. Fallback: web_profile_info with full CSRF headers (if session exists and userId still missing)
  if (!meta.userId && savedCookies) {
    try {
      const csrf = savedCookies.match(/csrftoken=([^;]+)/)?.[1] || '';
      const res = await fetch(
        `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
        {
          headers: {
            'User-Agent': DESKTOP_UA,
            'X-IG-App-ID': WEB_APP_ID,
            'X-CSRFToken': csrf,
            'X-ASBD-ID': '129477',
            'X-IG-WWW-Claim': '0',
            'X-Requested-With': 'XMLHttpRequest',
            Origin: 'https://www.instagram.com',
            Referer: `https://www.instagram.com/${username}/`,
            'Sec-Fetch-Dest': 'empty',
            'Sec-Fetch-Mode': 'cors',
            'Sec-Fetch-Site': 'same-origin',
            Accept: '*/*',
            Cookie: savedCookies,
          },
          signal: AbortSignal.timeout(10000),
        }
      );
      if (res.ok) {
        const u = safeParseMetaJson(await res.text())?.data?.user;
        if (u?.id) {
          meta.userId = String(u.id);
          meta.fullName = u.full_name || meta.fullName;
          meta.avatar = u.profile_pic_url_hd || u.profile_pic_url || meta.avatar;
          meta.isPrivate = Boolean(u.is_private);
        }
      }
    } catch {
      // ignore
    }
  }

  return meta;
}

/**
 * Extracts raw story items array from any Instagram REST or Relay GraphQL response shape
 */
function extractStoryItemsFromPayload(payload, userId) {
  if (!payload || typeof payload !== 'object') return [];

  const uidStr = String(userId || '');
  const reelCandidates = [];

  // REST /api/v1/feed/reels_media/ shapes
  if (payload.reels && typeof payload.reels === 'object') {
    if (uidStr && payload.reels[uidStr]) reelCandidates.push(payload.reels[uidStr]);
    else reelCandidates.push(...Object.values(payload.reels));
  }
  if (Array.isArray(payload.reels_media)) {
    reelCandidates.push(...payload.reels_media);
  }
  // REST /api/v1/feed/user/{pk}/story/ shape
  if (payload.reel && typeof payload.reel === 'object') {
    reelCandidates.push(payload.reel);
  }

  // Relay GraphQL shapes (`xdt_api__v1__feed__reels_media` / connection edges)
  const data = payload.data || payload;
  const gReels = data?.xdt_api__v1__feed__reels_media;
  if (Array.isArray(gReels?.reels_media)) {
    reelCandidates.push(...gReels.reels_media);
  }
  if (Array.isArray(data?.xdt_api__v1__feed__reels_media__connection?.edges)) {
    for (const edge of data.xdt_api__v1__feed__reels_media__connection.edges) {
      if (edge?.node) reelCandidates.push(edge.node);
    }
  }

  for (const reel of reelCandidates) {
    if (reel && Array.isArray(reel.items) && reel.items.length > 0) {
      return reel.items;
    }
  }

  return [];
}

/**
 * Normalizes raw Instagram story items into SnapFlow's standard media card format
 */
function normalizeStoryItems(rawItems, username, targetMediaId = null) {
  // If user pasted a direct single-story URL (/stories/user/123456/), keep that item first
  let ordered = rawItems;
  if (targetMediaId) {
    const exact = rawItems.filter(
      (it) => String(it.pk || '') === targetMediaId || String(it.id || '').startsWith(`${targetMediaId}_`)
    );
    if (exact.length > 0) {
      ordered = exact;
    }
  }

  const out = [];
  ordered.forEach((st, idx) => {
    const videoVersions = Array.isArray(st.video_versions) ? st.video_versions : [];
    const imageCandidates = Array.isArray(st.image_versions2?.candidates)
      ? st.image_versions2.candidates
      : [];

    const isVideo = Boolean(st.media_type === 2 || videoVersions.length > 0);
    const sortedVideos = [...videoVersions].sort(
      (a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0)
    );
    const sortedImages = [...imageCandidates].sort(
      (a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0)
    );

    const bestVid = sortedVideos[0];
    const bestImg = sortedImages[0];
    const directUrl = isVideo ? bestVid?.url : bestImg?.url;
    if (!directUrl) return;

    const formats = [];
    if (isVideo) {
      const seenVid = new Set();
      sortedVideos.forEach((v, vi) => {
        if (!v?.url || seenVid.has(v.url)) return;
        seenVid.add(v.url);
        const w = v.width || 1080;
        const h = v.height || 1920;
        formats.push({
          id: `ig_story_v_${vi + 1}`,
          url: v.url,
          ext: 'mp4',
          width: w,
          height: h,
          filesize: null,
          hasVideo: true,
          hasAudio: true,
          isProgressive: true,
          label:
            vi === 0
              ? `فيديو ستوري بأعلى جودة (${w}×${h} HD • MP4)`
              : `فيديو ستوري (${w}×${h} • MP4)`,
        });
      });
    } else {
      const w = bestImg?.width || 1080;
      const h = bestImg?.height || 1920;
      formats.push({
        id: 'ig_story_img_hd',
        url: bestImg.url,
        ext: 'jpg',
        width: w,
        height: h,
        filesize: null,
        hasVideo: false,
        hasAudio: false,
        isProgressive: true,
        label: `صورة ستوري أصلية (${w}×${h} HD • JPG)`,
      });
    }

    const total = ordered.length;
    out.push({
      id: String(st.id || st.pk || `ig_story_${idx + 1}`),
      type: isVideo ? 'video' : 'image',
      title: `ستوري ${idx + 1} من ${total} — @${username}`,
      thumbnail: bestImg?.url || directUrl,
      duration: st.video_duration ? Math.round(Number(st.video_duration)) : null,
      previewUrl: directUrl,
      formats,
    });
  });

  return out;
}

/**
 * Instagram Anonymous Stories Extractor
 * Works when the user pastes:
 * - Username (`samer__elmedany` or `@samer__elmedany`)
 * - Profile URL (`https://www.instagram.com/samer__elmedany/?hl=ar`)
 * - Story URL (`https://www.instagram.com/stories/samer__elmedany/` or `/stories/user/media_id/`)
 */
export async function extractInstagramStories(targetUrl) {
  const { username, mediaId, highlightId } = parseIgStoryTarget(targetUrl);

  // If user pasted a Highlight URL, delegate straight to yt-dlp
  if (highlightId) {
    const ytRes = await extractWithYtDlp(targetUrl, {
      platformLabel: 'هايلايت انستجرام',
      maxItems: 40,
    });
    return {
      ...ytRes,
      platform: 'instagram',
      platformLabel: 'هايلايت انستجرام (مجهول الهوية)',
      contentType: 'story',
      isAnonymous: true,
    };
  }

  if (!username) {
    throw new Error('يرجى إدخال اسم حساب انستجرام أو رابط البروفايل أو رابط الاستوري بشكل صحيح.');
  }

  const rawSaved = getCookieHeaderForDomain('instagram');
  const savedCookies = /(?:^|;\s*)sessionid=/.test(rawSaved) ? rawSaved : '';
  const csrfFromSaved = savedCookies.match(/(?:^|;\s*)csrftoken=([^;]+)/)?.[1] || '';
  const actorFromSaved = savedCookies.match(/(?:^|;\s*)ds_user_id=(\d+)/)?.[1] || '0';

  const diag = {
    username,
    mediaId,
    hasSessionCookie: Boolean(savedCookies),
    userId: null,
    isPrivate: false,
    latestReelMedia: undefined,
    methods: {},
  };

  // Step 1: Resolve profile metadata & numeric user pk (fast stateless /api/graphql first!)
  const meta = await resolveIgProfileMeta(username, savedCookies);
  if (meta.notFound) {
    throw new Error(`لم يتم العثور على حساب @${username} على انستجرام. تأكد من صحة اسم المستخدم.`);
  }

  diag.userId = meta.userId;
  diag.isPrivate = meta.isPrivate;
  diag.latestReelMedia = meta.latestReelMedia;

  const hasKnownActiveStory =
    typeof meta.latestReelMedia === 'number' && meta.latestReelMedia > 0;
  const knownNoActiveStory =
    meta.userId &&
    !meta.isPrivate &&
    (meta.latestReelMedia === null || meta.latestReelMedia === 0);

  // Fast exit when public account has NO active stories at all (verified by Instagram's root query)
  if (knownNoActiveStory && !savedCookies) {
    throw new Error(`لا توجد أي ستوريهات نشطة حالياً لحساب @${username} على انستجرام.`);
  }

  // If no logged-in session is configured, inform clearly (Meta requires a session for 24h stories)
  if (!savedCookies) {
    if (meta.isPrivate) {
      throw new Error(`حساب @${username} خاص (Private)، لا يمكن استخراج قصصه بدون حساب متابع له.`);
    }
    throw new Error(
      `حساب @${username} ${hasKnownActiveStory ? 'لديه ستوري نشط حالياً، لكن ' : ''}انستجرام يمنع عرض القصص بدون جلسة مسجَّلة الدخول. أضف كوكيز حساب انستجرام ثانوي (تحتوي sessionid) مرة واحدة من لوحة الإدارة /admin وسيعمل تلقائياً لجميع الزوار!`
    );
  }

  let rawStoryItems = [];
  let sourceUsed = null;
  const tryCapture = (payload, label) => {
    const items = extractStoryItemsFromPayload(payload, meta.userId);
    if (items.length > 0 && rawStoryItems.length === 0) {
      rawStoryItems = items;
      sourceUsed = label;
      return true;
    }
    return false;
  };

  // Helper headers for logged-in web endpoints
  const webHeaders = {
    'User-Agent': DESKTOP_UA,
    'X-IG-App-ID': WEB_APP_ID,
    'X-ASBD-ID': '129477',
    'X-IG-WWW-Claim': '0',
    'X-Requested-With': 'XMLHttpRequest',
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-origin',
    Origin: 'https://www.instagram.com',
    Referer: `https://www.instagram.com/stories/${username}/`,
    Accept: '*/*',
    Cookie: savedCookies,
    ...(csrfFromSaved ? { 'X-CSRFToken': csrfFromSaved } : {}),
  };

  // Method A1: Web GET /api/v1/feed/reels_media/?reel_ids={pk}
  if (meta.userId && rawStoryItems.length === 0) {
    try {
      const r = await fetch(
        `https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(meta.userId)}`,
        { headers: webHeaders, signal: AbortSignal.timeout(12000) }
      );
      const txt = await r.text();
      const json = safeParseMetaJson(txt);
      diag.methods.webReelsGet = json
        ? { status: r.status, reelsKeys: Object.keys(json.reels || {}), count: extractStoryItemsFromPayload(json, meta.userId).length, msg: json.message || null }
        : { status: r.status, nonJson: true, loginPage: txt.includes('loginPage') || txt.includes('PolarisLogin') };
      tryCapture(json, 'web_reels_media_get');
    } catch (err) {
      diag.methods.webReelsGet = { error: err.message };
    }
  }

  // Method A2: Web POST /api/v1/feed/reels_media/ (matches Instagram's own PolarisInstapi for logged-in web)
  if (meta.userId && rawStoryItems.length === 0) {
    try {
      const r = await fetch('https://www.instagram.com/api/v1/feed/reels_media/', {
        method: 'POST',
        headers: {
          ...webHeaders,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ reel_ids: JSON.stringify([String(meta.userId)]) }),
        signal: AbortSignal.timeout(12000),
      });
      const json = safeParseMetaJson(await r.text());
      diag.methods.webReelsPost = json
        ? { status: r.status, count: extractStoryItemsFromPayload(json, meta.userId).length, msg: json.message || null }
        : { status: r.status, nonJson: true };
      tryCapture(json, 'web_reels_media_post');
    } catch (err) {
      diag.methods.webReelsPost = { error: err.message };
    }
  }

  // Method B: Android i.instagram.com/api/v1/feed/reels_media/ with MATCHING Android App-ID (567067343352427)
  if (meta.userId && rawStoryItems.length === 0) {
    for (const [key, epUrl] of [
      ['androidReelsMedia', `https://i.instagram.com/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(meta.userId)}`],
      ['androidUserStory', `https://i.instagram.com/api/v1/feed/user/${encodeURIComponent(meta.userId)}/story/`],
    ]) {
      if (rawStoryItems.length > 0) break;
      try {
        const r = await fetch(epUrl, {
          headers: {
            'User-Agent': ANDROID_UA,
            'X-IG-App-ID': ANDROID_APP_ID,
            Accept: '*/*',
            Cookie: savedCookies,
          },
          signal: AbortSignal.timeout(12000),
        });
        const json = safeParseMetaJson(await r.text());
        diag.methods[key] = json
          ? { status: r.status, count: extractStoryItemsFromPayload(json, meta.userId).length, msg: json.message || null }
          : { status: r.status, nonJson: true };
        tryCapture(json, key);
      } catch (err) {
        diag.methods[key] = { error: err.message };
      }
    }
  }

  // Method C: Load /stories/{username}/ HTML (extract embedded JSON if preloaded) + Relay PolarisStoriesV3ReelPageStandaloneQuery
  if (meta.userId && rawStoryItems.length === 0) {
    try {
      const pageRes = await fetch(`https://www.instagram.com/stories/${encodeURIComponent(username)}/`, {
        headers: {
          'User-Agent': DESKTOP_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'none',
          Cookie: savedCookies,
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(14000),
      });

      const setCookies = pageRes.headers.getSetCookie ? pageRes.headers.getSetCookie() : [];
      const freshCookies = setCookies.map((c) => c.split(';')[0]).join('; ');
      const mergedCookies = [savedCookies, freshCookies].filter(Boolean).join('; ');
      const csrf = mergedCookies.match(/(?:^|;\s*)csrftoken=([^;]+)/)?.[1] || csrfFromSaved;
      const html = pageRes.ok ? await pageRes.text() : '';
      const loginRedirect = /accounts\/login|challenge/.test(pageRes.url);

      diag.methods.storyPage = {
        status: pageRes.status,
        loginRedirect,
        htmlLen: html.length,
      };

      // Check embedded xdt_api__v1__feed__reels_media inside the HTML preload payload
      if (html) {
        const idx = html.indexOf('"xdt_api__v1__feed__reels_media"');
        if (idx !== -1) {
          const obj = readJsonObjectFrom(html, idx + '"xdt_api__v1__feed__reels_media":'.length);
          if (obj) tryCapture({ xdt_api__v1__feed__reels_media: obj }, 'story_html_preload');
        }
      }

      // If still empty, run authenticated Relay PolarisStoriesV3ReelPageStandaloneQuery with fb_dtsg + lsd
      if (rawStoryItems.length === 0 && html && !loginRedirect) {
        const lsd = html.match(/"LSD",\[\],\{"token":"([^"]+)"\}/)?.[1] || '';
        const fbDtsg =
          html.match(/"DTSGInitialData"\s*,\s*\[\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"/)?.[1] ||
          html.match(/"DTSGInitData"\s*,\s*\[\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"/)?.[1] ||
          html.match(/"dtsg"\s*:\s*\{\s*"token"\s*:\s*"([^"]+)"/)?.[1] ||
          '';
        const htmlActor =
          html.match(/"viewerId"\s*:\s*"(\d+)"/)?.[1] ||
          html.match(/"actorID"\s*:\s*"(\d+)"/)?.[1] ||
          actorFromSaved;

        if (lsd && fbDtsg) {
          const callStandalone = async () => {
            const variables = { reel_ids_arr: [String(meta.userId)] };
            for (const p of relayCache.standaloneProviders) {
              variables[`__relay_internal__pv__${p}relayprovider`] = false;
            }
            const gRes = await fetch('https://www.instagram.com/graphql/query', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'User-Agent': DESKTOP_UA,
                'X-IG-App-ID': WEB_APP_ID,
                'X-FB-LSD': lsd,
                'X-CSRFToken': csrf,
                'X-ASBD-ID': '129477',
                'X-FB-Friendly-Name': 'PolarisStoriesV3ReelPageStandaloneQuery',
                'Sec-Fetch-Dest': 'empty',
                'Sec-Fetch-Mode': 'cors',
                'Sec-Fetch-Site': 'same-origin',
                Origin: 'https://www.instagram.com',
                Referer: `https://www.instagram.com/stories/${username}/`,
                Cookie: mergedCookies,
              },
              body: new URLSearchParams({
                av: htmlActor,
                __d: 'www',
                __user: htmlActor,
                __a: '1',
                __req: '1',
                fb_dtsg: fbDtsg,
                lsd,
                fb_api_caller_class: 'RelayModern',
                fb_api_req_friendly_name: 'PolarisStoriesV3ReelPageStandaloneQuery',
                variables: JSON.stringify(variables),
                server_timestamps: 'true',
                doc_id: relayCache.standaloneDocId,
              }),
              signal: AbortSignal.timeout(14000),
            });
            return { status: gRes.status, json: safeParseMetaJson(await gRes.text()) };
          };

          let out = await callStandalone();
          const missingVar = out.json?.errors?.some((e) =>
            String(e.message || '').includes('missing_required_variable_value')
          );
          if ((!out.json?.data || missingVar) && !out.json?.error) {
            await refreshStoryRelaySignature(html);
            out = await callStandalone();
          }

          diag.methods.relayStandalone = {
            status: out.status,
            err: out.json?.error ? `async_${out.json.error}` : out.json?.errors?.[0]?.message || null,
            count: extractStoryItemsFromPayload(out.json, meta.userId).length,
          };
          tryCapture(out.json, 'relay_stories_standalone');
        } else {
          diag.methods.relayStandalone = { skipped: true, hasLsd: Boolean(lsd), hasDtsg: Boolean(fbDtsg) };
        }
      }
    } catch (err) {
      diag.methods.storyPage = { error: err.message };
    }
  }

  // Convert API/GraphQL items into SnapFlow format
  if (rawStoryItems.length > 0) {
    const items = normalizeStoryItems(rawStoryItems, username, mediaId);
    if (items.length > 0) {
      return {
        platform: 'instagram',
        platformLabel: 'ستوري انستجرام (مجهول الهوية)',
        contentType: 'story',
        isAnonymous: true,
        title: `ستوري ${meta.fullName || username} (@${username}) — ${items.length} ${items.length > 1 ? 'قصص نشطة' : 'قصة نشطة'}`,
        description: `تم الاستخراج بشكل مجهول تماماً بدون ظهور اسمك لدى صاحب الحساب (${sourceUsed}).`,
        author: `${meta.fullName || username} (@${username})`,
        authorAvatar: meta.avatar,
        thumbnail: items[0].thumbnail || items[0].previewUrl,
        items,
      };
    }
  }

  // Method D: Final fallback via yt-dlp on /stories/{username}/ (uses saved data/cookies.txt)
  const ytStoryUrl = mediaId
    ? `https://www.instagram.com/stories/${username}/${mediaId}/`
    : `https://www.instagram.com/stories/${username}/`;
  try {
    const ytdlpRes = await extractWithYtDlp(ytStoryUrl, {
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
  } catch (ytErr) {
    diag.methods.ytdlp = { error: String(ytErr.stderr || ytErr.message || '').slice(0, 300) };
  }

  // Clear, accurate Arabic diagnostics + log to /admin!
  const sessionExpired =
    diag.methods.storyPage?.loginRedirect ||
    diag.methods.webReelsGet?.loginPage ||
    diag.methods.webReelsGet?.status === 401 ||
    diag.methods.relayStandalone?.err === 'async_1357001' ||
    String(diag.methods.androidReelsMedia?.msg || '').toLowerCase().includes('login');

  if (knownNoActiveStory) {
    throw new Error(`لا توجد أي ستوريهات نشطة حالياً لحساب @${username} على انستجرام.`);
  }

  if (meta.isPrivate) {
    logWarn('instagram_story', `Private account stories unavailable for @${username}`, {
      url: targetUrl,
      mode: 'story',
      platform: 'instagram',
      details: diag,
    });
    throw new Error(`حساب @${username} خاص (Private)، لا يمكن استخراج قصصه إلا إذا كان الحساب المحفوظ في الكوكيز يتابعه.`);
  }

  logError('instagram_story', `Failed to extract stories for @${username}`, {
    url: targetUrl,
    mode: 'story',
    platform: 'instagram',
    statusCode: sessionExpired ? 401 : 422,
    details: diag,
  });

  if (sessionExpired) {
    if (savedCookies && /sessionid=/i.test(savedCookies)) {
      savePlatformCheckResult('instagram', {
        ok: false,
        state: 'revoked',
        source: 'auto_extract',
        message: 'تم اكتشاف انتهاء/تقييد جلسة انستجرام تلقائياً أثناء استخراج ستوري (Login required).',
      });
    }
    throw new Error(
      'انتهت صلاحية جلسة انستجرام المحفوظة على السيرفر أو تم تقييدها من IP السيرفر (Login required). حدّث كوكيز انستجرام من لوحة /admin.'
    );
  }

  if (hasKnownActiveStory) {
    throw new Error(
      `حساب @${username} لديه ستوري نشط حالياً، لكن انستجرام رفض إرجاعه لجلسة السيرفر (راجع التفاصيل في /admin → سجل الأخطاء).`
    );
  }

  throw new Error(
    `لم يتم العثور على ستوريهات نشطة حالياً لحساب @${username}، أو أن الحساب خاص / انتهت صلاحية الجلسة.`
  );
}
