import 'dotenv/config';
import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { extractMediaRouter } from './extractors/index.js';
import { getCookiesStatus, saveCookiesContent } from './utils/cookies.js';
import { resolveFfmpegBinary, streamYoutubeMux } from './utils/muxer.js';
import { validatePublicUrl } from './utils/platform.js';
import {
  checkAndUpdateYtDlp,
  ensureYtDlpBinary,
  getEngineStatus,
  startAutoUpdateScheduler,
} from './utils/ytdlp.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.resolve(__dirname, '..', 'dist');

const app = express();
const PORT = Number(process.env.PORT || 3001);

// Trust reverse proxy (Traefik / Caddy inside Coolify)
app.set('trust proxy', 1);

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);
app.use(cors());
app.use(express.json({ limit: '2mb' }));

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.RATE_LIMIT_PER_MINUTE || 35),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    ok: false,
    error: 'تم تجاوز الحد المسموح من الطلبات في الدقيقة. يرجى الانتظار قليلاً والمحاولة مجدداً.',
  },
});

// Healthcheck endpoint for Coolify & Docker
app.get('/api/health', (_req, res) => {
  const cookies = getCookiesStatus();
  const engine = getEngineStatus();
  res.json({
    ok: true,
    service: 'snapflow-direct-extractor',
    zeroBandwidthMode: true,
    cookiesConfigured: cookies.active,
    cookieDomains: cookies.domains,
    engineVersion: engine.version,
    autoUpdateEnabled: engine.autoUpdateEnabled,
    timestamp: new Date().toISOString(),
  });
});

// On-the-fly lossless YouTube HD Audio+Video stream muxer (Zero disk writes, ~1% CPU via ffmpeg -c copy)
app.get('/api/stream/:token', async (req, res) => {
  const disposition = req.query.inline === '1' ? 'inline' : 'attachment';
  await streamYoutubeMux(req.params.token, req, res, { disposition });
});

// Main Media / Story / Profile Extraction Endpoint (Zero Media Bandwidth — Metadata & Direct CDN Links Only)
app.post('/api/extract', apiLimiter, async (req, res) => {
  const { url, mode = 'auto', platformHint = 'instagram' } = req.body || {};

  if (!url || typeof url !== 'string' || !url.trim()) {
    return res.status(400).json({
      ok: false,
      error: 'يرجى لصق الرابط أو كتابة اسم المستخدم أولاً.',
    });
  }

  try {
    const result = await extractMediaRouter({
      input: url.trim(),
      mode,
      platformHint,
    });

    return res.json({
      ok: true,
      zeroBandwidth: true,
      data: result,
    });
  } catch (err) {
    console.error('[Extract Error]:', err.message);
    return res.status(422).json({
      ok: false,
      error: err.message || 'حدث خطأ أثناء استخراج الرابط.',
    });
  }
});

/**
 * Lightweight Image-Only Preview Helper (strictly rejects videos/audio to preserve 100% video bandwidth!)
 * Used ONLY when Instagram/Facebook CDNs block <img> tags via Cross-Origin-Resource-Policy: same-origin
 */
const ALLOWED_IMAGE_DOMAINS = ['cdninstagram.com', 'fbcdn.net', 'instagram.com', 'twimg.com', 'tiktokcdn.com'];
app.get('/api/image-preview', apiLimiter, async (req, res) => {
  if (process.env.ENABLE_IMAGE_PREVIEW_PROXY === 'false') {
    return res.status(403).send('Image preview proxy disabled');
  }

  try {
    const target = await validatePublicUrl(String(req.query.url || ''));
    const u = new URL(target);
    const allowed = ALLOWED_IMAGE_DOMAINS.some((d) => u.hostname.toLowerCase().endsWith(d));
    if (!allowed) {
      return res.redirect(target);
    }

    const controller = new AbortController();
    const upstream = await fetch(target, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      signal: controller.signal,
    });

    if (!upstream.ok) {
      return res.status(upstream.status).end();
    }

    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    const contentLength = Number(upstream.headers.get('content-length') || 0);

    // Strictly block any video/audio or large file from touching VPS bandwidth!
    if (!contentType.startsWith('image/') || contentLength > 5 * 1024 * 1024) {
      controller.abort();
      return res.status(415).send('Only small images are supported for preview');
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      res.end();
    }
  } catch {
    res.status(400).end();
  }
});

// Admin Cookie & Engine Auto-Update Endpoints (Protected by ADMIN_PASSWORD)
app.get('/api/admin/cookies', (_req, res) => {
  const status = getCookiesStatus();
  const engine = getEngineStatus();
  res.json({
    ok: true,
    ...status,
    engine,
    passwordConfigured: Boolean(process.env.ADMIN_PASSWORD),
  });
});

app.post('/api/admin/update-engine', apiLimiter, async (req, res) => {
  const adminPass = process.env.ADMIN_PASSWORD;
  if (adminPass && req.body?.password !== adminPass) {
    return res.status(401).json({
      ok: false,
      error: 'كلمة مرور الإدارة غير صحيحة.',
    });
  }

  try {
    const result = await checkAndUpdateYtDlp({ force: false });
    return res.json({
      ok: true,
      ...result,
      engine: getEngineStatus(),
      message: result.updated
        ? `تم تحديث محرك الاستخراج بنجاح إلى الإصدار ${result.currentVersion}!`
        : `المحرك محدّث بالفعل لآخر إصدار (${result.currentVersion || 'الأحدث'}).`,
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err.message || 'تعذر تحديث المحرك حالياً.',
    });
  }
});

app.post('/api/admin/cookies', apiLimiter, (req, res) => {
  const adminPass = process.env.ADMIN_PASSWORD;
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd && !adminPass) {
    return res.status(403).json({
      ok: false,
      error: 'يرجى تعيين متغير البيئة ADMIN_PASSWORD في Coolify لتفعيل إدارة الكوكيز.',
    });
  }

  const { password, cookiesText } = req.body || {};
  if (adminPass && password !== adminPass) {
    return res.status(401).json({
      ok: false,
      error: 'كلمة مرور الإدارة غير صحيحة.',
    });
  }

  try {
    const status = saveCookiesContent(cookiesText || '');
    return res.json({
      ok: true,
      message: status.active
        ? `تم حفظ ودمج الكوكيز لمرة واحدة بنجاح (${status.domains.join(' + ')})! ستعمل تلقائياً لجميع الزوار.`
        : 'تم مسح ملف الكوكيز بنجاح.',
      ...status,
    });
  } catch (err) {
    return res.status(400).json({
      ok: false,
      error: err.message || 'تعذر حفظ الكوكيز.',
    });
  }
});

// Serve production React build (Single-container Coolify deployment)
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 SnapFlow Server listening on http://0.0.0.0:${PORT}`);
  ensureYtDlpBinary()
    .then((bin) => {
      console.log(`✅ yt-dlp ready: ${bin} (v${getEngineStatus().version || 'latest'})`);
      startAutoUpdateScheduler();
    })
    .catch((err) => console.warn(`⚠️ yt-dlp check warning: ${err.message}`));

  resolveFfmpegBinary()
    .then((ff) => {
      if (ff) console.log(`✅ FFmpeg ready for instant YouTube HD Audio+Video muxing: ${ff}`);
    })
    .catch(() => {});
});
