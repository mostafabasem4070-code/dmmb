import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { ensureDataDir } from './cookies.js';

const execFileAsync = promisify(execFile);
const BIN_DIR = path.resolve(process.cwd(), 'data', 'bin');

// Short-lived in-memory token store (45 min TTL) so clients only use opaque tokens, never raw URLs
const muxSessions = new Map();
const SESSION_TTL_MS = 45 * 60 * 1000;

setInterval(() => {
  const now = Date.now();
  for (const [token, session] of muxSessions.entries()) {
    if (now - session.createdAt > SESSION_TTL_MS) {
      muxSessions.delete(token);
    }
  }
}, 5 * 60 * 1000).unref?.();

let resolvedFfmpegPath = null;
let ffmpegInitPromise = null;

async function testFfmpeg(cmd) {
  if (!cmd) return false;
  try {
    await execFileAsync(cmd, ['-version'], { timeout: 6000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves system ffmpeg (pre-installed in Dockerfile on Coolify) or local ffmpeg-static binary
 */
export async function resolveFfmpegBinary() {
  if (resolvedFfmpegPath && (resolvedFfmpegPath === 'ffmpeg' || fs.existsSync(resolvedFfmpegPath))) {
    return resolvedFfmpegPath;
  }

  // 1. System ffmpeg (pre-installed in Coolify Docker image)
  if (await testFfmpeg('ffmpeg')) {
    resolvedFfmpegPath = 'ffmpeg';
    return 'ffmpeg';
  }

  // 2. Local data/bin/ffmpeg(.exe)
  ensureDataDir();
  const localBin = path.join(BIN_DIR, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (fs.existsSync(localBin) && (await testFfmpeg(localBin))) {
    resolvedFfmpegPath = localBin;
    return localBin;
  }

  // 3. ffmpeg-static (auto-runs its installer once if npm 11 skipped postinstall scripts)
  if (!ffmpegInitPromise) {
    ffmpegInitPromise = (async () => {
      try {
        const mod = await import('ffmpeg-static');
        const staticPath = mod.default || mod;
        if (typeof staticPath === 'string') {
          if (!fs.existsSync(staticPath)) {
            const installScript = path.resolve(process.cwd(), 'node_modules', 'ffmpeg-static', 'install.js');
            if (fs.existsSync(installScript)) {
              console.log('[FFmpeg] Initializing local ffmpeg binary for first-time use...');
              await execFileAsync(process.execPath, [installScript], { timeout: 120000 });
            }
          }
          if (fs.existsSync(staticPath) && (await testFfmpeg(staticPath))) {
            resolvedFfmpegPath = staticPath;
            return staticPath;
          }
        }
      } catch (err) {
        console.warn('[FFmpeg] Optional ffmpeg-static check failed:', err.message);
      }
      return null;
    })().finally(() => {
      ffmpegInitPromise = null;
    });
  }

  return ffmpegInitPromise;
}

/**
 * Registers a secure muxing/streaming session for YouTube DASH Video+Audio
 */
export function registerMuxToken({ videoUrl, audioUrl = null, ext = 'mp4', title = 'video', filesize = null }) {
  if (!videoUrl) return null;
  const token = crypto.randomBytes(18).toString('hex');
  muxSessions.set(token, {
    videoUrl,
    audioUrl,
    ext: ['webm', 'm4a', 'mp3'].includes(ext) ? ext : 'mp4',
    title,
    filesize,
    createdAt: Date.now(),
  });
  return token;
}

export function getMuxSession(token) {
  return muxSessions.get(token) || null;
}

/**
 * Streams Video + Audio merged on-the-fly in RAM via `ffmpeg -c copy` (Zero disk storage, ~1% CPU)
 */
export async function streamYoutubeMux(token, req, res, { disposition = 'attachment' } = {}) {
  const session = getMuxSession(token);
  if (!session) {
    return res.status(410).json({
      ok: false,
      error: 'انتهت صلاحية الجلسة المؤقتة. يرجى الضغط على (استخراج الآن) مرة أخرى.',
    });
  }

  const safeTitle =
    (session.title || 'snapflow-video')
      .replace(/[^\w\u0600-\u06FF\s.-]/g, '')
      .trim()
      .slice(0, 70) || 'snapflow-video';
  const encodedFilename = encodeURIComponent(`${safeTitle}.${session.ext}`);

  // Case A: Single progressive stream (already combined video+audio like 360p itag 18, or audio-only M4A/WebM)
  if (!session.audioUrl) {
    const controller = new AbortController();
    req.on('close', () => controller.abort());

    try {
      const upstream = await fetch(session.videoUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          ...(req.headers.range ? { Range: req.headers.range } : {}),
        },
        signal: controller.signal,
      });

      if (!upstream.ok && upstream.status !== 206) {
        return res.status(502).send('Failed to connect to upstream media stream');
      }

      res.status(upstream.status);
      const defaultMime =
        session.ext === 'm4a' ? 'audio/mp4' : session.ext === 'webm' ? 'video/webm' : 'video/mp4';
      res.setHeader('Content-Type', upstream.headers.get('content-type') || defaultMime);
      const cl = upstream.headers.get('content-length');
      if (cl) res.setHeader('Content-Length', cl);
      const cr = upstream.headers.get('content-range');
      if (cr) res.setHeader('Content-Range', cr);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader(
        'Content-Disposition',
        `${disposition}; filename="snapflow.${session.ext}"; filename*=UTF-8''${encodedFilename}`
      );

      if (upstream.body) {
        Readable.fromWeb(upstream.body).pipe(res);
      } else {
        res.end();
      }
    } catch {
      if (!res.headersSent) res.status(502).end();
    }
    return;
  }

  // Case B: High-Definition YouTube DASH Video + Audio on-the-fly lossless muxing (-c copy, zero disk usage!)
  const ffmpegBin = await resolveFfmpegBinary();
  if (!ffmpegBin) {
    return res.status(503).json({
      ok: false,
      error: 'محرك الدمج اللحظي FFmpeg قيد التجهيز، يرجى المحاولة بعد لحظات.',
    });
  }

  const isWebm = session.ext === 'webm';
  const ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  const args = [
    '-nostdin',
    '-loglevel',
    'error',
    '-user_agent',
    ua,
    '-reconnect',
    '1',
    '-reconnect_streamed',
    '1',
    '-reconnect_delay_max',
    '4',
    '-i',
    session.videoUrl,
    '-user_agent',
    ua,
    '-reconnect',
    '1',
    '-reconnect_streamed',
    '1',
    '-reconnect_delay_max',
    '4',
    '-i',
    session.audioUrl,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'copy',
    '-c:a',
    'copy',
  ];

  if (isWebm) {
    args.push('-f', 'webm', 'pipe:1');
  } else {
    args.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');
  }

  res.setHeader('Content-Type', isWebm ? 'video/webm' : 'video/mp4');
  res.setHeader(
    'Content-Disposition',
    `${disposition}; filename="snapflow-hd.${session.ext}"; filename*=UTF-8''${encodedFilename}`
  );

  const ff = spawn(ffmpegBin, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrLog = '';
  ff.stderr.on('data', (chunk) => {
    stderrLog += chunk.toString();
  });

  ff.stdout.pipe(res);

  let clientAborted = false;
  req.on('aborted', () => {
    clientAborted = true;
    if (!ff.killed) ff.kill('SIGKILL');
  });
  res.on('close', () => {
    if (!res.writableFinished && !ff.killed) {
      clientAborted = true;
      ff.kill('SIGKILL');
    }
  });

  ff.on('close', (code) => {
    if (code !== 0 && !clientAborted) {
      console.error('[FFmpeg Mux Error]:', stderrLog.slice(0, 400));
      if (!res.headersSent) res.status(502).end();
    }
    if (!res.writableEnded) {
      res.end();
    }
  });
}
