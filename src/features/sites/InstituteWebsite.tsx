import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Phone,
  Mail,
  Search,
  Menu,
  X,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Users,
  MapPin,
  LogIn,
  GraduationCap,
  ChevronDown,
  ChevronUp,
  Clock,
  CheckCircle2,
  Building2,
  Printer,
  Share2,
  MessageCircle,
  ZoomIn,
  ShieldCheck,
  Target,
  Layers,
  Laptop,
  Images,
  FileText,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
} from 'lucide-react';
import {
  INSTITUTE_SITE_CONFIGS,
  INSTITUTE_SLUGS,
  MAIN_PORTAL_URL,
  getInstitutePublicUrl,
  isOnVercelSubdomain,
  type InstituteSlug,
  type SitePage,
} from './siteConfig';
import { InstituteLogo } from './InstituteLogo';
import { EnquiryForm } from './EnquiryForm';
import {
  getPrioritizedPhotos,
  getPrioritizedVideos,
  type SitePhotoItem,
} from './siteMedia';
import {
  AnimatedPhotoMarquee,
  MediaGallerySection,
  MediaLightbox,
  Reveal,
  VideoGallerySection,
} from './SiteMediaShowcase';
import { OwnerSpeaksSection } from './OwnerSpeaksSection';
import {
  CourseSyllabusPanel,
  type PublicBatchItem,
  type PublicChapterItem,
  type PublicCourseItem,
  type PublicSubjectItem,
  type PublicSyllabusPdfItem,
} from './CourseSyllabusPanel';
import { formatINR } from '../../utils/format';
import { DownloadEduVistaApp } from './DownloadEduVistaApp';
import {
  PUBLIC_CONTACT,
  PUBLIC_EDUVISTA_ICON_PATH,
} from './publicAppInfo';

interface PublicSiteData {
  institute: {
    id: string;
    code: string;
    name: string;
    location: string;
    address: string | null;
    contact_phone: string | null;
    email: string | null;
    website: string | null;
    academic_year: string;
    slug: string;
  };
  sister_institutes: Array<{
    id: string;
    code: string;
    name: string;
    location: string;
    slug: string;
  }>;
  courses: PublicCourseItem[];
  subjects: PublicSubjectItem[];
  chapters: PublicChapterItem[];
  batches: PublicBatchItem[];
  syllabus_pdfs?: PublicSyllabusPdfItem[];
  faculty: Array<{
    id: string;
    full_name: string;
    qualification: string | null;
    specialization: string | null;
    experience_years: number | null;
  }>;
}

interface InstituteWebsiteProps {
  slug: InstituteSlug;
  initialPage?: SitePage;
  onOpenErpLogin: () => void;
  onSwitchSite: (slug: InstituteSlug) => void;
}

const NAV_ITEMS: Array<{ key: SitePage; label: string }> = [
  { key: 'home', label: 'Home' },
  { key: 'about', label: 'About' },
  { key: 'courses', label: 'Courses' },
  { key: 'admissions', label: 'Admissions' },
  { key: 'contact', label: 'Contact' },
];

// Client-side cache for instant campus switching and zero-flicker navigation
const siteDataCache = new Map<InstituteSlug, PublicSiteData>();

