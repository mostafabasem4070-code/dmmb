import React, { useEffect, useState, useCallback } from 'react';
import {
  ShieldCheck,
  Lock,
  LogOut,
  RefreshCw,
  Trash2,
  KeyRound,
  Cpu,
  AlertTriangle,
  CheckCircle2,
  Info,
  Search,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  Home,
  Sun,
  Moon,
  Save,
  Server,
  Activity,
  FileWarning,
  Upload,
  FileText,
} from 'lucide-react';

const TOKEN_STORAGE_KEY = 'snapflow_admin_token';

function formatUptime(sec) {
  if (!sec && sec !== 0) return '—';
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (hrs > 0) return `${hrs} س ${mins} د`;
  return `${mins} د`;
}

function formatDate(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('ar-EG', {
      hour12: true,
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

function analyzeCookieTextLocally(rawText) {
  const detectGroup = (domain) => {
    const d = String(domain || '').toLowerCase();
    if (d.includes('instagram')) return 'instagram';
    if (d.includes('facebook') || d.includes('fb.com') || d.includes('fbcdn')) return 'facebook';
    if (d.includes('youtube') || d.includes('google.com') || d.includes('youtu.be')) return 'youtube';
    if (d.includes('tiktok')) return 'tiktok';
    if (d.includes('twitter') || d === 'x.com' || d.endsWith('.x.com')) return 'twitter';
    return null;
  };

  const counts = {};
  const names = {
    instagram: new Set(),
    facebook: new Set(),
    youtube: new Set(),
    tiktok: new Set(),
    twitter: new Set(),
  };
  let ignoredOther = 0;

  const trimmedAll = String(rawText || '').trim();
  if (!trimmedAll) return null;

  if (trimmedAll.startsWith('[') || trimmedAll.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmedAll);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.cookies) ? parsed.cookies : [];
      for (const c of list) {
        const g = detectGroup(c.domain);
        if (!g) {
          ignoredOther++;
          continue;
        }
        counts[g] = (counts[g] || 0) + 1;
        if (c.name) names[g].add(c.name);
      }
    } catch {
      // fall through
    }
  } else {
    for (const line of rawText.replace(/\r\n/g, '\n').split('\n')) {
      const t = line.trim();
      if (!t || (t.startsWith('#') && !t.startsWith('#HttpOnly_'))) continue;
      const parts = t.replace(/^#HttpOnly_/, '').split('\t');
      if (parts.length >= 7) {
        const g = detectGroup(parts[0]);
        if (!g) {
          ignoredOther++;
          continue;
        }
        counts[g] = (counts[g] || 0) + 1;
        if (parts[5]) names[g].add(parts[5]);
      }
    }
  }

  const totalSupported = Object.values(counts).reduce((a, b) => a + b, 0);
  if (totalSupported === 0) return { totalSupported: 0, ignoredOther, counts: {}, sessions: {} };

  return {
    totalSupported,
    ignoredOther,
    counts,
    sessions: {
      instagram: names.instagram.has('sessionid'),
      facebook: names.facebook.has('c_user') && names.facebook.has('xs'),
      youtube: names.youtube.has('SID') || names.youtube.has('__Secure-3PSID') || names.youtube.has('LOGIN_INFO'),
      tiktok: names.tiktok.has('sessionid') || names.tiktok.has('sid_tt'),
      twitter: names.twitter.has('auth_token'),
    },
  };
}

export default function AdminPage({ darkMode, setDarkMode }) {
  const [token, setToken] = useState(
    () => localStorage.getItem(TOKEN_STORAGE_KEY) || sessionStorage.getItem(TOKEN_STORAGE_KEY) || ''
  );
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [passwordConfigured, setPasswordConfigured] = useState(true);
  const [isProduction, setIsProduction] = useState(false);

  // Login state
  const [loginPassword, setLoginPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState('');

  // Dashboard state
  const [activeTab, setActiveTab] = useState('logs'); // 'logs' | 'cookies' | 'system'
  const [overview, setOverview] = useState(null);
  const [logs, setLogs] = useState([]);
  const [logStats, setLogStats] = useState({ total: 0, errors: 0, warnings: 0, info: 0 });
  const [levelFilter, setLevelFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedLogId, setExpandedLogId] = useState(null);
  const [copiedId, setCopiedId] = useState(null);
  const [refreshing, setRefreshing] = useState(false);

  // Cookies state
  const [cookiesText, setCookiesText] = useState('');
  const [cookieFileName, setCookieFileName] = useState('');
  const [cookiePreview, setCookiePreview] = useState(null);
  const [cookieSaving, setCookieSaving] = useState(false);
  const [cookieFeedback, setCookieFeedback] = useState(null);

  // Engine update state
  const [updatingEngine, setUpdatingEngine] = useState(false);
  const [engineFeedback, setEngineFeedback] = useState(null);

  const authHeaders = useCallback(
    () => ({
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    }),
    [token]
  );

  const handleLogout = useCallback(async () => {
    try {
      if (token) {
        await fetch('/api/admin/logout', { method: 'POST', headers: authHeaders() });
      }
    } catch {
      // ignore
    }
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken('');
    setAuthenticated(false);
    setOverview(null);
    setLogs([]);
  }, [token, authHeaders]);

  // Verify existing session token on mount
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/admin/me', {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const data = await res.json();
        if (!active) return;
        setPasswordConfigured(Boolean(data.passwordConfigured));
        setIsProduction(Boolean(data.isProduction));
        if (data.authenticated) {
          setAuthenticated(true);
        } else if (token) {
          localStorage.removeItem(TOKEN_STORAGE_KEY);
          sessionStorage.removeItem(TOKEN_STORAGE_KEY);
          setToken('');
        }
      } catch {
        // ignore
      } finally {
        if (active) setAuthChecked(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [token]);

  const fetchDashboardData = useCallback(async () => {
    if (!authenticated || !token) return;
    setRefreshing(true);
    try {
      const [ovRes, logsRes] = await Promise.all([
        fetch('/api/admin/overview', { headers: authHeaders() }),
        fetch(
          `/api/admin/logs?level=${encodeURIComponent(levelFilter)}&search=${encodeURIComponent(searchQuery)}&limit=150`,
          { headers: authHeaders() }
        ),
      ]);

      if (ovRes.status === 401 || logsRes.status === 401) {
        handleLogout();
        return;
      }

      const ovData = await ovRes.json();
      const logsData = await logsRes.json();
      if (ovData.ok) setOverview(ovData);
      if (logsData.ok) {
        setLogs(logsData.logs || []);
        setLogStats(logsData.stats || { total: 0, errors: 0, warnings: 0, info: 0 });
      }
    } catch {
      // ignore temporary network issue
    } finally {
      setRefreshing(false);
    }
  }, [authenticated, token, levelFilter, searchQuery, authHeaders, handleLogout]);

  useEffect(() => {
    fetchDashboardData();
  }, [fetchDashboardData]);

  const handleLoginSubmit = async (e) => {
    e.preventDefault();
    setLoginLoading(true);
    setLoginError('');
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: loginPassword, rememberMe }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'فشل تسجيل الدخول.');
      }
      if (rememberMe) {
        localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
        sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      } else {
        sessionStorage.setItem(TOKEN_STORAGE_KEY, data.token);
        localStorage.removeItem(TOKEN_STORAGE_KEY);
      }
      setToken(data.token);
      setAuthenticated(true);
      setLoginPassword('');
    } catch (err) {
      setLoginError(err.message);
    } finally {
      setLoginLoading(false);
    }
  };

  const handleSaveCookies = async (clear = false) => {
    setCookieSaving(true);
    setCookieFeedback(null);
    try {
      const res = await fetch('/api/admin/cookies', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ cookiesText: clear ? '' : cookiesText }),
      });
      if (res.status === 401) {
        handleLogout();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'تعذر حفظ الكوكيز.');
      setCookieFeedback({ type: 'success', text: data.message });
      if (clear) {
        setCookiesText('');
        setCookieFileName('');
        setCookiePreview(null);
      } else {
        setCookieFileName('');
        setCookiePreview(null);
        setCookiesText('');
      }
      fetchDashboardData();
    } catch (err) {
      setCookieFeedback({ type: 'error', text: err.message });
    } finally {
      setCookieSaving(false);
    }
  };

  const handleCookieFileChange = (file) => {
    if (!file) return;
    setCookieFeedback(null);
    setCookieFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      setCookiesText(content);
      setCookiePreview(analyzeCookieTextLocally(content));
    };
    reader.onerror = () => {
      setCookieFeedback({ type: 'error', text: 'تعذر قراءة الملف المختار.' });
    };
    reader.readAsText(file, 'utf-8');
  };

  const handleUpdateEngine = async () => {
    setUpdatingEngine(true);
    setEngineFeedback(null);
    try {
      const res = await fetch('/api/admin/update-engine', {
        method: 'POST',
        headers: authHeaders(),
      });
      if (res.status === 401) {
        handleLogout();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'فشل فحص التحديث.');
      setEngineFeedback({ type: 'success', text: data.message });
      fetchDashboardData();
    } catch (err) {
      setEngineFeedback({ type: 'error', text: err.message });
    } finally {
      setUpdatingEngine(false);
    }
  };

  const handleClearLogs = async () => {
    try {
      const res = await fetch('/api/admin/logs', { method: 'DELETE', headers: authHeaders() });
      if (res.status === 401) {
        handleLogout();
        return;
      }
      fetchDashboardData();
    } catch {
      // ignore
    }
  };

  const handleCopyLog = async (entry) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(entry, null, 2));
      setCopiedId(entry.id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignore
    }
  };

  // Loading state while verifying token
  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center hero-glow">
        <RefreshCw className="w-7 h-7 animate-spin text-indigo-500" />
      </div>
    );
  }

  // Standalone Login Page
  if (!authenticated) {
    return (
      <div className="min-h-screen flex flex-col justify-center items-center p-4 hero-glow">
        <div className="w-full max-w-md rounded-3xl bg-white/90 dark:bg-slate-900/90 backdrop-blur-xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
          <div className="p-7 text-center border-b border-slate-200/80 dark:border-slate-800">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-tr from-indigo-600 via-violet-600 to-fuchsia-500 flex items-center justify-center text-white shadow-lg shadow-indigo-500/25 mb-4">
              <Lock className="w-7 h-7" />
            </div>
            <h1 className="text-xl font-black text-slate-900 dark:text-white">
              لوحة تحكم الإدارة — سناب فلو
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">
              إدارة الكوكيز والجلسات، التحديث التلقائي، وسجل الأخطاء والتشخيص
            </p>
          </div>

          <form onSubmit={handleLoginSubmit} className="p-7 space-y-4">
            {!passwordConfigured && (
              <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300 text-xs leading-relaxed">
                {isProduction ? (
                  <span>
                    يجب تعيين متغير البيئة <code>ADMIN_PASSWORD</code> داخل <strong>Coolify</strong> لتفعيل الدخول إلى{' '}
                    <code>/admin</code>.
                  </span>
                ) : (
                  <span>
                    وضع التطوير المحلي: لم يتم تعيين <code>ADMIN_PASSWORD</code>، يمكنك الضغط على دخول مباشرة.
                  </span>
                )}
              </div>
            )}

            <div>
              <label className="block text-xs font-bold mb-1.5 text-slate-700 dark:text-slate-300">
                كلمة مرور الإدارة (ADMIN_PASSWORD)
              </label>
              <input
                type="password"
                autoFocus
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="أدخل كلمة المرور..."
                className="w-full px-4 py-3 rounded-xl text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <label className="flex items-center gap-2.5 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                className="w-4 h-4 rounded accent-indigo-600 cursor-pointer"
              />
              <span>تذكرني (البقاء مسجّل الدخول لمدة 90 يوماً)</span>
            </label>

            {loginError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-bold">
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={loginLoading || (isProduction && !passwordConfigured)}
              className="w-full py-3 rounded-xl font-extrabold text-sm text-white bg-gradient-to-l from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 shadow-lg shadow-indigo-500/25 transition-all cursor-pointer disabled:opacity-50"
            >
              {loginLoading ? 'جارٍ التحقق...' : 'تسجيل الدخول'}
            </button>

            <div className="pt-2 flex items-center justify-between text-xs">
              <a
                href="/"
                className="inline-flex items-center gap-1.5 font-bold text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400"
              >
                <Home className="w-3.5 h-3.5" />
                العودة للموقع الرئيسي
              </a>
              <button
                type="button"
                onClick={() => setDarkMode(!darkMode)}
                className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-amber-300 cursor-pointer"
              >
                {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  const cookies = overview?.cookies || {};
  const engine = overview?.engine || {};
  const sys = overview?.system || {};

  return (
    <div className="min-h-screen flex flex-col hero-glow">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-[#090d16]/80 backdrop-blur-xl">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-indigo-600 via-violet-600 to-fuchsia-500 flex items-center justify-center text-white shadow-lg shadow-indigo-500/20">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-black text-base text-slate-900 dark:text-white leading-tight">
                لوحة الإدارة — سناب فلو
              </h1>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                سجل الأخطاء المفصل • الكوكيز والجلسات • محرك الاستخراج
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <a
              href="/"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900/80 text-slate-700 dark:text-slate-300 hover:border-indigo-500/40"
            >
              <Home className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">الموقع الرئيسي</span>
            </a>

            <button
              type="button"
              onClick={() => setDarkMode(!darkMode)}
              className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900/80 text-slate-700 dark:text-amber-300 cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4 text-indigo-600" />}
            </button>

            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 hover:bg-rose-500/20 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">خروج</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        {/* Quick Stats Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="p-4 rounded-2xl bg-white/85 dark:bg-slate-900/85 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between text-xs font-bold text-slate-500 dark:text-slate-400">
              <span>إجمالي الأخطاء</span>
              <FileWarning className="w-4 h-4 text-rose-500" />
            </div>
            <p className="mt-2 text-2xl font-black text-rose-600 dark:text-rose-400">{logStats.errors}</p>
          </div>

          <div className="p-4 rounded-2xl bg-white/85 dark:bg-slate-900/85 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between text-xs font-bold text-slate-500 dark:text-slate-400">
              <span>التحذيرات</span>
              <AlertTriangle className="w-4 h-4 text-amber-500" />
            </div>
            <p className="mt-2 text-2xl font-black text-amber-600 dark:text-amber-400">{logStats.warnings}</p>
          </div>

          <div className="p-4 rounded-2xl bg-white/85 dark:bg-slate-900/85 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between text-xs font-bold text-slate-500 dark:text-slate-400">
              <span>جلسات الكوكيز النشطة</span>
              <KeyRound className="w-4 h-4 text-emerald-500" />
            </div>
            <p className="mt-2 text-2xl font-black text-emerald-600 dark:text-emerald-400">
              {cookies.sessions
                ? Object.values(cookies.sessions).filter(Boolean).length
                : 0}
              <span className="text-xs font-bold text-slate-400 mr-1">/ 3</span>
            </p>
          </div>

          <div className="p-4 rounded-2xl bg-white/85 dark:bg-slate-900/85 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between text-xs font-bold text-slate-500 dark:text-slate-400">
              <span>إصدار المحرك</span>
              <Cpu className="w-4 h-4 text-indigo-500" />
            </div>
            <p className="mt-2 text-lg font-mono font-black text-indigo-600 dark:text-indigo-400">
              {engine.version || 'نشط'}
            </p>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center gap-2 p-1.5 rounded-2xl bg-white/80 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
          {[
            { id: 'logs', label: `سجل الأخطاء والتشخيص (${logStats.total})`, icon: Activity },
            { id: 'cookies', label: 'الكوكيز والجلسات', icon: KeyRound },
            { id: 'system', label: 'محرك الاستخراج والنظام', icon: Server },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex-1 min-w-[160px] flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-extrabold transition-all cursor-pointer ${
                  active
                    ? 'bg-indigo-600 text-white shadow-md'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="w-4 h-4" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* TAB 1: ERROR LOGS */}
        {activeTab === 'logs' && (
          <section className="rounded-3xl bg-white/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {[
                  { id: 'all', label: `الكل (${logStats.total})` },
                  { id: 'error', label: `أخطاء (${logStats.errors})` },
                  { id: 'warn', label: `تحذيرات (${logStats.warnings})` },
                  { id: 'info', label: `معلومات (${logStats.info})` },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setLevelFilter(f.id)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                      levelFilter === f.id
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
                <div className="relative flex-1 sm:w-60">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="ابحث بالرابط أو الخطأ..."
                    className="w-full pr-9 pl-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <button
                  type="button"
                  onClick={fetchDashboardData}
                  title="تحديث السجل"
                  className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                </button>

                <button
                  type="button"
                  onClick={handleClearLogs}
                  title="مسح السجل بالكامل"
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-bold text-rose-600 bg-rose-500/10 hover:bg-rose-500/20 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  مسح
                </button>
              </div>
            </div>

            {logs.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                لا توجد سجلات مطابقة حالياً.
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[62vh] overflow-y-auto pr-1">
                {logs.map((entry) => {
                  const isExpanded = expandedLogId === entry.id;
                  const levelStyle =
                    entry.level === 'error'
                      ? 'border-rose-500/30 bg-rose-500/5'
                      : entry.level === 'warn'
                        ? 'border-amber-500/30 bg-amber-500/5'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60';

                  const badgeStyle =
                    entry.level === 'error'
                      ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                      : entry.level === 'warn'
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : 'bg-sky-500/15 text-sky-600 dark:text-sky-400';

                  return (
                    <div key={entry.id} className={`rounded-2xl border p-3.5 ${levelStyle}`}>
                      <div
                        className="flex flex-wrap items-start justify-between gap-2 cursor-pointer"
                        onClick={() => setExpandedLogId(isExpanded ? null : entry.id)}
                      >
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span className={`px-2 py-0.5 rounded-md font-extrabold uppercase ${badgeStyle}`}>
                              {entry.level === 'error' ? 'خطأ' : entry.level === 'warn' ? 'تحذير' : 'معلومة'}
                            </span>
                            <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">
                              {entry.source}
                            </span>
                            {entry.statusCode && (
                              <span className="font-mono px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                HTTP {entry.statusCode}
                              </span>
                            )}
                            {entry.platform && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                {entry.platform}
                              </span>
                            )}
                            <span className="text-slate-400">{formatDate(entry.timestamp)}</span>
                          </div>

                          <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white leading-relaxed">
                            {entry.message}
                          </p>

                          {entry.url && (
                            <p dir="ltr" className="text-[11px] font-mono text-slate-500 truncate text-right">
                              {entry.url}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCopyLog(entry);
                            }}
                            title="نسخ تفاصيل الخطأ"
                            className="p-1.5 rounded-lg bg-white/80 dark:bg-slate-800 text-slate-500 hover:text-indigo-600 cursor-pointer"
                          >
                            {copiedId === entry.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-500" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <div className="p-1.5 text-slate-400">
                            {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                          </div>
                        </div>
                      </div>

                      {isExpanded && (
                        <pre
                          dir="ltr"
                          className="mt-3 p-3 rounded-xl bg-slate-950 text-emerald-300 text-[11px] font-mono overflow-x-auto max-h-72 leading-relaxed"
                        >
                          {JSON.stringify(entry, null, 2)}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* TAB 2: COOKIES & SESSIONS */}
        {activeTab === 'cookies' && (
          <section className="rounded-3xl bg-white/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 p-6 space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
              {[
                ['facebook', 'فيسبوك'],
                ['instagram', 'انستجرام'],
                ['youtube', 'يوتيوب'],
                ['tiktok', 'تيك توك'],
                ['twitter', 'تويتر / X'],
              ].map(([key, label]) => {
                const ok = Boolean(cookies.sessions?.[key]);
                const count = cookies.counts?.[key] || 0;
                return (
                  <div
                    key={key}
                    className={`p-3 rounded-2xl text-xs font-bold border flex items-center gap-2 ${
                      ok
                        ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                        : count > 0
                          ? 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20'
                          : 'bg-slate-100/70 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700/60'
                    }`}
                  >
                    {ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <Info className="w-4 h-4 shrink-0" />}
                    <div className="min-w-0">
                      <div className="truncate">{label}</div>
                      <div className="text-[10px] opacity-80">
                        {ok ? `جلسة نشطة (${count})` : count > 0 ? `بدون جلسة (${count})` : 'غير مضاف'}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* File Picker & Dropzone for Multi-Platform Cookies */}
            <label
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer?.files?.[0];
                if (file) handleCookieFileChange(file);
              }}
              className="flex flex-col items-center justify-center gap-2.5 p-6 rounded-2xl border-2 border-dashed border-indigo-400/50 dark:border-indigo-500/40 bg-indigo-500/5 hover:bg-indigo-500/10 transition-colors cursor-pointer text-center"
            >
              <input
                type="file"
                accept=".txt,.json,text/plain,application/json"
                className="hidden"
                onChange={(e) => handleCookieFileChange(e.target.files?.[0])}
              />
              <div className="w-12 h-12 rounded-2xl bg-indigo-600/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                <Upload className="w-6 h-6" />
              </div>
              <div>
                <p className="text-sm font-extrabold text-slate-900 dark:text-white">
                  {cookieFileName ? (
                    <span className="inline-flex items-center gap-1.5 text-indigo-600 dark:text-indigo-400">
                      <FileText className="w-4 h-4" />
                      {cookieFileName}
                    </span>
                  ) : (
                    'اضغط لاختيار ملف cookies.txt (أو اسحبه وأفلته هنا)'
                  )}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  يدعم ملفات Netscape (<code>.txt</code>) و <code>JSON</code> المجمّعة؛ يستخرج المنصات المدعومة فقط تلقائياً
                  ويتجاهل باقي المواقع لحماية خصوصيتك.
                </p>
              </div>
            </label>

            {/* Live Detected Platforms Preview */}
            {cookiePreview && (
              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
                  <span className="text-slate-800 dark:text-slate-200">
                    نتيجة الفحص التلقائي للملف:
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    تم استخراج {cookiePreview.totalSupported} كوكيز مدعوم
                    {cookiePreview.ignoredOther > 0 ? ` • وتجاهل ${cookiePreview.ignoredOther} لمواقع أخرى` : ''}
                  </span>
                </div>
                {cookiePreview.totalSupported > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(cookiePreview.counts).map(([platform, cnt]) => {
                      const labels = {
                        facebook: 'فيسبوك',
                        instagram: 'انستجرام',
                        youtube: 'يوتيوب',
                        tiktok: 'تيك توك',
                        twitter: 'تويتر / X',
                      };
                      const hasSession = cookiePreview.sessions?.[platform];
                      return (
                        <span
                          key={platform}
                          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold border ${
                            hasSession
                              ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                              : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25'
                          }`}
                        >
                          {hasSession ? '✓' : '!'} {labels[platform] || platform}: {cnt} كوكيز
                          {hasSession ? ' (جلسة صالحة)' : ' (بدون تسجيل دخول)'}
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs font-bold text-rose-600 dark:text-rose-400">
                    لم يتم العثور على أي كوكيز لمنصة مدعومة داخل هذا الملف.
                  </p>
                )}
              </div>
            )}

            <div>
              <label className="block text-xs font-bold mb-1.5 text-slate-700 dark:text-slate-300">
                أو الصق محتوى ملف الكوكيز يدوياً (Netscape / JSON)
              </label>
              <textarea
                rows={5}
                dir="ltr"
                value={cookiesText}
                onChange={(e) => {
                  const val = e.target.value;
                  setCookiesText(val);
                  setCookieFileName('');
                  setCookiePreview(val.trim() ? analyzeCookieTextLocally(val) : null);
                }}
                placeholder={"# Netscape HTTP Cookie File\n.instagram.com\tTRUE\t/\tTRUE\t..."}
                className="w-full p-4 rounded-2xl font-mono text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {cookieFeedback && (
              <div
                className={`p-3.5 rounded-xl text-xs font-bold ${
                  cookieFeedback.type === 'success'
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                    : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20'
                }`}
              >
                {cookieFeedback.text}
              </div>
            )}

            <div className="flex items-center justify-between gap-3">
              {cookies.active ? (
                <button
                  type="button"
                  disabled={cookieSaving}
                  onClick={() => handleSaveCookies(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold text-rose-600 bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  حذف جميع الكوكيز
                </button>
              ) : (
                <div />
              )}

              <button
                type="button"
                disabled={cookieSaving || !cookiesText.trim()}
                onClick={() => handleSaveCookies(false)}
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 shadow-lg shadow-indigo-500/20 cursor-pointer"
              >
                <Save className="w-4 h-4" />
                {cookieSaving ? 'جارٍ الحفظ...' : 'حفظ ودمج الكوكيز'}
              </button>
            </div>
          </section>
        )}

        {/* TAB 3: ENGINE & SYSTEM */}
        {activeTab === 'system' && (
          <section className="rounded-3xl bg-white/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 p-6 space-y-5">
            <div className="p-5 rounded-2xl bg-indigo-500/5 dark:bg-indigo-500/10 border border-indigo-500/20 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Cpu className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                  <span className="font-extrabold text-sm text-slate-900 dark:text-white">
                    محرك الاستخراج التلقائي (yt-dlp)
                  </span>
                  <span className="px-2 py-0.5 rounded-md text-xs font-mono font-bold bg-indigo-500/15 text-indigo-600 dark:text-indigo-300">
                    {engine.version || 'نشط'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  التحديث التلقائي: {engine.autoUpdateEnabled ? `مفعّل كل ${engine.updateIntervalHours} ساعة` : 'معطّل'}{' '}
                  • آخر فحص: {formatDate(engine.latestCheckedAt)}
                </p>
              </div>

              <button
                type="button"
                onClick={handleUpdateEngine}
                disabled={updatingEngine}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${updatingEngine ? 'animate-spin' : ''}`} />
                {updatingEngine ? 'جارٍ الفحص والتحديث...' : 'فحص وتحديث المحرك الآن'}
              </button>
            </div>

            {engineFeedback && (
              <div
                className={`p-3.5 rounded-xl text-xs font-bold ${
                  engineFeedback.type === 'success'
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                    : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20'
                }`}
              >
                {engineFeedback.text}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 text-xs">
              {[
                ['البيئة (NODE_ENV)', sys.env],
                ['إصدار Node.js', sys.nodeVersion],
                ['المنصة والمعمارية', sys.platform],
                ['مدة التشغيل (Uptime)', formatUptime(sys.uptimeSec)],
                ['الذاكرة (RSS / Heap)', sys.memoryMb ? `${sys.memoryMb.rss} MB / ${sys.memoryMb.heapUsed} MB` : '—'],
                ['حالة FFmpeg', sys.ffmpegReady ? 'جاهز (دمج لحظي HD)' : 'غير متوفر'],
              ].map(([k, v]) => (
                <div
                  key={k}
                  className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800"
                >
                  <div className="text-slate-500 dark:text-slate-400 font-bold">{k}</div>
                  <div className="mt-1 font-mono font-extrabold text-slate-900 dark:text-white">{v || '—'}</div>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
