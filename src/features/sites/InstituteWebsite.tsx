import React, { useEffect, useMemo, useState } from 'react';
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
  FileText,
  GraduationCap,
  ChevronDown,
  ChevronUp,
  Clock,
  CheckCircle2,
  Building2,
  Printer,
  Share2,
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

  const cachedInitial = siteDataCache.get(slug) || null;
  const [siteData, setSiteData] = useState<PublicSiteData | null>(cachedInitial);
  const [loading, setLoading] = useState(!cachedInitial);
  const [loadError, setLoadError] = useState<string | null>(null);

  const useLocalLinks = !isOnVercelSubdomain();

  useEffect(() => {
    setActivePage(initialPage);
  }, [initialPage, slug]);

  useEffect(() => {
    setHeroImgFailed(false);
    setAboutImgFailed(false);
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
        ? page === 'home' ? '/' : `/${page}`
        : page === 'home' ? `/${slug}` : `/${slug}/${page}`;
      window.history.pushState({}, '', target);
      window.scrollTo(0, 0);
    }
  };

  const handlePortalLogin = () => {
    // When hosted on *.eduvista-bice.vercel.app subdomains, open https://eduvista-bice.vercel.app/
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

  return (
    <div className="min-h-screen flex flex-col bg-[#F5F7FA] text-slate-900">
      {/* ------------------------------------------------------------------ */}
      {/* ROW 1: TOP UTILITY BAR (Angled navy strip matching screenshot)      */}
      {/* ------------------------------------------------------------------ */}
      <div className="no-print bg-white border-b border-slate-100">
        <div className="max-w-[1440px] mx-auto flex flex-col md:flex-row md:items-center md:justify-end">
          <div className="hidden md:block flex-1" />
          <div
            className="relative flex flex-wrap items-center justify-between md:justify-end gap-x-5 gap-y-2 px-4 sm:px-6 md:pl-12 md:pr-6 py-2 text-xs text-white"
            style={{
              backgroundColor: config.utilityBg,
              clipPath: 'polygon(0 0, 100% 0, 100% 100%, 0 100%)',
            }}
          >
            {/* Desktop angled white notch */}
            <span
              className="hidden md:block absolute left-0 top-0 bottom-0 w-8 bg-white"
              style={{ clipPath: 'polygon(0 0, 100% 100%, 0 100%)' }}
              aria-hidden="true"
            />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {instPhone ? (
                <a href={`tel:${instPhone.replace(/\s+/g, '')}`} className="inline-flex items-center gap-1.5 hover:text-amber-200 transition whitespace-nowrap">
                  <Phone className="h-3.5 w-3.5 shrink-0" />
                  <span className="tabular-nums">{instPhone}</span>
                </a>
              ) : (
                <button type="button" onClick={() => navigatePage('contact')} className="inline-flex items-center gap-1.5 hover:text-amber-200 transition whitespace-nowrap">
                  <Phone className="h-3.5 w-3.5 shrink-0" />
                  <span>Contact Office</span>
                </button>
              )}
              {instEmail && (
                <a href={`mailto:${instEmail}`} className="inline-flex items-center gap-1.5 hover:text-amber-200 transition whitespace-nowrap">
                  <Mail className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate max-w-[180px]">{instEmail}</span>
                </a>
              )}
              <button
                type="button"
                onClick={handlePortalLogin}
                className="font-semibold text-white hover:text-amber-200 transition whitespace-nowrap"
              >
                ERP Login
              </button>
            </div>

            <div className="relative hidden sm:block">
              <div className="flex items-center rounded-full bg-white/15 border border-white/25 px-3 py-1 focus-within:bg-white/20">
                <Search className="h-3.5 w-3.5 text-white/80 mr-1.5 shrink-0" />
                <input
                  type="text"
                  value={searchQuery}
                  onFocus={() => setSearchOpen(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setSearchOpen(true);
                  }}
                  placeholder="Search courses..."
                  className="w-32 lg:w-44 bg-transparent text-xs text-white placeholder-white/70 outline-none"
                />
                {searchQuery && (
                  <button type="button" onClick={() => setSearchQuery('')} className="text-white/70 hover:text-white">
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              {searchOpen && searchQuery.trim() && (
                <div className="absolute right-0 mt-2 w-72 rounded-xl border border-slate-200 bg-white text-slate-800 shadow-xl z-50 overflow-hidden">
                  {searchResults.courses.length === 0 && searchResults.pages.length === 0 ? (
                    <div className="px-4 py-3 text-xs text-slate-500">No matching courses or pages found.</div>
                  ) : (
                    <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                      {searchResults.courses.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => navigatePage('courses')}
                          className="w-full px-4 py-2.5 text-left hover:bg-slate-50 transition"
                        >
                          <div className="text-xs font-semibold text-slate-900">{c.name}</div>
                          <div className="text-[11px] text-slate-500">{c.exam_target || c.code}</div>
                        </button>
                      ))}
                      {searchResults.pages.map((p) => (
                        <button
                          key={p.key}
                          type="button"
                          onClick={() => navigatePage(p.key)}
                          className="w-full px-4 py-2.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 transition"
                        >
                          Go to {p.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* ROW 2: WHITE IDENTITY HEADER BAND                                  */}
      {/* ------------------------------------------------------------------ */}
      <header className="no-print bg-white">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-5 flex items-center justify-between gap-4">
          <button type="button" onClick={() => navigatePage('home')} className="text-left min-w-0">
            <InstituteLogo config={config} name={instName} location={instLocation} />
          </button>

          {/* Right-side clean academic track highlights (no fake government seals) */}
          <div className="hidden lg:flex items-center divide-x divide-slate-200 shrink-0">
            <div className="pr-5 text-center">
              <div className="text-xs font-bold tracking-wide" style={{ color: config.navBg }}>
                {config.badgeLabelLeft}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">State Board & Entrance</div>
            </div>
            <div className="pl-5 text-center">
              <div className="text-xs font-bold tracking-wide" style={{ color: config.activeTabBg }}>
                {config.badgeLabelRight}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">National Entrance Tracks</div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="lg:hidden inline-flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 shrink-0"
            aria-label="Toggle navigation menu"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>

        {/* ------------------------------------------------------------------ */}
        {/* ROW 3: SOLID DEEP BLUE NAV BAR (Orange active tab matching image)  */}
        {/* ------------------------------------------------------------------ */}
        <nav className="sticky top-0 z-40 shadow-sm" style={{ backgroundColor: config.navBg }}>
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4 min-h-[52px]">
            {/* Desktop 5-page pipe-separated links */}
            <div className="hidden lg:flex items-center">
              {NAV_ITEMS.map((item, idx) => {
                const isActive = activePage === item.key;
                return (
                  <React.Fragment key={item.key}>
                    {idx > 0 && !isActive && activePage !== NAV_ITEMS[idx - 1].key && (
                      <span className="h-4 w-px bg-white/25" aria-hidden="true" />
                    )}
                    <button
                      type="button"
                      onClick={() => navigatePage(item.key)}
                      className="px-5 py-3.5 text-sm font-semibold text-white transition whitespace-nowrap hover:bg-white/10"
                      style={isActive ? { backgroundColor: config.activeTabBg } : undefined}
                    >
                      {item.label}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>

            {/* Compact mobile bar label */}
            <div className="lg:hidden text-sm font-semibold text-white truncate py-2">
              {NAV_ITEMS.find((i) => i.key === activePage)?.label}
            </div>

            {/* Right-aligned Login / Portal action */}
            <div className="flex items-center gap-2 shrink-0 py-1.5">
              <button
                type="button"
                onClick={handlePortalLogin}
                className="min-h-[38px] inline-flex items-center gap-1.5 rounded-full border border-white/35 bg-white/10 px-4 py-1.5 text-xs font-semibold text-white hover:bg-white hover:text-slate-900 transition whitespace-nowrap"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>Student / Teacher Login</span>
              </button>
            </div>
          </div>

          {/* Mobile Drawer Menu */}
          {mobileMenuOpen && (
            <div className="lg:hidden border-t border-white/15 px-4 py-3 space-y-1" style={{ backgroundColor: config.utilityBg }}>
              {NAV_ITEMS.map((item) => {
                const isActive = activePage === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => navigatePage(item.key)}
                    className="w-full min-h-[44px] flex items-center justify-between rounded-lg px-4 py-2.5 text-sm font-semibold text-white transition"
                    style={isActive ? { backgroundColor: config.activeTabBg } : undefined}
                  >
                    <span>{item.label}</span>
                    <ArrowRight className="h-4 w-4 opacity-80" />
                  </button>
                );
              })}
              <div className="pt-2 border-t border-white/15">
                <button
                  type="button"
                  onClick={handlePortalLogin}
                  className="w-full min-h-[44px] flex items-center justify-center gap-2 rounded-lg bg-white px-4 py-2.5 text-sm font-semibold text-slate-900"
                >
                  <LogIn className="h-4 w-4" />
                  Open EduVista Login Portal
                </button>
              </div>
            </div>
          )}
        </nav>
      </header>

      {/* ------------------------------------------------------------------ */}
      {/* MAIN CONTENT (5 Complete Responsive Pages)                         */}
      {/* ------------------------------------------------------------------ */}
      <main className="flex-1">
        {loadError && (
          <div className="max-w-[1200px] mx-auto px-4 sm:px-6 pt-6">
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
              Live campus details could not be refreshed right now ({loadError}). Showing institute overview.
            </div>
          </div>
        )}

        {/* ========================= PAGE 1: HOME ========================= */}
        {activePage === 'home' && (
          <>
            {/* Official Full-Width Hero Banner (unobstructed artwork, zero cropping) */}
            <section className="relative w-full overflow-hidden" style={{ backgroundColor: config.utilityBg }}>
              {!heroImgFailed ? (
                <div className="relative w-full max-w-[1440px] mx-auto">
                  <img
                    src={config.heroImage}
                    alt={`${instName} — ${instLocation} official admission banner`}
                    loading="eager"
                    fetchPriority="high"
                    decoding="async"
                    onError={() => setHeroImgFailed(true)}
                    className="block w-full h-auto max-h-[680px] object-contain mx-auto select-none"
                  />
                </div>
              ) : (
                <div className="max-w-[1440px] mx-auto px-6 py-20 text-center text-white">
                  <h1 className="text-3xl sm:text-5xl font-extrabold">{instName}</h1>
                  <p className="mt-3 text-base text-slate-200">{config.heroSubtitle}</p>
                </div>
              )}

              {/* Right-edge floating quick-action rail matching screenshot */}
              <div className="hidden md:flex flex-col absolute right-0 top-1/2 -translate-y-1/2 z-20 overflow-hidden rounded-l-lg shadow-lg" style={{ backgroundColor: config.navBg }}>
                <button
                  type="button"
                  onClick={() => navigatePage('contact')}
                  title="Contact Campus"
                  className="h-11 w-11 flex items-center justify-center text-white border-b border-white/15 hover:bg-white/15 transition"
                >
                  <Phone className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => navigatePage('admissions')}
                  title="Admission Enquiry"
                  className="h-11 w-11 flex items-center justify-center text-white border-b border-white/15 hover:bg-white/15 transition"
                >
                  <FileText className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => navigatePage('courses')}
                  title="View Courses"
                  className="h-11 w-11 flex items-center justify-center text-white border-b border-white/15 hover:bg-white/15 transition"
                >
                  <BookOpen className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={handlePortalLogin}
                  title="Student / Teacher Login"
                  className="h-11 w-11 flex items-center justify-center text-white hover:bg-white/15 transition"
                >
                  <LogIn className="h-4 w-4" />
                </button>
              </div>
            </section>

            {/* Primary Action Strip directly below the banner */}
            <section className="text-white border-t border-white/10" style={{ backgroundColor: config.navBg }}>
              <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="min-w-0">
                  <h1
                    className="text-lg sm:text-xl font-bold text-white leading-snug"
                    style={{ fontFamily: '"Plus Jakarta Sans", "Inter", sans-serif' }}
                  >
                    {instName} — {instLocation}
                  </h1>
                  <p className="text-xs sm:text-sm text-slate-200 mt-0.5">
                    Admissions Open {academicYear} <span aria-hidden="true">·</span> MHT-CET (PCMB) <span aria-hidden="true">·</span> HSC <span aria-hidden="true">·</span> NEET <span aria-hidden="true">·</span> JEE
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => navigatePage('admissions')}
                    className="min-h-[42px] inline-flex items-center gap-2 rounded-full bg-white px-4 sm:px-5 py-2 text-xs sm:text-sm font-semibold shadow transition hover:bg-slate-100 whitespace-nowrap"
                    style={{ color: config.navBg }}
                  >
                    <span>Admissions Enquiry</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => navigatePage('courses')}
                    className="min-h-[42px] inline-flex items-center gap-2 rounded-full border border-white/35 bg-white/10 px-4 py-2 text-xs sm:text-sm font-semibold text-white transition hover:bg-white/20 whitespace-nowrap"
                  >
                    <span>Course Brochure</span>
                  </button>
                  <button
                    type="button"
                    onClick={handlePortalLogin}
                    className="min-h-[42px] inline-flex items-center gap-2 rounded-full px-4 sm:px-5 py-2 text-xs sm:text-sm font-semibold text-white shadow transition hover:opacity-95 whitespace-nowrap"
                    style={{ backgroundColor: config.activeTabBg }}
                  >
                    <LogIn className="h-4 w-4" />
                    <span>Student / Teacher Login</span>
                  </button>
                </div>
              </div>
            </section>

            {/* Quick Campus Highlights Strip */}
            <section className="bg-white border-b border-slate-200">
              <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                <div>
                  <div className="text-2xl font-extrabold tabular-nums" style={{ color: config.navBg }}>
                    {loading ? '—' : courses.length}
                  </div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">Active Course Tracks</div>
                  <p className="mt-0.5 text-xs text-slate-500">MHT-CET, HSC Board, NEET & JEE programs.</p>
                </div>
                <div>
                  <div className="text-2xl font-extrabold tabular-nums" style={{ color: config.navBg }}>
                    {loading ? '—' : batches.length}
                  </div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">Campus Batches</div>
                  <p className="mt-0.5 text-xs text-slate-500">Scheduled morning and evening batches at {instLocation}.</p>
                </div>
                <div>
                  <div className="text-2xl font-extrabold tabular-nums" style={{ color: config.navBg }}>
                    {loading ? '—' : faculty.length}
                  </div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">Assigned Faculty</div>
                  <p className="mt-0.5 text-xs text-slate-500">Shared subject experts across EduVista campuses.</p>
                </div>
                <div>
                  <div className="text-2xl font-extrabold tabular-nums" style={{ color: config.activeTabBg }}>
                    {academicYear}
                  </div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">Academic Session</div>
                  <p className="mt-0.5 text-xs text-slate-500">Admissions enquiry open now.</p>
                </div>
              </div>
            </section>

            {/* Offered Courses Preview (Live from PostgreSQL) */}
            <section className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-16">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
                <div>
                  <p className="text-xs font-semibold tracking-wide" style={{ color: config.activeTabBg }}>
                    Academic Programs
                  </p>
                  <h2
                    className="mt-1 text-2xl sm:text-3xl font-bold text-slate-900"
                    style={{ fontFamily: '"Plus Jakarta Sans", "Inter", sans-serif' }}
                  >
                    Courses Offered at {instLocation}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => navigatePage('courses')}
                  className="inline-flex items-center gap-1.5 text-sm font-semibold hover:underline"
                  style={{ color: config.navBg }}
                >
                  <span>View full syllabus</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>

              {loading ? (
                <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
                  Loading live courses from database...
                </div>
              ) : courses.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
                  <BookOpen className="mx-auto h-8 w-8 text-slate-400" />
                  <h3 className="mt-3 text-base font-semibold text-slate-900">No courses published yet</h3>
                  <p className="mt-1 text-sm text-slate-500">
                    The institute owner can add courses from the EduVista Portal under Courses & Batches.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                  {courses.map((course) => {
                    const courseSubs = subjects.filter((s) => s.course_id === course.id);
                    return (
                      <div
                        key={course.id}
                        className="flex flex-col rounded-xl border border-slate-200 bg-white p-6 transition hover:shadow-md"
                      >
                        <div className="text-xs font-medium text-slate-500">
                          {course.exam_target || course.code}
                          {courseSubs.length > 0 && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span>{courseSubs.length} subjects</span>
                            </>
                          )}
                        </div>
                        <h3 className="mt-2 text-lg font-bold text-slate-900 leading-snug">{course.name}</h3>
                        <p className="mt-2 text-sm text-slate-600 line-clamp-3 flex-1">
                          {course.description || 'Structured classroom lectures, study notes, weekly tests, and digital LMS tracking.'}
                        </p>
                        <div className="mt-5 pt-4 border-t border-slate-100 flex items-center justify-between gap-2">
                          <span className="text-xs font-mono font-semibold text-slate-700 tabular-nums">
                            {course.default_fee > 0 ? `${formatINR(course.default_fee)} / yr` : 'Fee on enquiry'}
                          </span>
                          <button
                            type="button"
                            onClick={() => navigatePage('admissions', course.name)}
                            className="inline-flex items-center gap-1 text-xs font-semibold hover:underline"
                            style={{ color: config.activeTabBg }}
                          >
                            <span>Enquire</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Student & Teacher Digital Portal CTA Band */}
            <section style={{ backgroundColor: config.navBg }} className="text-white">
              <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-12 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                <div className="max-w-2xl">
                  <p className="text-xs font-semibold tracking-wide text-amber-300">Digital Learning Platform</p>
                  <h2
                    className="mt-1 text-2xl sm:text-3xl font-bold"
                    style={{ fontFamily: '"Plus Jakarta Sans", "Inter", sans-serif' }}
                  >
                    Access EduVista Student & Teacher Portal
                  </h2>
                  <p className="mt-2 text-sm text-slate-200 leading-relaxed">
                    Sign in to check daily attendance, download study notes, attempt online examinations, review fee receipts, and use AI-assisted quiz tools.
                  </p>
                </div>
                <div className="flex flex-wrap gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={handlePortalLogin}
                    className="min-h-[44px] inline-flex items-center gap-2 rounded-lg px-6 py-3 text-sm font-semibold text-white shadow-lg transition hover:opacity-95"
                    style={{ backgroundColor: config.activeTabBg }}
                  >
                    <LogIn className="h-4 w-4" />
                    <span>Open EduVista Login</span>
                  </button>
                </div>
              </div>
            </section>

            {/* Sister Campuses Strip */}
            <section className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-12">
              <h2 className="text-lg font-bold text-slate-900 mb-4">EduVista Partner Coaching Campuses</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {INSTITUTE_SLUGS.map((s) => {
                  const cfg = INSTITUTE_SITE_CONFIGS[s];
                  const isCurrent = s === slug;
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => onSwitchSite(s)}
                      className={`text-left rounded-xl border p-5 transition ${
                        isCurrent
                          ? 'border-blue-600 bg-blue-50/40'
                          : 'border-slate-200 bg-white hover:border-slate-300 hover:shadow-sm'
                      }`}
                    >
                      <div className="text-xs font-semibold text-slate-500">
                        {cfg.monogram} <span aria-hidden="true">·</span> {cfg.defaultLocation}
                      </div>
                      <div className="mt-1 text-base font-bold text-slate-900">{cfg.displayName}</div>
                      <div className="mt-2 text-xs font-medium" style={{ color: cfg.navBg }}>
                        {isCurrent ? 'Currently viewing' : `Visit ${cfg.shortName} website →`}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          </>
        )}

        {/* ========================= PAGE 2: ABOUT US ===================== */}
        {activePage === 'about' && (
          <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14 space-y-12">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 items-stretch">
              <div className="flex flex-col justify-center">
                <p className="text-xs font-semibold" style={{ color: config.activeTabBg }}>About Our Institute</p>
                <h1
                  className="mt-2 text-3xl sm:text-4xl font-bold text-slate-900"
                  style={{ fontFamily: '"Plus Jakarta Sans", "Inter", sans-serif' }}
                >
                  {instName}
                </h1>
                <p className="mt-4 text-sm sm:text-base text-slate-600 leading-relaxed">
                  {config.missionStatement}
                </p>
                <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4 pt-6 border-t border-slate-200">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">Our Vision</h2>
                    <p className="mt-1 text-xs sm:text-sm text-slate-600 leading-relaxed">{config.visionStatement}</p>
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">Campus Location</h2>
                    <p className="mt-1 text-xs sm:text-sm text-slate-600 leading-relaxed">{instAddress}</p>
                  </div>
                </div>
              </div>
              <div className="rounded-xl overflow-hidden border border-slate-200 bg-slate-100 min-h-[260px]">
                {!aboutImgFailed ? (
                  <img
                    src={config.aboutImage}
                    alt={`${instName} campus building`}
                    referrerPolicy="no-referrer"
                    onError={() => setAboutImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-slate-500">
                    <Building2 className="h-12 w-12" />
                  </div>
                )}
              </div>
            </div>

            <section>
              <h2 className="text-2xl font-bold text-slate-900 mb-6">Academic Approach</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                {[
                  { title: '01. Concept Clarity', body: 'Step-by-step syllabus coverage aligned with HSC Board, NCERT, and MHT-CET textbooks.' },
                  { title: '02. Regular Testing', body: 'Chapter-wise MCQ drills, numerical sheets, and timed examinations evaluated via EduVista.' },
                  { title: '03. Personal Mentoring', body: 'Small-group doubt sessions and attendance tracking to keep every learner on schedule.' },
                  { title: '04. Digital LMS', body: 'Centralized study materials, exam results, and fee records accessible anytime from home.' },
                ].map((item) => (
                  <div key={item.title} className="rounded-xl border border-slate-200 bg-white p-5">
                    <h3 className="text-sm font-bold text-slate-900">{item.title}</h3>
                    <p className="mt-2 text-xs sm:text-sm text-slate-600 leading-relaxed">{item.body}</p>
                  </div>
                ))}
              </div>
            </section>

            {/* Live Faculty Directory */}
            <section>
              <h2 className="text-2xl font-bold text-slate-900 mb-2">Faculty Directory</h2>
              <p className="text-sm text-slate-500 mb-6">Educators assigned to {instName} ({instLocation}).</p>
              {faculty.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
                  <Users className="mx-auto h-8 w-8 text-slate-400" />
                  <h3 className="mt-3 text-sm font-semibold text-slate-900">Faculty profiles will appear here</h3>
                  <p className="mt-1 text-xs text-slate-500">
                    Once teachers are assigned to {instLocation} in the EduVista portal, their public profiles appear here automatically.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {faculty.map((f) => (
                    <div key={f.id} className="rounded-xl border border-slate-200 bg-white p-5">
                      <div className="flex items-center gap-3">
                        <div
                          className="h-11 w-11 rounded-full flex items-center justify-center text-white font-bold text-sm shrink-0"
                          style={{ backgroundColor: config.navBg }}
                        >
                          {f.full_name.slice(0, 1).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-slate-900 truncate">{f.full_name}</div>
                          <div className="text-xs text-slate-500 truncate">{f.specialization || f.qualification || 'Subject Faculty'}</div>
                        </div>
                      </div>
                      {(f.qualification || f.experience_years) && (
                        <div className="mt-3 pt-3 border-t border-slate-100 text-xs text-slate-600 flex items-center justify-between">
                          <span>{f.qualification || 'Faculty'}</span>
                          {f.experience_years ? <span className="tabular-nums">{f.experience_years} yrs exp.</span> : null}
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
          <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
            <div className="mb-8">
              <p className="text-xs font-semibold" style={{ color: config.activeTabBg }}>Admissions {academicYear}</p>
              <h1
                className="mt-1 text-3xl sm:text-4xl font-bold text-slate-900"
                style={{ fontFamily: '"Plus Jakarta Sans", "Inter", sans-serif' }}
              >
                Admissions Enquiry — {instName}
              </h1>
              <p className="mt-2 text-sm sm:text-base text-slate-600 max-w-2xl">
                Submit your details below for course guidance, batch timings, and fee installment details at our {instLocation} campus.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 items-start">
              <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
                <h2 className="text-lg font-bold text-slate-900 mb-5">Student Enquiry Form</h2>
                <EnquiryForm
                  slug={slug}
                  config={config}
                  courses={courses}
                  sourcePage="admissions"
                  defaultCourse={selectedEnquiryCourse}
                />
              </div>

              <div className="space-y-5">
                <div className="rounded-xl border border-slate-200 bg-white p-6">
                  <h3 className="text-sm font-bold text-slate-900 mb-4">Admission Process</h3>
                  <ol className="space-y-3 text-xs sm:text-sm text-slate-600">
                    {[
                      'Submit your online enquiry form or visit the campus office.',
                      'Discuss course tracks (MHT-CET, HSC, NEET, JEE) with faculty.',
                      'Select a suitable morning or evening batch.',
                      'Complete registration and receive EduVista portal login access.',
                    ].map((step, i) => (
                      <li key={i} className="flex items-start gap-2.5">
                        <span
                          className="h-5 w-5 rounded-full text-[11px] font-bold text-white flex items-center justify-center shrink-0 mt-0.5 tabular-nums"
                          style={{ backgroundColor: config.navBg }}
                        >
                          {i + 1}
                        </span>
                        <span>{step}</span>
                      </li>
                    ))}
                  </ol>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-6">
                  <h3 className="text-sm font-bold text-slate-900 mb-3">Documents Checklist</h3>
                  <ul className="space-y-2 text-xs sm:text-sm text-slate-600">
                    {[
                      'Recent passport-size photographs (2 copies)',
                      'Previous board / school marksheet copy',
                      'Student Aadhaar / ID proof copy',
                      'Parent or guardian active mobile number',
                    ].map((doc) => (
                      <li key={doc} className="flex items-start gap-2">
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
          <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14 space-y-10">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div>
                <p className="text-xs font-semibold" style={{ color: config.activeTabBg }}>Curriculum & Tracks</p>
                <h1
                  className="mt-1 text-3xl sm:text-4xl font-bold text-slate-900"
                  style={{ fontFamily: '"Plus Jakarta Sans", "Inter", sans-serif' }}
                >
                  Courses & Batch Schedule
                </h1>
                <p className="mt-2 text-sm text-slate-600 max-w-2xl">
                  All courses below are synced directly with the EduVista database for {instName}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => window.print()}
                className="no-print min-h-[42px] inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 self-start sm:self-auto"
              >
                <Printer className="h-4 w-4" />
                <span>Print Brochure</span>
              </button>
            </div>

            {loading ? (
              <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
                Loading live courses...
              </div>
            ) : courses.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
                <GraduationCap className="mx-auto h-9 w-9 text-slate-400" />
                <h3 className="mt-3 text-base font-semibold text-slate-900">No courses available yet</h3>
                <p className="mt-1 text-sm text-slate-500">
                  Add courses in the EduVista Owner dashboard to publish them on this campus website.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {courses.map((course) => {
                  const courseSubs = subjects.filter((s) => s.course_id === course.id);
                  const courseBatches = batches.filter((b) => b.course_id === course.id);
                  const isOpen = expandedCourseId === course.id;
                  return (
                    <div key={course.id} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                      <div className="p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-slate-500">
                            {course.code} <span aria-hidden="true">·</span> {course.exam_target || 'Competitive Track'}
                          </div>
                          <h2 className="mt-1 text-xl font-bold text-slate-900">{course.name}</h2>
                          <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                            {course.description || 'Structured board and competitive entrance preparation with testing and mentoring.'}
                          </p>
                        </div>

                        <div className="flex flex-col sm:flex-row md:flex-col items-start sm:items-center md:items-end gap-3 shrink-0">
                          <div className="text-base font-bold font-mono text-slate-900 tabular-nums">
                            {course.default_fee > 0 ? formatINR(course.default_fee) : 'Contact for fee'}
                          </div>
                          <div className="flex items-center gap-2 no-print">
                            <button
                              type="button"
                              onClick={() => setExpandedCourseId(isOpen ? null : course.id)}
                              className="min-h-[38px] inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              <span>{isOpen ? 'Hide Details' : 'Syllabus & Batches'}</span>
                              {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => navigatePage('admissions', course.name)}
                              className="min-h-[38px] inline-flex items-center gap-1 rounded-lg px-4 py-1.5 text-xs font-semibold text-white transition hover:opacity-90"
                              style={{ backgroundColor: config.activeTabBg }}
                            >
                              <span>Apply</span>
                              <ArrowRight className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>

                      {isOpen && (
                        <div className="border-t border-slate-100 bg-slate-50/70 p-5 sm:p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
                          <div>
                            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">Subjects Included</h3>
                            {courseSubs.length === 0 ? (
                              <p className="text-xs text-slate-500">Subjects will be listed once configured by the institute.</p>
                            ) : (
                              <ul className="space-y-2">
                                {courseSubs.map((sub) => {
                                  const chCount = chapters.filter((ch) => ch.subject_id === sub.id).length;
                                  return (
                                    <li key={sub.id} className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs">
                                      <span className="font-semibold text-slate-800">{sub.name}</span>
                                      <span className="text-slate-500 tabular-nums">
                                        {chCount > 0 ? `${chCount} chapters` : sub.code || 'Core'}
                                      </span>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </div>
                          <div>
                            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
                              Batches at {instLocation}
                            </h3>
                            {courseBatches.length === 0 ? (
                              <p className="text-xs text-slate-500">No active batches published yet. Enquire for upcoming schedules.</p>
                            ) : (
                              <ul className="space-y-2">
                                {courseBatches.map((b) => (
                                  <li key={b.id} className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs">
                                    <div className="font-semibold text-slate-900">{b.name}</div>
                                    <div className="mt-0.5 text-slate-500 flex items-center gap-1.5">
                                      <Clock className="h-3 w-3 shrink-0" />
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
          <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14 space-y-10">
            <div>
              <p className="text-xs font-semibold" style={{ color: config.activeTabBg }}>Get in Touch</p>
              <h1
                className="mt-1 text-3xl sm:text-4xl font-bold text-slate-900"
                style={{ fontFamily: '"Plus Jakarta Sans", "Inter", sans-serif' }}
              >
                Contact {instName}
              </h1>
              <p className="mt-2 text-sm text-slate-600">
                Reach our {instLocation} office or sign in to the EduVista Student & Teacher Portal below.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 items-start">
              <div className="space-y-5">
                <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
                  <div className="flex items-start gap-3">
                    <MapPin className="h-5 w-5 shrink-0 mt-0.5" style={{ color: config.navBg }} />
                    <div>
                      <div className="text-xs font-semibold text-slate-500">Campus Address</div>
                      <div className="text-sm font-medium text-slate-900 mt-0.5">{instAddress}</div>
                    </div>
                  </div>
                  {instPhone && (
                    <div className="flex items-start gap-3">
                      <Phone className="h-5 w-5 shrink-0 mt-0.5" style={{ color: config.navBg }} />
                      <div>
                        <div className="text-xs font-semibold text-slate-500">Phone</div>
                        <a href={`tel:${instPhone.replace(/\s+/g, '')}`} className="text-sm font-medium text-slate-900 mt-0.5 hover:underline tabular-nums">
                          {instPhone}
                        </a>
                      </div>
                    </div>
                  )}
                  {instEmail && (
                    <div className="flex items-start gap-3">
                      <Mail className="h-5 w-5 shrink-0 mt-0.5" style={{ color: config.navBg }} />
                      <div>
                        <div className="text-xs font-semibold text-slate-500">Email</div>
                        <a href={`mailto:${instEmail}`} className="text-sm font-medium text-slate-900 mt-0.5 hover:underline break-all">
                          {instEmail}
                        </a>
                      </div>
                    </div>
                  )}
                </div>

                {/* Direct Student & Teacher Portal Login Card */}
                <div className="rounded-xl p-6 text-white shadow-md" style={{ backgroundColor: config.navBg }}>
                  <GraduationCap className="h-7 w-7 text-amber-300" />
                  <h2 className="mt-3 text-lg font-bold">Student & Teacher Login</h2>
                  <p className="mt-1.5 text-xs text-slate-200 leading-relaxed">
                    Already enrolled or teaching at {instName}? Access attendance, notes, online exams, and fee records on the main EduVista portal.
                  </p>
                  <button
                    type="button"
                    onClick={handlePortalLogin}
                    className="mt-4 w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold text-white transition hover:opacity-95"
                    style={{ backgroundColor: config.activeTabBg }}
                  >
                    <LogIn className="h-4 w-4" />
                    <span>Sign In to EduVista</span>
                  </button>
                  <p className="mt-2 text-[11px] text-slate-300 text-center break-all">
                    {MAIN_PORTAL_URL}
                  </p>
                </div>
              </div>

              <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
                <h2 className="text-lg font-bold text-slate-900 mb-5">Send a Message</h2>
                <EnquiryForm
                  slug={slug}
                  config={config}
                  courses={courses}
                  sourcePage="contact"
                />
              </div>
            </div>
          </div>
        )}
      </main>

      {/* ------------------------------------------------------------------ */}
      {/* QUIET INSTITUTIONAL FOOTER                                         */}
      {/* ------------------------------------------------------------------ */}
      <footer className="no-print text-slate-200" style={{ backgroundColor: config.utilityBg }}>
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-8">
          <div>
            <div className="text-base font-bold text-white">{instName}</div>
            <p className="mt-2 text-xs text-slate-300 leading-relaxed">{instAddress}</p>
            <button
              type="button"
              onClick={handlePortalLogin}
              className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300 hover:text-amber-200"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>Student / Teacher Portal →</span>
            </button>
          </div>
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-white/90 mb-3">Quick Links</div>
            <ul className="space-y-2 text-xs">
              {NAV_ITEMS.map((item) => (
                <li key={item.key}>
                  <button type="button" onClick={() => navigatePage(item.key)} className="hover:text-white transition">
                    {item.label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-white/90 mb-3">Our Campuses</div>
            <ul className="space-y-2 text-xs">
              {INSTITUTE_SLUGS.map((s) => (
                <li key={s}>
                  <a
                    href={getInstitutePublicUrl(s, useLocalLinks)}
                    onClick={(e) => {
                      e.preventDefault();
                      onSwitchSite(s);
                    }}
                    className="inline-flex items-center gap-1.5 hover:text-white transition"
                  >
                    <Share2 className="h-3 w-3 opacity-70" />
                    <span>{INSTITUTE_SITE_CONFIGS[s].shortName} — {INSTITUTE_SITE_CONFIGS[s].defaultLocation}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-white/90 mb-3">EduVista Platform</div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Learn <span aria-hidden="true">•</span> Practice <span aria-hidden="true">•</span> Excel. Powered by EduVista – Coaching ERP + LMS.
            </p>
            <p className="mt-3 text-[11px] text-slate-400">
              {config.subdomain}
            </p>
          </div>
        </div>
        <div className="border-t border-white/10 py-4 px-4 text-center text-[11px] text-slate-300">
          © {new Date().getFullYear()} {instName}. All rights reserved.
        </div>
      </footer>

      {/* Scroll to Top button matching bottom-right of screenshot */}
      {showScrollTop && (
        <button
          type="button"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          aria-label="Scroll to top"
          className="no-print fixed bottom-5 right-5 z-40 h-11 w-11 rounded-full text-white shadow-lg flex items-center justify-center transition hover:opacity-90"
          style={{ backgroundColor: config.navBg }}
        >
          <ArrowUp className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
