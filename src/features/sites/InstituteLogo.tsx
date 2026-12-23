import React, { useState } from 'react';
import type { InstituteThemeConfig } from './siteConfig';

interface InstituteLogoProps {
  config: InstituteThemeConfig;
  name: string;
  location: string;
  inverted?: boolean;
  uppercase?: boolean;
  tagline?: string;
}

/**
 * Prominent institute logo + full coaching class name lockup.
 * Uses the real uploaded logo image when configured (with SVG crest fallback).
 * Never truncates the coaching class name with ellipsis; wraps cleanly on 320px+ screens.
 */
export function InstituteLogo({
  config,
  name,
  location,
  inverted = false,
  uppercase = false,
  tagline,
}: InstituteLogoProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const showRealLogo = Boolean(config.logoImage && !imgFailed);

  return (
    <div className="flex items-center gap-2.5 sm:gap-3.5 min-w-0">
      {showRealLogo ? (
        <div
          className={`flex h-11 w-11 sm:h-14 sm:w-14 lg:h-16 lg:w-16 shrink-0 items-center justify-center rounded-full bg-white p-1 overflow-hidden border ${
            inverted ? 'border-white/20' : 'border-slate-200/90'
          }`}
          style={{
            boxShadow: inverted
              ? '4px 6px 14px rgba(0, 0, 0, 0.3), inset 0 1px 2px rgba(255, 255, 255, 0.9)'
              : '0 4px 14px rgba(16, 42, 107, 0.14), inset 0 1px 2px rgba(255, 255, 255, 1)',
          }}
        >
          <img
            src={config.logoImage}
            alt={`${name} official logo`}
            onError={() => setImgFailed(true)}
            className="h-full w-full object-contain rounded-full"
          />
        </div>
      ) : (
        <div
          className="flex h-11 w-11 sm:h-14 sm:w-14 lg:h-16 lg:w-16 shrink-0 items-center justify-center rounded-full text-white"
          style={{
            background: `linear-gradient(145deg, ${config.navBg}, ${config.utilityBg})`,
            boxShadow: inverted
              ? '4px 6px 14px rgba(0, 0, 0, 0.28), inset 0 2px 3px rgba(255, 255, 255, 0.26), inset 0 -3px 5px rgba(0, 0, 0, 0.28)'
              : '0 4px 14px rgba(16, 42, 107, 0.2), inset 0 2px 3px rgba(255, 255, 255, 0.28), inset 0 -3px 5px rgba(0, 0, 0, 0.22)',
          }}
          aria-hidden="true"
        >
          <svg viewBox="0 0 48 48" className="h-7 w-7 sm:h-9 sm:w-9 lg:h-10 lg:w-10" fill="none">
            <path d="M24 7L6 16L24 25L42 16L24 7Z" fill="#FFFFFF" fillOpacity="0.96" />
            <path
              d="M12 20.5V30.5C12 30.5 17 34.5 24 34.5C31 34.5 36 30.5 36 30.5V20.5L24 26.5L12 20.5Z"
              fill={config.activeTabBg}
            />
            <path d="M40 18V29.5" stroke="#F5B942" strokeWidth="2.5" strokeLinecap="round" />
            <circle cx="40" cy="31" r="2.2" fill="#F5B942" />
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
      )}
      <div className="min-w-0">
        <div
          className={`font-extrabold leading-[1.15] break-words ${
            uppercase ? 'uppercase tracking-[0.02em]' : 'tracking-tight'
          } ${inverted ? 'text-white' : 'text-[#13317C]'}`}
          style={{
            fontFamily: '"Plus Jakarta Sans", "Inter", sans-serif',
            fontSize: uppercase
              ? 'clamp(0.95rem, 1.55vw + 0.5rem, 1.55rem)'
              : 'clamp(0.95rem, 1.9vw + 0.55rem, 1.45rem)',
          }}
        >
          {name}
        </div>
        <div
          className={`mt-0.5 leading-snug font-semibold ${
            inverted ? 'text-slate-200' : 'text-[#334155]'
          }`}
          style={{ fontSize: 'clamp(0.68rem, 0.45vw + 0.56rem, 0.84rem)' }}
        >
          {tagline ?? (
            <>
              {location} <span aria-hidden="true">·</span> EduVista Campus
            </>
          )}
        </div>
      </div>
    </div>
  );
}
