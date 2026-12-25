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
import {
  createAdminSession,
  extractBearerToken,
  isPasswordConfigured,
  isValidAdminToken,
  requireAdminAuth,
  revokeAdminToken,
  verifyAdminPassword,
} from './utils/adminAuth.js';
import {
  SUPPORTED_PLATFORMS,
  deletePlatformCookies,
  getCookiesStatus,
  saveCookiesContent,
} from './utils/cookies.js';
import { checkAllCookiesLive, checkPlatformCookieLive } from './utils/cookieChecker.js';
import { clearLogs, getLogs, logError, logInfo, logWarn } from './utils/logger.js';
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
let cachedFfmpegPath = null;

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

const adminLoginLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    ok: false,
    error: 'تم تجاوز عدد محاولات تسجيل الدخول. يرجى الانتظار بضع دقائق.',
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
  try {
    const disposition = req.query.inline === '1' ? 'inline' : 'attachment';
    await streamYoutubeMux(req.params.token, req, res, { disposition });
  } catch (err) {
    logError('stream_muxer', err.message || 'Stream muxing error', {
      url: `/api/stream/${req.params.token}`,
      ip: req.ip,
      statusCode: 500,
      details: { stack: err.stack?.split('\n').slice(0, 5) },
    });
    if (!res.headersSent) {
      res.status(500).json({ ok: false, error: 'تعذر بث الملف المطلوب.' });
    }
  }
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

  const startedAt = Date.now();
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
    const durationMs = Date.now() - startedAt;
    const cookieStatus = getCookiesStatus();
    logError('api_extract', err.message || 'حدث خطأ أثناء استخراج الرابط.', {
      url: url.trim(),
      mode,
      platform: err.platform || platformHint,
      statusCode: 422,
      ip: req.ip,
      details: {
        durationMs,
        cookiesStatus: cookieStatus.sessions,
        youtubeCookieKeys: cookieStatus.youtubeKeys || [],
        ...(err.details || {}),
        stack: err.stack?.split('\n').slice(0, 6),
      },
    });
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

// ============================================================================
// STANDALONE ADMIN AUTH & DASHBOARD API (/admin)
// ============================================================================
app.get('/api/admin/me', (req, res) => {
  const token = extractBearerToken(req);
  const authenticated = isValidAdminToken(token);
  res.json({
    ok: true,
    authenticated,
    passwordConfigured: isPasswordConfigured(),
    isProduction: process.env.NODE_ENV === 'production',
  });
});

app.post('/api/admin/login', adminLoginLimiter, (req, res) => {
  const { password, rememberMe = true } = req.body || {};

  if (process.env.NODE_ENV === 'production' && !isPasswordConfigured()) {
    return res.status(403).json({
      ok: false,
      error: 'لم يتم ضبط متغير البيئة ADMIN_PASSWORD في Coolify بعد. أضفه لحماية لوحة /admin.',
    });
  }

  if (!verifyAdminPassword(password)) {
    logWarn('admin_auth', 'محاولة دخول فاشلة إلى لوحة الإدارة /admin', {
      ip: req.ip,
      statusCode: 401,
    });
    return res.status(401).json({
      ok: false,
      error: 'كلمة مرور الإدارة غير صحيحة.',
    });
  }

  const session = createAdminSession({ rememberMe: Boolean(rememberMe) });
  logInfo(
    'admin_auth',
    `تم تسجيل الدخول بنجاح إلى لوحة الإدارة /admin${session.rememberMe ? ' (تذكرني - 90 يوماً)' : ''}`,
    { ip: req.ip, statusCode: 200 }
  );
  return res.json({
    ok: true,
    token: session.token,
    expiresInMs: session.expiresInMs,
    rememberMe: session.rememberMe,
  });
});

app.post('/api/admin/logout', (req, res) => {
  revokeAdminToken(extractBearerToken(req));
  res.json({ ok: true });
});

app.get('/api/admin/overview', requireAdminAuth, (_req, res) => {
  const cookies = getCookiesStatus();
  const engine = getEngineStatus();
  const { stats } = getLogs({ limit: 1 });
  const mem = process.memoryUsage();

  res.json({
    ok: true,
    cookies,
    engine,
    logStats: stats,
    system: {
      nodeVersion: process.version,
      platform: `${process.platform} (${process.arch})`,
      env: process.env.NODE_ENV || 'development',
      port: PORT,
      uptimeSec: Math.floor(process.uptime()),
      memoryMb: {
        rss: Math.round(mem.rss / (1024 * 1024)),
        heapUsed: Math.round(mem.heapUsed / (1024 * 1024)),
      },
      ffmpegReady: Boolean(cachedFfmpegPath),
      ffmpegPath: cachedFfmpegPath,
      passwordConfigured: isPasswordConfigured(),
    },
  });
});

app.get('/api/admin/logs', requireAdminAuth, (req, res) => {
  const level = String(req.query.level || 'all');
  const search = String(req.query.search || '');
  const limit = Number(req.query.limit || 150);
  res.json({
    ok: true,
    ...getLogs({ level, search, limit }),
  });
});

app.delete('/api/admin/logs', requireAdminAuth, (req, res) => {
  clearLogs();
  logInfo('admin_logs', 'تم مسح سجل الأخطاء يدوياً من لوحة الإدارة', { ip: req.ip });
  res.json({ ok: true, message: 'تم مسح سجل الأخطاء بنجاح.' });
});

