import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import { formatINR } from '../../utils/format';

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
  courses: Array<{
    id: string;
    code: string;
    name: string;
    exam_target: string | null;
    description: string | null;
    default_fee: number;
  }>;
  subjects: Array<{
    id: string;
    course_id: string | null;
    code: string | null;
    name: string;
  }>;
  chapters: Array<{
    id: string;
    subject_id: string;
    chapter_number: number;
    name: string;
  }>;
  batches: Array<{
    id: string;
    course_id: string;
    name: string;
    schedule_summary: string | null;
    capacity: number;
  }>;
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
  { key: 'about', label: 'About Us' },
  { key: 'admissions', label: 'Admissions' },
  { key: 'courses', label: 'Courses' },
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
  const [selectedEnquiryCourse, setSelectedEnquiryCourse] = useState<string>('');
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [aboutImgFailed, setAboutImgFailed] = useState(false);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(null);

  const searchContainerRef = useRef<HTMLDivElement | null>(null);

  const cachedInitial = siteDataCache.get(slug) || null;
  const [siteData, setSiteData] = useState<PublicSiteData | null>(cachedInitial);
  const [loading, setLoading] = useState(!cachedInitial);
  const [loadError, setLoadError] = useState<string | null>(null);

  const useLocalLinks = !isOnVercelSubdomain();

  useEffect(() => {
    setActivePage(initialPage);
  }, [initialPage, slug]);

  // Prevent background scrolling when mobile menu or lightbox is open
  useEffect(() => {
    if (!mobileMenuOpen && !lightboxImage) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [mobileMenuOpen, lightboxImage]);

  // Keyboard Escape handling for mobile drawer, search popover, and image lightbox
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
        setSearchOpen(false);
        setLightboxImage(null);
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
    setHeroImgFailed(false);
    setAboutImgFailed(false);
    setLightboxImage(null);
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
    const onScroll = () => setShowScrollTop(window.scrollY > 360);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const navigatePage = (page: SitePage, enquiryCourse?: string) => {
    setActivePage(page);
    setMobileMenuOpen(false);
    setSearchOpen(false);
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
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handlePortalLogin = () => {
    setMobileMenuOpen(false);
    if (isOnVercelSubdomain()) {
      window.location.href = MAIN_PORTAL_URL;
      return;
    }
    onOpenErpLogin();
  };

  const instName = siteData?.institute.name || config.displayName;
  const instLocation = siteData?.institute.location || config.defaultLocation;
  const instPhone = siteData?.institute.contact_phone || '';
  const instEmail = siteData?.institute.email || '';
  const instAddress = siteData?.institute.address || `${instLocation}, Maharashtra`;
  const academicYear = siteData?.institute.academic_year || '2026-27';
  const courses = siteData?.courses || [];
  const subjects = siteData?.subjects || [];
  const chapters = siteData?.chapters || [];
  const batches = siteData?.batches || [];
  const faculty = siteData?.faculty || [];

  const phoneHref = instPhone ? `tel:${instPhone.replace(/\s+/g, '')}` : '';
  const waDigits = instPhone ? normalizeWhatsAppDigits(instPhone) : '';
  const waHref = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(`Hello ${instName}, I would like information about admissions for ${academicYear}.`)}`
    : '';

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

  const galleryItems = [
    {
      src: config.heroImage,
      alt: `${instName} — ${instLocation} official admission banner`,
      caption: `${instName} Official Banner`,
      subtitle: `${instLocation} · Academic Year ${academicYear}`,
      failed: heroImgFailed,
      onError: () => setHeroImgFailed(true),
      aspect: 'aspect-[16/9]',
    },
    {
      src: config.aboutImage,
      alt: `${instName} campus learning environment`,
      caption: `${instLocation} Campus Showcase`,
      subtitle: 'Focused classroom learning for HSC, MHT-CET, NEET & JEE',
      failed: aboutImgFailed,
      onError: () => setAboutImgFailed(true),
      aspect: 'aspect-[16/9]',
    },
  ];

  return (
    <div className="min-h-screen flex flex-col clay-canvas text-[#101B3D] w-full max-w-full">
      {/* ------------------------------------------------------------------ */}
      {/* SINGLE STICKY CLAY HEADER (Full coaching class name always visible) */}
      {/* Never truncates with ellipsis, never hides when mobile menu opens.  */}
      {/* ------------------------------------------------------------------ */}
      <header className="no-print sticky top-0 z-50 clay-header w-full">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-5 lg:px-8 py-2.5 sm:py-3 flex items-center justify-between gap-2 sm:gap-4 min-h-[64px]">
          {/* Zone 1: Logo + FULL Coaching Class Name (always visible even at 320px) */}
          <button
            type="button"
            onClick={() => navigatePage('home')}
            className="text-left min-w-0 flex-1 lg:flex-none focus-visible:outline-2 focus-visible:outline-[#2563EB] focus-visible:outline-offset-2 rounded-xl"
            aria-label={`${instName} Home`}
          >
            <InstituteLogo config={config} name={instName} location={instLocation} />
          </button>

          {/* Zone 2: Desktop 5-page Navigation (clean tactile buttons) */}
          <nav className="hidden lg:flex items-center gap-1 xl:gap-2 shrink-0" aria-label="Main navigation">
            {NAV_ITEMS.map((item) => {
              const isActive = activePage === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => navigatePage(item.key)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`min-h-[42px] px-3.5 xl:px-4 rounded-xl text-sm font-semibold whitespace-nowrap transition-all duration-150 focus-visible:outline-2 focus-visible:outline-[#2563EB] ${
                    isActive
                      ? 'text-white shadow-md'
                      : 'text-[#24324E] hover:text-[#101B3D] hover:bg-white/75'
                  }`}
                  style={
                    isActive
                      ? {
                          background: `linear-gradient(145deg, ${config.navBg}, ${config.utilityBg})`,
                          boxShadow:
                            '4px 6px 12px rgba(16, 27, 61, 0.2), inset 0 1.5px 2px rgba(255, 255, 255, 0.25)',
                        }
                      : undefined
                  }
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Desktop Search Toggle + Primary Portal Login */}
          <div className="hidden lg:flex items-center gap-2.5 shrink-0">
            <div className="relative" ref={searchContainerRef}>
              <button
                type="button"
                onClick={() => setSearchOpen((v) => !v)}
                aria-label="Search courses and pages"
                aria-expanded={searchOpen}
                className="clay-btn clay-btn-light h-11 w-11 !p-0 !rounded-xl shrink-0"
              >
                {searchOpen ? <X className="h-4 w-4" /> : <Search className="h-4 w-4" />}
              </button>
              {searchOpen && (
                <div className="absolute right-0 mt-3 w-80 clay-surface p-3 z-50">
                  <div className="relative">
                    <Search className="h-4 w-4 text-[#465572] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      autoFocus
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search courses or pages..."
                      className="clay-input !pl-9 !pr-8 !py-2 !min-h-[42px] text-sm"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="Clear search"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#465572] hover:text-[#101B3D]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                  {searchQuery.trim() && (
                    <div className="mt-2 max-h-64 overflow-y-auto divide-y divide-slate-200/70">
                      {searchResults.courses.length === 0 && searchResults.pages.length === 0 ? (
                        <div className="px-2 py-3 text-xs text-[#465572]">No matching courses or pages found.</div>
                      ) : (
                        <>
                          {searchResults.courses.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => navigatePage('courses')}
                              className="w-full px-2.5 py-2.5 text-left hover:bg-[#EDF2FA] rounded-lg transition"
                            >
                              <div className="text-xs font-semibold text-[#101B3D]">{c.name}</div>
                              <div className="text-[11px] text-[#465572]">{c.exam_target || c.code}</div>
                            </button>
                          ))}
                          {searchResults.pages.map((p) => (
                            <button
                              key={p.key}
                              type="button"
                              onClick={() => navigatePage(p.key)}
                              className="w-full px-2.5 py-2.5 text-left text-xs font-semibold text-[#2563EB] hover:bg-[#EDF2FA] rounded-lg transition"
                            >
                              Go to {p.label} →
                            </button>
                          ))}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handlePortalLogin}
              className="clay-btn clay-btn-primary whitespace-nowrap shrink-0"
            >
              <LogIn className="h-4 w-4 shrink-0" />
              <span>ERP Login</span>
            </button>
          </div>

          {/* Mobile Hamburger Button (44×44 touch target, never pushes brand off-screen) */}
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

        {/* Mobile Slide-In Navigation Panel (keeps header & full class name visible above!) */}
        {mobileMenuOpen && (
          <>
            <div
              className="lg:hidden fixed inset-x-0 bottom-0 top-[68px] bg-[#0B1430]/40 backdrop-blur-[2px] z-40"
              onClick={() => setMobileMenuOpen(false)}
              aria-hidden="true"
            />
            <nav
              id="mobile-site-menu"
              aria-label="Mobile navigation"
              className="lg:hidden relative z-50 clay-drawer-enter bg-[#EEF3FA] border-t border-white/80 max-h-[calc(100dvh-72px)] overflow-y-auto px-4 pt-3 pb-6 shadow-2xl space-y-4"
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
                          className="w-full min-h-[44px] px-3 py-2 text-left text-xs font-semibold text-[#2563EB]"
                        >
                          Go to {p.label} →
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}

              {/* 5 Navigation Links */}
              <div className="space-y-2">
                {NAV_ITEMS.map((item) => {
                  const isActive = activePage === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => navigatePage(item.key)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`w-full min-h-[48px] flex items-center justify-between rounded-2xl px-4 py-3 text-sm font-semibold transition ${
                        isActive
                          ? 'text-white'
                          : 'clay-surface-sm text-[#101B3D]'
                      }`}
                      style={
                        isActive
                          ? {
                              background: `linear-gradient(145deg, ${config.navBg}, ${config.utilityBg})`,
                              boxShadow:
                                '5px 8px 16px rgba(16, 27, 61, 0.22), inset 0 2px 3px rgba(255, 255, 255, 0.24)',
                            }
                          : undefined
                      }
                    >
                      <span>{item.label}</span>
                      <ArrowRight className="h-4 w-4 shrink-0 opacity-85" />
                    </button>
                  );
                })}
              </div>

              {/* Portal Login & Direct Contact Actions */}
              <div className="pt-2 space-y-2.5 border-t border-slate-300/40">
                <button
                  type="button"
                  onClick={handlePortalLogin}
                  className="clay-btn clay-btn-gold w-full"
                >
                  <LogIn className="h-4 w-4" />
                  <span>Student / Teacher Login</span>
                </button>
                <div className="grid grid-cols-2 gap-2.5">
                  {phoneHref ? (
                    <a href={phoneHref} className="clay-btn clay-btn-royal w-full text-xs">
                      <Phone className="h-4 w-4" />
                      <span>Call Campus</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => navigatePage('contact')}
                      className="clay-btn clay-btn-royal w-full text-xs"
                    >
                      <Phone className="h-4 w-4" />
                      <span>Contact Office</span>
                    </button>
                  )}
                  {waHref ? (
                    <a
                      href={waHref}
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
                  ) : (
                    <button
                      type="button"
                      onClick={() => navigatePage('admissions')}
                      className="clay-btn clay-btn-light w-full text-xs"
                    >
                      <span>Enquire Now</span>
                    </button>
                  )}
                </div>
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
      </header>

      {/* ------------------------------------------------------------------ */}
      {/* MAIN CONTENT (5 Responsive Claymorphism Pages)                      */}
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
            {/* Hero Section — Prominent Coaching Class Name + Official Banner Artwork */}
            <section className="max-w-[1360px] mx-auto px-3 sm:px-6 lg:px-8 pt-6 sm:pt-10 lg:pt-12">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
                {/* Left Branding & Primary Action Card */}
                <div className="lg:col-span-5 clay-surface p-6 sm:p-8 flex flex-col justify-center min-w-0">
                  <div className="text-xs sm:text-sm font-semibold text-[#6D5DF6]">
                    Admissions Open {academicYear} <span aria-hidden="true">·</span> {instLocation}
                  </div>
                  <h1
                    className="mt-2 font-extrabold text-[#101B3D] leading-[1.12] tracking-tight break-words"
                    style={{
                      fontFamily: '"Plus Jakarta Sans", "Inter", sans-serif',
                      fontSize: 'clamp(1.65rem, 3.1vw, 2.75rem)',
                    }}
                  >
                    {instName}
                  </h1>
                  <p className="mt-3 text-sm sm:text-base text-[#465572] leading-relaxed">
                    {config.heroSubtitle}
                  </p>
                  <div className="mt-4 text-xs sm:text-sm font-semibold text-[#2563EB]">
                    MHT-CET (PCMB) <span aria-hidden="true">·</span> HSC Board <span aria-hidden="true">·</span> NEET <span aria-hidden="true">·</span> JEE
                  </div>

                  <div className="mt-6 flex flex-col sm:flex-row flex-wrap gap-3">
                    <button
                      type="button"
                      onClick={() => navigatePage('admissions')}
                      className="clay-btn clay-btn-gold w-full sm:w-auto px-6"
                    >
                      <span>Admissions Enquiry</span>
                      <ArrowRight className="h-4 w-4 shrink-0" />
                    </button>
                    <button
                      type="button"
                      onClick={handlePortalLogin}
                      className="clay-btn clay-btn-primary w-full sm:w-auto px-5"
                    >
                      <LogIn className="h-4 w-4 shrink-0" />
                      <span>Student / Teacher Login</span>
                    </button>
                  </div>

                  <div className="mt-5 pt-4 border-t border-slate-200/80 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-[#465572]">
                    {phoneHref && (
                      <a href={phoneHref} className="inline-flex items-center gap-1.5 font-semibold text-[#101B3D] hover:text-[#2563EB] min-h-[36px]">
                        <Phone className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
                        <span className="tabular-nums">{instPhone}</span>
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => navigatePage('courses')}
                      className="inline-flex items-center gap-1.5 font-semibold text-[#2563EB] hover:underline min-h-[36px]"
                    >
                      <BookOpen className="h-3.5 w-3.5 shrink-0" />
                      <span>Browse Courses & Fees</span>
                    </button>
                  </div>
                </div>

                {/* Right Official Unobstructed Banner Frame */}
                <div className="lg:col-span-7 flex flex-col min-w-0">
                  <div className="clay-media-frame h-full flex flex-col justify-center">
                    {!heroImgFailed ? (
                      <button
                        type="button"
                        onClick={() =>
                          setLightboxImage({
                            src: config.heroImage,
                            alt: `${instName} — ${instLocation} official admission banner`,
                          })
                        }
                        className="group relative block w-full overflow-hidden rounded-[14px] sm:rounded-[18px] bg-[#0B1430] focus-visible:outline-2 focus-visible:outline-[#2563EB]"
                        aria-label={`View full size banner for ${instName}`}
                      >
                        <img
                          src={config.heroImage}
                          alt={`${instName} — ${instLocation} official admission banner`}
                          loading="eager"
                          fetchPriority="high"
                          decoding="async"
                          onError={() => setHeroImgFailed(true)}
                          className="block w-full h-auto aspect-[16/9] object-contain mx-auto transition-transform duration-300 group-hover:scale-[1.015]"
                        />
                        <span className="absolute bottom-3 right-3 h-9 w-9 rounded-full bg-[#101B3D]/80 text-white flex items-center justify-center shadow-md opacity-90 group-hover:opacity-100 transition">
                          <ZoomIn className="h-4 w-4" />
                        </span>
                      </button>
                    ) : (
                      <div className="aspect-[16/9] w-full rounded-[16px] clay-surface-navy flex flex-col items-center justify-center p-6 text-center">
                        <GraduationCap className="h-12 w-12 text-[#F5B942]" />
                        <div className="mt-3 font-bold text-xl sm:text-2xl text-white">{instName}</div>
                        <div className="mt-1 text-sm text-slate-200">{instLocation} · {academicYear}</div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* 4-Column Live Campus Highlights Row */}
              <div className="mt-6 sm:mt-8 grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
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
                ].map((stat) => (
                  <div key={stat.label} className="clay-surface-sm p-4 sm:p-5 min-w-0">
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
                ))}
              </div>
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
                    const courseSubs = subjects.filter((s) => s.course_id === course.id);
                    return (
                      <article
                        key={course.id}
                        className="clay-surface clay-surface-interactive flex flex-col p-6 min-w-0"
                      >
                        <div className="text-xs font-medium text-[#465572]">
                          <span>{course.exam_target || course.code}</span>
                          {courseSubs.length > 0 && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span>{courseSubs.length} subjects</span>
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
                        <div className="mt-5 pt-4 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
                          <span className="text-sm font-mono font-bold text-[#101B3D] tabular-nums">
                            {course.default_fee > 0 ? `${formatINR(course.default_fee)} / yr` : 'Fee on enquiry'}
                          </span>
                          <button
                            type="button"
                            onClick={() => navigatePage('admissions', course.name)}
                            className="clay-btn clay-btn-royal !min-h-[40px] !py-2 !px-4 text-xs"
                          >
                            <span>Enquire</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>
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

            {/* Campus Showcase Gallery (Real Verified Local Visuals Only) */}
            <section className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8">
              <div className="mb-6 sm:mb-8">
                <p className="text-xs sm:text-sm font-semibold text-[#2563EB]">Campus Visuals</p>
                <h2
                  className="mt-1 font-extrabold text-[#101B3D] leading-tight"
                  style={{ fontSize: 'clamp(1.45rem, 2.8vw, 2.25rem)' }}
                >
                  Gallery — {instName}
                </h2>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {galleryItems.map((img) => (
                  <figure key={img.caption} className="clay-surface p-3.5 sm:p-4 min-w-0">
                    {!img.failed ? (
                      <button
                        type="button"
                        onClick={() => setLightboxImage({ src: img.src, alt: img.alt })}
                        className="group relative block w-full overflow-hidden rounded-[16px] bg-[#0B1430] focus-visible:outline-2 focus-visible:outline-[#2563EB]"
                        aria-label={`Open ${img.caption} in lightbox`}
                      >
                        <img
                          src={img.src}
                          alt={img.alt}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          onError={img.onError}
                          className={`block w-full ${img.aspect} object-cover transition-transform duration-300 group-hover:scale-[1.03]`}
                        />
                        <span className="absolute bottom-3 right-3 h-9 w-9 rounded-full bg-[#101B3D]/80 text-white flex items-center justify-center shadow-md">
                          <ZoomIn className="h-4 w-4" />
                        </span>
                      </button>
                    ) : (
                      <div className={`${img.aspect} w-full rounded-[16px] clay-inset flex flex-col items-center justify-center text-[#465572] p-4`}>
                        <Building2 className="h-10 w-10 opacity-70" />
                        <span className="mt-2 text-xs font-medium">{img.caption}</span>
                      </div>
                    )}
                    <figcaption className="mt-3 px-1">
                      <div className="text-sm font-bold text-[#101B3D]">{img.caption}</div>
                      <div className="text-xs text-[#465572] mt-0.5">{img.subtitle}</div>
                    </figcaption>
                  </figure>
                ))}
              </div>
            </section>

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
                    {phoneHref && (
                      <div className="flex items-center gap-2.5">
                        <Phone className="h-4 w-4 shrink-0 text-[#2563EB]" />
                        <a href={phoneHref} className="font-semibold hover:text-[#2563EB] tabular-nums">
                          {instPhone}
                        </a>
                      </div>
                    )}
                    {instEmail && (
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Mail className="h-4 w-4 shrink-0 text-[#2563EB]" />
                        <a href={`mailto:${instEmail}`} className="font-medium hover:text-[#2563EB] break-all">
                          {instEmail}
                        </a>
                      </div>
                    )}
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
                    onClick={() => setLightboxImage({ src: config.aboutImage, alt: `${instName} campus building` })}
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
                  const courseSubs = subjects.filter((s) => s.course_id === course.id);
                  const courseBatches = batches.filter((b) => b.course_id === course.id);
                  const isOpen = expandedCourseId === course.id;
                  return (
                    <div key={course.id} className="clay-surface overflow-hidden">
                      <div className="p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-[#465572]">
                            {course.code} <span aria-hidden="true">·</span> {course.exam_target || 'Competitive Track'}
                          </div>
                          <h2 className="mt-1 text-lg sm:text-xl font-bold text-[#101B3D] break-words">{course.name}</h2>
                          <p className="mt-1.5 text-sm text-[#465572] leading-relaxed">
                            {course.description ||
                              'Structured board and competitive entrance preparation with testing and mentoring.'}
                          </p>
                        </div>

                        <div className="flex flex-col sm:flex-row md:flex-col items-start sm:items-center md:items-end gap-3 shrink-0">
                          <div className="text-base sm:text-lg font-bold font-mono text-[#101B3D] tabular-nums">
                            {course.default_fee > 0 ? formatINR(course.default_fee) : 'Contact for fee'}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 no-print w-full sm:w-auto">
                            <button
                              type="button"
                              onClick={() => setExpandedCourseId(isOpen ? null : course.id)}
                              aria-expanded={isOpen}
                              className="clay-btn clay-btn-light !min-h-[42px] !py-2 !px-3.5 text-xs flex-1 sm:flex-none"
                            >
                              <span>{isOpen ? 'Hide Details' : 'Syllabus & Batches'}</span>
                              {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => navigatePage('admissions', course.name)}
                              className="clay-btn clay-btn-gold !min-h-[42px] !py-2 !px-4 text-xs flex-1 sm:flex-none"
                            >
                              <span>Apply</span>
                              <ArrowRight className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>

                      {isOpen && (
                        <div className="border-t border-slate-200/70 bg-[#EEF3FA]/70 p-5 sm:p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
                          <div>
                            <h3 className="text-xs font-bold text-[#465572] mb-3">Subjects Included</h3>
                            {courseSubs.length === 0 ? (
                              <p className="text-xs text-[#465572]">Subjects will be listed once configured by the institute.</p>
                            ) : (
                              <ul className="space-y-2">
                                {courseSubs.map((sub) => {
                                  const chCount = chapters.filter((ch) => ch.subject_id === sub.id).length;
                                  return (
                                    <li
                                      key={sub.id}
                                      className="clay-surface-sm flex items-center justify-between gap-2 px-4 py-2.5 text-xs sm:text-sm"
                                    >
                                      <span className="font-semibold text-[#101B3D] min-w-0 break-words">{sub.name}</span>
                                      <span className="text-[#465572] tabular-nums shrink-0">
                                        {chCount > 0 ? `${chCount} chapters` : sub.code || 'Core'}
                                      </span>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </div>
                          <div>
                            <h3 className="text-xs font-bold text-[#465572] mb-3">Batches at {instLocation}</h3>
                            {courseBatches.length === 0 ? (
                              <p className="text-xs text-[#465572]">
                                No active batches published yet. Enquire for upcoming schedules.
                              </p>
                            ) : (
                              <ul className="space-y-2">
                                {courseBatches.map((b) => (
                                  <li key={b.id} className="clay-surface-sm px-4 py-3 text-xs sm:text-sm">
                                    <div className="font-semibold text-[#101B3D]">{b.name}</div>
                                    <div className="mt-1 text-[#465572] flex items-center gap-1.5">
                                      <Clock className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
                                      <span>{b.schedule_summary || 'Schedule announced at orientation'}</span>
                                    </div>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </div>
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
                  {phoneHref && (
                    <div className="flex items-start gap-3.5">
                      <div className="clay-icon-well h-11 w-11 bg-[#EDF2FA] text-[#2563EB] shrink-0">
                        <Phone className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#465572]">Phone & WhatsApp</div>
                        <div className="flex flex-wrap items-center gap-3 mt-1">
                          <a href={phoneHref} className="text-sm font-bold text-[#101B3D] hover:text-[#2563EB] tabular-nums">
                            {instPhone}
                          </a>
                          {waHref && (
                            <a
                              href={waHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline"
                            >
                              <MessageCircle className="h-3.5 w-3.5" />
                              Chat on WhatsApp
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                  {instEmail && (
                    <div className="flex items-start gap-3.5">
                      <div className="clay-icon-well h-11 w-11 bg-[#EDF2FA] text-[#2563EB] shrink-0">
                        <Mail className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#465572]">Email</div>
                        <a
                          href={`mailto:${instEmail}`}
                          className="text-sm font-semibold text-[#101B3D] mt-0.5 hover:text-[#2563EB] break-all block"
                        >
                          {instEmail}
                        </a>
                      </div>
                    </div>
                  )}
                </div>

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
            {phoneHref && (
              <a
                href={phoneHref}
                className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-white hover:text-[#F5B942] tabular-nums"
              >
                <Phone className="h-3.5 w-3.5 shrink-0" />
                <span>{instPhone}</span>
              </a>
            )}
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
            <div className="text-xs font-bold text-white mb-3.5">EduVista Platform</div>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
              Learn <span aria-hidden="true">•</span> Practice <span aria-hidden="true">•</span> Excel. Powered by EduVista – Coaching ERP + LMS.
            </p>
            <p className="mt-3 text-[11px] text-slate-400 break-all">{config.subdomain}</p>
          </div>
        </div>
        <div className="border-t border-white/10 pt-5 pb-2 px-4 text-center text-[11px] sm:text-xs text-slate-300">
          © {new Date().getFullYear()} {instName}. All rights reserved.
        </div>
      </footer>

      {/* ------------------------------------------------------------------ */}
      {/* FLOATING WHATSAPP, CALL & SCROLL-TO-TOP BUTTONS (46px clay FABs)   */}
      {/* Uses real DB phone only; never invents fake phone numbers.          */}
      {/* ------------------------------------------------------------------ */}
      <div className="no-print fixed bottom-4 right-3 sm:bottom-5 sm:right-5 z-40 flex flex-col gap-2.5 items-center">
        {showScrollTop && (
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            aria-label="Scroll to top"
            className="clay-fab text-white"
            style={{
              background: 'linear-gradient(145deg, #1E336E, #101B3D)',
              boxShadow:
                '5px 8px 16px rgba(16, 27, 61, 0.3), inset 0 2px 3px rgba(147, 197, 253, 0.25)',
            }}
          >
            <ArrowUp className="h-5 w-5" />
          </button>
        )}
        {phoneHref ? (
          <a
            href={phoneHref}
            aria-label={`Call ${instName}`}
            title={`Call ${instPhone}`}
            className="clay-fab text-white"
            style={{
              background: 'linear-gradient(145deg, #3B82F6, #1D4ED8)',
              boxShadow:
                '5px 8px 16px rgba(37, 99, 235, 0.34), inset 0 2px 3px rgba(255, 255, 255, 0.35)',
            }}
          >
            <Phone className="h-5 w-5" />
          </a>
        ) : (
          <button
            type="button"
            onClick={() => navigatePage('contact')}
            aria-label={`Contact ${instName}`}
            title="Contact Campus"
            className="clay-fab text-white"
            style={{
              background: 'linear-gradient(145deg, #3B82F6, #1D4ED8)',
              boxShadow:
                '5px 8px 16px rgba(37, 99, 235, 0.34), inset 0 2px 3px rgba(255, 255, 255, 0.35)',
            }}
          >
            <Phone className="h-5 w-5" />
          </button>
        )}
        {waHref && (
          <a
            href={waHref}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Message ${instName} on WhatsApp`}
            title="Chat on WhatsApp"
            className="clay-fab text-white"
            style={{
              background: 'linear-gradient(145deg, #22C55E, #15803D)',
              boxShadow:
                '5px 8px 16px rgba(21, 128, 61, 0.34), inset 0 2px 3px rgba(255, 255, 255, 0.32)',
            }}
          >
            <MessageCircle className="h-5 w-5" />
          </a>
        )}
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* TOUCH-FRIENDLY IMAGE LIGHTBOX MODAL                                */}
      {/* ------------------------------------------------------------------ */}
      {lightboxImage && (
        <div
          className="no-print fixed inset-0 z-50 flex items-center justify-center bg-[#0B1430]/85 backdrop-blur-sm p-3 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImage.alt}
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="relative w-full max-w-5xl max-h-[90dvh] flex flex-col items-center"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setLightboxImage(null)}
              aria-label="Close image preview"
              className="clay-btn clay-btn-light !min-h-[44px] !h-11 !w-11 !p-0 !rounded-full self-end mb-2.5"
            >
              <X className="h-5 w-5" />
            </button>
            <img
              src={lightboxImage.src}
              alt={lightboxImage.alt}
              className="w-auto max-w-full max-h-[78dvh] rounded-2xl object-contain shadow-2xl bg-[#0B1430]"
            />
            <p className="mt-3 text-xs sm:text-sm text-slate-200 text-center">{lightboxImage.alt}</p>
          </div>
        </div>
      )}
    </div>
  );
}
