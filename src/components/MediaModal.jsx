import React, { useState } from 'react';
import { X, Download, ExternalLink, Volume2 } from 'lucide-react';
import { directClientDownload } from '../utils/download.js';

export default function MediaModal({ modalItem, onClose }) {
  const [imgFallback, setImgFallback] = useState(false);
  const [downloading, setDownloading] = useState(false);

  if (!modalItem) return null;

  const { item, selectedFormat } = modalItem;
  const downloadUrl = selectedFormat?.url || item.previewUrl;
  const playbackUrl = selectedFormat?.previewStreamUrl || downloadUrl;
  const fullExternalUrl =
    playbackUrl?.startsWith('/') ? `${window.location.origin}${playbackUrl}` : playbackUrl;
  const isImage = item.type === 'image' || ['jpg', 'jpeg', 'png', 'webp'].includes(selectedFormat?.ext);
  const isAudioOnly = !isImage && selectedFormat && !selectedFormat.hasVideo && selectedFormat.hasAudio;

  const displayImageSrc =
    imgFallback && playbackUrl
      ? `/api/image-preview?url=${encodeURIComponent(playbackUrl)}`
      : playbackUrl;

  const handleDownload = async () => {
    if (!downloadUrl) return;
    setDownloading(true);
    try {
      await directClientDownload(
        downloadUrl,
        item.title,
        selectedFormat?.ext || (isImage ? 'jpg' : 'mp4'),
        { forceDownloadUrl: selectedFormat?.forceDownloadUrl }
      );
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-950/85 backdrop-blur-md animate-fadeIn"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-4xl rounded-3xl overflow-hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <div className="min-w-0">
            <h3 className="font-bold text-sm sm:text-base text-slate-900 dark:text-white truncate">
              {item.title || 'معاينة مباشرة من المصدر'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {selectedFormat?.label || 'بث مباشر من المصدر بدون مرور بالسيرفر'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-rose-500/10 hover:text-rose-500 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Media Viewport */}
        <div className="bg-black/95 flex items-center justify-center min-h-[280px] max-h-[72vh] overflow-auto">
          {isImage ? (
            <img
              src={displayImageSrc}
              alt={item.title}
              referrerPolicy="no-referrer"
              onError={() => !imgFallback && setImgFallback(true)}
              className="max-h-[70vh] w-auto object-contain select-none"
            />
          ) : isAudioOnly ? (
            <div className="p-10 flex flex-col items-center gap-5 text-white w-full max-w-md">
              <div className="w-20 h-20 rounded-3xl bg-gradient-to-tr from-indigo-600 to-fuchsia-600 flex items-center justify-center shadow-xl">
                <Volume2 className="w-10 h-10" />
              </div>
              <audio
                src={playbackUrl}
                controls
                autoPlay
                referrerPolicy="no-referrer"
                className="w-full"
              />
            </div>
          ) : (
            <video
              src={playbackUrl}
              poster={item.thumbnail || undefined}
              controls
              autoPlay
              playsInline
              referrerPolicy="no-referrer"
              className="max-h-[70vh] w-full object-contain"
            />
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 bg-slate-50 dark:bg-slate-900/90 border-t border-slate-200 dark:border-slate-800">
          <a
            href={fullExternalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400"
          >
            <ExternalLink className="w-4 h-4" />
            فتح الرابط الأصلي في نافذة جديدة
          </a>

          <button
            type="button"
            onClick={handleDownload}
            disabled={downloading}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold text-white bg-gradient-to-l from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 shadow-lg shadow-indigo-500/25 transition-all cursor-pointer disabled:opacity-60"
          >
            <Download className="w-4 h-4" />
            {downloading ? 'جارٍ بدء التحميل...' : 'تحميل مباشر الآن'}
          </button>
        </div>
      </div>
    </div>
  );
}
