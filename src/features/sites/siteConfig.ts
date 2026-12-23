export type InstituteSlug = 'excellence' | 'saraswati' | 'dsp';
export type SitePage = 'home' | 'about' | 'admissions' | 'courses' | 'contact';

export interface InstituteThemeConfig {
  slug: InstituteSlug;
  monogram: string;
  shortName: string;
  displayName: string;
  defaultLocation: string;
  subdomain: string;
  logoImage?: string;
  heroImage: string;
  aboutImage: string;
  heroHeadline: string;
  heroSubtitle: string;
  navBg: string;
  utilityBg: string;
  activeTabBg: string;
  accentText: string;
  accentBorder: string;
  badgeLabelLeft: string;
  badgeLabelRight: string;
  missionStatement: string;
  visionStatement: string;
}

export const MAIN_PORTAL_URL = 'https://eduvista-bice.vercel.app/';

export const INSTITUTE_SITE_CONFIGS: Record<InstituteSlug, InstituteThemeConfig> = {
  excellence: {
    slug: 'excellence',
    monogram: 'ECC',
    shortName: 'Excellence',
    displayName: 'Excellence Coaching Classes',
    defaultLocation: 'Galle Borgaon',
    subdomain: 'excellence.eduvista-bice.vercel.app',
    logoImage: '/assets/aistudio/excellence_logo_dd9e8321.jpeg',
    heroImage: '/assets/aistudio/excellence_hero_banner_1920x1080_754768c0.jpg',
    aboutImage: '/src/assets/images/excellence_campus_hero_1797920085868.jpg',
    heroHeadline: 'Welcome to Excellence Coaching Classes — Learn & Achieve',
    heroSubtitle:
      'Focused classroom coaching for MHT-CET (PCMB), HSC Board, NEET, and JEE with structured test series and digital student tracking.',
    navBg: '#0A4B78',
    utilityBg: '#083A5E',
    activeTabBg: '#E87A3E',
    accentText: '#0A4B78',
    accentBorder: '#0A4B78',
    badgeLabelLeft: 'MHT-CET · HSC',
    badgeLabelRight: 'NEET · JEE',
    missionStatement:
      'To build strong conceptual foundations in Physics, Chemistry, Mathematics, and Biology through disciplined classroom teaching, regular practice papers, and individual mentoring.',
    visionStatement:
      'To guide students from Galle Borgaon and nearby regions toward confident board performance and top state and national competitive exam readiness.',
  },
  saraswati: {
    slug: 'saraswati',
    monogram: 'SCC',
    shortName: 'Saraswati',
    displayName: 'Saraswati Coaching Classes',
    defaultLocation: 'Devgaon',
    subdomain: 'saraswati.eduvista-bice.vercel.app',
    heroImage: '/assets/aistudio/saraswati_hero_banner_1920x1080_13bf6cd0.jpg',
    aboutImage: '/src/assets/images/saraswati_campus_hero_1797920085881.jpg',
    heroHeadline: 'Welcome to Saraswati Coaching Classes — Knowledge & Discipline',
    heroSubtitle:
      'Structured science and competitive exam coaching for MHT-CET (PCMB), HSC Board, NEET, and JEE backed by EduVista digital learning tools.',
    navBg: '#0B5361',
    utilityBg: '#083F4A',
    activeTabBg: '#D97706',
    accentText: '#0B5361',
    accentBorder: '#0B5361',
    badgeLabelLeft: 'MHT-CET · HSC',
    badgeLabelRight: 'NEET · JEE',
    missionStatement:
      'To combine clear textbook instruction with consistent weekly evaluations so every student develops accuracy, exam confidence, and steady academic growth.',
    visionStatement:
      'To be a trusted center for quality science education in Devgaon, preparing students seamlessly for HSC Boards and entrance examinations.',
  },
  dsp: {
    slug: 'dsp',
    monogram: 'DSP',
    shortName: 'DSP',
    displayName: 'DSP Coaching Classes',
    defaultLocation: 'Khultabad',
    subdomain: 'dsp.eduvista-bice.vercel.app',
    heroImage: '/assets/aistudio/dsp_hero_banner_1920x1080_6e8b37f7.jpg',
    aboutImage: '/src/assets/images/dsp_campus_hero_1797920084009.jpg',
    heroHeadline: 'Welcome to DSP Coaching Classes — Precision & Excellence',
    heroSubtitle:
      'Dedicated preparation for MHT-CET (PCMB), HSC Board, NEET, and JEE with expert guidance, systematic notes, and live performance analytics.',
    navBg: '#153E75',
    utilityBg: '#0E2B54',
    activeTabBg: '#EA580C',
    accentText: '#153E75',
    accentBorder: '#153E75',
    badgeLabelLeft: 'MHT-CET · HSC',
    badgeLabelRight: 'NEET · JEE',
    missionStatement:
      'To empower learners through concept clarity, structured doubt-solving sessions, and real-time progress tracking shared with faculty and parents.',
    visionStatement:
      'To nurture disciplined, exam-ready students across Khultabad who excel in HSC Boards and competitive engineering and medical entrances.',
  },
};

