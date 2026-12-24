import React from 'react';
import { Moon, Sun, Settings, Zap, ShieldCheck } from 'lucide-react';

export default function Navbar({ darkMode, setDarkMode, onOpenSettings, cookiesActive }) {
  return (
    <header className="sticky top-0 z-40 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/75 dark:bg-[#090d16]/75 backdrop-blur-xl">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
        {/* Brand */}
        <a href="#" className="flex items-center gap-3 group">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-indigo-600 via-violet-600 to-fuchsia-500 flex items-center justify-center text-white shadow-lg shadow-indigo-500/25 group-hover:scale-105 transition-transform">
            <Zap className="w-5 h-5 fill-current" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-black text-lg tracking-tight bg-gradient-to-l from-indigo-600 via-violet-600 to-fuchsia-600 dark:from-indigo-400 dark:via-violet-300 dark:to-fuchsia-400 bg-clip-text text-transparent">
                سناب فلو
              </span>
              <span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                <ShieldCheck className="w-3 h-3" />
                مباشر من المصدر
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 hidden xs:block">
              تحميل الفيديوهات • الريلز • الاستوري المجهول • البروفايل HD
            </p>
          </div>
        </a>

        {/* Actions */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenSettings}
            title="إعدادات السيرفر والكوكيز"
            className="relative inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900/80 text-slate-700 dark:text-slate-300 hover:border-indigo-500/40 hover:text-indigo-600 dark:hover:text-indigo-400 transition-all cursor-pointer"
          >
            <Settings className="w-4 h-4" />
            <span className="hidden sm:inline">إعدادات السيرفر</span>
            {cookiesActive && (
              <span
                className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"
                title="جلسات الاستوري المجهول مفعلة"
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => setDarkMode(!darkMode)}
            aria-label="تبديل الوضع الليلي والنهاري"
            className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900/80 text-slate-700 dark:text-amber-300 hover:scale-105 hover:border-indigo-500/40 transition-all cursor-pointer"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4 text-indigo-600" />}
          </button>
        </div>
      </div>
    </header>
  );
}
