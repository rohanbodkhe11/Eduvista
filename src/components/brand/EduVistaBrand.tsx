import React from 'react';
import { motion } from 'framer-motion';
import { EDUVISTA_BRAND } from '../../brand/tokens';

interface EduVistaLogoProps {
  variant?: 'icon' | 'compact' | 'full';
  theme?: 'light' | 'dark' | 'auto';
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  showTagline?: boolean;
  animated?: boolean;
  className?: string;
}

const ICON_SIZES: Record<NonNullable<EduVistaLogoProps['size']>, string> = {
  xs: 'h-7 w-7',
  sm: 'h-9 w-9',
  md: 'h-10 w-10',
  lg: 'h-12 w-12',
  xl: 'h-16 w-16',
};

const WORDMARK_SIZES: Record<NonNullable<EduVistaLogoProps['size']>, string> = {
  xs: 'text-sm',
  sm: 'text-base',
  md: 'text-lg',
  lg: 'text-2xl',
  xl: 'text-3xl',
};

export function EduVistaLogo({
  variant = 'full',
  theme = 'auto',
  size = 'md',
  showTagline = false,
  animated = false,
  className = '',
}: EduVistaLogoProps) {
  const iconEl = (
    <img
      src={EDUVISTA_BRAND.assets.icon}
      alt={`${EDUVISTA_BRAND.name} symbol`}
      className={`${ICON_SIZES[size]} shrink-0 select-none rounded-xl object-contain`}
    />
  );

  const wrappedIcon = animated ? (
    <motion.div
      initial={{ scale: 0.86, opacity: 0, rotate: -6 }}
      animate={{ scale: 1, opacity: 1, rotate: 0 }}
      transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
      className="shrink-0"
    >
      {iconEl}
    </motion.div>
  ) : (
    iconEl
  );

  if (variant === 'icon') {
    return <span className={`inline-flex items-center justify-center ${className}`}>{wrappedIcon}</span>;
  }

  const navyClass =
    theme === 'dark'
      ? 'text-white'
      : theme === 'light'
      ? 'text-[#101B3D]'
      : 'text-[#101B3D] dark:text-white';

  const blueClass =
    theme === 'dark'
      ? 'text-blue-400'
      : theme === 'light'
      ? 'text-[#2563EB]'
      : 'text-[#2563EB] dark:text-blue-400';

  const subClass =
    theme === 'dark'
      ? 'text-slate-300'
      : theme === 'light'
      ? 'text-slate-500'
      : 'text-slate-500 dark:text-slate-400';

  const taglineClass =
    theme === 'dark'
      ? 'text-[#F5B942]'
      : theme === 'light'
      ? 'text-[#7C3AED]'
      : 'text-[#7C3AED] dark:text-[#F5B942]';

  return (
    <span className={`inline-flex items-center gap-2.5 min-w-0 ${className}`}>
      {wrappedIcon}
      <span className="flex flex-col leading-none min-w-0">
        <span className={`font-display font-extrabold tracking-tight ${WORDMARK_SIZES[size]} ${navyClass} truncate`}>
          Edu<span className={blueClass}>Vista</span>
        </span>
        {variant === 'full' && (
          <span className={`mt-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] ${subClass} truncate`}>
            {EDUVISTA_BRAND.category}
          </span>
        )}
        {showTagline && (
          <span className={`mt-1 text-[10px] font-semibold tracking-wide ${taglineClass} truncate`}>
            {EDUVISTA_BRAND.tagline}
          </span>
        )}
      </span>
    </span>
  );
}

interface EduVistaLoadingScreenProps {
  message?: string;
  subtext?: string;
}

export function EduVistaLoadingScreen({
  message = 'EduVista is loading...',
  subtext = 'Connecting securely to your workspace...',
}: EduVistaLoadingScreenProps) {
  return (
    <div className="relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden bg-[#0B1228] px-6 text-white">
      <div className="pointer-events-none fixed inset-0" aria-hidden="true">
        <div
          className="animate-mesh-drift absolute -top-1/3 left-1/4 h-[520px] w-[520px] rounded-full opacity-25 blur-[110px]"
          style={{ background: 'radial-gradient(circle, #2563EB 0%, transparent 70%)' }}
        />
        <div
          className="animate-mesh-drift absolute -bottom-1/3 right-1/4 h-[480px] w-[480px] rounded-full opacity-20 blur-[120px]"
          style={{ background: 'radial-gradient(circle, #7C3AED 0%, transparent 70%)', animationDelay: '-8s' }}
        />
      </div>

      <div className="relative z-10 flex flex-col items-center text-center">
        <div className="relative mb-5">
          <div className="absolute -inset-2 rounded-3xl bg-gradient-to-tr from-[#2563EB]/40 via-[#7C3AED]/30 to-[#F5B942]/30 blur-lg" />
          <EduVistaLogo variant="icon" size="xl" animated className="relative" />
        </div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-white">
          Edu<span className="text-blue-400">Vista</span>
        </h1>
        <p className="mt-1 text-xs font-semibold tracking-wider text-[#F5B942]">{EDUVISTA_BRAND.tagline}</p>

        <div className="mt-6 h-1 w-48 overflow-hidden rounded-full bg-white/10">
          <div className="h-full w-1/2 animate-ev-progress rounded-full bg-gradient-to-r from-[#2563EB] via-[#7C3AED] to-[#F5B942]" />
        </div>
        <p className="mt-3 text-sm font-medium text-slate-200">{message}</p>
        <p className="mt-1 text-xs text-slate-400">{subtext}</p>
      </div>
    </div>
  );
}

interface EduVistaDocumentHeaderProps {
  documentTitle: string;
  instituteName?: string;
  instituteLocation?: string;
  issueDate?: string;
  referenceNo?: string;
  printOnly?: boolean;
}

export function EduVistaDocumentHeader({
  documentTitle,
  instituteName,
  instituteLocation,
  issueDate,
  referenceNo,
  printOnly = false,
}: EduVistaDocumentHeaderProps) {
  const dateStr =
    issueDate ||
    new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

  return (
    <div
      className={`${
        printOnly ? 'hidden print:flex' : 'flex'
      } flex-col sm:flex-row sm:items-start sm:justify-between gap-3 border-b-2 border-[#101B3D] pb-4 mb-4`}
    >
      <div className="flex items-center gap-3">
        <EduVistaLogo variant="full" theme="light" size="md" showTagline />
      </div>
      <div className="sm:text-right">
        <div className="font-display text-base font-bold text-[#101B3D]">{documentTitle}</div>
        {instituteName && (
          <div className="text-xs font-semibold text-slate-700">
            {instituteName}
            {instituteLocation ? ` — ${instituteLocation}` : ''}
          </div>
        )}
        <div className="mt-0.5 text-[11px] font-mono text-slate-500 tabular-nums">
          Issued: {dateStr}
          {referenceNo ? ` · Ref: ${referenceNo}` : ''}
        </div>
      </div>
    </div>
  );
}

export function EduVistaDocumentFooter({ printOnly = false }: { printOnly?: boolean }) {
  return (
    <div
      className={`${
        printOnly ? 'hidden print:flex' : 'flex'
      } items-center justify-between border-t border-slate-200 pt-3 mt-6 text-[10px] text-slate-500`}
    >
      <span>
        Generated by <strong className="text-[#101B3D]">EduVista</strong> — {EDUVISTA_BRAND.category}
      </span>
      <span className="font-semibold text-[#7C3AED]">{EDUVISTA_BRAND.tagline}</span>
    </div>
  );
}
