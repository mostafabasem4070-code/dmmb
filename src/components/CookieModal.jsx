import React, { useState } from 'react';
import {
  X,
  KeyRound,
  CheckCircle2,
  Trash2,
  ShieldAlert,
  Save,
  RefreshCw,
  Cpu,
} from 'lucide-react';

export default function CookieModal({ isOpen, onClose, cookieStatus, onRefreshStatus }) {
  const [password, setPassword] = useState('');
  const [cookiesText, setCookiesText] = useState('');
  const [loading, setLoading] = useState(false);
  const [updatingEngine, setUpdatingEngine] = useState(false);
  const [feedback, setFeedback] = useState(null);

  if (!isOpen) return null;

  const engine = cookieStatus?.engine || {};

  const handleSave = async (clear = false) => {
    setLoading(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/cookies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password,
          cookiesText: clear ? '' : cookiesText,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'فشل تحديث إعدادات الكوكيز.');
      }
      setFeedback({ type: 'success', text: json.message });
      if (clear) setCookiesText('');
      onRefreshStatus();
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateEngine = async () => {
    setUpdatingEngine(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/update-engine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'فشل فحص تحديث المحرك.');
      }
      setFeedback({ type: 'success', text: json.message });
      onRefreshStatus();
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setUpdatingEngine(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-extrabold text-base text-slate-900 dark:text-white">
                إعدادات السيرفر والتحديث التلقائي
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                إدارة التحديث الذاتي لمحرك الاستخراج وجلسات الاستوري المجهول
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
          {/* Auto-Updater Engine Status Card */}
          <div className="p-4 rounded-2xl bg-indigo-500/5 dark:bg-indigo-500/10 border border-indigo-500/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span className="text-xs font-extrabold text-slate-800 dark:text-slate-200">
                  محرك الاستخراج الذكي (yt-dlp):
                </span>
                <span className="px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
                  {engine.version || 'نشط'}
                </span>
              </div>

              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="w-3.5 h-3.5" />
                تحديث تلقائي كل {engine.updateIntervalHours || 12} ساعة
              </span>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                يقوم السيرفر بفحص وتثبيت تحديثات المنصات تلقائياً في الخلفية بدون توقف.
              </p>
              <button
                type="button"
                onClick={handleUpdateEngine}
                disabled={updatingEngine || (cookieStatus?.passwordConfigured && !password)}
                title={cookieStatus?.passwordConfigured && !password ? 'أدخل كلمة مرور الإدارة أولاً' : ''}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50 transition-all cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${updatingEngine ? 'animate-spin' : ''}`} />
                {updatingEngine ? 'جارٍ الفحص والتحديث...' : 'فحص وتحديث الآن'}
              </button>
            </div>
          </div>

          {/* Active Cookies Status Banner */}
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/60">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-300">حالة ملف الكوكيز الحالي:</span>
              {cookieStatus?.active ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="w-4 h-4" />
                  مفعل ({cookieStatus.domains?.join(' • ') || 'عام'})
                </span>
              ) : (
                <span className="text-xs font-semibold text-amber-600 dark:text-amber-400">
                  غير مضاف (يعمل بالوضع العام بدون جلسة)
                </span>
              )}
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              <strong>تُضاف مرة واحدة فقط (وليس في كل مرة!):</strong> شركة Meta تحجب القصص (Stories) عن أي طلب بدون
              جلسة. ضع هنا كوكيز حساب ثانوي/وهمي <strong>مرة واحدة فقط</strong>، وسيقوم السيرفر بحفظها ودمج المنصات
              تلقائياً (فيسبوك + انستجرام + يوتيوب) لتعمل لشهور لجميع زوار الموقع بشكل مجهول 100%!
            </p>
          </div>

          {cookieStatus?.active && cookieStatus?.sessions && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {[
                ['facebook', 'فيسبوك (c_user + xs)'],
                ['instagram', 'انستجرام (sessionid)'],
                ['youtube', 'يوتيوب (SID)'],
              ].map(([key, label]) => {
                const ok = cookieStatus.sessions[key];
                return (
                  <div
                    key={key}
                    className={`px-3 py-2 rounded-xl text-[11px] font-bold border ${
                      ok
                        ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                        : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25'
                    }`}
                  >
                    {ok ? '✓ جلسة مسجَّلة: ' : '✗ بدون جلسة: '}
                    {label}
                  </div>
                );
              })}
            </div>
          )}

          {!cookieStatus?.passwordConfigured && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300 text-xs">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                لم يتم ضبط متغير البيئة <code>ADMIN_PASSWORD</code> بعد. أضفه في إعدادات Environment Variables داخل{' '}
                <strong>Coolify</strong> لحماية إعدادات الإدارة.
              </span>
            </div>
          )}

          <div>
            <label className="block text-xs font-bold mb-1.5 text-slate-700 dark:text-slate-300">
              كلمة مرور الإدارة (ADMIN_PASSWORD)
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="أدخل كلمة مرور مدير السيرفر..."
              className="w-full px-4 py-2.5 rounded-xl text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          <div>
            <label className="block text-xs font-bold mb-1.5 text-slate-700 dark:text-slate-300">
              محتوى ملف Netscape Cookies (cookies.txt)
            </label>
            <textarea
              rows={5}
              dir="ltr"
              value={cookiesText}
              onChange={(e) => setCookiesText(e.target.value)}
              placeholder={"# Netscape HTTP Cookie File\n.instagram.com\tTRUE\t/\tTRUE\t..."}
              className="w-full p-3.5 rounded-xl font-mono text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          {feedback && (
            <div
              className={`p-3.5 rounded-xl text-xs font-bold ${
                feedback.type === 'success'
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                  : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20'
              }`}
            >
              {feedback.text}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 pt-2">
            {cookieStatus?.active ? (
              <button
                type="button"
                disabled={loading || (cookieStatus?.passwordConfigured && !password)}
                onClick={() => handleSave(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold text-rose-600 bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                حذف الكوكيز
              </button>
            ) : (
              <div />
            )}

            <button
              type="button"
              disabled={loading || (cookieStatus?.passwordConfigured && !password) || !cookiesText.trim()}
              onClick={() => handleSave(false)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 shadow-lg shadow-indigo-500/20 cursor-pointer"
            >
              <Save className="w-4 h-4" />
              {loading ? 'جارٍ الحفظ...' : 'حفظ ودمج الكوكيز'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
