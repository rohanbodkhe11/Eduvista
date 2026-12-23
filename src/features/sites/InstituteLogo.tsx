import React, { useState } from 'react';
import type { InstituteThemeConfig } from './siteConfig';

interface InstituteLogoProps {
  config: InstituteThemeConfig;
  name: string;
  location: string;
  inverted?: boolean;
}

/**
 * Prominent institute logo + full coaching class name lockup.
 * Uses the real uploaded logo image when configured (with SVG crest fallback).
 * Never truncates the coaching class name with ellipsis; wraps cleanly up to two lines on 320px+ screens.
 */
export function InstituteLogo({ config, name, location, inverted = false }: InstituteLogoProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const showRealLogo = Boolean(config.logoImage && !imgFailed);

  return (
    <div className="flex items-center gap-2.5 sm:gap-3.5 min-w-0">
      {showRealLogo ? (
        <div
          className="flex h-11 w-11 sm:h-12 sm:w-12 lg:h-14 lg:w-14 shrink-0 items-center justify-center rounded-2xl bg-white p-1 overflow-hidden"
          style={{
            boxShadow: inverted
              ? '4px 6px 14px rgba(0, 0, 0, 0.3), inset 0 1px 2px rgba(255, 255, 255, 0.9)'
              : '5px 7px 14px rgba(16, 27, 61, 0.16), -3px -3px 8px rgba(255, 255, 255, 0.95), inset 0 1px 2px rgba(255, 255, 255, 1)',
          }}
        >
          <img
            src={config.logoImage}
            alt={`${name} official logo`}
            onError={() => setImgFailed(true)}
            className="h-full w-full object-contain rounded-xl"
          />
        </div>
      ) : (
        <div
          className="flex h-11 w-11 sm:h-12 sm:w-12 lg:h-14 lg:w-14 shrink-0 items-center justify-center rounded-2xl text-white"
          style={{
            background: `linear-gradient(145deg, ${config.navBg}, ${config.utilityBg})`,
            boxShadow: inverted
              ? '4px 6px 14px rgba(0, 0, 0, 0.28), inset 0 2px 3px rgba(255, 255, 255, 0.26), inset 0 -3px 5px rgba(0, 0, 0, 0.28)'
              : '5px 7px 14px rgba(16, 27, 61, 0.2), -3px -3px 8px rgba(255, 255, 255, 0.9), inset 0 2px 3px rgba(255, 255, 255, 0.28), inset 0 -3px 5px rgba(0, 0, 0, 0.22)',
          }}
          aria-hidden="true"
        >
          <svg viewBox="0 0 48 48" className="h-8 w-8 sm:h-9 sm:w-9 lg:h-10 lg:w-10" fill="none">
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
          className={`font-extrabold leading-[1.15] tracking-tight break-words ${
            inverted ? 'text-white' : 'text-[#101B3D]'
          }`}
          style={{
            fontFamily: '"Plus Jakarta Sans", "Inter", sans-serif',
            fontSize: 'clamp(0.95rem, 1.9vw + 0.55rem, 1.5rem)',
          }}
        >
          {name}
        </div>
        <div
          className={`mt-0.5 leading-tight font-medium ${
            inverted ? 'text-slate-200' : 'text-[#465572]'
          }`}
          style={{ fontSize: 'clamp(0.7rem, 0.5vw + 0.58rem, 0.82rem)' }}
        >
          {location} <span aria-hidden="true">·</span> EduVista Campus
        </div>
      </div>
    </div>
  );
}
