import { getCookieHeaderForDomain } from '../utils/cookies.js';

const COMMON_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function decodeJsonEscapes(str) {
  if (!str) return '';
  try {
    return JSON.parse(`"${str.replace(/"/g, '\\"')}"`);
  } catch {
    return str
      .replace(/\\u0025/g, '%')
      .replace(/\\u0026/g, '&')
      .replace(/\\u003C/g, '<')
      .replace(/\\u003E/g, '>')
      .replace(/\\\//g, '/')
      .replace(/&amp;/g, '&');
  }
}

/**
 * Fast Twitter / X extractor (supports multi-video, GIF, and multi-photo tweets with direct twimg CDN URLs)
 */
export async function extractTwitterFast(targetUrl) {
  const u = new URL(targetUrl);
  const match = u.pathname.match(/\/([^/]+)\/status\/(\d+)/);
  if (!match) return null;

  const [, user, tweetId] = match;
  const apiUrl = `https://api.vxtwitter.com/${user}/status/${tweetId}`;

  const res = await fetch(apiUrl, {
    headers: { 'User-Agent': COMMON_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) return null;
  const data = await res.json();
  const mediaList = data.media_extended || [];
  if (!mediaList.length) return null;

  const items = mediaList.map((m, idx) => {
    const isImage = m.type === 'image';
    const rawUrl = m.url;
    const hdImageUrl =
      isImage && rawUrl.includes('pbs.twimg.com/media/')
        ? rawUrl.split('?')[0] + '?format=jpg&name=orig'
        : rawUrl;

    return {
      id: `${tweetId}_${idx + 1}`,
      type: isImage ? 'image' : 'video',
      title: data.text ? data.text.slice(0, 90) : `وسائط X (@${data.user_screen_name || user})`,
      thumbnail: m.thumbnail_url || hdImageUrl,
      duration: m.duration_millis ? Math.round(m.duration_millis / 1000) : null,
      previewUrl: isImage ? hdImageUrl : rawUrl,
      formats: isImage
        ? [
            {
              id: 'orig',
              url: hdImageUrl,
              ext: 'jpg',
              height: m.size?.height || 0,
              width: m.size?.width || 0,
              filesize: null,
              hasVideo: false,
              hasAudio: false,
              isProgressive: true,
              label: `صورة أصلية فائقة الدقة (${m.size?.width || 'HD'}×${m.size?.height || 'HD'})`,
            },
            {
              id: 'standard',
              url: rawUrl,
              ext: 'jpg',
              height: 0,
              width: 0,
              filesize: null,
              hasVideo: false,
              hasAudio: false,
              isProgressive: true,
              label: 'صورة قياسية (JPG)',
            },
          ]
        : [
            {
              id: 'hd_mp4',
              url: rawUrl,
              ext: 'mp4',
              height: m.size?.height || 720,
              width: m.size?.width || 1280,
              filesize: null,
              hasVideo: true,
              hasAudio: m.type !== 'gif',
              isProgressive: true,
              label:
                m.type === 'gif'
                  ? 'صورة متحركة GIF (MP4 مباشر)'
                  : `جودة عالية HD (${m.size?.width || ''}×${m.size?.height || ''} • MP4)`,
            },
          ],
    };
  });

  return {
    title: data.text ? data.text.slice(0, 110) : `منشور من @${data.user_screen_name || user}`,
    description: data.text || '',
    author: `${data.user_name || user} (@${data.user_screen_name || user})`,
    authorAvatar: data.user_profile_image_url
      ? data.user_profile_image_url.replace('_normal', '_400x400')
      : null,
    thumbnail: items[0].thumbnail,
    duration: items[0].duration,
    items,
  };
}

/**
 * Fast TikTok extractor (No-Watermark HD, Watermark, Audio MP3, and Photo Slideshows!)
 */
export async function extractTikTokFast(targetUrl) {
  const apiUrl = `https://www.tikwm.com/api/?url=${encodeURIComponent(targetUrl)}&hd=1`;
  const res = await fetch(apiUrl, {
    headers: { 'User-Agent': COMMON_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(14000),
  });

  if (!res.ok) return null;
  const json = await res.json();
  if (json.code !== 0 || !json.data) return null;

  const d = json.data;
  const fixUrl = (u) => {
    if (!u) return null;
    if (u.startsWith('http://') || u.startsWith('https://')) return u;
    return `https://www.tikwm.com${u.startsWith('/') ? '' : '/'}${u}`;
  };

  // Check if TikTok Photo Carousel / Slideshow
  if (Array.isArray(d.images) && d.images.length > 0) {
    const items = d.images.map((imgUrl, idx) => ({
      id: `${d.id}_img_${idx + 1}`,
      type: 'image',
      title: `صورة ${idx + 1} من ${d.images.length} — ${d.title || 'ألبوم تيك توك'}`,
      thumbnail: imgUrl,
      duration: null,
      previewUrl: imgUrl,
      formats: [
        {
          id: `slide_${idx + 1}`,
          url: imgUrl,
          ext: 'jpg',
          height: 1080,
          width: 1080,
          filesize: null,
          hasVideo: false,
          hasAudio: false,
          isProgressive: true,
          label: 'صورة أصلية بدون علامة مائية (HD)',
        },
        ...(d.music
          ? [
              {
                id: 'music',
                url: fixUrl(d.music),
                ext: 'mp3',
                height: 0,
                width: 0,
                filesize: null,
                hasVideo: false,
                hasAudio: true,
                isProgressive: false,
                label: 'الموسيقى المرفقة مع الألبوم (MP3)',
              },
            ]
          : []),
      ],
    }));

    return {
      title: d.title || `ألبوم صور تيك توك (${d.images.length} صور)`,
      description: d.title || '',
      author: d.author ? `${d.author.nickname} (@${d.author.unique_id})` : 'TikTok',
      authorAvatar: fixUrl(d.author?.avatar),
      thumbnail: d.images[0],
      duration: null,
      items,
    };
  }

  const formats = [];
  if (d.hdplay) {
    formats.push({
      id: 'hd_nowm',
      url: fixUrl(d.hdplay),
      ext: 'mp4',
      height: 1080,
      width: 1920,
      filesize: d.hd_size || null,
      hasVideo: true,
      hasAudio: true,
      isProgressive: true,
      label: 'جودة فائقة Full HD (بدون علامة مائية)',
    });
  }
  if (d.play) {
    formats.push({
      id: 'sd_nowm',
      url: fixUrl(d.play),
      ext: 'mp4',
      height: 720,
      width: 1280,
      filesize: d.size || null,
      hasVideo: true,
      hasAudio: true,
      isProgressive: true,
      label: 'جودة عالية HD (بدون علامة مائية • سريع)',
    });
  }
  if (d.wmplay) {
    formats.push({
      id: 'wm',
      url: fixUrl(d.wmplay),
      ext: 'mp4',
      height: 720,
      width: 1280,
      filesize: d.wm_size || null,
      hasVideo: true,
      hasAudio: true,
      isProgressive: true,
      label: 'فيديو مع العلامة المائية (MP4)',
    });
  }
  if (d.music) {
    formats.push({
      id: 'audio_mp3',
      url: fixUrl(d.music),
      ext: 'mp3',
      height: 0,
      width: 0,
      filesize: null,
      hasVideo: false,
      hasAudio: true,
      isProgressive: false,
      label: 'الصوت الأصلي فقط (MP3)',
    });
  }

  if (!formats.length) return null;

  return {
    title: d.title || `فيديو تيك توك من @${d.author?.unique_id || 'tiktok'}`,
    description: d.title || '',
    author: d.author ? `${d.author.nickname} (@${d.author.unique_id})` : 'TikTok',
    authorAvatar: fixUrl(d.author?.avatar),
    thumbnail: fixUrl(d.origin_cover || d.cover),
    duration: d.duration || null,
    items: [
      {
        id: d.id || 'tiktok_video',
        type: 'video',
        title: d.title || 'فيديو تيك توك',
        thumbnail: fixUrl(d.origin_cover || d.cover),
        duration: d.duration || null,
        previewUrl: fixUrl(d.play || d.hdplay),
        formats,
      },
    ],
  };
}

/**
 * Instagram Public Embed Fallback (extracts photos, carousels, and reels even on VPS IPs!)
 */
export async function extractInstagramEmbedFallback(targetUrl) {
  const u = new URL(targetUrl);
  const match = u.pathname.match(/\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
  if (!match) return null;

  const shortcode = match[2];
  const embedUrl = `https://www.instagram.com/p/${shortcode}/embed/captioned/`;
  const cookieHeader = getCookieHeaderForDomain('instagram');

  const res = await fetch(embedUrl, {
    headers: {
      'User-Agent': COMMON_UA,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) return null;
  const html = await res.text();

  const items = [];
  const seenUrls = new Set();

  // 1. Check embedded contextJSON inside Instagram embed HTML
  const contextMatch = html.match(/window\.__additionalDataLoaded\s*\([^,]+,\s*(\{.+?\})\s*\);/s);
  const gqlMatch = html.match(/"shortcode_media"\s*:\s*(\{.+?\})\s*,\s*"extensions"/s);
  const rawJsonCandidate = contextMatch?.[1] || (gqlMatch ? `{"shortcode_media":${gqlMatch[1]}}` : null);

  if (rawJsonCandidate) {
    try {
      const parsed = JSON.parse(rawJsonCandidate);
      const media = parsed.shortcode_media || parsed.graphql?.shortcode_media;
      if (media) {
        const edges = media.edge_sidecar_to_children?.edges?.map((e) => e.node) || [media];
        edges.forEach((node, idx) => {
          const isVideo = Boolean(node.is_video && node.video_url);
          const mediaUrl = isVideo ? node.video_url : node.display_url;
          if (mediaUrl && !seenUrls.has(mediaUrl)) {
            seenUrls.add(mediaUrl);
            items.push({
              id: node.id || `${shortcode}_${idx + 1}`,
              type: isVideo ? 'video' : 'image',
              title: `عنصر ${idx + 1} — انستجرام`,
              thumbnail: node.display_url || mediaUrl,
              duration: node.video_duration || null,
              previewUrl: mediaUrl,
              formats: [
                {
                  id: isVideo ? 'hd_video' : 'hd_image',
                  url: mediaUrl,
                  ext: isVideo ? 'mp4' : 'jpg',
                  height: node.dimensions?.height || 1080,
                  width: node.dimensions?.width || 1080,
                  filesize: null,
                  hasVideo: isVideo,
                  hasAudio: isVideo,
                  isProgressive: true,
                  label: isVideo ? 'فيديو ريلز / منشور أصلي (HD MP4)' : 'صورة أصلية كاملة الدقة (HD JPG)',
                },
              ],
            });
          }
        });
      }
    } catch {
      // Continue to regex fallback below
    }
  }

  // 2. Escaped JSON inside contextJSON string or direct HTML tags in embed
  if (items.length === 0) {
    const videoMatches = [...html.matchAll(/\\"video_url\\":\\"([^"\\]+(?:\\.[^"\\]+)*)\\"/g)];
    for (const m of videoMatches) {
      const url = decodeJsonEscapes(m[1].replace(/\\\\/g, '\\'));
      if (url.startsWith('http') && !seenUrls.has(url)) {
        seenUrls.add(url);
        items.push({
          id: `${shortcode}_v_${items.length + 1}`,
          type: 'video',
          title: 'فيديو انستجرام (HD)',
          thumbnail: null,
          duration: null,
          previewUrl: url,
          formats: [
            {
              id: 'ig_mp4',
              url,
              ext: 'mp4',
              height: 1080,
              width: 1080,
              filesize: null,
              hasVideo: true,
              hasAudio: true,
              isProgressive: true,
              label: 'فيديو أصلي عالي الدقة (MP4)',
            },
          ],
        });
      }
    }

    const displayMatches = [...html.matchAll(/\\"display_url\\":\\"([^"\\]+(?:\\.[^"\\]+)*)\\"/g)];
    for (const m of displayMatches) {
      const url = decodeJsonEscapes(m[1].replace(/\\\\/g, '\\'));
      if (url.startsWith('http') && !seenUrls.has(url) && items.length === 0) {
        seenUrls.add(url);
        items.push({
          id: `${shortcode}_img_${items.length + 1}`,
          type: 'image',
          title: 'صورة انستجرام (HD)',
          thumbnail: url,
          duration: null,
          previewUrl: url,
          formats: [
            {
              id: 'ig_jpg',
              url,
              ext: 'jpg',
              height: 1080,
              width: 1080,
              filesize: null,
              hasVideo: false,
              hasAudio: false,
              isProgressive: true,
              label: 'صورة أصلية عالية الدقة (JPG)',
            },
          ],
        });
      }
    }

    // Check EmbeddedMediaImage in HTML if single photo post
    if (items.length === 0) {
      const imgTagMatch = html.match(/class="EmbeddedMediaImage"[^>]+src="([^"]+)"/);
      if (imgTagMatch?.[1]) {
        const url = imgTagMatch[1].replace(/&amp;/g, '&');
        items.push({
          id: `${shortcode}_embed_img`,
          type: 'image',
          title: 'صورة منشور انستجرام',
          thumbnail: url,
          duration: null,
          previewUrl: url,
          formats: [
            {
              id: 'ig_embed_jpg',
              url,
              ext: 'jpg',
              height: 1080,
              width: 1080,
              filesize: null,
              hasVideo: false,
              hasAudio: false,
              isProgressive: true,
              label: 'صورة أصلية عالية الدقة (JPG)',
            },
          ],
        });
      }
    }
  }

  if (!items.length) return null;

  const usernameMatch = html.match(/class="UsernameText"[^>]*>([^<]+)</);
  const captionMatch = html.match(/class="Caption"[^>]*>([\s\S]*?)<\/div>/);
  const cleanCaption = captionMatch
    ? captionMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    : '';

  return {
    title: cleanCaption.slice(0, 100) || `منشور انستجرام (${shortcode})`,
    description: cleanCaption,
    author: usernameMatch?.[1]?.trim() || 'Instagram',
    thumbnail: items[0].thumbnail || items[0].previewUrl,
    duration: items[0].duration,
    items,
  };
}

/**
 * Facebook Direct HTML Video/Reel Extractor Fallback
 */
export async function extractFacebookDirectFallback(targetUrl) {
  const cookieHeader = getCookieHeaderForDomain('facebook');
  const res = await fetch(targetUrl, {
    redirect: 'follow',
    headers: {
      'User-Agent': COMMON_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
      'Sec-Fetch-Mode': 'navigate',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
    signal: AbortSignal.timeout(16000),
  });

  if (!res.ok) return null;
  const html = await res.text();

  const hdMatch =
    html.match(/"browser_native_hd_url"\s*:\s*"([^"]+)"/) ||
    html.match(/"playable_url_quality_hd"\s*:\s*"([^"]+)"/) ||
    html.match(/hd_src\s*:\s*"([^"]+)"/);

  const sdMatch =
    html.match(/"browser_native_sd_url"\s*:\s*"([^"]+)"/) ||
    html.match(/"playable_url"\s*:\s*"([^"]+)"/) ||
    html.match(/sd_src\s*:\s*"([^"]+)"/);

  const ogVideoMatch = html.match(/<meta\s+property="og:video(?::url|:secure_url)?"\s+content="([^"]+)"/i);
  const ogImageMatch = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);
  const ogTitleMatch = html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i);

  const formats = [];
  if (hdMatch?.[1]) {
    formats.push({
      id: 'fb_hd',
      url: decodeJsonEscapes(hdMatch[1]),
      ext: 'mp4',
      height: 1080,
      width: 1920,
      filesize: null,
      hasVideo: true,
      hasAudio: true,
      isProgressive: true,
      label: 'جودة عالية HD (MP4 مباشر)',
    });
  }
  if (sdMatch?.[1]) {
    formats.push({
      id: 'fb_sd',
      url: decodeJsonEscapes(sdMatch[1]),
      ext: 'mp4',
      height: 480,
      width: 854,
      filesize: null,
      hasVideo: true,
      hasAudio: true,
      isProgressive: true,
      label: 'جودة متوسطة SD (MP4 سريع)',
    });
  }
  if (!formats.length && ogVideoMatch?.[1]) {
    formats.push({
      id: 'fb_og',
      url: decodeJsonEscapes(ogVideoMatch[1]),
      ext: 'mp4',
      height: 720,
      width: 1280,
      filesize: null,
      hasVideo: true,
      hasAudio: true,
      isProgressive: true,
      label: 'فيديو فيسبوك مباشر (MP4)',
    });
  }

  if (!formats.length) return null;

  const thumb = ogImageMatch?.[1] ? decodeJsonEscapes(ogImageMatch[1]) : null;
  const title = ogTitleMatch?.[1] ? decodeJsonEscapes(ogTitleMatch[1]) : 'فيديو / ريلز فيسبوك';

  return {
    title,
    description: '',
    author: 'Facebook',
    thumbnail: thumb,
    duration: null,
    items: [
      {
        id: 'fb_video',
        type: 'video',
        title,
        thumbnail: thumb,
        duration: null,
        previewUrl: formats[0].url,
        formats,
      },
    ],
  };
}
