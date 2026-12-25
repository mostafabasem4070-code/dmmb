import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { createTempCookiesCopy, ensureDataDir } from './cookies.js';
import { registerMuxToken } from './muxer.js';

const execFileAsync = promisify(execFile);
const BIN_DIR = path.resolve(process.cwd(), 'data', 'bin');

// Default auto-update interval: every 12 hours (configurable via AUTO_UPDATE_HOURS)
const UPDATE_INTERVAL_MS = Number(process.env.AUTO_UPDATE_HOURS || 12) * 60 * 60 * 1000;

let resolvedBinaryPath = null;
let downloadPromise = null;
let updatePromise = null;
let updaterTimer = null;

const engineState = {
  version: null,
  latestCheckedAt: null,
  lastUpdatedAt: null,
  autoUpdateEnabled: process.env.DISABLE_AUTO_UPDATE !== 'true',
  updateIntervalHours: Number(process.env.AUTO_UPDATE_HOURS || 12),
  lastUpdateStatus: 'idle',
};

function getLocalBinPath() {
  const isWin = process.platform === 'win32';
  return path.join(BIN_DIR, isWin ? 'yt-dlp.exe' : 'yt-dlp');
}

function getReleaseAssetName() {
  if (process.platform === 'win32') return 'yt-dlp.exe';
  if (process.platform === 'darwin') return 'yt-dlp_macos';
  if (process.arch === 'arm64') return 'yt-dlp_linux_aarch64';
  return 'yt-dlp_linux';
}

