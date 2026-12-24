/**
 * Formats byte size into readable Arabic/English unit
 */
export function formatBytes(bytes) {
  if (!bytes || Number.isNaN(bytes)) return null;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

/**
 * Formats duration in seconds to MM:SS or HH:MM:SS
 */
export function formatDuration(sec) {
  if (!sec || Number.isNaN(sec)) return null;
  const total = Math.round(Number(sec));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function triggerHiddenAttachmentLink(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function isMetaAttachmentCdn(url) {
  return (
    url.includes('fbcdn.net/') ||
    url.includes('cdninstagram.com/')
  );
}

/**
 * Mandatory File Download (NEVER opens inline video player in a browser tab!):
 * 1. YouTube / Server Muxed Streams (/api/stream/...): Sends native `Content-Disposition: attachment` immediately.
 * 2. Meta CDNs (Instagram & Facebook `fbcdn.net` / `cdninstagram.com`): Appends `&dl=1` which makes Meta's
 *    own CDN server return `Content-Disposition: attachment` natively — Instant forced download + 0% VPS bandwidth!
 * 3. Other CDNs (TikTok, Twitter/X, Pinterest, etc.): Streams via browser CORS `fetch` -> `Blob` with live % progress
 *    (0% VPS bandwidth). If Brave Shields / AdBlocker or missing CORS blocks `fetch`, falls back automatically to
 *    `forceDownloadUrl` (`/api/stream/:token`) which forces `Content-Disposition: attachment`!
 */
export async function directClientDownload(
  directUrl,
  suggestedName = 'snapflow-media',
  ext = 'mp4',
  { forceDownloadUrl = null, onProgress = null } = {}
) {
  const safeName =
    (suggestedName || 'snapflow-media')
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
      .trim()
      .slice(0, 65) || 'snapflow-media';
  const filename = `${safeName}.${ext || 'mp4'}`;

  // 1. Server mux/attachment stream (YouTube HD Video+Audio)
  if (directUrl.startsWith('/api/stream/')) {
    triggerHiddenAttachmentLink(directUrl, filename);
    return { method: 'server_attachment' };
  }

  // 2. Instagram & Facebook CDNs natively support `&dl=1` -> `Content-Disposition: attachment` at ZERO VPS bandwidth!
  if (isMetaAttachmentCdn(directUrl)) {
    const metaDlUrl = /[?&]dl=1(?:&|$)/.test(directUrl)
      ? directUrl
      : `${directUrl}${directUrl.includes('?') ? '&' : '?'}dl=1`;
    triggerHiddenAttachmentLink(metaDlUrl, filename);
    return { method: 'meta_cdn_attachment' };
  }

  // 3. Pure client-side CORS Blob download (with connection-only timeout so large videos never abort mid-download!)
  try {
    const controller = new AbortController();
    const connectTimeout = setTimeout(() => controller.abort(), 8000);

    const response = await fetch(directUrl, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    // Clear timeout as soon as response headers arrive so large files finish downloading cleanly!
    clearTimeout(connectTimeout);

    if (response.ok && response.body) {
      const totalBytes = Number(response.headers.get('content-length') || 0);
      const contentType = response.headers.get('content-type') || 'application/octet-stream';
      const reader = response.body.getReader();
      const chunks = [];
      let received = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.byteLength;
        if (onProgress && totalBytes > 0) {
          onProgress(Math.min(99, Math.round((received / totalBytes) * 100)));
        }
      }

      const blob = new Blob(chunks, { type: contentType });
      const blobUrl = URL.createObjectURL(blob);
      triggerHiddenAttachmentLink(blobUrl, filename);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
      return { method: 'blob' };
    }
  } catch {
    // Blocked by Brave Shields, AdBlocker, or missing CORS headers -> fall through to mandatory attachment stream
  }

  // 4. Guaranteed attachment fallback (NEVER opens video in browser!)
  if (forceDownloadUrl) {
    triggerHiddenAttachmentLink(forceDownloadUrl, filename);
    return { method: 'fallback_attachment' };
  }

  triggerHiddenAttachmentLink(directUrl, filename);
  return { method: 'direct_anchor' };
}
