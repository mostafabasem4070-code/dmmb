import React, { useEffect, useState } from 'react';
import {
  Sparkles,
  ClipboardPaste,
  X,
  Loader2,
  EyeOff,
  UserCheck,
  Video,
  Shield,
  Zap,
  Globe,
  Smartphone,
  AlertCircle,
  ArrowLeft,
} from 'lucide-react';
import Navbar from './components/Navbar.jsx';
import ResultCard from './components/ResultCard.jsx';
import MediaModal from './components/MediaModal.jsx';
import CookieModal from './components/CookieModal.jsx';

const TABS = [
  {
    id: 'auto',
    label: 'فيديو • ريلز • منشورات',
    badge: 'شامل',
    icon: Video,
    placeholder: 'الصق رابط الفيديو أو الريلز أو الشورتس (يوتيوب، فيسبوك، انستجرام، تيك توك، تويتر X...)',
    helper: 'يكتشف المنصة تلقائياً ويستخرج جميع الجودات المتاحة والصور والصوتيات.',
  },
  {
    id: 'story',
    label: 'ستوري مجهول الهوية',
    badge: 'تخفي',
    icon: EyeOff,
    placeholder: 'الصق رابط الحساب أو الاستوري أو اكتب اسم المستخدم (@username)...',
    helper: 'شاهد وحمّل ستوري انستجرام أو فيسبوك أو تيك توك بشكل مجهول تماماً بدون ظهور اسمك.',
  },
  {
    id: 'profile',
    label: 'صورة البروفايل HD',
    badge: 'Locked / خاص',
    icon: UserCheck,
    placeholder: 'الصق رابط حساب فيسبوك (حتى لو Locked) أو انستجرام أو اكتب @username...',
    helper: 'استخراج صورة البروفايل الأصلية بأعلى دقة متاحة حتى للحسابات الخاصة أو المقفلة (Locked).',
  },
];

const PLATFORM_HINTS = [
  { id: 'instagram', label: 'انستجرام (Instagram)' },
  { id: 'facebook', label: 'فيسبوك (Facebook)' },
  { id: 'tiktok', label: 'تيك توك (TikTok)' },
  { id: 'twitter', label: 'تويتر / X' },
  { id: 'youtube', label: 'يوتيوب (YouTube)' },
];

const SUPPORTED_PLATFORMS = [
  { name: 'فيسبوك & ريلز', color: 'from-blue-600 to-blue-500' },
  { name: 'انستجرام & ستوري', color: 'from-pink-600 via-rose-500 to-amber-500' },
  { name: 'يوتيوب & شورتس', color: 'from-red-600 to-rose-600' },
  { name: 'تيك توك بدون علامة', color: 'from-slate-800 to-cyan-600 dark:from-cyan-500 dark:to-pink-500' },
  { name: 'تويتر / X', color: 'from-slate-900 to-slate-700 dark:from-slate-600 dark:to-slate-400' },
  { name: 'بروفايل Locked HD', color: 'from-violet-600 to-indigo-600' },
];