async function getBinaryVersion(cmd) {
  try {
    const { stdout } = await execFileAsync(cmd, ['--version'], { timeout: 6000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export function getEngineStatus() {
  return {
    ...engineState,
    binaryPath: resolvedBinaryPath,
  };
}

async function downloadLatestBinaryToLocal() {
  ensureDataDir();
  if (!fs.existsSync(BIN_DIR)) {
    fs.mkdirSync(BIN_DIR, { recursive: true });
  }

  const localBin = getLocalBinPath();
  const tempBin = `${localBin}.tmp`;
  const releaseFile = getReleaseAssetName();
  const downloadUrl = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${releaseFile}`;

  console.log(`[Auto-Updater] Downloading latest yt-dlp from ${downloadUrl}...`);
  const res = await fetch(downloadUrl, {
    redirect: 'follow',
    headers: { 'User-Agent': 'SnapFlow-AutoUpdater/1.0' },
    signal: AbortSignal.timeout(60000),
  });

  if (!res.ok) {
    throw new Error(`فشل تحميل التحديث من GitHub (${res.status})`);
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 100 * 1024) {
    throw new Error('حجم ملف التحديث غير مكتمل، تم إلغاء الاستبدال لحماية المحرك الحالي.');
  }

  fs.writeFileSync(tempBin, buffer);
  if (process.platform !== 'win32') {
    fs.chmodSync(tempBin, 0o755);
  }

  const newVer = await getBinaryVersion(tempBin);
  if (!newVer) {
    fs.unlinkSync(tempBin);
    throw new Error('فشل التحقق من النسخة الجديدة بعد التحميل.');
  }

  fs.renameSync(tempBin, localBin);
  resolvedBinaryPath = localBin;
  engineState.version = newVer;
  engineState.lastUpdatedAt = new Date().toISOString();
  engineState.lastUpdateStatus = `updated_to_${newVer}`;
  console.log(`✅ [Auto-Updater] yt-dlp updated successfully to version ${newVer}`);
  return newVer;
}

export async function checkAndUpdateYtDlp({ force = false } = {}) {
  if (updatePromise) return updatePromise;

  updatePromise = (async () => {
    try {
      const currentBin = await ensureYtDlpBinary();
      const currentVersion = await getBinaryVersion(currentBin);
      engineState.version = currentVersion;
      engineState.latestCheckedAt = new Date().toISOString();

      const relRes = await fetch('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', {
        headers: {
          'User-Agent': 'SnapFlow-AutoUpdater/1.0',
          Accept: 'application/vnd.github+json',
        },
        signal: AbortSignal.timeout(12000),
      });

      if (!relRes.ok) {
        if (force) {
          const updatedVer = await downloadLatestBinaryToLocal();
          return { updated: true, previousVersion: currentVersion, currentVersion: updatedVer };
        }
        engineState.lastUpdateStatus = 'github_api_rate_limited';
        return { updated: false, previousVersion: currentVersion, currentVersion };
      }

      const relJson = await relRes.json();
      const latestTag = (relJson.tag_name || '').trim();

      if (!latestTag || latestTag === currentVersion) {
        engineState.lastUpdateStatus = 'up_to_date';
        return { updated: false, previousVersion: currentVersion, currentVersion };
      }

      console.log(`[Auto-Updater] New yt-dlp release found: ${currentVersion} -> ${latestTag}`);
      const updatedVer = await downloadLatestBinaryToLocal();
      return {
        updated: true,
        previousVersion: currentVersion,
        currentVersion: updatedVer,
      };
    } catch (err) {
      engineState.lastUpdateStatus = `error: ${err.message}`;
      console.warn(`[Auto-Updater] Check warning: ${err.message}`);
      if (force) throw err;
      return { updated: false, error: err.message };
    } finally {
      updatePromise = null;
    }
  })();

  return updatePromise;
}

export function startAutoUpdateScheduler() {
  if (!engineState.autoUpdateEnabled || updaterTimer) return;

  setTimeout(() => {
    checkAndUpdateYtDlp().catch(() => {});
  }, 15000).unref?.();

  updaterTimer = setInterval(() => {
    checkAndUpdateYtDlp().catch(() => {});
  }, UPDATE_INTERVAL_MS);
  updaterTimer.unref?.();

  console.log(
    `🔄 [Auto-Updater] Enabled: checking for extraction engine updates every ${engineState.updateIntervalHours}h`
  );
}

export async function ensureYtDlpBinary() {
  const localBin = getLocalBinPath();

  if (fs.existsSync(localBin)) {
    const localVer = await getBinaryVersion(localBin);
    if (localVer) {
      resolvedBinaryPath = localBin;
      engineState.version = localVer;
      return localBin;
    }
  }

  const sysVer = await getBinaryVersion('yt-dlp');
  if (sysVer) {
    resolvedBinaryPath = 'yt-dlp';
    engineState.version = sysVer;
    return 'yt-dlp';
  }

  if (!downloadPromise) {
    downloadPromise = downloadLatestBinaryToLocal().finally(() => {
      downloadPromise = null;
    });
  }
  await downloadPromise;
  return resolvedBinaryPath;
}

/**
 * Computes normalized resolution tier using the shorter side (so 1080x1920 vertical Shorts/Reels = 1080p, not 2K!)
 */
function getResolutionTier(width, height) {
  if (width && height) return Math.min(width, height);
  return height || width || 0;
}

function getResolutionBadge(tier, fallbackNote = '') {
  if (tier >= 2160) return '4K Ultra HD (2160p)';
  if (tier >= 1440) return '2K QHD (1440p)';
  if (tier >= 1080) return '1080p Full HD';
  if (tier >= 720) return '720p HD';
  if (tier >= 540) return '540p';
  if (tier >= 480) return '480p SD';
  if (tier >= 360) return '360p';
  if (tier >= 240) return '240p';
  if (tier >= 144) return '144p';
  return fallbackNote || 'فيديو';
}

function formatQualityLabel(f, tier) {
  const hasVideo = f.vcodec && f.vcodec !== 'none';
  const hasAudio = f.acodec && f.acodec !== 'none';
  const fid = String(f.format_id || '').toLowerCase();

  if (hasVideo) {
    if (hasAudio && !tier && fid === 'hd') {
      return `HD مباشر من المصدر (${(f.ext || 'mp4').toUpperCase()} • فيديو + صوت • سريع)`;
    }
    if (hasAudio && !tier && fid === 'sd') {
      return `SD مباشر من المصدر (${(f.ext || 'mp4').toUpperCase()} • فيديو + صوت • خفيف)`;
    }
    const resLabel = getResolutionBadge(tier, f.format_note);
    if (!hasAudio) {
      return `${resLabel} (${(f.ext || 'mp4').toUpperCase()} • فيديو خام بدون صوت)`;
    }
    return `${resLabel} (${(f.ext || 'mp4').toUpperCase()} • فيديو + صوت)`;
  }

  if (hasAudio) {
    const abr = f.abr ? `${Math.round(f.abr)}kbps` : 'عالي النقاء';
    return `صوت فقط (${(f.ext || 'm4a').toUpperCase()} • ${abr})`;
  }

  return `${(f.ext || 'ملف').toUpperCase()} ${f.format_note || ''}`.trim();
}

function normalizeSingleEntry(entry, fallbackPlatform) {
  const rawFormats = Array.isArray(entry.formats) ? entry.formats : [];
  const isYouTube =
    String(entry.extractor_key || '').toLowerCase().includes('youtube') ||
    String(entry.webpage_url || '').includes('youtube.com') ||
    String(entry.webpage_url || '').includes('youtu.be');

  const enableYoutubeMux = process.env.ENABLE_YOUTUBE_HD_MUX !== 'false';
  const entryTitle = entry.title || entry.description?.slice(0, 80) || `وسائط ${fallbackPlatform}`;

  const directHttpFormats = [];
  const rawVideoOnly = [];
  const rawAudioOnly = [];

  for (const f of rawFormats) {
    if (!f.url || f.url.startsWith('manifest') || f.protocol === 'mhtml' || f.ext === 'mhtml') continue;
    if (f.vcodec === 'unknown' && f.acodec === 'unknown') continue;
    const isManifest =
      f.protocol?.includes('m3u8') ||
      f.protocol?.includes('dash') ||
      f.url.includes('.m3u8');

    const hasVideo = Boolean(f.vcodec && f.vcodec !== 'none');
    const hasAudio = Boolean(f.acodec && f.acodec !== 'none');

    const inferredVideo =
      hasVideo || (!f.vcodec && ['mp4', 'webm', 'mov'].includes((f.ext || '').toLowerCase()));
    const inferredAudio =
      hasAudio ||
      (!f.acodec && inferredVideo && !String(f.format_note || '').toLowerCase().includes('video only'));

    const tier = getResolutionTier(f.width, f.height);

    if (!isManifest && inferredVideo && !inferredAudio) {
      rawVideoOnly.push({ ...f, tier });
    } else if (!isManifest && !inferredVideo && inferredAudio) {
      rawAudioOnly.push(f);
    }

    directHttpFormats.push({
      id: f.format_id || Math.random().toString(36).slice(2, 8),
      url: f.url,
      ext: (f.ext || 'mp4').toLowerCase(),
      height: f.height || 0,
      width: f.width || 0,
      tier,
      vcodec: f.vcodec || '',
      acodec: f.acodec || '',
      filesize: f.filesize || f.filesize_approx || null,
      hasVideo: inferredVideo,
      hasAudio: inferredAudio,
      isProgressive: inferredVideo && inferredAudio && !isManifest,
      isManifest,
      tbr: f.tbr || f.vbr || f.abr || 0,
      label: formatQualityLabel(
        {
          ...f,
          vcodec: inferredVideo ? f.vcodec || 'h264' : 'none',
          acodec: inferredAudio ? f.acodec || 'aac' : 'none',
        },
        tier
      ),
    });
  }

  // Fallback when entry only has a single direct URL (e.g. images or direct MP4)
  if (directHttpFormats.length === 0 && entry.url) {
    const isImage = ['jpg', 'jpeg', 'png', 'webp', 'heic'].includes((entry.ext || '').toLowerCase());
    const tier = getResolutionTier(entry.width, entry.height);
    directHttpFormats.push({
      id: 'direct',
      url: entry.url,
      ext: (entry.ext || (isImage ? 'jpg' : 'mp4')).toLowerCase(),
      height: entry.height || 0,
      width: entry.width || 0,
      tier,
      filesize: entry.filesize || null,
      hasVideo: !isImage,
      hasAudio: !isImage,
      isProgressive: true,
      isManifest: false,
      tbr: 0,
      label: isImage
        ? `صورة أصلية عالية الدقة (${(entry.ext || 'JPG').toUpperCase()})`
        : `جودة أصلية (${(entry.ext || 'MP4').toUpperCase()} • فيديو + صوت)`,
    });
  }

  const hasNonManifest = directHttpFormats.some((f) => !f.isManifest);
  let candidates = hasNonManifest ? directHttpFormats.filter((f) => !f.isManifest) : directHttpFormats;

  // =========================================================================
  // YOUTUBE SMART LOSSLESS AUDIO+VIDEO MUXING (Fixes silent YouTube HD/Shorts!)
  // YouTube separates >360p streams into video-only + audio-only DASH tracks.
  // We pair each resolution with the ORIGINAL (non-dubbed!) compatible audio
  // track via instant on-the-fly `ffmpeg -c copy` streaming (0 disk writes).
  // =========================================================================
  const isDubbedAudioTrack = (a) => {
    const note = `${a.format_note || ''} ${a.format || ''}`.toLowerCase();
    return (
      note.includes('dubbed') ||
      note.includes('auto-dub') ||
      note.includes('auto dub') ||
      note.includes('descriptive') ||
      note.includes('audio description') ||
      note.includes('مدبلج') ||
      note.includes('دبلجة')
    );
  };

  const scoreOriginalAudio = (a) => {
    const note = `${a.format_note || ''} ${a.format || ''}`.toLowerCase();
    let score = 0;

    // 1. Heavily reject dubbed / auto-dubbed / descriptive tracks
    if (isDubbedAudioTrack(a)) score -= 1_000_000;

    // 2. Strongly prefer explicitly marked ORIGINAL audio tracks
    if (note.includes('original') || note.includes('الأصلي') || note.includes('اصلي')) {
      score += 500_000;
    }

    // 3. yt-dlp assigns language_preference = 10 to original audio, 5 to default, -10 to dubbed
    const lp = typeof a.language_preference === 'number' ? a.language_preference : -1;
    score += lp * 25_000;

    // 4. Match video's declared language if available
    const entryLang = String(entry.language || '').toLowerCase().split('-')[0];
    const trackLang = String(a.language || '').toLowerCase().split('-')[0];
    if (entryLang && trackLang && entryLang === trackLang) {
      score += 100_000;
    }

    // 5. Prefer default track when not dubbed
    if (note.includes('default') && !isDubbedAudioTrack(a)) {
      score += 40_000;
    }

    // 6. Avoid DRC (dynamic range compressed) tracks when normal track exists
    if (!String(a.format_id || '').includes('drc')) {
      score += 10_000;
    }

    // 7. Prefer stereo (<= 2 channels) for universal browser/device playback
    if ((a.audio_channels || 2) <= 2) {
      score += 5_000;
    }

    // 8. Prefer higher bitrate within the same original audio track
    score += Number(a.abr || a.tbr || 0);
    return score;
  };

  const enableDashMux = process.env.ENABLE_YOUTUBE_HD_MUX !== 'false';
  const shouldMuxDash =
    enableDashMux && rawVideoOnly.length > 0 && rawAudioOnly.length > 0;

  if (shouldMuxDash) {
    const nonDubbedAudios = rawAudioOnly.filter((a) => !isDubbedAudioTrack(a));
    const audioPool = nonDubbedAudios.length > 0 ? nonDubbedAudios : rawAudioOnly;

    // Pick best ORIGINAL stereo M4A (AAC mp4a) and best ORIGINAL WebM (Opus)
    const m4aAudios = audioPool
      .filter((a) => a.ext === 'm4a' || String(a.acodec).startsWith('mp4a'))
      .sort((a, b) => scoreOriginalAudio(b) - scoreOriginalAudio(a));

    const webmAudios = audioPool
      .filter((a) => a.ext === 'webm' || String(a.acodec).includes('opus'))
      .sort((a, b) => scoreOriginalAudio(b) - scoreOriginalAudio(a));

    const allSorted = [...audioPool].sort((a, b) => scoreOriginalAudio(b) - scoreOriginalAudio(a));
    const bestM4a = m4aAudios[0] || allSorted[0];
    const bestWebm = webmAudios[0] || bestM4a;

    // Group video-only DASH streams by resolution tier (1080p, 720p, 540p, 480p, 1440p, 2160p, etc.)
    // Preferring H.264 (avc1) MP4 for universal playback across all devices & browsers!
    const bestVideoPerTier = new Map();
    for (const v of rawVideoOnly) {
      if (!v.tier || v.tier < 240) continue;
      const isAvc = String(v.vcodec || '').startsWith('avc1');
      const isMp4 = (v.ext || '').toLowerCase() === 'mp4';
      const score = (isAvc ? 100000 : isMp4 ? 50000 : 10000) + (v.tbr || v.vbr || 0);

      const prev = bestVideoPerTier.get(v.tier);
      if (!prev || score > prev.score) {
        bestVideoPerTier.set(v.tier, { v, score });
      }
    }

    const muxedFormats = [];
    const progressiveTiers = new Set(
      candidates.filter((c) => c.isProgressive && c.tier > 0).map((c) => c.tier)
    );

    for (const [tier, { v }] of bestVideoPerTier.entries()) {
      // Skip muxing when a native combined stream already exists at the exact same resolution tier
      if (progressiveTiers.has(tier)) continue;

      const useMp4 = (v.ext || '').toLowerCase() === 'mp4' && bestM4a;
      const chosenAudio = useMp4 ? bestM4a : bestWebm;
      if (!chosenAudio?.url) continue;

      const outExt = useMp4 ? 'mp4' : 'webm';
      const totalSize =
        (v.filesize || v.filesize_approx || 0) + (chosenAudio.filesize || chosenAudio.filesize_approx || 0) || null;

      const token = registerMuxToken({
        videoUrl: v.url,
        audioUrl: chosenAudio.url,
        ext: outExt,
        title: entryTitle,
        filesize: totalSize,
      });

      const resBadge = getResolutionBadge(tier, v.format_note);
      muxedFormats.push({
        id: `mux_${v.format_id}_${chosenAudio.format_id}`,
        url: `/api/stream/${token}`,
        previewStreamUrl: `/api/stream/${token}?inline=1`,
        isServerStream: true,
        ext: outExt,
        height: v.height || 0,
        width: v.width || 0,
        tier,
        filesize: totalSize,
        hasVideo: true,
        hasAudio: true,
        isProgressive: true,
        isManifest: false,
        tbr: (v.tbr || 0) + (chosenAudio.tbr || 0),
        label: `${resBadge} (${outExt.toUpperCase()} • فيديو + صوت أصلي)`,
      });
    }

    // Remove silent raw video-only tracks when muxed Video+Audio versions exist.
    // On YouTube ONLY: also wrap native progressive/audio URLs via /api/stream/:token (IP-bound googlevideo.com).
    // On Facebook / Instagram / others: keep native progressive `hd`/`sd` & audio URLs DIRECT from CDN (0 VPS bandwidth!).
    const remaining = [];
    for (const c of candidates) {
      if (c.hasVideo && !c.hasAudio && muxedFormats.length > 0) {
        continue;
      }
      if (!c.hasVideo && c.hasAudio) {
        if (String(c.id).includes('drc')) continue;
        if (isDubbedAudioTrack({ format_note: c.label, format: c.label })) continue;
        if (nonDubbedAudios.length > 0) {
          const rawMatch = rawAudioOnly.find((r) => String(r.format_id) === String(c.id));
          if (rawMatch && isDubbedAudioTrack(rawMatch)) continue;
        }
      }

      if (isYouTube) {
        const token = registerMuxToken({
          videoUrl: c.url,
          audioUrl: null,
          ext: c.ext,
          title: entryTitle,
          filesize: c.filesize,
        });
        remaining.push({
          ...c,
          directCdnUrl: c.url,
          url: `/api/stream/${token}`,
          previewStreamUrl: `/api/stream/${token}?inline=1`,
          isServerStream: true,
        });
      } else {
        remaining.push(c);
      }
    }

    candidates = [...muxedFormats, ...remaining];
  } else if (isYouTube && enableDashMux && rawAudioOnly.length > 0) {
    // YouTube audio-only fallback: wrap URLs via /api/stream/:token
    candidates = candidates.map((c) => {
      const token = registerMuxToken({
        videoUrl: c.url,
        audioUrl: null,
        ext: c.ext,
        title: entryTitle,
        filesize: c.filesize,
      });
      return {
        ...c,
        directCdnUrl: c.url,
        url: `/api/stream/${token}`,
        previewStreamUrl: `/api/stream/${token}?inline=1`,
        isServerStream: true,
      };
    });
  }

  // Deduplicate by audio/video type + tier (preserving distinct Facebook `hd` and `sd` direct streams!) + ext
  const dedupMap = new Map();
  for (const f of candidates) {
    const fid = String(f.id || '').toLowerCase();
    const tierKey =
      f.tier || f.height || (fid === 'hd' ? 'direct_hd' : fid === 'sd' ? 'direct_sd' : 'auto');
    const key = `${f.hasVideo ? 'v' : ''}${f.hasAudio ? 'a' : ''}_${tierKey}_${f.ext}`;
    const existing = dedupMap.get(key);
    if (!existing || (f.tbr || 0) > (existing.tbr || 0) || (f.filesize || 0) > (existing.filesize || 0)) {
      dedupMap.set(key, f);
    }
  }

  const getSortRank = (f) => {
    if (f.tier) return f.tier;
    if (f.height) return f.height;
    const fid = String(f.id || '').toLowerCase();
    if (fid === 'hd') return 710;
    if (fid === 'sd') return 350;
    return 0;
  };

  const sortedFormats = Array.from(dedupMap.values()).sort((a, b) => {
    // 1. Combined Video + Audio first!
    if (a.isProgressive !== b.isProgressive) return a.isProgressive ? -1 : 1;
    // 2. Video next, Audio-only after video
    if (a.hasVideo !== b.hasVideo) return a.hasVideo ? -1 : 1;
    // 3. Resolution descending (1080p -> 720p -> direct HD -> 540p -> 480p -> 360p -> direct SD)
    const rankA = getSortRank(a);
    const rankB = getSortRank(b);
    if (rankA !== rankB) return rankB - rankA;
    // Prefer MP4 over WebM at identical resolution
    if (a.ext !== b.ext) return a.ext === 'mp4' || a.ext === 'm4a' ? -1 : 1;
    return (b.tbr || 0) - (a.tbr || 0);
  });

  const isImageItem =
    sortedFormats.length > 0 &&
    sortedFormats.every((f) => ['jpg', 'jpeg', 'png', 'webp'].includes(f.ext));

  // Default preview picks 720p or 1080p MP4 with audio (fast start & crystal clear)
  const bestPreview =
    sortedFormats.find((f) => f.isProgressive && f.ext === 'mp4' && (f.tier || 0) <= 1080) ||
    sortedFormats.find((f) => f.isProgressive) ||
    sortedFormats.find((f) => f.hasVideo) ||
    sortedFormats[0];

  const bestThumbnail =
    entry.thumbnail ||
    (Array.isArray(entry.thumbnails) && entry.thumbnails.length
      ? entry.thumbnails[entry.thumbnails.length - 1].url
      : null);

  return {
    id: entry.id || Math.random().toString(36).slice(2, 10),
    type: isImageItem ? 'image' : bestPreview?.hasVideo ? 'video' : 'audio',
    title: entryTitle,
    thumbnail: bestThumbnail,
    duration: entry.duration || null,
    previewUrl: bestPreview?.previewStreamUrl || bestPreview?.url || bestThumbnail || null,
    formats: sortedFormats,
  };
}

function sanitizeYtDlpStderr(raw) {
  return String(raw || '')
    .replace(/\r/g, '')
    .trim()
    .slice(0, 700);
}

async function runYtDlpOnce(targetUrl, options = {}) {
  const bin = await ensureYtDlpBinary();
  // Always use a disposable temp copy so yt-dlp NEVER overwrites/corrupts data/cookies.txt!
  const tempCookiesFile = createTempCookiesCopy();

  const args = [
    '--dump-single-json',
    '--no-download',
    '--no-check-certificates',
    '--geo-bypass',
    '--socket-timeout',
    '20',
    // Pass active Node.js binary so yt-dlp solves YouTube JS challenges & unlocks combined audio+video formats!
    '--js-runtimes',
    `node:${process.execPath}`,
  ];

  if (options.forceIpv4) {
    args.push('-4');
  }

  if (process.env.YTDLP_PROXY && process.env.YTDLP_PROXY.trim()) {
    args.push('--proxy', process.env.YTDLP_PROXY.trim());
  }

  if (!options.allowPlaylist) {
    args.push('--playlist-end', String(options.maxItems || 20));
  }

  if (tempCookiesFile) {
    args.push('--cookies', tempCookiesFile);
  }

  args.push(targetUrl);

  try {
    const { stdout } = await execFileAsync(bin, args, {
      timeout: options.timeoutMs || 40000,
      maxBuffer: 25 * 1024 * 1024,
    });

    // Strip UTF-8 BOM if present on Windows stdout
    const cleanStdout = stdout.charCodeAt(0) === 0xfeff ? stdout.slice(1) : stdout;
    return JSON.parse(cleanStdout);
  } catch (err) {
    err.ytdlpStderr = sanitizeYtDlpStderr(err.stderr);
    err.usedCookies = Boolean(tempCookiesFile);
    err.usedIpv4 = Boolean(options.forceIpv4);
    err.usedProxy = Boolean(process.env.YTDLP_PROXY && process.env.YTDLP_PROXY.trim());
    throw err;
  } finally {
    if (tempCookiesFile) {
      try {
        fs.unlinkSync(tempCookiesFile);
      } catch {
        // ignore cleanup failure
      }
    }
  }
}

export async function extractWithYtDlp(targetUrl, options = {}) {
  let data;
  try {
    data = await runYtDlpOnce(targetUrl, options);
  } catch (firstErr) {
    const stderrLower = String(firstErr.ytdlpStderr || firstErr.message || '').toLowerCase();
    const isBotOrIpIssue =
      stderrLower.includes('not a bot') ||
      stderrLower.includes('confirm you') ||
      stderrLower.includes('403') ||
      stderrLower.includes('429');

    // Retry once over IPv4 (-4) if YouTube/platform flagged the IPv6 datacenter address
    if (isBotOrIpIssue && !options.forceIpv4) {
      try {
        data = await runYtDlpOnce(targetUrl, { ...options, forceIpv4: true });
      } catch (ipv4Err) {
        firstErr = ipv4Err;
      }
    }

    if (!data) {
      const lastCheckMs = engineState.latestCheckedAt
        ? Date.now() - new Date(engineState.latestCheckedAt).getTime()
        : Infinity;

      if (engineState.autoUpdateEnabled && lastCheckMs > 2 * 60 * 60 * 1000) {
        const updateResult = await checkAndUpdateYtDlp().catch(() => ({ updated: false }));
        if (updateResult?.updated) {
          console.log('[Self-Healing] Retrying extraction right after engine hotfix update...');
          data = await runYtDlpOnce(targetUrl, options);
        } else {
          throw firstErr;
        }
      } else {
        throw firstErr;
      }
    }
  }

  const entries = Array.isArray(data.entries) ? data.entries.filter(Boolean) : [data];

  const items = entries
    .map((entry) => normalizeSingleEntry(entry, options.platformLabel || data.extractor_key || 'Media'))
    .filter((item) => item.formats.length > 0);

  if (items.length === 0) {
    throw new Error('لم يتم العثور على وسائط قابلة للتحميل في هذا الرابط.');
  }

  return {
    title: data.title || items[0].title || 'تم استخراج الوسائط بنجاح',
    description: data.description || '',
    author: data.uploader || data.channel || data.creator || data.uploader_id || '',
    authorUrl: data.uploader_url || data.channel_url || '',
    thumbnail: data.thumbnail || items[0].thumbnail || null,
    duration: data.duration || items[0].duration || null,
    items,
  };
}
