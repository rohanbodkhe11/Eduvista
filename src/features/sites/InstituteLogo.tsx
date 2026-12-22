import React from 'react';
import type { InstituteThemeConfig } from './siteConfig';

interface InstituteLogoProps {
  config: InstituteThemeConfig;
  name: string;
  location: string;
}

export function InstituteLogo({ config, name, location }: InstituteLogoProps) {
  return (
    <div className="flex items-center gap-3.5 min-w-0">
      <div
        className="flex h-12 w-12 sm:h-14 sm:w-14 shrink-0 items-center justify-center rounded-lg text-white shadow-sm"
        style={{ background: `linear-gradient(135deg, ${config.utilityBg}, ${config.navBg})` }}
        aria-hidden="true"
      >
        <svg viewBox="0 0 48 48" className="h-9 w-9 sm:h-10 sm:w-10" fill="none">
          <path
            d="M24 8L6 16.5L24 25L42 16.5L24 8Z"
            fill="#FFFFFF"
            fillOpacity="0.95"
          />
          <path
            d="M12 21V31C12 31 17 35 24 35C31 35 36 31 36 31V21L24 27L12 21Z"
            fill={config.activeTabBg}
          />
          <path
            d="M40 18.5V30"
            stroke="#F5B942"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <circle cx="40" cy="31.5" r="2.2" fill="#F5B942" />
          <text
            x="24"
            y="43"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="7.5"
            fontWeight="800"
            letterSpacing="0.8"
          >
            {config.monogram}
          </text>
        </svg>
      </div>
      <div className="min-w-0">
        <div
          className="font-bold leading-tight tracking-tight text-lg sm:text-2xl truncate"
          style={{ color: config.navBg, fontFamily: '"Plus Jakarta Sans", "Inter", sans-serif' }}
        >
          {name}
        </div>
        <div className="mt-0.5 text-xs sm:text-sm font-medium text-slate-600 truncate">
          {location} <span aria-hidden="true">·</span> EduVista Coaching Institute
        </div>
      </div>
    </div>
  );
}
