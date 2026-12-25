import React, { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import {
  ANDROID_INSTALL_INSTRUCTIONS,
  PUBLIC_EDUVISTA_APK_SIZE,
  PUBLIC_EDUVISTA_APK_URL,
  PUBLIC_EDUVISTA_ICON_PATH,
} from './publicAppInfo';

function AndroidIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M17.523 15.3414c-.5511 0-.9993-.4486-.9993-.9997s.4482-.9993.9993-.9993c.5511 0 .9993.4482.9993.9993.0001.5511-.4482.9997-.9993.9997m-11.046 0c-.5511 0-.9993-.4486-.9993-.9997s.4482-.9993.9993-.9993c.5511 0 .9993.4482.9993.9993 0 .5511-.4482.9997-.9993.9997m11.4045-6.02 1.9973-3.4592a.416.416 0 0 0-.1521-.5676.416.416 0 0 0-.5676.1521l-2.0223 3.503C15.5902 8.2439 13.8533 7.8508 12 7.8508s-3.5902.3931-5.1367 1.0989L4.841 5.4467a.4161.4161 0 0 0-.5677-.1521.4157.4157 0 0 0-.1521.5676l1.9973 3.4592C2.6889 11.1867.3432 14.6589 0 18.761h24c-.3435-4.1021-2.6892-7.5743-6.1185-9.4396" />
    </svg>
  );
}

interface DownloadEduVistaAppProps {
  variant?: 'banner' | 'card' | 'compact' | 'nav' | 'hero';
  theme?: 'light' | 'dark';
  accentColor?: string;
  className?: string;
}