export const INSTITUTE_SLUGS: InstituteSlug[] = ['excellence', 'saraswati', 'dsp'];

export function isInstituteSlug(value: string | null | undefined): value is InstituteSlug {
  return value === 'excellence' || value === 'saraswati' || value === 'dsp';
}

export function detectInitialRoute(): { mode: 'erp' | 'site'; slug: InstituteSlug | null; page: SitePage } {
  if (typeof window === 'undefined') return { mode: 'erp', slug: null, page: 'home' };

  const host = window.location.hostname.toLowerCase();
  const pathParts = window.location.pathname.toLowerCase().split('/').filter(Boolean);
  const params = new URLSearchParams(window.location.search);

  // Explicit portal login route always opens EduVista ERP
  if (pathParts[0] === 'login' || pathParts[0] === 'portal' || pathParts[0] === 'erp') {
    return { mode: 'erp', slug: null, page: 'home' };
  }

  // Subdomain detection (e.g. excellence.eduvista-bice.vercel.app)
  const firstLabel = host.split('.')[0];
  if (isInstituteSlug(firstLabel)) {
    const subPage = parsePageSegment(pathParts[0]);
    return { mode: 'site', slug: firstLabel, page: subPage };
  }

  // Query param detection (e.g. ?site=excellence)
  const qSite = params.get('site')?.toLowerCase();
  if (isInstituteSlug(qSite)) {
    const qPage = parsePageSegment(params.get('page'));
    return { mode: 'site', slug: qSite, page: qPage };
  }

  // Path detection (e.g. /excellence/courses)
  if (isInstituteSlug(pathParts[0])) {
    const subPage = parsePageSegment(pathParts[1]);
    return { mode: 'site', slug: pathParts[0], page: subPage };
  }

  return { mode: 'erp', slug: null, page: 'home' };
}

function parsePageSegment(seg: string | null | undefined): SitePage {
  switch ((seg || '').toLowerCase()) {
    case 'about':
    case 'about-us':
      return 'about';
    case 'admissions':
    case 'admission':
    case 'enquiry':
      return 'admissions';
    case 'courses':
    case 'programs':
    case 'academics':
      return 'courses';
    case 'contact':
    case 'login':
      return 'contact';
    default:
      return 'home';
  }
}

export function isOnVercelSubdomain(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  const firstLabel = host.split('.')[0];
  return isInstituteSlug(firstLabel) && host.includes('eduvista-bice.vercel.app');
}

export function getInstitutePublicUrl(slug: InstituteSlug, useLocalFallback: boolean): string {
  if (useLocalFallback) return `/${slug}`;
  return `https://${INSTITUTE_SITE_CONFIGS[slug].subdomain}/`;
}
