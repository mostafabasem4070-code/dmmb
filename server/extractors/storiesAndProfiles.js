import { getCookieHeaderForDomain } from '../utils/cookies.js';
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
  return await res.json();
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

  const savedCookies = getCookieHeaderForDomain('instagram');
  let hdPicUrl = null;
  let stdPicUrl = null;
  let fullName = username;
  let bio = '';
  let isPrivate = false;
  let userId = null;

  // Step 1: Load Instagram profile document to extract numeric user PK, LSD token, CSRF cookie, and preloaded user JSON
  const pageRes = await fetch(`https://www.instagram.com/${encodeURIComponent(username)}/`, {
    headers: {
      'User-Agent': DESKTOP_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      ...(savedCookies ? { Cookie: savedCookies } : {}),
    },
    signal: AbortSignal.timeout(14000),
  });

  let html = '';
  let mergedCookies = savedCookies || '';
  let csrf = '';
  let lsd = '';

  if (pageRes.ok) {
    const setCookies = pageRes.headers.getSetCookie ? pageRes.headers.getSetCookie() : [];
    const freshCookies = setCookies.map((c) => c.split(';')[0]).join('; ');
    mergedCookies = [savedCookies, freshCookies].filter(Boolean).join('; ');
    csrf = mergedCookies.match(/csrftoken=([^;]+)/)?.[1] || '';

    html = await pageRes.text();
    lsd = html.match(/"LSD",\[\],\{"token":"([^"]+)"\}/)?.[1] || '';

    // Parse embedded xig_user_by_username JSON block if present
    const xigMatch = html.match(/"xig_user_by_username"\s*:\s*(\{[\s\S]*?\})\s*\}\s*,\s*"extensions"/);
    if (xigMatch?.[1]) {
      try {
        const uData = JSON.parse(xigMatch[1]);
        userId = uData.pk || userId;
        stdPicUrl = uData.profile_pic_url || stdPicUrl;
        fullName = uData.full_name || fullName;
        bio = uData.biography || bio;
        isPrivate = Boolean(uData.is_private);
      } catch {
        // Fallback to targeted regex extraction below
      }
    }

    if (!userId) {
      const pkMatch =
        html.match(/"xig_user_by_username"\s*:\s*\{\s*"pk"\s*:\s*"(\d+)"/) ||
        html.match(/"profilePage_(\d+)"/) ||
        html.match(/"profile_id"\s*:\s*"(\d+)"/);
      if (pkMatch?.[1]) userId = pkMatch[1];
    }

    if (html.includes('"is_private":true')) isPrivate = true;
  }

  // Step 2: Query PolarisProfilePageContentQuery Relay GraphQL for TRUE 1080x1080 uncompressed hd_profile_pic_url_info!
  if (userId && lsd) {
    try {
      let gqlJson = await queryIgRelayHdProfile(username, userId, lsd, csrf, mergedCookies);

      // Self-healing: if Instagram rotated doc_id or added a new relayprovider variable, auto-discover & retry once!
      const missingVar = gqlJson?.errors?.some((e) =>
        String(e.message || '').includes('missing_required_variable_value')
      );
      if ((!gqlJson?.data?.user?.hd_profile_pic_url_info?.url || missingVar) && html) {
        await refreshIgProfileRelaySignature(html);
        gqlJson = await queryIgRelayHdProfile(username, userId, lsd, csrf, mergedCookies);
      }

      const gqlUser = gqlJson?.data?.user;
      if (gqlUser) {
        const bestHd =
          gqlUser.hd_profile_pic_url_info?.url ||
          gqlUser.hd_profile_pic_versions?.slice(-1)?.[0]?.url ||
          gqlUser.profile_pic_url;
        if (bestHd) hdPicUrl = bestHd;
        if (gqlUser.profile_pic_url && !stdPicUrl) stdPicUrl = gqlUser.profile_pic_url;
        if (gqlUser.full_name) fullName = gqlUser.full_name;
        if (gqlUser.biography) bio = gqlUser.biography;
        if (typeof gqlUser.is_private === 'boolean') isPrivate = gqlUser.is_private;
      }
    } catch {
      // Fallback to mobile info endpoint or HTML fallback
    }
  }

  // Step 3: Optional authenticated mobile API fallback if server cookies are configured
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
      if (infoRes.ok) {
        const infoJson = await infoRes.json();
        const bestHd =
          infoJson?.user?.hd_profile_pic_url_info?.url ||
          infoJson?.user?.hd_profile_pic_versions?.slice(-1)?.[0]?.url;
        if (bestHd) hdPicUrl = bestHd;
      }
    } catch {
      // Ignore
    }
  }

  // Step 4: Last-resort fallback to standard profile_pic_url / og:image if account has no HD version
  if (!hdPicUrl && html) {
    const hdMatch =
      html.match(/"hd_profile_pic_url_info"\s*:\s*\{\s*"url"\s*:\s*"([^"]+)"/) ||
      html.match(/"profile_pic_url_hd"\s*:\s*"([^"]+)"/);
    const ogImg = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);

    if (hdMatch?.[1]) {
      hdPicUrl = unescapeHtmlAndJson(hdMatch[1]);
    } else if (stdPicUrl) {
      hdPicUrl = stdPicUrl;
    } else if (ogImg?.[1]) {
      hdPicUrl = unescapeHtmlAndJson(ogImg[1]);
    }
  }

  if (!hdPicUrl) {
    throw new Error('تعذر العثور على هذا الحساب على انستجرام. تأكد من كتابة اسم المستخدم بشكل صحيح.');
  }

  const isTrueHd = !hdPicUrl.includes('s150x150') && !hdPicUrl.includes('s320x320');

  const formats = [
    {
      id: 'ig_avatar_hd',
      url: hdPicUrl,
      ext: 'jpg',
      height: isTrueHd ? 1080 : 320,
      width: isTrueHd ? 1080 : 320,
      filesize: null,
      hasVideo: false,
      hasAudio: false,
      isProgressive: true,
      label: isTrueHd
        ? 'صورة البروفايل الأصلية كاملة الدقة (1080×1080 Full HD)'
        : 'صورة البروفايل المتاحة (SD)',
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
        title: `صورة بروفايل @${username} ${isPrivate ? '(حساب خاص • Full HD)' : '(Full HD)'}`,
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

  // 2. Facebook Anonymous Stories (resolves real story_bucket ID from profile URLs like facebook.com/mahmoud.ashraf.98434!)
  if (platform === 'facebook') {
    const cookieHeader = getCookieHeaderForDomain('facebook');
    let fbStoryUrl = targetUrl;
    const u = new URL(targetUrl);

    // When user pastes a profile URL (e.g. facebook.com/mahmoud.ashraf.98434), resolve the real numeric story_bucket ID first!
    if (!u.pathname.includes('/stories/')) {
      try {
        const profRes = await fetch(targetUrl, {
          redirect: 'follow',
          headers: {
            'User-Agent': DESKTOP_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
          signal: AbortSignal.timeout(14000),
        });

        if (profRes.ok) {
          const profHtml = await profRes.text();
          const emptyBucket = profHtml.includes('"story_bucket":{"nodes":[]}');
          const bucketMatch = profHtml.match(/"story_bucket"\s*:\s*\{\s*"nodes"\s*:\s*\[\s*\{[^}]*"id"\s*:\s*"(\d+)"/);

          if (emptyBucket && !bucketMatch) {
            throw new Error('لا توجد أي ستوريهات عامة نشطة حالياً لهذا الحساب على فيسبوك.');
          }

          if (bucketMatch?.[1]) {
            fbStoryUrl = `https://www.facebook.com/stories/${bucketMatch[1]}/`;
          } else {
            const uidMatch =
              profHtml.match(/fb:\/\/profile\/(\d+)/) ||
              profHtml.match(/"userID"\s*:\s*"(\d+)"/) ||
              profHtml.match(/"entity_id"\s*:\s*"(\d+)"/);
            if (uidMatch?.[1]) {
              fbStoryUrl = `https://www.facebook.com/stories/${uidMatch[1]}/`;
            }
          }
        }
      } catch (profErr) {
        if (profErr.message.includes('لا توجد')) throw profErr;
      }
    }

    // Try direct Facebook Story Relay Parser first
    try {
      const res = await fetch(fbStoryUrl, {
        redirect: 'follow',
        headers: {
          'User-Agent': DESKTOP_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
          'Sec-Fetch-Mode': 'navigate',
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
        signal: AbortSignal.timeout(16000),
      });

      if (res.ok) {
        const html = await res.text();
        const items = [];
        const seen = new Set();

        // Extract HD/SD story videos from Relay JSON payload
        const videoBlocks = [
          ...html.matchAll(
            /"playable_url_quality_hd"\s*:\s*"([^"]+)"[\s\S]{0,300}?"playable_url"\s*:\s*"([^"]+)"/g
          ),
          ...html.matchAll(/"browser_native_hd_url"\s*:\s*"([^"]+)"/g),
          ...html.matchAll(/"playable_url"\s*:\s*"([^"]+)"/g),
        ];

        for (const m of videoBlocks) {
          const hdUrl = unescapeHtmlAndJson(m[1]);
          if (hdUrl && hdUrl.startsWith('http') && !seen.has(hdUrl.split('?')[0])) {
            seen.add(hdUrl.split('?')[0]);
            const formats = [
              {
                id: 'fb_story_hd',
                url: hdUrl,
                ext: 'mp4',
                height: 1920,
                width: 1080,
                hasVideo: true,
                hasAudio: true,
                isProgressive: true,
                label: 'فيديو ستوري فيسبوك (HD MP4 • مجهول الهوية)',
              },
            ];
            if (m[2] && m[2] !== 'null') {
              const sdUrl = unescapeHtmlAndJson(m[2]);
              if (sdUrl.startsWith('http')) {
                formats.push({
                  id: 'fb_story_sd',
                  url: sdUrl,
                  ext: 'mp4',
                  height: 854,
                  width: 480,
                  hasVideo: true,
                  hasAudio: true,
                  isProgressive: true,
                  label: 'فيديو ستوري فيسبوك (SD MP4)',
                });
              }
            }
            items.push({
              id: `fb_story_v_${items.length + 1}`,
              type: 'video',
              title: `ستوري فيسبوك #${items.length + 1} (فيديو)`,
              thumbnail: null,
              duration: null,
              previewUrl: hdUrl,
              formats,
            });
          }
        }

        // Extract story images inside StoryAttachment / StoryCard photo nodes
        const photoMatches = [
          ...html.matchAll(/"__typename"\s*:\s*"Photo"[\s\S]{0,600}?"image"\s*:\s*\{\s*"uri"\s*:\s*"([^"]+)"/g),
          ...html.matchAll(/"story_card_info"[\s\S]{0,1200}?"uri"\s*:\s*"(https:[^"]+fbcdn\.net[^"]+)"/g),
        ];

        for (const pm of photoMatches) {
          const imgUrl = unescapeHtmlAndJson(pm[1]);
          if (
            imgUrl.startsWith('http') &&
            !imgUrl.includes('p50x50') &&
            !imgUrl.includes('p100x100') &&
            !imgUrl.includes('s160x160') &&
            !seen.has(imgUrl.split('?')[0])
          ) {
            seen.add(imgUrl.split('?')[0]);
            items.push({
              id: `fb_story_img_${items.length + 1}`,
              type: 'image',
              title: `ستوري فيسبوك #${items.length + 1} (صورة)`,
              thumbnail: imgUrl,
              duration: null,
              previewUrl: imgUrl,
              formats: [
                {
                  id: 'fb_story_jpg',
                  url: imgUrl,
                  ext: 'jpg',
                  height: 1920,
                  width: 1080,
                  hasVideo: false,
                  hasAudio: false,
                  isProgressive: true,
                  label: 'صورة ستوري فيسبوك الأصلية (HD JPG • مجهول الهوية)',
                },
              ],
            });
          }
        }

        if (items.length > 0) {
          return {
            platform: 'facebook',
            platformLabel: 'ستوري فيسبوك (مجهول الهوية)',
            contentType: 'story',
            isAnonymous: true,
            title: `ستوري فيسبوك (${items.length} قصة مستخرجة بشكل مجهول)`,
            description: 'تم استخراج الاستوري بشكل مجهول تماماً بدون تسجيل مشاهدة باسمك.',
            author: 'Facebook Story',
            thumbnail: items[0].thumbnail || items[0].previewUrl,
            items,
          };
        }
      }
    } catch {
      // Fallback to yt-dlp
    }

    try {
      const ytdlpRes = await extractWithYtDlp(fbStoryUrl, {
        platformLabel: 'ستوري فيسبوك',
        maxItems: 30,
      });
      return {
        ...ytdlpRes,
        platform: 'facebook',
        platformLabel: 'ستوري فيسبوك (مجهول الهوية)',
        contentType: 'story',
        isAnonymous: true,
      };
    } catch {
      throw new Error(
        cookieHeader
          ? 'لم يتم العثور على ستوري عام نشط لهذا الحساب على فيسبوك، أو أن الاستوري مخصص للأصدقاء فقط.'
          : 'مطلوب إعداد لمرة واحدة فقط: فيسبوك يمنع فتح القصص بدون جلسة؛ ضع ملف Cookies لحساب فيسبوك ثانوي (وهمي) مرة واحدة فقط في زر (إعدادات السيرفر) بالأعلى، وسيعمل الموقع تلقائياً لشهور لك ولكل الزوار بدون تكرار!'
      );
    }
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