app.post('/api/admin/update-engine', requireAdminAuth, apiLimiter, async (req, res) => {
  try {
    const result = await checkAndUpdateYtDlp({ force: false });
    logInfo('auto_updater', result.updated ? `Updated yt-dlp to ${result.currentVersion}` : `Checked yt-dlp (${result.currentVersion})`, {
      ip: req.ip,
      details: result,
    });
    return res.json({
      ok: true,
      ...result,
      engine: getEngineStatus(),
      message: result.updated
        ? `تم تحديث محرك الاستخراج بنجاح إلى الإصدار ${result.currentVersion}!`
        : `المحرك محدّث بالفعل لآخر إصدار (${result.currentVersion || 'الأحدث'}).`,
    });
  } catch (err) {
    logError('auto_updater', err.message || 'تعذر تحديث المحرك حالياً.', {
      ip: req.ip,
      statusCode: 500,
    });
    return res.status(500).json({
      ok: false,
      error: err.message || 'تعذر تحديث المحرك حالياً.',
    });
  }
});

app.post('/api/admin/cookies', requireAdminAuth, apiLimiter, (req, res) => {
  const { cookiesText } = req.body || {};
  try {
    const status = saveCookiesContent(cookiesText || '');
    logInfo(
      'admin_cookies',
      status.active
        ? `تم حفظ ودمج الكوكيز (${status.domains.join(' + ')})`
        : 'تم حذف ملف الكوكيز بالكامل',
      { ip: req.ip, details: status }
    );
    return res.json({
      ok: true,
      message: status.active
        ? status.warnings?.length
          ? `تم حفظ الكوكيز (${status.domains.join(' + ')}) مع وجود ${status.warnings.length} تحذير — راجع البطاقات بالأسفل.`
          : `تم حفظ ودمج الكوكيز لمرة واحدة بنجاح (${status.domains.join(' + ')})! ستعمل تلقائياً لجميع الزوار.`
        : 'تم مسح ملف الكوكيز بالكامل بنجاح.',
      ...status,
    });
  } catch (err) {
    logError('admin_cookies', err.message || 'تعذر حفظ الكوكيز.', {
      ip: req.ip,
      statusCode: 400,
    });
    return res.status(400).json({
      ok: false,
      error: err.message || 'تعذر حفظ الكوكيز.',
    });
  }
});

app.post('/api/admin/cookies/check', requireAdminAuth, apiLimiter, async (req, res) => {
  const target = String(req.body?.platform || 'all').toLowerCase();
  try {
    if (target === 'all') {
      const { results, cookies } = await checkAllCookiesLive();
      return res.json({
        ok: true,
        results,
        cookies,
        message: 'تم فحص جميع الجلسات المضافة وتحديث حالتها الفعلية.',
      });
    }

    if (!SUPPORTED_PLATFORMS.includes(target)) {
      return res.status(400).json({ ok: false, error: 'اسم المنصة غير مدعوم.' });
    }

    const result = await checkPlatformCookieLive(target);
    const cookies = getCookiesStatus();
    return res.json({
      ok: true,
      result,
      cookies,
      message: result.message,
    });
  } catch (err) {
    logError('cookie_check', err.message || 'تعذر فحص الكوكيز حالياً.', {
      platform: target,
      ip: req.ip,
      statusCode: 500,
    });
    return res.status(500).json({
      ok: false,
      error: err.message || 'تعذر فحص الكوكيز حالياً.',
    });
  }
});

app.delete('/api/admin/cookies/:platform', requireAdminAuth, apiLimiter, (req, res) => {
  const target = String(req.params.platform || '').toLowerCase();
  try {
    const status = deletePlatformCookies(target);
    logInfo('admin_cookies', `تم حذف كوكيز منصة ${target} فقط`, {
      platform: target,
      ip: req.ip,
    });
    return res.json({
      ok: true,
      message: `تم حذف كوكيز ${target} بنجاح دون المساس بباقي المنصات.`,
      cookies: status,
    });
  } catch (err) {
    logError('admin_cookies', err.message || 'تعذر حذف كوكيز المنصة.', {
      platform: target,
      ip: req.ip,
      statusCode: 400,
    });
    return res.status(400).json({
      ok: false,
      error: err.message || 'تعذر حذف كوكيز المنصة.',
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
  logInfo('system', `تم تشغيل سيرفر SnapFlow على المنفذ ${PORT}`);

  ensureYtDlpBinary()
    .then((bin) => {
      console.log(`✅ yt-dlp ready: ${bin} (v${getEngineStatus().version || 'latest'})`);
      logInfo('system', `محرك yt-dlp جاهز (${getEngineStatus().version || 'latest'})`);
      startAutoUpdateScheduler();
    })
    .catch((err) => {
      console.warn(`⚠️ yt-dlp check warning: ${err.message}`);
      logWarn('system', `تحذير تهيئة yt-dlp: ${err.message}`);
    });

  resolveFfmpegBinary()
    .then((ff) => {
      cachedFfmpegPath = ff;
      if (ff) {
        console.log(`✅ FFmpeg ready for instant YouTube HD Audio+Video muxing: ${ff}`);
        logInfo('system', `FFmpeg جاهز لدمج الصوت والصورة: ${ff}`);
      }
    })
    .catch(() => {});
});