export default function App() {
  const [darkMode, setDarkMode] = useState(() => {
    const saved = localStorage.getItem('snapflow_theme');
    if (saved) return saved === 'dark';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
  });

  const [activeTab, setActiveTab] = useState('auto');
  const [platformHint, setPlatformHint] = useState('instagram');
  const [inputUrl, setInputUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [previewModal, setPreviewModal] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cookieStatus, setCookieStatus] = useState({ active: false, domains: [] });

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
      localStorage.setItem('snapflow_theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('snapflow_theme', 'light');
    }
  }, [darkMode]);

  const fetchCookieStatus = async () => {
    try {
      const res = await fetch('/api/admin/cookies');
      if (res.ok) {
        const data = await res.json();
        setCookieStatus(data);
      }
    } catch {
      // Ignore on offline boot
    }
  };

  useEffect(() => {
    fetchCookieStatus();
  }, []);

  const currentTabObj = TABS.find((t) => t.id === activeTab) || TABS[0];

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setInputUrl(text.trim());
        setError('');
      }
    } catch {
      setError('لم يسمح المتصفح بالوصول التلقائي للحافظة، يرجى اللصق يدوياً (Ctrl+V).');
    }
  };

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!inputUrl.trim()) {
      setError('يرجى لصق الرابط أو كتابة اسم المستخدم أولاً.');
      return;
    }

    setLoading(true);
    setError('');
    setResult(null);

    try {
      const res = await fetch('/api/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: inputUrl.trim(),
          mode: activeTab,
          platformHint,
        }),
      });

      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'تعذر استخراج الوسائط من الرابط المدخل.');
      }

      setResult(json.data);
    } catch (err) {
      setError(err.message || 'حدث خطأ غير متوقع في الاتصال بالسيرفر.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col hero-glow">
      <Navbar
        darkMode={darkMode}
        setDarkMode={setDarkMode}
        onOpenSettings={() => setSettingsOpen(true)}
        cookiesActive={cookieStatus.active}
      />

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 pt-10 pb-20">
        {/* Hero Heading */}
        <div className="text-center max-w-3xl mx-auto space-y-4">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-extrabold bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20">
            <Sparkles className="w-3.5 h-3.5 text-fuchsia-500" />
            الجيل الجديد من التحميل الذكي المباشر بدون استهلاك باندويدث
          </div>

          <h1 className="text-3xl sm:text-5xl font-black tracking-tight text-slate-900 dark:text-white leading-[1.25]">
            حمّل أو اعرض أي{' '}
            <span className="bg-gradient-to-l from-indigo-600 via-violet-600 to-fuchsia-600 dark:from-indigo-400 dark:via-violet-300 dark:to-fuchsia-400 bg-clip-text text-transparent">
              فيديو، ريلز، ستوري أو بروفايل
            </span>{' '}
            بضغطة واحدة
          </h1>

          <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 leading-relaxed">
            يدعم فيسبوك، انستجرام، يوتيوب، تيك توك (بدون علامة مائية)، تويتر X، مع ميزة مشاهدة وتحميل الاستوري{' '}
            <strong className="text-slate-800 dark:text-slate-200">بشكل مجهول</strong> واستخراج صور البروفايل{' '}
            <strong className="text-slate-800 dark:text-slate-200">حتى للحسابات المقفلة (Locked)</strong>.
          </p>

          {/* Supported Platform Pills */}
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {SUPPORTED_PLATFORMS.map((p) => (
              <span
                key={p.name}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-white/80 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800 text-slate-700 dark:text-slate-300 shadow-xs"
              >
                <span className={`w-2 h-2 rounded-full bg-gradient-to-tr ${p.color}`} />
                {p.name}
              </span>
            ))}
          </div>
        </div>

        {/* Main Extraction Card */}
        <div className="mt-9 rounded-3xl p-4 sm:p-6 bg-white/85 dark:bg-slate-900/85 backdrop-blur-2xl border border-slate-200/90 dark:border-slate-800 shadow-2xl shadow-indigo-950/5">
          {/* Mode Tabs */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-1.5 rounded-2xl bg-slate-100/90 dark:bg-slate-950/80 border border-slate-200/60 dark:border-slate-800/80">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.id);
                    setError('');
                  }}
                  className={`flex items-center justify-center gap-2 px-3.5 py-3 rounded-xl text-xs sm:text-sm font-extrabold transition-all cursor-pointer ${
                    isActive
                      ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-md border border-slate-200/60 dark:border-slate-800'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{tab.label}</span>
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full ${
                      isActive
                        ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300'
                        : 'bg-slate-200/80 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {tab.badge}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Optional Platform Selector when typing @username in Story or Profile mode */}
          {(activeTab === 'story' || activeTab === 'profile') && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                المنصة (عند كتابة اسم المستخدم بدون رابط):
              </span>
              {PLATFORM_HINTS.filter((p) =>
                activeTab === 'story' ? ['instagram', 'facebook', 'tiktok'].includes(p.id) : true
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPlatformHint(p.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    platformHint === p.id
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}

          {/* URL / Username Form */}
          <form onSubmit={handleSubmit} className="mt-4 space-y-3">
            <div className="relative flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <input
                  type="text"
                  dir="auto"
                  value={inputUrl}
                  onChange={(e) => setInputUrl(e.target.value)}
                  placeholder={currentTabObj.placeholder}
                  className="w-full h-14 pl-24 pr-4 rounded-2xl text-sm sm:text-base font-semibold bg-slate-50 dark:bg-slate-950 border-2 border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 transition-colors"
                />

                {/* Paste / Clear Quick Buttons inside Input */}
                <div className="absolute left-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                  {inputUrl ? (
                    <button
                      type="button"
                      onClick={() => {
                        setInputUrl('');
                        setError('');
                      }}
                      title="مسح الرابط"
                      className="p-2 rounded-xl text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handlePaste}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-indigo-500/15 hover:text-indigo-600 dark:hover:text-indigo-300 transition-colors cursor-pointer"
                    >
                      <ClipboardPaste className="w-3.5 h-3.5" />
                      لصق
                    </button>
                  )}
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="h-14 px-7 rounded-2xl font-black text-sm sm:text-base text-white bg-gradient-to-l from-indigo-600 via-violet-600 to-fuchsia-600 hover:from-indigo-500 hover:via-violet-500 hover:to-fuchsia-500 shadow-xl shadow-indigo-500/25 flex items-center justify-center gap-2 shrink-0 transition-all cursor-pointer disabled:opacity-65"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span>جارٍ الاستخراج...</span>
                  </>
                ) : (
                  <>
                    <span>استخراج الآن</span>
                    <ArrowLeft className="w-4 h-4" />
                  </>
                )}
              </button>
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400 px-1">{currentTabObj.helper}</p>
          </form>

          {/* Error Alert */}
          {error && (
            <div className="mt-4 flex items-start gap-3 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/25 text-rose-700 dark:text-rose-300 text-xs sm:text-sm font-semibold">
              <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-rose-500" />
              <div className="leading-relaxed">{error}</div>
            </div>
          )}
        </div>

        {/* Loading Skeleton */}
        {loading && (
          <div className="mt-8 rounded-3xl p-6 bg-white/80 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 animate-pulse space-y-4">
            <div className="h-5 w-44 bg-slate-200 dark:bg-slate-800 rounded-full" />
            <div className="flex flex-col sm:flex-row gap-4">
              <div className="w-full sm:w-52 h-36 bg-slate-200 dark:bg-slate-800 rounded-2xl" />
              <div className="flex-1 space-y-3 py-1">
                <div className="h-5 w-3/4 bg-slate-200 dark:bg-slate-800 rounded-lg" />
                <div className="h-10 w-full bg-slate-200 dark:bg-slate-800 rounded-xl" />
                <div className="flex gap-3 pt-2">
                  <div className="h-11 flex-1 bg-slate-200 dark:bg-slate-800 rounded-xl" />
                  <div className="h-11 flex-1 bg-slate-200 dark:bg-slate-800 rounded-xl" />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Extracted Result Section */}
        {!loading && result && (
          <ResultCard result={result} onPreview={(payload) => setPreviewModal(payload)} />
        )}

        {/* Feature Cards Grid */}
        <section className="mt-16 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-5 rounded-3xl bg-white/75 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800/90">
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mb-3">
              <Zap className="w-5 h-5" />
            </div>
            <h3 className="font-extrabold text-sm text-slate-900 dark:text-white mb-1">
              صفر استهلاك باندويدث
            </h3>
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              السيرفر يستخرج روابط الـ CDN المباشرة فقط، ويتم العرض أو التحميل مباشرة من المصدر إلى جهازك بدون تحميل
              على الـ VPS.
            </p>
          </div>

          <div className="p-5 rounded-3xl bg-white/75 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800/90">
            <div className="w-10 h-10 rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mb-3">
              <EyeOff className="w-5 h-5" />
            </div>
            <h3 className="font-extrabold text-sm text-slate-900 dark:text-white mb-1">
              ستوري مجهول الهوية 100%
            </h3>
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              استعرض وحمّل قصص (Stories) فيسبوك وانستجرام وتيك توك بسرية تامة دون تسجيل مشاهدة باسمك الشخصي.
            </p>
          </div>

          <div className="p-5 rounded-3xl bg-white/75 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800/90">
            <div className="w-10 h-10 rounded-2xl bg-fuchsia-500/10 text-fuchsia-600 dark:text-fuchsia-400 flex items-center justify-center mb-3">
              <Shield className="w-5 h-5" />
            </div>
            <h3 className="font-extrabold text-sm text-slate-900 dark:text-white mb-1">
              صور البروفايل حتى لو Locked
            </h3>
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              استخراج صورة البروفايل بأعلى جودة متاحة من حسابات انستجرام الخاصة وحسابات فيسبوك المقفلة (Locked).
            </p>
          </div>

          <div className="p-5 rounded-3xl bg-white/75 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800/90">
            <div className="w-10 h-10 rounded-2xl bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center mb-3">
              <Smartphone className="w-5 h-5" />
            </div>
            <h3 className="font-extrabold text-sm text-slate-900 dark:text-white mb-1">
              متوافق مع كافة الشاشات
            </h3>
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              واجهة سريعة متجاوبة مع الهواتف والأجهزة اللوحية والحواسيب مع دعم كامل للوضعين الفاتح والداكن.
            </p>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-200/70 dark:border-slate-800/80 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
        <div className="max-w-5xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
          <span className="font-bold">سناب فلو (SnapFlow) — منصة التحميل والعرض المباشر</span>
          <span className="inline-flex items-center gap-1.5">
            <Globe className="w-3.5 h-3.5 text-indigo-500" />
            جاهز للنشر السحابي عبر Docker و Coolify
          </span>
        </div>
      </footer>

      {/* Modals */}
      <MediaModal modalItem={previewModal} onClose={() => setPreviewModal(null)} />
      <CookieModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        cookieStatus={cookieStatus}
        onRefreshStatus={fetchCookieStatus}
      />
    </div>
  );
}
