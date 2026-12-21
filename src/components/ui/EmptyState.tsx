import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { EDUVISTA_BRAND } from '../../brand/tokens';

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  compact?: boolean;
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  actionLabel,
  onAction,
  compact = false,
}: EmptyStateProps) {
  return (
    <div
      className={`flex flex-col items-center justify-center text-center ${
        compact ? 'py-8 px-4' : 'py-12 px-5'
      }`}
    >
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-[#2563EB]/20 bg-[#2563EB]/[0.06] text-[#2563EB] dark:border-blue-400/20 dark:bg-blue-500/10 dark:text-blue-300">
        <Icon className="h-5 w-5" />
      </div>
      <h3 className="font-display text-sm font-bold text-[#101B3D] dark:text-white">{title}</h3>
      <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-500 dark:text-slate-400">
        {description}
      </p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-4 inline-flex items-center justify-center rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 transition touch-manipulation"
        >
          {actionLabel}
        </button>
      )}
      <div className="mt-3 text-[10px] font-medium tracking-wider uppercase text-slate-400 dark:text-slate-500">
        {EDUVISTA_BRAND.name} · {EDUVISTA_BRAND.tagline}
      </div>
    </div>
  );
}
