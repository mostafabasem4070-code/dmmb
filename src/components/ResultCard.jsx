import React, { useState } from 'react';
import {
  Play,
  Eye,
  Download,
  Copy,
  Check,
  Lock,
  EyeOff,
  Sparkles,
  Image as ImageIcon,
  Film,
  Music,
  Clock,
  User,
} from 'lucide-react';
import { directClientDownload, formatBytes, formatDuration } from '../utils/download.js';

function MediaItemRow({ item, index, total, onPreview }) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState(null);
  const [thumbFallback, setThumbFallback] = useState(false);

  const formats = item.formats || [];
  const activeFormat = formats[selectedIdx] || formats[0];
  const isImage = item.type === 'image';
  const rawThumb = item.thumbnail || (isImage ? item.previewUrl : null);
  const thumbSrc =
    thumbFallback && rawThumb
      ? `/api/image-preview?url=${encodeURIComponent(rawThumb)}`
      : rawThumb;

  const handleCopy = async () => {
    if (!activeFormat?.url) return;
    try {
      const fullUrl = activeFormat.url.startsWith('/')
        ? `${window.location.origin}${activeFormat.url}`
        : activeFormat.url;
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleDirectDownload = async () => {
    if (!activeFormat?.url) return;
    setDownloading(true);
    setProgress(null);
    try {
      await directClientDownload(
        activeFormat.url,
        item.title || `snapflow-${index + 1}`,
        activeFormat.ext || (isImage ? 'jpg' : 'mp4'),
        {
          forceDownloadUrl: activeFormat.forceDownloadUrl,
          onProgress: (pct) => setProgress(pct),
        }
      );
    } finally {
      setDownloading(false);
      setProgress(null);
    }
  };

  return (
    <div className="group rounded-2xl p-4 sm:p-5 bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/90 hover:border-indigo-500/40 transition-all">
      <div className="flex flex-col md:flex-row gap-5">
        {/* Thumbnail / Quick Preview Trigger */}
        <div
          onClick={() => onPreview({ item, selectedFormat: activeFormat })}
          className="relative w-full md:w-56 h-48 md:h-36 shrink-0 rounded-2xl overflow-hidden bg-slate-200 dark:bg-slate-900 cursor-pointer border border-slate-200/60 dark:border-slate-800"
        >
          {thumbSrc ? (
            <img
              src={thumbSrc}
              alt={item.title}
              referrerPolicy="no-referrer"
              onError={() => !thumbFallback && setThumbFallback(true)}
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-slate-400">
              {isImage ? <ImageIcon className="w-9 h-9" /> : <Film className="w-9 h-9" />}
              <span className="text-xs font-semibold">اضغط للعرض المباشر</span>
            </div>
          )}

          {/* Overlay Play/View badge */}
          <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent flex items-center justify-center opacity-95 group-hover:opacity-100 transition-opacity">
            <div className="w-12 h-12 rounded-full bg-white/95 text-indigo-600 flex items-center justify-center shadow-xl group-hover:scale-110 transition-transform">
              {isImage ? <Eye className="w-5 h-5" /> : <Play className="w-5 h-5 fill-current ml-0.5" />}
            </div>
          </div>

          {/* Type & Duration Pill */}
          <div className="absolute bottom-2.5 right-2.5 left-2.5 flex items-center justify-between text-[11px] font-bold text-white">
            <span className="px-2 py-0.5 rounded-lg bg-black/65 backdrop-blur-md inline-flex items-center gap-1">
              {isImage ? (
                <>
                  <ImageIcon className="w-3 h-3" /> صورة HD
                </>
              ) : activeFormat && !activeFormat.hasVideo ? (
                <>
                  <Music className="w-3 h-3" /> صوت
                </>
              ) : (
                <>
                  <Film className="w-3 h-3" /> فيديو
                </>
              )}
            </span>

            {item.duration && (
              <span className="px-2 py-0.5 rounded-lg bg-black/65 backdrop-blur-md inline-flex items-center gap-1">
                <Clock className="w-3 h-3" />
                {formatDuration(item.duration)}
              </span>
            )}
          </div>

          {total > 1 && (
            <span className="absolute top-2.5 right-2.5 px-2.5 py-0.5 rounded-lg text-[11px] font-extrabold bg-indigo-600 text-white shadow">
              #{index + 1}
            </span>
          )}
        </div>

        {/* Details, Quality Selector & Action Buttons */}
        <div className="flex-1 min-w-0 flex flex-col justify-between gap-4">
          <div>
            <h4 className="font-bold text-sm sm:text-base text-slate-900 dark:text-white line-clamp-2 leading-snug">
              {item.title || `عنصر وسائط #${index + 1}`}
            </h4>

            {/* Quality Selector */}
            <div className="mt-3">
              <label className="block text-xs font-bold text-slate-500 dark:text-slate-400 mb-1.5">
                اختر الجودة والصيغة المتاحة ({formats.length}):
              </label>
              <select
                value={selectedIdx}
                onChange={(e) => setSelectedIdx(Number(e.target.value))}
                className="w-full px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
              >
                {formats.map((f, idx) => {
                  const sizeLabel = formatBytes(f.filesize);
                  return (
                    <option key={`${f.id}_${idx}`} value={idx}>
                      {f.label} {sizeLabel ? `— (${sizeLabel})` : ''}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          {/* Two Main Choices: Preview (عرض) & Direct Download (تحميل مباشر) + Copy Link */}
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={handleDirectDownload}
              disabled={downloading}
              className="flex-1 min-w-[145px] inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-xs sm:text-sm font-extrabold text-white bg-gradient-to-l from-indigo-600 via-violet-600 to-fuchsia-600 hover:from-indigo-500 hover:via-violet-500 hover:to-fuchsia-500 shadow-lg shadow-indigo-500/25 transition-all cursor-pointer disabled:opacity-60"
            >
              <Download className="w-4 h-4" />
              {downloading
                ? progress !== null
                  ? `جارٍ التحميل (${progress}%)...`
                  : 'جارٍ بدء التحميل...'
                : 'تحميل مباشر'}
            </button>

            <button
              type="button"
              onClick={() => onPreview({ item, selectedFormat: activeFormat })}
              className="flex-1 min-w-[125px] inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-xs sm:text-sm font-extrabold text-indigo-700 dark:text-indigo-300 bg-indigo-500/10 hover:bg-indigo-500/20 border border-indigo-500/25 transition-all cursor-pointer"
            >
              <Eye className="w-4 h-4" />
              عرض ومشاهدة
            </button>

            <button
              type="button"
              onClick={handleCopy}
              title="نسخ الرابط المباشر للمصدر"
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-3 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-500/40 transition-all cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-4 h-4 text-emerald-500" />
                  <span className="text-emerald-600 dark:text-emerald-400">تم النسخ</span>
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4" />
                  <span className="hidden sm:inline">نسخ الرابط</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function ResultCard({ result, onPreview }) {
  if (!result) return null;

  const items = result.items || [];

  return (
    <section className="mt-8 rounded-3xl p-5 sm:p-7 bg-white/90 dark:bg-slate-900/90 backdrop-blur-xl border border-slate-200/90 dark:border-slate-800 shadow-xl shadow-slate-900/5">
      {/* Result Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 pb-5 border-b border-slate-200/80 dark:border-slate-800">
        <div className="space-y-1.5 min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-3 py-1 rounded-full text-xs font-extrabold bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
              {result.platformLabel || result.platform}
            </span>

            {result.isAnonymous && (
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-extrabold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25">
                <EyeOff className="w-3.5 h-3.5" />
                وضع التخفي المجهول 100%
              </span>
            )}

            {result.privacyBadge && (
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-extrabold bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/25">
                <Lock className="w-3.5 h-3.5" />
                {result.privacyBadge}
              </span>
            )}

            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
              <Sparkles className="w-3 h-3 text-fuchsia-500" />
              {items.length > 1 ? `${items.length} وسائط مستخرجة` : 'رابط مباشر من المصدر'}
            </span>
          </div>

          <h2 className="font-extrabold text-base sm:text-lg text-slate-900 dark:text-white leading-relaxed line-clamp-2">
            {result.title}
          </h2>

          {result.author && (
            <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
              <User className="w-3.5 h-3.5" />
              {result.author}
            </p>
          )}

          {result.contentType === 'profile' && result.description?.includes('ملاحظة:') && (
            <p className="mt-2 p-2.5 rounded-xl text-[11px] font-bold bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-300 leading-relaxed">
              {result.description}
            </p>
          )}
        </div>
      </div>

      {/* Media Items List */}
      <div className="mt-5 space-y-4">
        {items.map((item, idx) => (
          <MediaItemRow
            key={item.id || idx}
            item={item}
            index={idx}
            total={items.length}
            onPreview={onPreview}
          />
        ))}
      </div>

      <p className="mt-4 text-[11px] text-center text-slate-400 dark:text-slate-500">
        يتم العرض والتحميل مباشرة من خوادم المصدر الأصلية (CDN) دون مرور الملفات عبر السيرفر لتوفير السرعة القصوى
        والباندويدث.
      </p>
    </section>
  );
}