function normalizeWhatsAppDigits(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

export function InstituteWebsite({
  slug,
  initialPage = 'home',
  onOpenErpLogin,
  onSwitchSite,
}: InstituteWebsiteProps) {
  const config = INSTITUTE_SITE_CONFIGS[slug];
  const [activePage, setActivePage] = useState<SitePage>(initialPage);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [expandedCourseId, setExpandedCourseId] = useState<string | null>(null);
  const [modalCourseId, setModalCourseId] = useState<string | null>(null);
  const [selectedEnquiryCourse, setSelectedEnquiryCourse] = useState<string>('');
  const [aboutImgFailed, setAboutImgFailed] = useState(false);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [heroSlideIdx, setHeroSlideIdx] = useState(0);
  const [heroPaused, setHeroPaused] = useState(false);
  const [heroImgFailed, setHeroImgFailed] = useState<Record<number, boolean>>({});
  const [lightboxState, setLightboxState] = useState<{ items: SitePhotoItem[]; index: number } | null>(null);
  const [mobileHeaderHeight, setMobileHeaderHeight] = useState<number>(0);

  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const savedScrollYRef = useRef<number>(0);
  const skipScrollRestoreRef = useRef<boolean>(false);
  const isScrollLockedRef = useRef<boolean>(false);

  const cachedInitial = siteDataCache.get(slug) || null;
  const [siteData, setSiteData] = useState<PublicSiteData | null>(cachedInitial);
  const [loading, setLoading] = useState(!cachedInitial);
  const [loadError, setLoadError] = useState<string | null>(null);

  const useLocalLinks = !isOnVercelSubdomain();
  const isScrollLocked = mobileMenuOpen || Boolean(lightboxState) || Boolean(modalCourseId);

  useEffect(() => {
    setActivePage(initialPage);
  }, [initialPage, slug]);

  // Measure actual header height dynamically (prevents hardcoded offsets at 320px–430px)
  useLayoutEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const updateHeight = () => {
      const next = Math.round(el.getBoundingClientRect().height);
      setMobileHeaderHeight((prev) => (prev === next ? prev : next));
    };
    updateHeight();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateHeight);
      return () => window.removeEventListener('resize', updateHeight);
    }
    const ro = new ResizeObserver(updateHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Automatically close the mobile menu when switching to desktop breakpoint
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setMobileMenuOpen(false);
    };
    if (mq.matches) setMobileMenuOpen(false);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Robust mobile & desktop body scroll lock with exact scroll-position restoration.
  // Uses useLayoutEffect so locking/unlocking and scroll restoration happen before paint (no flicker).
  useLayoutEffect(() => {
    if (!isScrollLocked) return;

    const body = document.body;
    const html = document.documentElement;
    const scrollY = window.scrollY;
    savedScrollYRef.current = scrollY;
    isScrollLockedRef.current = true;

    const prevBodyStyle = {
      position: body.style.position,
      top: body.style.top,
      left: body.style.left,
      right: body.style.right,
      width: body.style.width,
      overflow: body.style.overflow,
      paddingRight: body.style.paddingRight,
    };
    const prevOverscroll = html.style.overscrollBehavior;

    // Compensate for classic scrollbar width on desktop to prevent layout shift
    const scrollbarWidth = window.innerWidth - html.clientWidth;
    if (scrollbarWidth > 0) {
      body.style.paddingRight = `${scrollbarWidth}px`;
    }

    body.style.position = 'fixed';
    body.style.top = `-${scrollY}px`;
    body.style.left = '0';
    body.style.right = '0';
    body.style.width = '100%';
    body.style.overflow = 'hidden';
    html.style.overscrollBehavior = 'none';

    return () => {
      isScrollLockedRef.current = false;

      body.style.position = prevBodyStyle.position;
      body.style.top = prevBodyStyle.top;
      body.style.left = prevBodyStyle.left;
      body.style.right = prevBodyStyle.right;
      body.style.width = prevBodyStyle.width;
      body.style.overflow = prevBodyStyle.overflow;
      body.style.paddingRight = prevBodyStyle.paddingRight;
      html.style.overscrollBehavior = prevOverscroll;

      const targetTop = skipScrollRestoreRef.current ? 0 : savedScrollYRef.current;
      skipScrollRestoreRef.current = false;

      // Override global `scroll-behavior: smooth` momentarily so restoration never animates/glitches
      const prevScrollBehavior = html.style.scrollBehavior;
      html.style.scrollBehavior = 'auto';
      window.scrollTo(0, targetTop);
      requestAnimationFrame(() => {
        html.style.scrollBehavior = prevScrollBehavior;
      });
    };
  }, [isScrollLocked]);

  // Keyboard Escape handling for mobile drawer, search popover, and syllabus modal
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
        setSearchOpen(false);
        setModalCourseId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Close search popover when clicking outside
  useEffect(() => {
    if (!searchOpen) return;
    const onClick = (e: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [searchOpen]);

  useEffect(() => {
    setAboutImgFailed(false);
    setLightboxState(null);
    let cancelled = false;
    const cached = siteDataCache.get(slug);
    if (cached) {
      setSiteData(cached);
      setLoading(false);
      document.title = `${cached.institute.name} | ${cached.institute.location} — EduVista`;
    } else {
      setLoading(true);
    }
    setLoadError(null);
    fetch(`/api/public/site/${encodeURIComponent(slug)}`)
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || 'Could not load institute information.');
        return json as PublicSiteData;
      })
      .then((data) => {
        siteDataCache.set(slug, data);
        if (!cancelled) {
          setSiteData(data);
          document.title = `${data.institute.name} | ${data.institute.location} — EduVista`;
        }
      })
      .catch((err) => {
        if (!cancelled && !cached) setLoadError(err instanceof Error ? err.message : 'Unable to reach server.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  useEffect(() => {
    const onScroll = () => {
      if (isScrollLockedRef.current) return;
      setShowScrollTop(window.scrollY > 360);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const navigatePage = (page: SitePage, enquiryCourse?: string) => {
    const wasLocked = isScrollLockedRef.current;
    if (wasLocked) {
      skipScrollRestoreRef.current = true;
    }
    setActivePage(page);
    setMobileMenuOpen(false);
    setModalCourseId(null);
    setSearchOpen(false);
    setShowScrollTop(false);
    if (enquiryCourse) setSelectedEnquiryCourse(enquiryCourse);
    if (typeof window !== 'undefined') {
      const target = isOnVercelSubdomain()
        ? page === 'home'
          ? '/'
          : `/${page}`
        : page === 'home'
        ? `/${slug}`
        : `/${slug}/${page}`;
      window.history.pushState({}, '', target);
      if (!wasLocked) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
  };

  const handlePortalLogin = () => {
    if (isScrollLockedRef.current) {
      skipScrollRestoreRef.current = true;
    }
    setMobileMenuOpen(false);
    if (isOnVercelSubdomain()) {
      window.location.href = MAIN_PORTAL_URL;
      return;
    }
    onOpenErpLogin();
  };

  const instName = siteData?.institute.name || config.displayName;
  const instLocation = siteData?.institute.location || config.defaultLocation;
  const instPhone1 = PUBLIC_CONTACT.phone1;
  const instPhone2 = PUBLIC_CONTACT.phone2;
  const instEmail = PUBLIC_CONTACT.email;
  const instAddress = siteData?.institute.address || `${instLocation}, Maharashtra`;
  const academicYear = siteData?.institute.academic_year || '2026-27';
  const courses = siteData?.courses || [];
  const subjects = siteData?.subjects || [];
  const chapters = siteData?.chapters || [];
  const batches = siteData?.batches || [];
  const syllabusPdfs = siteData?.syllabus_pdfs || [];
  const faculty = siteData?.faculty || [];
  const modalCourse = modalCourseId ? courses.find((c) => c.id === modalCourseId) || null : null;

  const phone1Href = PUBLIC_CONTACT.phone1Href;
  const phone2Href = PUBLIC_CONTACT.phone2Href;
  const emailHref = PUBLIC_CONTACT.emailHref;
  const wa1Href = PUBLIC_CONTACT.whatsapp1Href;
  const wa2Href = PUBLIC_CONTACT.whatsapp2Href;

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return { courses: [], pages: [] as Array<{ key: SitePage; label: string }> };
    return {
      courses: courses.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.code.toLowerCase().includes(q) ||
          (c.exam_target || '').toLowerCase().includes(q)
      ),
      pages: NAV_ITEMS.filter((p) => p.label.toLowerCase().includes(q)),
    };
  }, [searchQuery, courses]);

  const featuresList = [
    {
      num: '01',
      icon: Target,
      title: 'Concept-First Classroom Teaching',
      body: 'Step-by-step syllabus coverage aligned with HSC Board, NCERT, and MHT-CET textbooks so students master fundamentals before speed drills.',
    },
    {
      num: '02',
      icon: Layers,
      title: 'Weekly MCQ & Subjective Testing',
      body: 'Chapter-wise MCQ assessments, numerical practice sheets, and timed full-syllabus exams evaluated digitally through EduVista.',
    },
    {
      num: '03',
      icon: ShieldCheck,
      title: 'Personal Mentoring & Attendance',
      body: 'Small-group doubt-solving sessions, regular parent updates, and live attendance records that keep every student disciplined.',
    },
    {
      num: '04',
      icon: Laptop,
      title: 'EduVista Digital LMS Portal',
      body: '24/7 access to study materials, online quiz practice, exam leaderboards, and transparent fee receipts for students and parents.',
    },
  ];

  const allPhotos = useMemo(() => getPrioritizedPhotos(slug), [slug]);

  const heroSlides = useMemo(
    () => [
      {
        src: config.heroImage,
        title: `${instName} — ${instLocation}`,
        subtitle: `Admissions Open ${academicYear} · MHT-CET (PCMB), HSC, NEET & JEE`,
        isBanner: true,
      },
      ...allPhotos.slice(0, 6).map((p) => ({
        src: p.src,
        title: p.title,
        subtitle: p.subtitle,
        isBanner: p.category === 'achievers',
      })),
    ],
    [config.heroImage, instName, instLocation, academicYear, allPhotos]
  );

  useEffect(() => {
    setHeroSlideIdx(0);
    setHeroImgFailed({});
  }, [slug]);

  useEffect(() => {
    if (heroPaused || activePage !== 'home' || heroSlides.length <= 1) return;
    const timer = window.setInterval(() => {
      setHeroSlideIdx((cur) => (cur + 1) % heroSlides.length);
    }, 5500);
    return () => window.clearInterval(timer);
  }, [heroPaused, activePage, heroSlides.length]);

  const currentHeroSlide = heroSlides[heroSlideIdx] || heroSlides[0];
  const instCode = siteData?.institute.code || config.monogram;
  const heroTagline = 'MHT-CET (PCMB) · HSC Board · NEET · JEE';

  const openSingleLightbox = (src: string, title: string, subtitle = '') => {
    const idx = allPhotos.findIndex((p) => p.src === src);
    if (idx >= 0) {
      setLightboxState({ items: allPhotos, index: idx });
      return;
    }
    setLightboxState({
      items: [
        { id: 'hero-single', src, title, subtitle: subtitle || `${instName} · ${instLocation}`, category: 'classrooms', campus: slug },
        ...allPhotos,
      ],
      index: 0,
    });
  };

  return (
    <div className="min-h-screen flex flex-col clay-canvas text-[#101B3D] w-full max-w-full">
      {/* ------------------------------------------------------------------ */}
      {/* 3-TIER INSTITUTIONAL HEADER (Matches Sahyadri Reference Layout)    */}
      {/* 1) Top Utility Bar -> 2) Branding Header -> 3) Navy Nav Bar        */}
      {/* ------------------------------------------------------------------ */}
      <header
        ref={headerRef}
        className="no-print fixed top-0 inset-x-0 lg:static z-50 w-full bg-white shadow-[0_2px_10px_rgba(16,42,107,0.06)]"
      >
        {/* TIER 1: Top Utility Bar */}
        <div className="w-full bg-[#102A6B] lg:bg-white">
          <div className="max-w-[1440px] mx-auto flex items-center justify-end">
            <div className="relative w-full lg:w-auto bg-[#102A6B] text-white px-3 sm:px-5 lg:pl-8 lg:pr-8 py-1.5 sm:py-2 flex flex-wrap items-center justify-between lg:justify-end gap-x-3 sm:gap-x-4 gap-y-1.5 text-[11px] sm:text-xs">
              {/* Slanted left edge matching reference screenshot without clipping dropdowns */}
              <span
                aria-hidden="true"
                className="hidden lg:block absolute top-0 bottom-0 -left-7 w-8 bg-[#102A6B] pointer-events-none"
                style={{ clipPath: 'polygon(100% 0, 100% 100%, 0 0)' }}
              />
              <div className="flex flex-wrap items-center gap-x-3 sm:gap-x-4 gap-y-1 min-w-0">
                <a
                  href={phone1Href}
                  className="inline-flex items-center gap-1.5 font-medium text-white/95 hover:text-[#F5B942] transition whitespace-nowrap tabular-nums"
                >
                  <Phone className="h-3 w-3 shrink-0 text-[#93C5FD]" />
                  <span>{instPhone1}</span>
                </a>
                <a
                  href={phone2Href}
                  className="inline-flex items-center gap-1.5 font-medium text-white/95 hover:text-[#F5B942] transition whitespace-nowrap tabular-nums"
                >
                  <Phone className="h-3 w-3 shrink-0 text-[#93C5FD]" />
                  <span>{instPhone2}</span>
                </a>
                <a
                  href={emailHref}
                  className="hidden sm:inline-flex items-center gap-1.5 font-medium text-white/95 hover:text-[#F5B942] transition truncate max-w-[230px] md:max-w-none"
                >
                  <Mail className="h-3 w-3 shrink-0 text-[#93C5FD]" />
                  <span>{instEmail}</span>
                </a>
              </div>

              <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                <button
                  type="button"
                  onClick={handlePortalLogin}
                  className="font-semibold text-white hover:text-[#F5B942] transition whitespace-nowrap"
                >
                  ERP
                </button>
                <span aria-hidden="true" className="hidden sm:inline text-white/35">
                  |
                </span>
                <button
                  type="button"
                  onClick={handlePortalLogin}
                  className="hidden sm:inline font-semibold text-white/95 hover:text-[#F5B942] transition whitespace-nowrap"
                >
                  Student
                </button>
                <button
                  type="button"
                  onClick={handlePortalLogin}
                  className="hidden sm:inline font-semibold text-white/95 hover:text-[#F5B942] transition whitespace-nowrap"
                >
                  Staff
                </button>

                {/* Desktop Live Search Field inside Utility Bar */}
                <div className="relative hidden lg:block ml-1" ref={searchContainerRef}>
                  <Search className="h-3.5 w-3.5 text-slate-300 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onFocus={() => setSearchOpen(true)}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setSearchOpen(true);
                    }}
                    placeholder="Search..."
                    aria-label="Search courses and pages"
                    className="h-7 w-44 xl:w-52 rounded-full bg-white/10 border border-white/25 pl-8 pr-7 text-xs text-white placeholder:text-slate-300 focus:outline-none focus:border-[#F5B942] focus:bg-white/15 transition"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear search"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-300 hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {searchOpen && searchQuery.trim() && (
                    <div className="absolute right-0 mt-2 w-80 clay-surface p-2.5 z-[60] text-[#101B3D]">
                      <div className="max-h-64 overflow-y-auto divide-y divide-slate-200/70">
                        {searchResults.courses.length === 0 && searchResults.pages.length === 0 ? (
                          <div className="px-2.5 py-3 text-xs text-[#465572]">
                            No matching courses or pages found.
                          </div>
                        ) : (
                          <>
                            {searchResults.courses.map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => navigatePage('courses')}
                                className="w-full px-2.5 py-2 text-left hover:bg-[#EDF2FA] rounded-lg transition"
                              >
                                <div className="text-xs font-semibold text-[#101B3D]">{c.name}</div>
                                <div className="text-[11px] text-[#465572]">
                                  {c.exam_target || c.code}
                                </div>
                              </button>
                            ))}
                            {searchResults.pages.map((p) => (
                              <button
                                key={p.key}
                                type="button"
                                onClick={() => navigatePage(p.key)}
                                className="w-full px-2.5 py-2 text-left text-xs font-semibold text-[#163A8F] hover:bg-[#EDF2FA] rounded-lg transition"
                              >
                                Go to {p.label} →
                              </button>
                            ))}
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* TIER 2: Main Branding Row (Logo + Full Name Left, Institute Code & Verify Portal Right) */}
        <div className="bg-white border-b border-slate-100">
          <div className="max-w-[1360px] mx-auto px-3 sm:px-6 lg:px-8 py-3 sm:py-4 flex items-center justify-between gap-3 sm:gap-5">
            <button
              type="button"
              onClick={() => navigatePage('home')}
              className="text-left min-w-0 flex-1 focus-visible:outline-2 focus-visible:outline-[#163A8F] focus-visible:outline-offset-2 rounded-xl"
              aria-label={`${instName} Home`}
            >
              <InstituteLogo
                config={config}
                name={instName}
                location={instLocation}
                uppercase
                tagline={heroTagline}
              />
            </button>

            {/* Right Institutional Info Block (Desktop / Tablet) */}
            <div className="hidden md:flex items-center gap-4 lg:gap-5 shrink-0">
              <div className="text-right">
                <div className="text-[10px] font-bold tracking-[0.12em] uppercase text-[#64748B]">
                  Institute
                </div>
                <div className="mt-0.5 text-xs lg:text-sm font-bold text-[#102A6B] whitespace-nowrap tabular-nums">
                  Code: {instCode} <span aria-hidden="true">·</span> {instLocation}
                </div>
              </div>
              <div aria-hidden="true" className="h-9 w-px bg-slate-200" />
              <button
                type="button"
                onClick={handlePortalLogin}
                className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-[#F1F5FD] hover:border-[#163A8F]/35 text-xs lg:text-sm font-semibold text-[#102A6B] shadow-[0_2px_8px_rgba(16,42,107,0.06)] transition whitespace-nowrap"
              >
                <ShieldCheck className="h-4 w-4 text-[#163A8F] shrink-0" />
                <span>Verify Portal</span>
              </button>
            </div>

            {/* Mobile Hamburger Button (44×44 min touch target) */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="lg:hidden clay-btn clay-btn-light !min-h-[44px] !h-11 !w-11 !p-0 !rounded-xl shrink-0"
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-site-menu"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

      </header>

      {/* Dynamic spacer matching fixed mobile header height so page content never jumps or overlaps */}
      <div
        className="no-print lg:hidden w-full shrink-0"
        style={mobileHeaderHeight > 0 ? { height: `${mobileHeaderHeight}px` } : undefined}
        aria-hidden="true"
      />

      {/* Mobile Menu Backdrop & Fixed Drawer rendered OUTSIDE <header> so header height never changes */}
      {mobileMenuOpen && (
        <>
          <div
            className="no-print lg:hidden fixed inset-x-0 bottom-0 bg-[#0B1430]/45 backdrop-blur-[2px] z-[45] touch-none"
            style={{ top: `${mobileHeaderHeight}px` }}
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <nav
            id="mobile-site-menu"
            aria-label="Mobile navigation"
            className="no-print lg:hidden fixed inset-x-0 z-[48] clay-drawer-enter bg-[#EEF3FA] border-t border-white/80 overflow-y-auto overscroll-contain px-4 pt-3 pb-6 shadow-2xl space-y-4"
            style={{
              top: `${mobileHeaderHeight}px`,
              maxHeight: `calc(100dvh - ${mobileHeaderHeight}px)`,
              WebkitOverflowScrolling: 'touch',
            }}
          >
              {/* Mobile Search */}
              <div className="relative">
                <Search className="h-4 w-4 text-[#465572] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search courses or pages..."
                  className="clay-input !pl-10 !pr-9"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#465572]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              {searchQuery.trim() && (
                <div className="clay-surface-sm p-2 divide-y divide-slate-200/70 max-h-48 overflow-y-auto">
                  {searchResults.courses.length === 0 && searchResults.pages.length === 0 ? (
                    <div className="px-3 py-2 text-xs text-[#465572]">No matching results found.</div>
                  ) : (
                    <>
                      {searchResults.courses.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => navigatePage('courses')}
                          className="w-full min-h-[44px] px-3 py-2 text-left text-xs font-semibold text-[#101B3D]"
                        >
                          {c.name}
                        </button>
                      ))}
                      {searchResults.pages.map((p) => (
                        <button
                          key={p.key}
                          type="button"
                          onClick={() => navigatePage(p.key)}
                          className="w-full min-h-[44px] px-3 py-2 text-left text-xs font-semibold text-[#163A8F]"
                        >
                          Go to {p.label} →
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}

              {/* 5 Real Navigation Links */}
              <div className="space-y-2">
                {NAV_ITEMS.map((item) => {
                  const isActive = activePage === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => navigatePage(item.key)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`w-full min-h-[48px] flex items-center justify-between rounded-xl px-4 py-3 text-sm font-semibold transition ${
                        isActive
                          ? 'bg-[#E08A1E] text-white shadow-md'
                          : 'clay-surface-sm text-[#102A6B]'
                      }`}
                    >
                      <span>{item.label}</span>
                      <ArrowRight className="h-4 w-4 shrink-0 opacity-85" />
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => navigatePage('admissions')}
                  className="clay-btn clay-btn-primary w-full !rounded-xl"
                >
                  <span>Apply Now</span>
                  <ArrowRight className="h-4 w-4 shrink-0" />
                </button>
              </div>

              {/* Portal Login & Direct Contact Actions */}
              <div className="pt-2 space-y-2.5 border-t border-slate-300/40">
                <button
                  type="button"
                  onClick={handlePortalLogin}
                  className="clay-btn clay-btn-gold w-full"
                >
                  <LogIn className="h-4 w-4" />
                  <span>Student / Staff ERP Login</span>
                </button>
                <div className="grid grid-cols-2 gap-2.5">
                  <a href={phone1Href} className="clay-btn clay-btn-royal w-full text-xs">
                    <Phone className="h-4 w-4" />
                    <span>{instPhone1}</span>
                  </a>
                  <a
                    href={wa1Href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="clay-btn w-full text-xs text-white"
                    style={{
                      background: 'linear-gradient(145deg, #22C55E, #15803D)',
                      boxShadow:
                        '5px 7px 14px rgba(21, 128, 61, 0.28), inset 0 2px 3px rgba(255, 255, 255, 0.3)',
                    }}
                  >
                    <MessageCircle className="h-4 w-4" />
                    <span>WhatsApp</span>
                  </a>
                  <a href={phone2Href} className="clay-btn clay-btn-royal w-full text-xs">
                    <Phone className="h-4 w-4" />
                    <span>{instPhone2}</span>
                  </a>
                  <a
                    href={wa2Href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="clay-btn w-full text-xs text-white"
                    style={{
                      background: 'linear-gradient(145deg, #22C55E, #15803D)',
                      boxShadow:
                        '5px 7px 14px rgba(21, 128, 61, 0.28), inset 0 2px 3px rgba(255, 255, 255, 0.3)',
                    }}
                  >
                    <MessageCircle className="h-4 w-4" />
                    <span>WhatsApp</span>
                  </a>
                </div>
                <a
                  href={emailHref}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-[#102A6B] hover:bg-slate-50 break-all"
                >
                  <Mail className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
                  <span>{instEmail}</span>
                </a>
                <DownloadEduVistaApp variant="compact" accentColor={config.activeTabBg} />
              </div>

              {/* Quick Campus Switcher */}
              <div className="pt-2 border-t border-slate-300/40">
                <div className="text-[11px] font-semibold text-[#465572] mb-2">EduVista Campuses</div>
                <div className="flex flex-wrap gap-2">
                  {INSTITUTE_SLUGS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => {
                        skipScrollRestoreRef.current = true;
                        setMobileMenuOpen(false);
                        onSwitchSite(s);
                      }}
                      className={`min-h-[40px] px-3 rounded-xl text-xs font-semibold transition ${
                        s === slug ? 'clay-btn-primary text-white' : 'clay-surface-sm text-[#101B3D]'
                      }`}
                    >
                      {INSTITUTE_SITE_CONFIGS[s].shortName}
                    </button>
                  ))}
                </div>
              </div>
          </nav>
        </>
      )}

      {/* TIER 3: Full-Width Solid Royal Navy Navigation Bar (Desktop, Sticky) */}
      <nav
        aria-label="Main navigation"
        className="no-print hidden lg:block sticky top-0 z-40 w-full bg-[#163A8F] border-y border-white/10 shadow-[0_6px_18px_rgba(16,42,107,0.18)]"
      >
        <div className="max-w-[1360px] mx-auto px-6 lg:px-8 flex items-center justify-between min-h-[48px]">
          <div className="flex items-center">
            {NAV_ITEMS.map((item, idx) => {
              const isActive = activePage === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => navigatePage(item.key)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`min-h-[48px] px-6 text-sm font-semibold whitespace-nowrap transition-colors border-r border-white/15 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#F5B942] ${
                    idx === 0 ? 'border-l border-white/15' : ''
                  } ${
                    isActive
                      ? 'bg-[#E08A1E] text-white'
                      : 'text-white/95 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <DownloadEduVistaApp variant="nav" />
            <button
              type="button"
              onClick={() => navigatePage('admissions')}
              className="rounded-full border border-white/40 bg-white/10 hover:bg-[#E08A1E] hover:border-[#E08A1E] text-white text-xs sm:text-sm font-semibold px-5 py-2 transition whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#F5B942]"
            >
              Apply Now
            </button>
          </div>
        </div>
      </nav>

      {/* ------------------------------------------------------------------ */}
      {/* MAIN CONTENT (5 Responsive Pages, Exact Reference Structure)       */}
      {/* ------------------------------------------------------------------ */}
      <main className="flex-1 w-full">
        {loadError && (
          <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 pt-5">
            <div className="clay-surface-sm border-amber-200 px-4 py-3 text-xs sm:text-sm text-amber-900">
              Live campus details could not be refreshed right now ({loadError}). Showing institute overview.
            </div>
          </div>
        )}

        {/* ========================= PAGE 1: HOME ========================= */}
        {activePage === 'home' && (
          <div className="space-y-12 sm:space-y-16 lg:space-y-20 pb-14 sm:pb-20">
            {/* Full-Width Background Hero with Dark Overlay & Left-Aligned Content */}
            <section
              className="relative w-full overflow-hidden bg-[#0A183A]"
              onMouseEnter={() => setHeroPaused(true)}
              onMouseLeave={() => setHeroPaused(false)}
            >
              {/* Animated Edge-to-Edge Background Slideshow */}
              <div className="absolute inset-0">
                {currentHeroSlide && !heroImgFailed[heroSlideIdx] ? (
                  <img
                    key={`${currentHeroSlide.src}-${heroSlideIdx}`}
                    src={currentHeroSlide.src}
                    alt={currentHeroSlide.title}
                    loading="eager"
                    decoding="async"
                    onError={() =>
                      setHeroImgFailed((prev) => ({ ...prev, [heroSlideIdx]: true }))
                    }
                    className={`w-full h-full object-cover object-center clay-slide-enter ${
                      heroPaused ? '' : 'clay-kenburns'
                    }`}
                  />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-[#0A183A] via-[#13317C] to-[#0D2152]" />
                )}
                {/* Rich left-to-right navy gradient overlay matching reference readability */}
                <div
                  aria-hidden="true"
                  className="absolute inset-0"
                  style={{
                    background:
                      'linear-gradient(90deg, rgba(10, 24, 58, 0.90) 0%, rgba(10, 24, 58, 0.72) 48%, rgba(10, 24, 58, 0.30) 100%)',
                  }}
                />
              </div>

              {/* Left-Aligned Hero Content (Exact Order from Reference Screenshot) */}
              <div className="relative z-10 max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-8 min-h-[450px] sm:min-h-[510px] lg:min-h-[560px] py-14 sm:py-16 lg:py-20 flex flex-col justify-center">
                <div className="max-w-3xl">
                  {/* 1. Prominent Hero CTAs + Download EduVista App Button */}
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => navigatePage('admissions')}
                      className="inline-flex items-center gap-2 min-h-[44px] rounded-full bg-white hover:bg-[#FFF7ED] text-[#102A6B] px-5 sm:px-6 py-2.5 text-xs sm:text-sm font-bold shadow-[0_8px_22px_rgba(0,0,0,0.22)] transition focus-visible:outline-2 focus-visible:outline-[#F5B942]"
                    >
                      <span>Admissions Enquiry {academicYear}</span>
                      <ArrowRight className="h-4 w-4 shrink-0" />
                    </button>
                    <button
                      type="button"
                      onClick={() => navigatePage('courses')}
                      className="inline-flex items-center gap-2 min-h-[44px] rounded-full bg-white hover:bg-[#EFF6FF] text-[#102A6B] px-5 sm:px-6 py-2.5 text-xs sm:text-sm font-bold shadow-[0_8px_22px_rgba(0,0,0,0.22)] transition focus-visible:outline-2 focus-visible:outline-[#F5B942]"
                    >
                      <span>Courses &amp; Syllabus</span>
                      <ArrowRight className="h-4 w-4 shrink-0" />
                    </button>
                    <DownloadEduVistaApp variant="hero" />
                  </div>

                  {/* 2. Large Bold Uppercase Institute Name */}
                  <h1
                    className="mt-6 sm:mt-7 font-extrabold uppercase text-white leading-[1.08] tracking-tight break-words drop-shadow-[0_2px_10px_rgba(0,0,0,0.35)]"
                    style={{
                      fontFamily: '"Plus Jakarta Sans", "Inter", sans-serif',
                      fontSize: 'clamp(1.85rem, 4.4vw, 3.55rem)',
                    }}
                  >
                    {instName}
                  </h1>

                  {/* 3. Concise Supporting Description Below */}
                  <p className="mt-4 sm:mt-5 max-w-xl text-sm sm:text-base lg:text-lg text-slate-100 leading-relaxed drop-shadow-[0_1px_6px_rgba(0,0,0,0.35)]">
                    {config.heroSubtitle}
                  </p>
                </div>

                {/* Unobtrusive Hero Slideshow Controls along the bottom edge */}
                {heroSlides.length > 1 && (
                  <div className="absolute inset-x-0 bottom-4 sm:bottom-5 max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-1.5 overflow-x-auto">
                      {heroSlides.map((s, idx) => (
                        <button
                          key={s.src}
                          type="button"
                          onClick={() => setHeroSlideIdx(idx)}
                          aria-label={`Show slide ${idx + 1}: ${s.title}`}
                          aria-current={idx === heroSlideIdx ? 'true' : undefined}
                          className={`h-2 rounded-full transition-all duration-200 shrink-0 ${
                            idx === heroSlideIdx
                              ? 'w-7 bg-[#E08A1E]'
                              : 'w-2 bg-white/50 hover:bg-white/80'
                          }`}
                        />
                      ))}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 pr-0 sm:pr-12">
                      <button
                        type="button"
                        onClick={() =>
                          setHeroSlideIdx((cur) => (cur - 1 + heroSlides.length) % heroSlides.length)
                        }
                        aria-label="Previous hero slide"
                        className="h-8 w-8 rounded-full bg-black/40 hover:bg-black/65 text-white flex items-center justify-center backdrop-blur-xs transition"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setHeroPaused((p) => !p)}
                        aria-label={heroPaused ? 'Play hero slideshow' : 'Pause hero slideshow'}
                        className="h-8 w-8 rounded-full bg-black/40 hover:bg-black/65 text-white flex items-center justify-center backdrop-blur-xs transition"
                      >
                        {heroPaused ? (
                          <Play className="h-3.5 w-3.5" />
                        ) : (
                          <Pause className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setHeroSlideIdx((cur) => (cur + 1) % heroSlides.length)
                        }
                        aria-label="Next hero slide"
                        className="h-8 w-8 rounded-full bg-black/40 hover:bg-black/65 text-white flex items-center justify-center backdrop-blur-xs transition"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                      {currentHeroSlide && !heroImgFailed[heroSlideIdx] && (
                        <button
                          type="button"
                          onClick={() =>
                            openSingleLightbox(currentHeroSlide.src, currentHeroSlide.title)
                          }
                          aria-label={`Zoom photo: ${currentHeroSlide.title}`}
                          className="h-8 w-8 rounded-full bg-black/40 hover:bg-black/65 text-white flex items-center justify-center backdrop-blur-xs transition"
                        >
                          <ZoomIn className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* 4-Column Live Campus Highlights Row */}
            <section className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 -mt-6 sm:-mt-8">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
                {[
                  {
                    value: loading ? '—' : String(courses.length),
                    label: 'Active Course Tracks',
                    sub: 'MHT-CET, HSC, NEET & JEE',
                    color: '#101B3D',
                  },
                  {
                    value: loading ? '—' : String(batches.length),
                    label: 'Campus Batches',
                    sub: `Morning & evening at ${instLocation}`,
                    color: '#2563EB',
                  },
                  {
                    value: loading ? '—' : String(faculty.length),
                    label: 'Assigned Faculty',
                    sub: 'Subject experts at campus',
                    color: '#6D5DF6',
                  },
                  {
                    value: academicYear,
                    label: 'Academic Session',
                    sub: 'Admissions enquiry open',
                    color: '#D97706',
                  },
                ].map((stat, idx) => (
                  <Reveal key={stat.label} delayMs={idx * 70}>
                    <div className="clay-surface-sm clay-surface-interactive p-4 sm:p-5 min-w-0 h-full">
                      <div
                        className="font-extrabold tabular-nums leading-tight"
                        style={{
                          color: stat.color,
                          fontSize: 'clamp(1.35rem, 2.4vw, 2rem)',
                        }}
                      >
                        {stat.value}
                      </div>
                      <div className="mt-1 text-xs sm:text-sm font-bold text-[#101B3D] leading-snug">
                        {stat.label}
                      </div>
                      <p className="mt-0.5 text-[11px] sm:text-xs text-[#465572] leading-snug">{stat.sub}</p>
                    </div>
                  </Reveal>
                ))}
              </div>
            </section>

            {/* Owner Speaks — Prof. Anil Karangle */}
            <OwnerSpeaksSection onZoom={openSingleLightbox} />

            {/* Section 2: Main Featured Campus Videos & Classroom Highlights */}
            <VideoGallerySection videos={getPrioritizedVideos(slug)} instituteName={instName} />

            {/* Section 3: Continuous Dual-Row Animated Photo Reel (All Uploaded Photos) */}
            <section className="w-full space-y-5">
              <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8">
                <Reveal>
                  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                    <div>
                      <p className="text-xs sm:text-sm font-semibold text-[#6D5DF6]">Live Campus Reel</p>
                      <h2
                        className="mt-1 font-extrabold text-[#101B3D] leading-tight"
                        style={{ fontSize: 'clamp(1.45rem, 2.8vw, 2.25rem)' }}
                      >
                        Classrooms, Seminars & Student Moments
                      </h2>
                    </div>
                    <a
                      href="#gallery-section"
                      className="clay-btn clay-btn-light self-start sm:self-auto !min-h-[40px] text-xs"
                    >
                      <Images className="h-4 w-4" />
                      <span>Browse All {allPhotos.length} Photos</span>
                    </a>
                  </div>
                </Reveal>
              </div>
              <AnimatedPhotoMarquee
                photos={allPhotos}
                onOpenPhoto={(idx) => setLightboxState({ items: allPhotos, index: idx })}
              />
            </section>

            {/* Offered Courses Section (Live from PostgreSQL) */}
            <section className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6 sm:mb-8">
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-semibold text-[#6D5DF6]">Academic Programs</p>
                  <h2
                    className="mt-1 font-extrabold text-[#101B3D] leading-tight"
                    style={{ fontSize: 'clamp(1.45rem, 2.8vw, 2.25rem)' }}
                  >
                    Courses Offered at {instName}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => navigatePage('courses')}
                  className="clay-btn clay-btn-light self-start sm:self-auto"
                >
                  <span>View Full Syllabus</span>
                  <ArrowRight className="h-4 w-4 shrink-0" />
                </button>
              </div>

              {loading ? (
                <div className="clay-surface p-10 text-center text-sm text-[#465572]">
                  Loading live courses from database...
                </div>
              ) : courses.length === 0 ? (
                <div className="clay-surface p-8 sm:p-12 text-center">
                  <div className="clay-icon-well mx-auto h-14 w-14 bg-[#EDF2FA] text-[#2563EB]">
                    <BookOpen className="h-7 w-7" />
                  </div>
                  <h3 className="mt-4 text-lg font-bold text-[#101B3D]">No courses published yet</h3>
                  <p className="mt-1.5 text-sm text-[#465572] max-w-md mx-auto">
                    The institute owner can add courses from the EduVista Portal under Courses & Batches.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 sm:gap-6">
                  {courses.map((course) => {
                    const courseSubs = subjects.filter(
                      (s) => s.course_id === course.id && !s.name.includes('/')
                    );
                    const subNamesPreview =
                      course.code.toUpperCase() === 'HSC-12'
                        ? 'PCM / PCB / PCMB streams'
                        : course.code.toUpperCase() === 'MHT-CET'
                        ? 'PCM / PCB streams'
                        : courseSubs.length > 0
                        ? `${courseSubs.length} subjects`
                        : '';
                    return (
                      <article
                        key={course.id}
                        className="clay-surface clay-surface-interactive flex flex-col p-6 min-w-0"
                      >
                        <div className="text-xs font-medium text-[#465572]">
                          <span>{course.exam_target || course.code}</span>
                          {subNamesPreview && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span>{subNamesPreview}</span>
                            </>
                          )}
                        </div>
                        <h3 className="mt-2 text-lg font-bold text-[#101B3D] leading-snug break-words">
                          {course.name}
                        </h3>
                        <p className="mt-2 text-sm text-[#465572] leading-relaxed flex-1">
                          {course.description ||
                            'Structured classroom lectures, study notes, weekly tests, and digital LMS tracking.'}
                        </p>
                        <div className="mt-5 pt-4 border-t border-slate-200/80 space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-[#465572]">Course Fee</span>
                            <span className="text-base font-mono font-bold text-[#101B3D] tabular-nums">
                              {Number(course.default_fee) > 0
                                ? `${formatINR(Number(course.default_fee))} / yr`
                                : 'Fee on enquiry'}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setModalCourseId(course.id)}
                              className="clay-btn clay-btn-light !min-h-[42px] !py-2 !px-3.5 text-xs flex-1"
                            >
                              <BookOpen className="h-3.5 w-3.5 shrink-0" />
                              <span>Syllabus &amp; Batches</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => navigatePage('admissions', course.name)}
                              className="clay-btn clay-btn-royal !min-h-[42px] !py-2 !px-4 text-xs shrink-0"
                            >
                              <span>Enquire</span>
                              <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Features & Academic Approach */}
            <section className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8">
              <div className="mb-6 sm:mb-8">
                <p className="text-xs sm:text-sm font-semibold text-[#D97706]">Why Students Choose Us</p>
                <h2
                  className="mt-1 font-extrabold text-[#101B3D] leading-tight"
                  style={{ fontSize: 'clamp(1.45rem, 2.8vw, 2.25rem)' }}
                >
                  Features & Academic Approach
                </h2>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 sm:gap-6">
                {featuresList.map((item) => {
                  const Icon = item.icon;
                  return (
                    <div key={item.num} className="clay-surface p-6 flex items-start gap-4 min-w-0">
                      <div
                        className="clay-icon-well h-12 w-12 shrink-0 text-white"
                        style={{
                          background: `linear-gradient(145deg, ${config.navBg}, ${config.utilityBg})`,
                        }}
                      >
                        <Icon className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base sm:text-lg font-bold text-[#101B3D] leading-snug">
                          {item.num}. {item.title}
                        </h3>
                        <p className="mt-1.5 text-sm text-[#465572] leading-relaxed">{item.body}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Section 6: Category-Filtered Full Photo Gallery (All 21 Uploaded Photos) */}
            <MediaGallerySection
              photos={allPhotos}
              instituteName={instName}
              onOpenLightbox={(items, index) => setLightboxState({ items, index })}
            />

            {/* Student & Teacher Digital Portal CTA Card */}
            <section className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8">
              <div className="clay-surface-navy p-6 sm:p-10 lg:p-12 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                <div className="max-w-2xl min-w-0">
                  <p className="text-xs sm:text-sm font-semibold text-[#F5B942]">Digital Learning Platform</p>
                  <h2
                    className="mt-1.5 font-extrabold text-white leading-tight"
                    style={{ fontSize: 'clamp(1.4rem, 2.8vw, 2.15rem)' }}
                  >
                    Access {instName} Student & Teacher Portal
                  </h2>
                  <p className="mt-2.5 text-sm sm:text-base text-slate-200 leading-relaxed">
                    Sign in via EduVista to check daily attendance, download study notes, attempt online examinations, review fee receipts, and practice quizzes.
                  </p>
                </div>
                <div className="shrink-0">
                  <button
                    type="button"
                    onClick={handlePortalLogin}
                    className="clay-btn clay-btn-gold w-full sm:w-auto px-7"
                  >
                    <LogIn className="h-4 w-4 shrink-0" />
                    <span>Open EduVista Login</span>
                  </button>
                </div>
              </div>
            </section>

            {/* Download EduVista Android App Banner & Installation Instructions */}
            <section className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8">
              <DownloadEduVistaApp variant="banner" accentColor={config.activeTabBg} />
            </section>

            {/* Home Admission Enquiry Form */}
            <section className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
                <div className="lg:col-span-5 clay-surface-tint p-6 sm:p-8 min-w-0">
                  <p className="text-xs font-semibold text-[#6D5DF6]">Admissions Enquiry</p>
                  <h2
                    className="mt-1.5 font-extrabold text-[#101B3D] leading-tight"
                    style={{ fontSize: 'clamp(1.4rem, 2.5vw, 2rem)' }}
                  >
                    Enquire for {academicYear} Admissions
                  </h2>
                  <p className="mt-2.5 text-sm text-[#465572] leading-relaxed">
                    Request course details, batch timings, and fee installment options at <strong className="text-[#101B3D]">{instName}</strong> ({instLocation}).
                  </p>
                  <div className="mt-6 space-y-3 text-sm text-[#24324E]">
                    <div className="flex items-start gap-2.5">
                      <MapPin className="h-4 w-4 shrink-0 mt-1 text-[#2563EB]" />
                      <span>{instAddress}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                      <Phone className="h-4 w-4 shrink-0 text-[#2563EB]" />
                      <a href={phone1Href} className="font-semibold hover:text-[#2563EB] tabular-nums">
                        {instPhone1}
                      </a>
                      <a
                        href={wa1Href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        WhatsApp
                      </a>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                      <Phone className="h-4 w-4 shrink-0 text-[#2563EB]" />
                      <a href={phone2Href} className="font-semibold hover:text-[#2563EB] tabular-nums">
                        {instPhone2}
                      </a>
                      <a
                        href={wa2Href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        WhatsApp
                      </a>
                    </div>
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Mail className="h-4 w-4 shrink-0 text-[#2563EB]" />
                      <a href={emailHref} className="font-medium hover:text-[#2563EB] break-all">
                        {instEmail}
                      </a>
                    </div>
                  </div>
                </div>
                <div className="lg:col-span-7 clay-surface p-6 sm:p-8 min-w-0">
                  <EnquiryForm
                    slug={slug}
                    config={config}
                    instituteName={instName}
                    courses={courses}
                    sourcePage="home"
                    defaultCourse={selectedEnquiryCourse}
                  />
                </div>
              </div>
            </section>

            {/* Partner Coaching Campuses */}
            <section className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8">
              <h2 className="text-lg sm:text-xl font-bold text-[#101B3D] mb-4">EduVista Partner Coaching Campuses</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5">
                {INSTITUTE_SLUGS.map((s) => {
                  const cfg = INSTITUTE_SITE_CONFIGS[s];
                  const isCurrent = s === slug;
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => onSwitchSite(s)}
                      className={`text-left p-5 min-w-0 transition ${
                        isCurrent ? 'clay-surface-tint' : 'clay-surface-sm clay-surface-interactive'
                      }`}
                    >
                      <div className="text-xs font-semibold text-[#465572]">
                        {cfg.monogram} <span aria-hidden="true">·</span> {cfg.defaultLocation}
                      </div>
                      <div className="mt-1 text-base font-bold text-[#101B3D] leading-snug">{cfg.displayName}</div>
                      <div className="mt-2 text-xs font-semibold" style={{ color: isCurrent ? '#6D5DF6' : '#2563EB' }}>
                        {isCurrent ? 'Currently viewing' : `Visit ${cfg.shortName} website →`}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        )}

        {/* ========================= PAGE 2: ABOUT US ===================== */}
        {activePage === 'about' && (
          <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 lg:py-14 space-y-12 sm:space-y-16">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
              <div className="lg:col-span-6 clay-surface p-6 sm:p-8 flex flex-col justify-center min-w-0">
                <p className="text-xs sm:text-sm font-semibold text-[#6D5DF6]">About Our Institute</p>
                <h1
                  className="mt-2 font-extrabold text-[#101B3D] leading-tight"
                  style={{ fontSize: 'clamp(1.65rem, 3.2vw, 2.5rem)' }}
                >
                  {instName}
                </h1>
                <p className="mt-4 text-sm sm:text-base text-[#465572] leading-relaxed">
                  {config.missionStatement}
                </p>
                <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4 pt-6 border-t border-slate-200/80">
                  <div className="clay-inset p-4">
                    <h2 className="text-sm font-bold text-[#101B3D]">Our Vision</h2>
                    <p className="mt-1.5 text-xs sm:text-sm text-[#465572] leading-relaxed">{config.visionStatement}</p>
                  </div>
                  <div className="clay-inset p-4">
                    <h2 className="text-sm font-bold text-[#101B3D]">Campus Location</h2>
                    <p className="mt-1.5 text-xs sm:text-sm text-[#465572] leading-relaxed">{instAddress}</p>
                  </div>
                </div>
              </div>
              <div className="lg:col-span-6 clay-media-frame min-h-[240px] flex flex-col">
                {!aboutImgFailed ? (
                  <button
                    type="button"
                    onClick={() => openSingleLightbox(config.aboutImage, `${instName} campus building`)}
                    className="relative w-full h-full overflow-hidden rounded-[16px] bg-[#0B1430] min-h-[240px]"
                    aria-label={`View ${instName} campus image`}
                  >
                    <img
                      src={config.aboutImage}
                      alt={`${instName} campus building`}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={() => setAboutImgFailed(true)}
                      className="w-full h-full aspect-[4/3] object-cover"
                    />
                  </button>
                ) : (
                  <div className="w-full h-full min-h-[240px] rounded-[16px] clay-inset flex items-center justify-center text-[#465572]">
                    <Building2 className="h-12 w-12" />
                  </div>
                )}
              </div>
            </div>

            {/* Owner Speaks — Prof. Anil Karangle */}
            <OwnerSpeaksSection onZoom={openSingleLightbox} />

            <section>
              <h2 className="text-2xl sm:text-3xl font-extrabold text-[#101B3D] mb-6">Academic Approach</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                {featuresList.map((item) => {
                  const Icon = item.icon;
                  return (
                    <div key={item.num} className="clay-surface p-5 min-w-0">
                      <div className="clay-icon-well h-11 w-11 bg-[#EDF2FA] text-[#2563EB] mb-3.5">
                        <Icon className="h-5 w-5" />
                      </div>
                      <h3 className="text-sm sm:text-base font-bold text-[#101B3D]">
                        {item.num}. {item.title}
                      </h3>
                      <p className="mt-2 text-xs sm:text-sm text-[#465572] leading-relaxed">{item.body}</p>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Live Faculty Directory */}
            <section>
              <h2 className="text-2xl sm:text-3xl font-extrabold text-[#101B3D] mb-2">Faculty Profiles</h2>
              <p className="text-sm text-[#465572] mb-6">
                Educators assigned to {instName} ({instLocation}).
              </p>
              {faculty.length === 0 ? (
                <div className="clay-surface p-8 text-center">
                  <div className="clay-icon-well mx-auto h-12 w-12 bg-[#EDF2FA] text-[#2563EB]">
                    <Users className="h-6 w-6" />
                  </div>
                  <h3 className="mt-3 text-base font-bold text-[#101B3D]">Faculty profiles will appear here</h3>
                  <p className="mt-1 text-xs sm:text-sm text-[#465572] max-w-md mx-auto">
                    Once teachers are assigned to {instLocation} in the EduVista portal, their public profiles appear here automatically.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {faculty.map((f) => (
                    <div key={f.id} className="clay-surface clay-surface-interactive p-5 min-w-0">
                      <div className="flex items-center gap-3.5">
                        <div
                          className="clay-icon-well h-12 w-12 rounded-2xl text-white font-bold text-base shrink-0"
                          style={{ background: `linear-gradient(145deg, ${config.navBg}, ${config.utilityBg})` }}
                        >
                          {f.full_name.slice(0, 1).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm sm:text-base font-bold text-[#101B3D] break-words">{f.full_name}</div>
                          <div className="text-xs text-[#465572]">
                            {f.specialization || f.qualification || 'Subject Faculty'}
                          </div>
                        </div>
                      </div>
                      {(f.qualification || f.experience_years) && (
                        <div className="mt-4 pt-3 border-t border-slate-200/80 text-xs text-[#465572] flex flex-wrap items-center justify-between gap-2">
                          <span>{f.qualification || 'Faculty'}</span>
                          {f.experience_years ? (
                            <span className="font-semibold text-[#101B3D] tabular-nums">{f.experience_years} yrs exp.</span>
                          ) : null}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Full Animated Gallery & Videos on About Page too */}
            <VideoGallerySection videos={getPrioritizedVideos(slug)} instituteName={instName} />
            <MediaGallerySection
              photos={allPhotos}
              instituteName={instName}
              onOpenLightbox={(items, index) => setLightboxState({ items, index })}
            />
          </div>
        )}

        {/* ========================= PAGE 3: ADMISSIONS =================== */}
        {activePage === 'admissions' && (
          <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 lg:py-14 space-y-8">
            <div>
              <p className="text-xs sm:text-sm font-semibold text-[#D97706]">Admissions {academicYear}</p>
              <h1
                className="mt-1 font-extrabold text-[#101B3D] leading-tight"
                style={{ fontSize: 'clamp(1.65rem, 3.2vw, 2.5rem)' }}
              >
                Admissions Enquiry — {instName}
              </h1>
              <p className="mt-2 text-sm sm:text-base text-[#465572] max-w-2xl leading-relaxed">
                Submit your details below for course guidance, batch timings, and fee installment details at our {instLocation} campus.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
              <div className="lg:col-span-8 clay-surface p-6 sm:p-8 min-w-0">
                <h2 className="text-lg sm:text-xl font-bold text-[#101B3D] mb-5">Student Enquiry Form</h2>
                <EnquiryForm
                  slug={slug}
                  config={config}
                  instituteName={instName}
                  courses={courses}
                  sourcePage="admissions"
                  defaultCourse={selectedEnquiryCourse}
                />
              </div>

              <div className="lg:col-span-4 space-y-5 min-w-0">
                <div className="clay-surface p-6">
                  <h3 className="text-base font-bold text-[#101B3D] mb-4">Admission Process</h3>
                  <ol className="space-y-3.5 text-xs sm:text-sm text-[#465572]">
                    {[
                      'Submit your online enquiry form or visit the campus office.',
                      'Discuss course tracks (MHT-CET, HSC, NEET, JEE) with faculty.',
                      'Select a suitable morning or evening batch.',
                      'Complete registration and receive EduVista portal login access.',
                    ].map((step, i) => (
                      <li key={i} className="flex items-start gap-3">
                        <span
                          className="h-6 w-6 rounded-full text-xs font-bold text-white flex items-center justify-center shrink-0 mt-0.5 tabular-nums shadow-sm"
                          style={{ background: `linear-gradient(145deg, ${config.navBg}, ${config.utilityBg})` }}
                        >
                          {i + 1}
                        </span>
                        <span className="leading-relaxed">{step}</span>
                      </li>
                    ))}
                  </ol>
                </div>

                <div className="clay-surface-tint p-6">
                  <h3 className="text-base font-bold text-[#101B3D] mb-3.5">Documents Checklist</h3>
                  <ul className="space-y-2.5 text-xs sm:text-sm text-[#24324E]">
                    {[
                      'Recent passport-size photographs (2 copies)',
                      'Previous board / school marksheet copy',
                      'Student Aadhaar / ID proof copy',
                      'Parent or guardian active mobile number',
                    ].map((doc) => (
                      <li key={doc} className="flex items-start gap-2.5">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                        <span>{doc}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ========================= PAGE 4: COURSES ====================== */}
        {activePage === 'courses' && (
          <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 lg:py-14 space-y-8 sm:space-y-10">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs sm:text-sm font-semibold text-[#6D5DF6]">Curriculum & Tracks</p>
                <h1
                  className="mt-1 font-extrabold text-[#101B3D] leading-tight"
                  style={{ fontSize: 'clamp(1.65rem, 3.2vw, 2.5rem)' }}
                >
                  Courses & Batch Schedule — {instName}
                </h1>
                <p className="mt-2 text-sm text-[#465572] max-w-2xl leading-relaxed">
                  All courses below are synced directly with the EduVista database for {instLocation}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => window.print()}
                className="no-print clay-btn clay-btn-light self-start sm:self-auto"
              >
                <Printer className="h-4 w-4" />
                <span>Print Brochure</span>
              </button>
            </div>

            {loading ? (
              <div className="clay-surface p-10 text-center text-sm text-[#465572]">Loading live courses...</div>
            ) : courses.length === 0 ? (
              <div className="clay-surface p-10 text-center">
                <div className="clay-icon-well mx-auto h-14 w-14 bg-[#EDF2FA] text-[#2563EB]">
                  <GraduationCap className="h-7 w-7" />
                </div>
                <h3 className="mt-4 text-lg font-bold text-[#101B3D]">No courses available yet</h3>
                <p className="mt-1.5 text-sm text-[#465572]">
                  Add courses in the EduVista Owner dashboard to publish them on this campus website.
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                {courses.map((course) => {
                  const isOpen = expandedCourseId === course.id;
                  return (
                    <div key={course.id} className="clay-surface overflow-hidden">
                      <div className="p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-[#465572]">
                            {course.code} <span aria-hidden="true">·</span> {course.exam_target || 'Competitive Track'}
                            {course.code.toUpperCase() === 'HSC-12' && (
                              <span> · PCM / PCB / PCMB</span>
                            )}
                            {course.code.toUpperCase() === 'MHT-CET' && (
                              <span> · PCM / PCB</span>
                            )}
                          </div>
                          <h2 className="mt-1 text-lg sm:text-xl font-bold text-[#101B3D] break-words">{course.name}</h2>
                          <p className="mt-1.5 text-sm text-[#465572] leading-relaxed">
                            {course.description ||
                              'Structured board and competitive entrance preparation with testing and mentoring.'}
                          </p>
                        </div>

                        <div className="flex flex-col sm:flex-row md:flex-col items-start sm:items-center md:items-end gap-3 shrink-0">
                          <div className="text-base sm:text-lg font-bold font-mono text-[#101B3D] tabular-nums">
                            {Number(course.default_fee) > 0 ? formatINR(Number(course.default_fee)) : 'Contact for fee'}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 no-print w-full sm:w-auto">
                            <button
                              type="button"
                              onClick={() => setExpandedCourseId(isOpen ? null : course.id)}
                              aria-expanded={isOpen}
                              className="clay-btn clay-btn-light !min-h-[44px] !py-2 !px-4 text-xs flex-1 sm:flex-none"
                            >
                              <span>{isOpen ? 'Hide Details' : 'Syllabus & Batches'}</span>
                              {isOpen ? <ChevronUp className="h-3.5 w-3.5 shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 shrink-0" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => navigatePage('admissions', course.name)}
                              className="clay-btn clay-btn-gold !min-h-[44px] !py-2 !px-4 text-xs flex-1 sm:flex-none"
                            >
                              <span>Apply</span>
                              <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                            </button>
                          </div>
                        </div>
                      </div>

                      {isOpen && (
                        <CourseSyllabusPanel
                          course={course}
                          subjects={subjects}
                          chapters={chapters}
                          batches={batches}
                          syllabusPdfs={syllabusPdfs}
                          instituteLocation={instLocation}
                          defaultAcademicYear={academicYear}
                          onClose={() => setExpandedCourseId(null)}
                          onApply={(courseName) => navigatePage('admissions', courseName)}
                          variant="inline"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ========================= PAGE 5: CONTACT & PORTAL LOGIN ======= */}
        {activePage === 'contact' && (
          <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 lg:py-14 space-y-8">
            <div>
              <p className="text-xs sm:text-sm font-semibold text-[#2563EB]">Get in Touch</p>
              <h1
                className="mt-1 font-extrabold text-[#101B3D] leading-tight"
                style={{ fontSize: 'clamp(1.65rem, 3.2vw, 2.5rem)' }}
              >
                Contact {instName}
              </h1>
              <p className="mt-2 text-sm sm:text-base text-[#465572] max-w-2xl">
                Reach our {instLocation} campus office or sign in to the EduVista Student & Teacher Portal below.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
              <div className="lg:col-span-5 space-y-5 min-w-0">
                <div className="clay-surface p-6 space-y-5">
                  <div className="flex items-start gap-3.5">
                    <div className="clay-icon-well h-11 w-11 bg-[#EDF2FA] text-[#2563EB] shrink-0">
                      <MapPin className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#465572]">Campus Address</div>
                      <div className="text-sm font-semibold text-[#101B3D] mt-0.5 leading-relaxed">{instAddress}</div>
                    </div>
                  </div>
                  <div className="flex items-start gap-3.5">
                    <div className="clay-icon-well h-11 w-11 bg-[#EDF2FA] text-[#2563EB] shrink-0">
                      <Phone className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 space-y-2">
                      <div className="text-xs font-semibold text-[#465572]">Phone &amp; WhatsApp</div>
                      <div className="flex flex-wrap items-center gap-3">
                        <a href={phone1Href} className="text-sm font-bold text-[#101B3D] hover:text-[#2563EB] tabular-nums">
                          {instPhone1}
                        </a>
                        <a
                          href={wa1Href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline"
                        >
                          <MessageCircle className="h-3.5 w-3.5" />
                          WhatsApp
                        </a>
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <a href={phone2Href} className="text-sm font-bold text-[#101B3D] hover:text-[#2563EB] tabular-nums">
                          {instPhone2}
                        </a>
                        <a
                          href={wa2Href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline"
                        >
                          <MessageCircle className="h-3.5 w-3.5" />
                          WhatsApp
                        </a>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-start gap-3.5">
                    <div className="clay-icon-well h-11 w-11 bg-[#EDF2FA] text-[#2563EB] shrink-0">
                      <Mail className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#465572]">Email</div>
                      <a
                        href={emailHref}
                        className="text-sm font-semibold text-[#101B3D] mt-0.5 hover:text-[#2563EB] break-all block"
                      >
                        {instEmail}
                      </a>
                    </div>
                  </div>
                </div>

                <DownloadEduVistaApp variant="card" accentColor={config.activeTabBg} />

                {/* Direct Student & Teacher Portal Login Card */}
                <div className="clay-surface-navy p-6 sm:p-7">
                  <div
                    className="h-12 w-12 rounded-2xl flex items-center justify-center text-[#101B3D]"
                    style={{
                      background: 'linear-gradient(145deg, #F8C65B, #E08A1E)',
                      boxShadow: '4px 6px 14px rgba(0,0,0,0.28), inset 0 2px 3px rgba(255,255,255,0.45)',
                    }}
                  >
                    <GraduationCap className="h-6 w-6" />
                  </div>
                  <h2 className="mt-4 text-lg font-bold text-white">Student & Teacher Login</h2>
                  <p className="mt-1.5 text-xs sm:text-sm text-slate-200 leading-relaxed">
                    Already enrolled or teaching at {instName}? Access attendance, notes, online exams, and fee records on the EduVista portal.
                  </p>
                  <button
                    type="button"
                    onClick={handlePortalLogin}
                    className="mt-5 clay-btn clay-btn-gold w-full"
                  >
                    <LogIn className="h-4 w-4" />
                    <span>Sign In to EduVista</span>
                  </button>
                  <p className="mt-2.5 text-[11px] text-slate-300 text-center break-all">{MAIN_PORTAL_URL}</p>
                </div>
              </div>

              <div className="lg:col-span-7 clay-surface p-6 sm:p-8 min-w-0">
                <h2 className="text-lg sm:text-xl font-bold text-[#101B3D] mb-5">Send a Message</h2>
                <EnquiryForm
                  slug={slug}
                  config={config}
                  instituteName={instName}
                  courses={courses}
                  sourcePage="contact"
                />
              </div>
            </div>
          </div>
        )}
      </main>

      {/* ------------------------------------------------------------------ */}
      {/* DEEP NAVY FOOTER (Prominent full coaching class name & branding)   */}
      {/* ------------------------------------------------------------------ */}
      <footer className="no-print bg-gradient-to-br from-[#101B3D] via-[#0E1838] to-[#0A1128] text-slate-200 mt-10 pb-20 sm:pb-6">
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-12 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-8">
          <div className="min-w-0 sm:col-span-2 lg:col-span-1">
            <InstituteLogo config={config} name={instName} location={instLocation} inverted />
            <p className="mt-4 text-xs sm:text-sm text-slate-300 leading-relaxed">{instAddress}</p>
            <div className="mt-2.5 space-y-1.5 text-xs">
              <div className="flex flex-wrap items-center gap-2.5">
                <a
                  href={phone1Href}
                  className="inline-flex items-center gap-1.5 font-semibold text-white hover:text-[#F5B942] tabular-nums"
                >
                  <Phone className="h-3.5 w-3.5 shrink-0" />
                  <span>{instPhone1}</span>
                </a>
                <a
                  href={wa1Href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-emerald-300 hover:text-emerald-200"
                >
                  <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>WhatsApp</span>
                </a>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <a
                  href={phone2Href}
                  className="inline-flex items-center gap-1.5 font-semibold text-white hover:text-[#F5B942] tabular-nums"
                >
                  <Phone className="h-3.5 w-3.5 shrink-0" />
                  <span>{instPhone2}</span>
                </a>
                <a
                  href={wa2Href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-emerald-300 hover:text-emerald-200"
                >
                  <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>WhatsApp</span>
                </a>
              </div>
              <a
                href={emailHref}
                className="inline-flex items-center gap-1.5 text-slate-200 hover:text-[#F5B942] break-all"
              >
                <Mail className="h-3.5 w-3.5 shrink-0" />
                <span>{instEmail}</span>
              </a>
            </div>
            <div className="mt-4">
              <button
                type="button"
                onClick={handlePortalLogin}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#F5B942] hover:text-amber-200 min-h-[36px]"
              >
                <LogIn className="h-3.5 w-3.5 shrink-0" />
                <span>Student / Teacher Portal →</span>
              </button>
            </div>
          </div>
          <div>
            <div className="text-xs font-bold text-white mb-3.5">Quick Links</div>
            <ul className="space-y-1.5 text-xs sm:text-sm">
              {NAV_ITEMS.map((item) => (
                <li key={item.key}>
                  <button
                    type="button"
                    onClick={() => navigatePage(item.key)}
                    className="min-h-[36px] inline-flex items-center text-slate-300 hover:text-white transition"
                  >
                    {item.label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <div className="text-xs font-bold text-white mb-3.5">Our Campuses</div>
            <ul className="space-y-1.5 text-xs sm:text-sm">
              {INSTITUTE_SLUGS.map((s) => (
                <li key={s}>
                  <a
                    href={getInstitutePublicUrl(s, useLocalLinks)}
                    onClick={(e) => {
                      e.preventDefault();
                      onSwitchSite(s);
                    }}
                    className="min-h-[36px] inline-flex items-center gap-1.5 text-slate-300 hover:text-white transition"
                  >
                    <Share2 className="h-3.5 w-3.5 opacity-75 shrink-0" />
                    <span>
                      {INSTITUTE_SITE_CONFIGS[s].displayName} ({INSTITUTE_SITE_CONFIGS[s].defaultLocation})
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <div className="flex items-center gap-2.5 mb-3">
              <img
                src={PUBLIC_EDUVISTA_ICON_PATH}
                alt="EduVista logo"
                className="h-9 w-9 rounded-lg bg-white p-0.5 object-contain shadow-sm shrink-0"
              />
              <div className="text-xs font-bold text-white">EduVista Platform</div>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed mb-3">
              Learn <span aria-hidden="true">•</span> Practice <span aria-hidden="true">•</span> Excel. Powered by EduVista – Coaching ERP + LMS.
            </p>
            <DownloadEduVistaApp variant="compact" theme="dark" accentColor={config.activeTabBg} />
            <p className="mt-2.5 text-[11px] text-slate-400 break-all">{config.subdomain}</p>
          </div>
        </div>
        <div className="border-t border-white/10 pt-5 pb-2 px-4 text-center text-[11px] sm:text-xs text-slate-300">
          © {new Date().getFullYear()} {instName}. All rights reserved.
        </div>
      </footer>

      {/* ------------------------------------------------------------------ */}
      {/* RIGHT-EDGE VERTICAL QUICK ACTIONS RAIL (Matches Reference)         */}
      {/* ------------------------------------------------------------------ */}
      <div
        className="no-print fixed right-0 top-1/2 -translate-y-1/2 z-40 hidden sm:flex flex-col rounded-l-xl overflow-hidden shadow-[0_10px_28px_rgba(16,42,107,0.3)]"
        aria-label="Quick actions"
      >
        <button
          type="button"
          onClick={() => navigatePage('admissions')}
          title="Admissions Enquiry"
          aria-label="Admissions Enquiry"
          className="h-11 w-11 bg-[#2563EB] hover:bg-[#1D4ED8] text-white flex items-center justify-center border-b border-white/15 transition"
        >
          <FileText className="h-4.5 w-4.5" />
        </button>
        <button
          type="button"
          onClick={() => navigatePage('courses')}
          title="Courses & Syllabus"
          aria-label="Courses and Syllabus"
          className="h-11 w-11 bg-[#1E3A8A] hover:bg-[#102A6B] text-white flex items-center justify-center border-b border-white/15 transition"
        >
          <BookOpen className="h-4.5 w-4.5" />
        </button>
        <button
          type="button"
          onClick={handlePortalLogin}
          title="ERP / Student Login"
          aria-label="ERP and Student Login"
          className="h-11 w-11 bg-[#E08A1E] hover:bg-[#C67614] text-white flex items-center justify-center transition"
        >
          <LogIn className="h-4.5 w-4.5" />
        </button>
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* BOTTOM-RIGHT CIRCULAR FABS (Amber Chat + Royal Blue Back-to-Top)   */}
      {/* Uses real DB phone/WhatsApp only; never invents fake numbers.      */}
      {/* ------------------------------------------------------------------ */}
      <div className="no-print fixed bottom-4 right-3 sm:bottom-5 sm:right-5 z-40 flex flex-col gap-2.5 items-center">
        <a
          href={wa1Href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Message ${instName} on WhatsApp (${instPhone1})`}
          title={`WhatsApp ${instPhone1}`}
          className="clay-fab text-white"
          style={{
            background: 'linear-gradient(145deg, #F09D2A, #D97706)',
            boxShadow:
              '0 8px 20px rgba(217, 119, 6, 0.38), inset 0 2px 3px rgba(255, 255, 255, 0.32)',
          }}
        >
          <MessageCircle className="h-5 w-5" />
        </a>
        {showScrollTop && (
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            aria-label="Scroll to top"
            title="Back to top"
            className="clay-fab text-white"
            style={{
              background: 'linear-gradient(145deg, #2563EB, #1D4ED8)',
              boxShadow:
                '0 8px 20px rgba(29, 78, 216, 0.38), inset 0 2px 3px rgba(255, 255, 255, 0.3)',
            }}
          >
            <ArrowUp className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* COURSE SYLLABUS & BATCHES MODAL (Launched from Home course cards)  */}
      {/* ------------------------------------------------------------------ */}
      {modalCourse && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${modalCourse.name} Syllabus and Batches`}
          className="no-print fixed inset-0 z-[60] flex items-center justify-center bg-[#0B1430]/55 backdrop-blur-xs p-2.5 sm:p-5 overflow-y-auto"
          onClick={() => setModalCourseId(null)}
        >
          <div
            className="clay-surface w-full max-w-4xl max-h-[90dvh] overflow-y-auto p-4 sm:p-7 my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <CourseSyllabusPanel
              course={modalCourse}
              subjects={subjects}
              chapters={chapters}
              batches={batches}
              syllabusPdfs={syllabusPdfs}
              instituteLocation={instLocation}
              defaultAcademicYear={academicYear}
              onClose={() => setModalCourseId(null)}
              onApply={(courseName) => navigatePage('admissions', courseName)}
              variant="modal"
            />
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------------ */}
      {/* TOUCH & KEYBOARD FRIENDLY CAROUSEL LIGHTBOX MODAL                  */}
      {/* ------------------------------------------------------------------ */}
      {lightboxState && (
        <MediaLightbox
          items={lightboxState.items}
          index={lightboxState.index}
          onChangeIndex={(next) => setLightboxState((prev) => (prev ? { ...prev, index: next } : null))}
          onClose={() => setLightboxState(null)}
        />
      )}
    </div>
  );
}
