import { getCookieHeaderForDomain, savePlatformCheckResult } from '../utils/cookies.js';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function headers(cookie) {
  return {
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    ...(cookie ? { Cookie: cookie } : {}),
  };
}

async function getHtml(url, cookie) {
  const res = await fetch(url, {
    headers: headers(cookie),
    redirect: 'follow',
    signal: AbortSignal.timeout(20000),
  });
  const html = await res.text();
  return { res, html, loggedOut: /facebook\.com\/(login|checkpoint)/.test(res.url) };
}

/** Extracts a balanced JSON object starting at the first "{" at/after `from`. */
function readJsonObject(str, from) {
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

/** Finds every story-media object ("media":{"__typename":"Photo"|"Video",...}) inside a story page. */
function collectMediaObjects(html) {
  const found = new Map();
  const re = /"attachments":\[\{"media":\{"__typename":"(Photo|Video)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const obj = readJsonObject(html, m.index + '"attachments":[{"media":'.length - 1);
    if (obj?.id && !found.has(obj.id)) found.set(obj.id, obj);
  }
  return [...found.values()];
}

function dimsFromUrl(url) {
  const m = url.match(/cstp=mx(\d+)x(\d+)/) || url.match(/ctp=s(\d+)x(\d+)/);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 0, height: 0 };
}

function mediaToItem(media, idx, total, ownerName) {
  const title = `ستوري ${idx + 1} من ${total}${ownerName ? ` — ${ownerName}` : ''}`;

  if (media.__typename === 'Video') {
    const cand = [
      ['playable_url_quality_hd', 'جودة عالية HD'],
      ['browser_native_hd_url', 'جودة عالية HD'],
      ['playable_url', 'جودة قياسية'],
      ['browser_native_sd_url', 'جودة قياسية'],
    ];
    const formats = [];
    const seen = new Set();
    for (const [key, label] of cand) {
      const url = media[key];
      if (url && !seen.has(url)) {
        seen.add(url);
        formats.push({
          id: `fb_story_${key}`,
          url,
          ext: 'mp4',
          height: media.height || 1920,
          width: media.width || 1080,
          hasVideo: true,
          hasAudio: true,
          isProgressive: true,
          label: `فيديو ستوري (${label} • MP4)`,
        });
      }
    }
    if (!formats.length) return null;
    const thumb = media.preferred_thumbnail?.image?.uri || media.thumbnailImage?.uri || null;
    return {
      id: `fb_story_${media.id}`,
      type: 'video',
      title,
      thumbnail: thumb,
      duration: media.playable_duration_in_ms ? Math.round(media.playable_duration_in_ms / 1000) : null,
      previewUrl: formats[0].url,
      formats,
    };
  }

  // Photo
  const url = media.image?.uri || media.photo_image?.uri || media.viewer_image?.uri;
  if (!url) return null;
  const d = dimsFromUrl(url);
  return {
    id: `fb_story_${media.id}`,
    type: 'image',
    title,
    thumbnail: url,
    duration: null,
    previewUrl: url,
    formats: [
      {
        id: 'fb_story_photo',
        url,
        ext: 'jpg',
        width: d.width || media.image?.width || 1080,
        height: d.height || media.image?.height || 1920,
        hasVideo: false,
        hasAudio: false,
        isProgressive: true,
        label: `صورة ستوري أصلية (${d.width || 1080}×${d.height || 1920} • JPG)`,
      },
    ],
  };
}

/** Resolves the story bucket id of a profile/page/username URL (or reads it from a /stories/ URL). */
async function resolveBucket(targetUrl, cookie) {
  const u = new URL(targetUrl);
  const sm = u.pathname.match(/\/stories\/(\d+)/);
  if (sm) return { bucketId: sm[1], name: '' };

  const { html, loggedOut } = await getHtml(targetUrl, cookie);
  if (loggedOut) return { loggedOut: true };

  const nameMatch = html.match(/"name"\s*:\s*"([^"]+)"\s*,\s*"profile_url"/) || html.match(/<title>([^<|]+)/);
  const name = nameMatch ? nameMatch[1].replace(/\\u([\dA-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).trim() : '';

  const ids = [
    ...new Set([...html.matchAll(/"story_bucket":\{"nodes":\[\{[^}]*?"id":"(\d+)"/g)].map((x) => x[1])),
  ];
  if (ids.length) return { bucketId: ids[0], name };
  if (html.includes('"story_bucket":{"nodes":[]}') || html.includes('"story_bucket":null')) {
    return { empty: true, name };
  }
  return { empty: true, name };
}

/**
 * Facebook story extractor.
 * Uses the saved server-side session cookies; returns every active story of the profile/page as direct CDN links.
 * Throws Arabic error messages for each failure reason.
 */
export async function extractFacebookStories(targetUrl) {
  const cookie = getCookieHeaderForDomain('facebook');
  const hasSession = /c_user=/.test(cookie) && /xs=/.test(cookie);

  const bucket = await resolveBucket(targetUrl, cookie);

  if (bucket.loggedOut) {
    if (hasSession) {
      savePlatformCheckResult('facebook', {
        ok: false,
        state: 'revoked',
        source: 'auto_extract',
        message: 'تم اكتشاف انتهاء جلسة فيسبوك تلقائياً أثناء محاولة استخراج ستوري (تحويل لصفحة الدخول/التأكيد).',
      });
    }
    throw new Error(
      hasSession
        ? 'انتهت صلاحية جلسة فيسبوك المحفوظة على السيرفر (تم تسجيل الخروج). صدّر كوكيز جديدة من الحساب الثانوي وأضفها من لوحة /admin.'
        : 'فيسبوك لا يعرض القصص بدون جلسة. أضف كوكيز حساب فيسبوك ثانوي مرة واحدة من لوحة /admin.'
    );
  }
  if (!bucket.bucketId) {
    throw new Error(
      hasSession
        ? 'لا توجد قصص نشطة حالياً لهذا الحساب على فيسبوك (أو أن القصة مخصصة لأصدقاء محددين فقط).'
        : 'لا يمكن قراءة قصص هذا الحساب بدون جلسة. أضف كوكيز فيسبوك من (إعدادات السيرفر).'
    );
  }

  const { html: storyHtml, loggedOut } = await getHtml(`https://www.facebook.com/stories/${bucket.bucketId}/`, cookie);
  if (loggedOut) {
    if (hasSession) {
      savePlatformCheckResult('facebook', {
        ok: false,
        state: 'revoked',
        source: 'auto_extract',
        message: 'طلب فيسبوك تسجيل الدخول تلقائياً أثناء فتح عارض القصص — جلسة فيسبوك لم تعد صالحة.',
      });
    }
    throw new Error(
      'فيسبوك يطلب تسجيل الدخول لعرض القصص. حدّث كوكيز حساب فيسبوك الثانوي من لوحة /admin ثم أعد المحاولة.'
    );
  }

  // Story node ids of this bucket (in display order)
  const bucketIdx = storyHtml.indexOf(`"initialBucket"`);
  let nodeIds = [];
  if (bucketIdx !== -1) {
    const ib = readJsonObject(storyHtml, bucketIdx + '"initialBucket":'.length - 1);
    nodeIds = (ib?.unified_stories?.edges || []).map((e) => e?.node?.id).filter(Boolean);
  }
  if (!nodeIds.length) {
    nodeIds = [
      ...new Set(
        [...storyHtml.matchAll(/"unified_stories":\{"edges":\[((?:\{"node":\{"id":"[^"]+"\}\},?)+)\]/g)].flatMap((m) =>
          [...m[1].matchAll(/"id":"([^"]+)"/g)].map((x) => x[1])
        )
      ),
    ];
  }

  const ownerName =
    bucket.name ||
    storyHtml.match(/"story_bucket_owner":\{[^}]*?"name":"([^"]+)"/)?.[1] ||
    '';

  // The viewer page embeds the first story; open every story permalink to get all of them
  const mediaList = [];
  const seen = new Set();
  const push = (arr) => {
    for (const m of arr) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        mediaList.push(m);
      }
    }
  };
  push(collectMediaObjects(storyHtml));

  for (const nid of nodeIds) {
    try {
      const { html } = await getHtml(
        `https://www.facebook.com/stories/${bucket.bucketId}/${encodeURIComponent(nid)}/?view_single=1`,
        cookie
      );
      push(collectMediaObjects(html));
    } catch {
      // keep going with the next story
    }
  }

  const items = mediaList
    .map((m, i) => mediaToItem(m, i, mediaList.length, ownerName))
    .filter(Boolean);

  if (!items.length) {
    throw new Error(
      hasSession
        ? 'تم العثور على قصة لكن تعذر قراءة وسائطها حالياً. جرب مرة أخرى بعد قليل أو حدّث كوكيز فيسبوك.'
        : 'فيسبوك يمنع عرض القصص بدون جلسة. أضف كوكيز حساب ثانوي من (إعدادات السيرفر).'
    );
  }

  return {
    platform: 'facebook',
    platformLabel: 'ستوري فيسبوك (مجهول الهوية)',
    contentType: 'story',
    isAnonymous: true,
    title: `ستوري ${ownerName || 'فيسبوك'} (${items.length} ${items.length > 1 ? 'قصص نشطة' : 'قصة نشطة'})`,
    description: 'تم استخراج القصص عبر جلسة السيرفر، ولا يظهر اسمك كمشاهد لدى صاحب الحساب.',
    author: ownerName || 'Facebook',
    thumbnail: items[0].thumbnail || items[0].previewUrl,
    items,
  };
}