export function DownloadEduVistaApp({
  variant = 'card',
  theme = 'light',
  accentColor = '#2563EB',
  className = '',
}: DownloadEduVistaAppProps) {
  const [showInstructions, setShowInstructions] = useState(variant === 'banner');
  const isDark = theme === 'dark';

  if (variant === 'nav') {
    return (
      <a
        href={PUBLIC_EDUVISTA_APK_URL}
        download="Eduvista.apk"
        target="_blank"
        rel="noopener noreferrer"
        title={`Download EduVista Android App (${PUBLIC_EDUVISTA_APK_SIZE})`}
        className={`inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#2563EB] to-[#1D4ED8] hover:from-[#1D4ED8] hover:to-[#1E40AF] text-white text-xs font-bold px-4 py-2 shadow-[0_4px_12px_rgba(37,99,235,0.35)] border border-white/25 transition whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#F5B942] ${className}`}
      >
        <AndroidIcon className="h-3.5 w-3.5 shrink-0 text-[#A7F3D0]" />
        <span>Download EduVista App</span>
        <span className="hidden xl:inline text-[10px] font-semibold text-blue-100/90">
          ({PUBLIC_EDUVISTA_APK_SIZE})
        </span>
      </a>
    );
  }

  if (variant === 'hero') {
    return (
      <a
        href={PUBLIC_EDUVISTA_APK_URL}
        download="Eduvista.apk"
        target="_blank"
        rel="noopener noreferrer"
        className={`inline-flex items-center gap-2.5 min-h-[44px] rounded-full bg-gradient-to-r from-[#059669] to-[#10B981] hover:from-[#047857] hover:to-[#059669] text-white px-5 sm:px-6 py-2.5 text-xs sm:text-sm font-bold shadow-[0_10px_24px_rgba(5,150,105,0.38)] border border-white/25 transition active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-[#F5B942] ${className}`}
      >
        <AndroidIcon className="h-4 w-4 shrink-0" />
        <span>Download EduVista App</span>
        <span className="rounded-full bg-black/20 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-emerald-50 whitespace-nowrap">
          APK {PUBLIC_EDUVISTA_APK_SIZE}
        </span>
      </a>
    );
  }

  if (variant === 'compact') {
    return (
      <div
        className={`rounded-xl border p-3.5 transition-colors ${
          isDark
            ? 'border-white/15 bg-white/[0.06] text-white'
            : 'border-slate-200 bg-white text-[#101B3D] shadow-sm'
        } ${className}`}
      >
        <div className="flex items-center gap-2.5">
          <img
            src={PUBLIC_EDUVISTA_ICON_PATH}
            alt="EduVista logo"
            className="h-9 w-9 shrink-0 rounded-xl bg-white p-0.5 object-contain shadow-sm"
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-bold">EduVista Android App</div>
            <div className={`text-[11px] font-medium ${isDark ? 'text-slate-300' : 'text-slate-500'}`}>
              APK size: {PUBLIC_EDUVISTA_APK_SIZE}
            </div>
          </div>
        </div>

        <a
          href={PUBLIC_EDUVISTA_APK_URL}
          download="Eduvista.apk"
          target="_blank"
          rel="noopener noreferrer"
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#1D4ED8] hover:opacity-95 px-3 py-2.5 text-xs font-bold text-white shadow-sm transition"
        >
          <AndroidIcon className="h-3.5 w-3.5 shrink-0 text-[#A7F3D0]" />
          <span>Download EduVista App</span>
        </a>

        <button
          type="button"
          onClick={() => setShowInstructions((v) => !v)}
          className={`mt-2.5 flex w-full items-center justify-between text-[11px] font-semibold transition-colors ${
            isDark ? 'text-blue-300 hover:text-blue-200' : 'text-blue-700 hover:text-blue-800'
          }`}
        >
          <span>Android installation instructions</span>
          {showInstructions ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {showInstructions && (
          <ol
            className={`mt-2 space-y-1.5 rounded-lg p-2.5 text-[11px] leading-relaxed ${
              isDark
                ? 'bg-slate-950/60 text-slate-300'
                : 'bg-slate-50 text-slate-600 border border-slate-200'
            }`}
          >
            {ANDROID_INSTALL_INSTRUCTIONS.map((step, i) => (
              <li key={step} className="flex gap-2">
                <span className="font-bold text-emerald-400">{i + 1}.</span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    );
  }

  if (variant === 'banner') {
    return (
      <section
        id="download-app"
        className={`relative overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-br from-[#F8FAFF] via-white to-[#EEF4FF] text-[#101B3D] shadow-[0_14px_38px_rgba(16,42,107,0.1)] ${className}`}
      >
        <div
          className="pointer-events-none absolute -right-16 -top-16 h-60 w-60 rounded-full opacity-20 blur-3xl"
          style={{ background: accentColor }}
        />
        <div className="pointer-events-none absolute -bottom-20 -left-16 h-60 w-60 rounded-full bg-emerald-400/20 blur-3xl" />

        <div className="relative grid gap-7 p-6 sm:p-8 lg:grid-cols-12 lg:items-center">
          <div className="lg:col-span-7">
            <div className="flex flex-wrap items-center gap-3.5">
              <img
                src={PUBLIC_EDUVISTA_ICON_PATH}
                alt="EduVista logo"
                className="h-14 w-14 shrink-0 rounded-2xl bg-white p-1 object-contain shadow-md ring-1 ring-slate-200"
              />
              <div>
                <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-700">
                  <AndroidIcon className="h-3.5 w-3.5" />
                  <span>Official Android App</span>
                </div>
                <h2 className="mt-0.5 font-display text-2xl font-extrabold tracking-tight text-[#101B3D] sm:text-3xl">
                  Download EduVista App
                </h2>
              </div>
            </div>

            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-[#465572]">
              Study smarter on your Android phone with fast access to chapterwise MCQs, online exams, study
              notes, attendance, fee receipts, and instant institute updates.
            </p>

            <div className="mt-4 flex flex-wrap items-center gap-3 text-xs font-semibold">
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[#101B3D] shadow-xs">
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
                APK size: {PUBLIC_EDUVISTA_APK_SIZE}
              </span>
              <span className="inline-flex items-center gap-1.5 text-[#465572]">
                <CheckCircle2 className="h-4 w-4 text-[#2563EB]" />
                Direct HTTPS download
              </span>
              <span className="inline-flex items-center gap-1.5 text-[#465572]">
                <Smartphone className="h-4 w-4 text-[#7C3AED]" />
                Android 8.0 &amp; above
              </span>
            </div>

            <div className="mt-5 flex flex-wrap items-center gap-3">
              <a
                href={PUBLIC_EDUVISTA_APK_URL}
                download="Eduvista.apk"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2.5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#1D4ED8] hover:opacity-95 px-6 py-3.5 text-sm font-bold text-white shadow-[0_8px_22px_rgba(37,99,235,0.32)] transition active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-[#F5B942]"
              >
                <AndroidIcon className="h-4 w-4 shrink-0 text-[#A7F3D0]" />
                <span>Download EduVista App</span>
                <Download className="h-4 w-4 shrink-0 opacity-90" />
              </a>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-5">
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#101B3D]">
              <Smartphone className="h-4 w-4 text-[#2563EB]" />
              Android Installation Instructions
            </h3>
            <ol className="mt-3 space-y-2.5 text-xs leading-relaxed text-[#465572]">
              {ANDROID_INSTALL_INSTRUCTIONS.map((step, i) => (
                <li key={step} className="flex items-start gap-2.5">
                  <span
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white"
                    style={{ backgroundColor: accentColor }}
                  >
                    {i + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>
    );
  }

  // Default: 'card'
  return (
    <div
      className={`rounded-2xl border p-5 shadow-sm transition-colors ${
        isDark
          ? 'border-white/15 bg-white/[0.06] text-white'
          : 'border-slate-200 bg-white text-[#101B3D]'
      } ${className}`}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3 min-w-0">
          <img
            src={PUBLIC_EDUVISTA_ICON_PATH}
            alt="EduVista logo"
            className="h-11 w-11 shrink-0 rounded-xl bg-white p-1 object-contain shadow-sm ring-1 ring-slate-200"
          />
          <div className="min-w-0">
            <h3 className="truncate font-display text-base font-extrabold tracking-tight">
              EduVista Android App
            </h3>
            <p className={`mt-0.5 text-xs font-medium ${isDark ? 'text-slate-300' : 'text-[#465572]'}`}>
              APK size: <strong className={isDark ? 'text-white' : 'text-[#101B3D]'}>{PUBLIC_EDUVISTA_APK_SIZE}</strong>
            </p>
          </div>
        </div>

        <a
          href={PUBLIC_EDUVISTA_APK_URL}
          download="Eduvista.apk"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#1D4ED8] hover:opacity-95 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-md transition whitespace-nowrap"
        >
          <AndroidIcon className="h-4 w-4 shrink-0 text-[#A7F3D0]" />
          <span>Download EduVista App</span>
        </a>
      </div>

      <div className={`mt-3 border-t pt-3 ${isDark ? 'border-white/10' : 'border-slate-100'}`}>
        <button
          type="button"
          onClick={() => setShowInstructions((v) => !v)}
          className={`flex w-full items-center justify-between text-xs font-semibold transition-colors ${
            isDark ? 'text-blue-300 hover:text-blue-200' : 'text-blue-700 hover:text-blue-800'
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            <Smartphone className="h-3.5 w-3.5" />
            Android installation instructions
          </span>
          {showInstructions ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>

        {showInstructions && (
          <ol
            className={`mt-2.5 space-y-2 rounded-xl p-3 text-xs leading-relaxed ${
              isDark ? 'bg-slate-950/55 text-slate-300' : 'bg-slate-50 text-[#465572]'
            }`}
          >
            {ANDROID_INSTALL_INSTRUCTIONS.map((step, i) => (
              <li key={step} className="flex items-start gap-2">
                <span className="font-bold text-[#2563EB]">{i + 1}.</span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
