import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Video,
  X,
  ZoomIn,
  Building2,
} from 'lucide-react';
import {
  MEDIA_CATEGORIES,
  type MediaCategory,
  type SitePhotoItem,
  type SiteVideoItem,
} from './siteMedia';

interface RevealProps {
  children: React.ReactNode;
  className?: string;
  delayMs?: number;
}

/**
 * Lightweight IntersectionObserver scroll-reveal using compositor-only transform & opacity.
 */
export function Reveal({ children, className = '', delayMs = 0 }: RevealProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof window === 'undefined' || !('IntersectionObserver' in window)) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            setVisible(true);
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: '0px 0px -24px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className={`clay-reveal ${visible ? 'is-visible' : ''} ${className}`}
      style={delayMs > 0 ? { transitionDelay: `${delayMs}ms` } : undefined}
    >
      {children}
    </div>
  );
}

interface HeroMediaSlideshowProps {
  slides: Array<{ src: string; title: string; subtitle: string; isBanner?: boolean }>;
  instituteName: string;
  onZoom: (src: string, title: string) => void;
}

/**
 * Animated hero banner & real classroom photo slideshow with gentle Ken Burns zoom,
 * progress indicator, pause/play control, and manual touch-friendly prev/next arrows.
 */
export function HeroMediaSlideshow({ slides, instituteName, onZoom }: HeroMediaSlideshowProps) {
  const [activeIdx, setActiveIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const [failedMap, setFailedMap] = useState<Record<number, boolean>>({});

  useEffect(() => {
    setActiveIdx(0);
    setFailedMap({});
  }, [instituteName]);

  useEffect(() => {
    if (paused || slides.length <= 1) return;
    const timer = window.setInterval(() => {
      setActiveIdx((cur) => (cur + 1) % slides.length);
    }, 4500);
    return () => window.clearInterval(timer);
  }, [paused, slides.length]);

  const current = slides[activeIdx] || slides[0];
  const isFailed = Boolean(failedMap[activeIdx]);

  const goPrev = () => setActiveIdx((cur) => (cur - 1 + slides.length) % slides.length);
  const goNext = () => setActiveIdx((cur) => (cur + 1) % slides.length);

  return (
    <div
      className="clay-media-frame clay-hero-float h-full flex flex-col justify-between"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className="relative w-full overflow-hidden rounded-[14px] sm:rounded-[18px] bg-[#0B1430] aspect-[16/10] sm:aspect-[16/9]">
        {!isFailed && current ? (
          <button
            type="button"
            onClick={() => onZoom(current.src, current.title)}
            className="group relative block w-full h-full focus-visible:outline-2 focus-visible:outline-[#2563EB]"
            aria-label={`View full image: ${current.title}`}
          >
            <img
              key={`${current.src}-${activeIdx}`}
              src={current.src}
              alt={current.title}
              loading={activeIdx === 0 ? 'eager' : 'lazy'}
              decoding="async"
              onError={() => setFailedMap((prev) => ({ ...prev, [activeIdx]: true }))}
              className={`block w-full h-full ${
                current.isBanner ? 'object-contain bg-[#0B1430]' : 'object-cover'
              } clay-slide-enter ${paused || current.isBanner ? '' : 'clay-kenburns'}`}
            />
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#0B1430]/90 via-[#0B1430]/45 to-transparent px-3.5 sm:px-5 pt-10 pb-3.5 text-left">
              <div className="text-xs sm:text-sm font-bold text-white leading-snug line-clamp-1">
                {current.title}
              </div>
              <div className="text-[11px] sm:text-xs text-slate-200 line-clamp-1 mt-0.5">
                {current.subtitle}
              </div>
            </div>
            <span className="absolute top-3 right-3 h-9 w-9 rounded-full bg-[#101B3D]/75 text-white flex items-center justify-center shadow-md opacity-90 group-hover:opacity-100 transition">
              <ZoomIn className="h-4 w-4" />
            </span>
          </button>
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-slate-200 p-6 text-center">
            <Building2 className="h-10 w-10 text-[#F5B942]" />
            <div className="mt-2 font-bold text-base">{instituteName}</div>
          </div>
        )}

        {/* Prev / Next touch controls */}
        {slides.length > 1 && (
          <>
            <button
              type="button"
              onClick={goPrev}
              aria-label="Previous slide"
              className="absolute left-2 sm:left-3 top-1/2 -translate-y-1/2 h-10 w-10 rounded-full bg-[#101B3D]/70 hover:bg-[#101B3D]/90 text-white flex items-center justify-center shadow-lg transition backdrop-blur-xs"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={goNext}
              aria-label="Next slide"
              className="absolute right-2 sm:right-3 top-1/2 -translate-y-1/2 h-10 w-10 rounded-full bg-[#101B3D]/70 hover:bg-[#101B3D]/90 text-white flex items-center justify-center shadow-lg transition backdrop-blur-xs"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </>
        )}

        {/* Smooth auto-advance progress bar */}
        {!paused && slides.length > 1 && (
          <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20 overflow-hidden" aria-hidden="true">
            <div key={activeIdx} className="h-full bg-[#F5B942] clay-slide-progress" />
          </div>
        )}
      </div>

      {/* Controls & slide selector strip */}
      <div className="mt-2.5 px-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto py-1">
          {slides.map((s, idx) => (
            <button
              key={s.src}
              type="button"
              onClick={() => setActiveIdx(idx)}
              aria-label={`Show slide ${idx + 1}: ${s.title}`}
              aria-current={idx === activeIdx ? 'true' : undefined}
              className={`h-2.5 rounded-full transition-all duration-200 shrink-0 ${
                idx === activeIdx ? 'w-7 bg-[#2563EB]' : 'w-2.5 bg-slate-300 hover:bg-slate-400'
              }`}
            />
          ))}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] font-mono font-semibold text-[#465572] tabular-nums">
            {activeIdx + 1}/{slides.length}
          </span>
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            aria-label={paused ? 'Play slideshow' : 'Pause slideshow'}
            className="h-8 w-8 rounded-lg clay-btn-light inline-flex items-center justify-center text-[#101B3D]"
          >
            {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
    </div>
  );
}

interface AnimatedPhotoMarqueeProps {
  photos: SitePhotoItem[];
  onOpenPhoto: (index: number) => void;
}

/**
 * Dual-row continuous animated photo reel showing all uploaded class, event, achiever, and tour images.
 * Pauses on hover or keyboard focus so visitors can inspect or tap any moment.
 */
export function AnimatedPhotoMarquee({ photos, onOpenPhoto }: AnimatedPhotoMarqueeProps) {
  const half = Math.ceil(photos.length / 2);
  const rowA = photos.slice(0, half);
  const rowB = photos.slice(half);

  const renderTile = (photo: SitePhotoItem, globalIndex: number, keySuffix: string) => (
    <button
      key={`${photo.id}-${keySuffix}`}
      type="button"
      onClick={() => onOpenPhoto(globalIndex)}
      className="group relative w-[220px] sm:w-[270px] lg:w-[300px] aspect-[4/3] shrink-0 overflow-hidden rounded-2xl clay-media-frame !p-1.5 text-left focus-visible:outline-2 focus-visible:outline-[#2563EB]"
      aria-label={`View photo: ${photo.title}`}
    >
      <div className="relative w-full h-full overflow-hidden rounded-[12px] bg-[#0B1430]">
        <img
          src={photo.src}
          alt={photo.title}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
        />
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#0B1430]/85 via-[#0B1430]/35 to-transparent p-2.5">
          <div className="text-[11px] sm:text-xs font-bold text-white line-clamp-1">{photo.title}</div>
        </div>
      </div>
    </button>
  );

  return (
    <div className="space-y-4 sm:space-y-5 w-full overflow-hidden">
      <div className="clay-marquee-viewport" aria-label="Animated campus photo reel row 1">
        <div className="clay-marquee-track py-2">
          {rowA.map((p, i) => renderTile(p, i, 'a1'))}
          {rowA.map((p, i) => renderTile(p, i, 'a2'))}
        </div>
      </div>
      {rowB.length > 0 && (
        <div className="clay-marquee-viewport" aria-label="Animated campus photo reel row 2">
          <div className="clay-marquee-track-reverse py-2">
            {rowB.map((p, i) => renderTile(p, half + i, 'b1'))}
            {rowB.map((p, i) => renderTile(p, half + i, 'b2'))}
          </div>
        </div>
      )}
    </div>
  );
}

interface VideoGallerySectionProps {
  videos: SiteVideoItem[];
  instituteName: string;
}

/**
 * Responsive clay video gallery showcasing uploaded classroom & counselling videos.
 */
export function VideoGallerySection({ videos, instituteName }: VideoGallerySectionProps) {
  const featuredVideos = videos.filter((v) => v.featured);
  const moreVideos = videos.filter((v) => !v.featured);
  const hasFeaturedSplit = featuredVideos.length > 0 && moreVideos.length > 0;
  const primaryList = hasFeaturedSplit ? featuredVideos : videos;

  return (
    <section id="videos-section" className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 space-y-6 sm:space-y-8">
      <Reveal>
        <div>
          <p className="text-xs sm:text-sm font-semibold text-[#D97706]">Featured Campus Videos</p>
          <h2
            className="mt-1 font-extrabold text-[#101B3D] leading-tight"
            style={{ fontSize: 'clamp(1.45rem, 2.8vw, 2.25rem)' }}
          >
            Inside {instituteName} & Student Life
          </h2>
          <p className="mt-1.5 text-sm text-[#465572] max-w-2xl">
            Watch our main campus walkthrough, live classroom lectures, and mentoring sessions.
          </p>
        </div>
      </Reveal>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8">
        {primaryList.map((vid, idx) => (
          <Reveal key={vid.id} delayMs={idx * 100}>
            <div className="clay-surface clay-surface-interactive p-4 sm:p-5 flex flex-col h-full border border-amber-200/70">
              <div className="relative w-full overflow-hidden rounded-[18px] bg-[#0B1430] aspect-[16/10] sm:aspect-video shadow-inner">
                <video
                  controls
                  playsInline
                  preload="metadata"
                  poster={vid.poster}
                  className="w-full h-full object-contain bg-[#0B1430]"
                  aria-label={vid.title}
                >
                  <source src={vid.src} type="video/mp4" />
                  Your browser does not support video playback.
                </video>
              </div>
              <div className="mt-4 px-1 flex items-start gap-3">
                <div className="clay-icon-well h-10 w-10 bg-amber-50 text-[#D97706] shrink-0">
                  <Video className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  {vid.badge && (
                    <div className="text-[11px] font-bold uppercase tracking-wider text-[#D97706] mb-0.5">
                      {vid.badge}
                    </div>
                  )}
                  <h3 className="text-base sm:text-lg font-extrabold text-[#101B3D] leading-snug">{vid.title}</h3>
                  <p className="mt-1 text-xs sm:text-sm text-[#465572] leading-relaxed">{vid.subtitle}</p>
                </div>
              </div>
            </div>
          </Reveal>
        ))}
      </div>

      {hasFeaturedSplit && (
        <div className="space-y-4 pt-2">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#465572]">
            <span>More Classroom & Mentoring Clips</span>
            <span className="h-px flex-1 bg-slate-200/80" />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 lg:gap-8">
            {moreVideos.map((vid, idx) => (
              <Reveal key={vid.id} delayMs={idx * 100}>
                <div className="clay-surface clay-surface-interactive p-3.5 sm:p-5 flex flex-col h-full">
                  <div className="relative w-full overflow-hidden rounded-[16px] bg-[#0B1430] aspect-[16/10] sm:aspect-video">
                    <video
                      controls
                      playsInline
                      preload="metadata"
                      poster={vid.poster}
                      className="w-full h-full object-contain bg-[#0B1430]"
                      aria-label={vid.title}
                    >
                      <source src={vid.src} type="video/mp4" />
                      Your browser does not support video playback.
                    </video>
                  </div>
                  <div className="mt-4 px-1 flex items-start gap-3">
                    <div className="clay-icon-well h-10 w-10 bg-[#EDF2FA] text-[#2563EB] shrink-0">
                      <Video className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-sm sm:text-base font-bold text-[#101B3D] leading-snug">{vid.title}</h3>
                      <p className="mt-1 text-xs sm:text-sm text-[#465572] leading-relaxed">{vid.subtitle}</p>
                    </div>
                  </div>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

interface MediaGallerySectionProps {
  photos: SitePhotoItem[];
  instituteName: string;
  onOpenLightbox: (list: SitePhotoItem[], index: number) => void;
}

/**
 * Interactive category-filtered photo gallery displaying every uploaded class, seminar, achiever, and tour photo.
 */
export function MediaGallerySection({ photos, instituteName, onOpenLightbox }: MediaGallerySectionProps) {
  const [category, setCategory] = useState<MediaCategory>('all');
  const [failedIds, setFailedIds] = useState<Record<string, boolean>>({});

  const filtered = useMemo(() => {
    if (category === 'all') return photos;
    return photos.filter((p) => p.category === category);
  }, [photos, category]);

  return (
    <section id="gallery-section" className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8">
      <Reveal>
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 mb-6 sm:mb-8">
          <div className="min-w-0">
            <p className="text-xs sm:text-sm font-semibold text-[#2563EB]">Photo Gallery</p>
            <h2
              className="mt-1 font-extrabold text-[#101B3D] leading-tight"
              style={{ fontSize: 'clamp(1.45rem, 2.8vw, 2.25rem)' }}
            >
              Moments at {instituteName}
            </h2>
            <p className="mt-1.5 text-sm text-[#465572]">
              Tap any category to explore classrooms, guidance seminars, achievers, and educational excursions.
            </p>
          </div>

          <div
            className="flex flex-wrap gap-2"
            role="tablist"
            aria-label="Filter photo gallery by category"
          >
            {MEDIA_CATEGORIES.map((cat) => {
              const isActive = category === cat.key;
              const count =
                cat.key === 'all' ? photos.length : photos.filter((p) => p.category === cat.key).length;
              return (
                <button
                  key={cat.key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setCategory(cat.key)}
                  className={`min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-semibold transition whitespace-nowrap ${
                    isActive ? 'clay-btn-primary text-white' : 'clay-btn-light text-[#101B3D]'
                  }`}
                >
                  {cat.label} <span className="opacity-75 tabular-nums">({count})</span>
                </button>
              );
            })}
          </div>
        </div>
      </Reveal>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
        {filtered.map((photo, idx) => {
          const isFailed = Boolean(failedIds[photo.id]);
          return (
            <figure
              key={`${category}-${photo.id}`}
              className="clay-surface clay-surface-interactive clay-gallery-card p-3 flex flex-col min-w-0"
              style={{ animationDelay: `${Math.min(idx * 45, 360)}ms` }}
            >
              {!isFailed ? (
                <button
                  type="button"
                  onClick={() => onOpenLightbox(filtered, idx)}
                  className="group relative block w-full overflow-hidden rounded-[14px] bg-[#0B1430] aspect-[4/3] focus-visible:outline-2 focus-visible:outline-[#2563EB]"
                  aria-label={`Open full view: ${photo.title}`}
                >
                  <img
                    src={photo.src}
                    alt={photo.title}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() => setFailedIds((prev) => ({ ...prev, [photo.id]: true }))}
                    className={`w-full h-full ${
                      photo.category === 'achievers' ? 'object-contain bg-white' : 'object-cover'
                    } transition-transform duration-500 group-hover:scale-105`}
                  />
                  <span className="absolute bottom-2.5 right-2.5 h-9 w-9 rounded-full bg-[#101B3D]/80 text-white flex items-center justify-center shadow-md opacity-90 group-hover:opacity-100 transition">
                    <ZoomIn className="h-4 w-4" />
                  </span>
                </button>
              ) : (
                <div className="aspect-[4/3] w-full rounded-[14px] clay-inset flex flex-col items-center justify-center text-[#465572]">
                  <Building2 className="h-8 w-8 opacity-70" />
                  <span className="mt-2 text-xs">{photo.title}</span>
                </div>
              )}
              <figcaption className="mt-3 px-1">
                <div className="text-sm font-bold text-[#101B3D] leading-snug">{photo.title}</div>
                <div className="text-xs text-[#465572] mt-0.5 leading-relaxed">{photo.subtitle}</div>
              </figcaption>
            </figure>
          );
        })}
      </div>
    </section>
  );
}

interface MediaLightboxProps {
  items: SitePhotoItem[];
  index: number;
  onChangeIndex: (next: number) => void;
  onClose: () => void;
}

/**
 * Accessible keyboard & touch-friendly lightbox with prev/next carousel navigation.
 */
export function MediaLightbox({ items, index, onChangeIndex, onClose }: MediaLightboxProps) {
  const current = items[index];

  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') onChangeIndex((index - 1 + items.length) % items.length);
      if (e.key === 'ArrowRight') onChangeIndex((index + 1) % items.length);
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, index, items.length, onChangeIndex, onClose]);

  if (!current) return null;

  return (
    <div
      className="no-print fixed inset-0 z-[60] flex items-center justify-center bg-[#0B1430]/88 backdrop-blur-sm p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={current.title}
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-5xl max-h-[92dvh] flex flex-col items-center"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-full flex items-center justify-between mb-2.5 gap-3">
          <div className="text-xs sm:text-sm font-semibold text-white/90 tabular-nums">
            {index + 1} / {items.length}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close image preview"
            className="clay-btn clay-btn-light !min-h-[44px] !h-11 !w-11 !p-0 !rounded-full"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="relative w-full flex items-center justify-center">
          {items.length > 1 && (
            <button
              type="button"
              onClick={() => onChangeIndex((index - 1 + items.length) % items.length)}
              aria-label="Previous photo"
              className="absolute left-1 sm:left-3 z-10 h-11 w-11 rounded-full bg-white/90 text-[#101B3D] shadow-xl flex items-center justify-center hover:bg-white transition"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
          )}
          <img
            key={current.src}
            src={current.src}
            alt={current.title}
            className="w-auto max-w-full max-h-[72dvh] rounded-2xl object-contain shadow-2xl bg-[#0B1430] clay-slide-enter"
          />
          {items.length > 1 && (
            <button
              type="button"
              onClick={() => onChangeIndex((index + 1) % items.length)}
              aria-label="Next photo"
              className="absolute right-1 sm:right-3 z-10 h-11 w-11 rounded-full bg-white/90 text-[#101B3D] shadow-xl flex items-center justify-center hover:bg-white transition"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          )}
        </div>

        <div className="mt-3 text-center max-w-2xl px-2">
          <div className="text-sm sm:text-base font-bold text-white">{current.title}</div>
          <p className="text-xs sm:text-sm text-slate-300 mt-0.5">{current.subtitle}</p>
        </div>
      </div>
    </div>
  );
}
