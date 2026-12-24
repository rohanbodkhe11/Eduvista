import type { InstituteSlug } from './siteConfig';

export type MediaCategory = 'all' | 'classrooms' | 'events' | 'achievers' | 'tours';

export interface SitePhotoItem {
  id: string;
  src: string;
  title: string;
  subtitle: string;
  category: Exclude<MediaCategory, 'all'>;
  campus: InstituteSlug | 'shared';
}

export interface SiteVideoItem {
  id: string;
  src: string;
  title: string;
  subtitle: string;
  poster?: string;
  campus?: InstituteSlug | 'shared';
  featured?: boolean;
  badge?: string;
}

export const UPLOADED_VIDEOS: SiteVideoItem[] = [
  {
    id: 'vid-excellence-campus-tour',
    src: '/assets/aistudio/WhatsApp_Video_2026-12-22_at_9.00.53_PM_8d89bfd0.mp4',
    title: 'Excellence Coaching Classes — Campus & Live Lectures',
    subtitle: 'Full walkthrough featuring Physics, Mathematics & Chemistry classroom sessions led by Prof. Anil Karangle.',
    poster: '/assets/aistudio/borgaon_548ecaab.jpeg',
    campus: 'excellence',
    featured: true,
    badge: 'Main Campus Film',
  },
  {
    id: 'vid-saraswati-campus-highlight',
    src: '/assets/aistudio/WhatsApp_Video_2026-12-22_at_6.23.24_PM_c37a04a0.mp4',
    title: 'Saraswati Coaching Classes — Admissions & Classroom Highlights',
    subtitle: '8th–12th Science, NEET, JEE & MHT-CET classes at Deogaon Rangari — live lectures and student moments.',
    poster: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.23.22_PM_eaafb0ea.jpeg',
    campus: 'saraswati',
    featured: true,
    badge: 'Main Highlight',
  },
  {
    id: 'vid-classroom-cheer',
    src: '/assets/aistudio/WhatsApp_Video_2026-12-22_at_6.23.05_PM_bf3337fe.mp4',
    title: 'Classroom Spirit & Student Batch',
    subtitle: 'Full science batch celebrating together inside our classroom.',
    poster: '/assets/aistudio/borgaon_548ecaab.jpeg',
    campus: 'shared',
    featured: false,
  },
  {
    id: 'vid-counselling',
    src: '/assets/aistudio/WhatsApp_Video_2026-12-22_at_6.34.20_PM_63256678.mp4',
    title: 'Personal Academic Counselling Session',
    subtitle: 'Dedicated one-to-one faculty mentoring and student study planning.',
    poster: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.23.08_PM_a6bb6a52.jpeg',
    campus: 'shared',
    featured: false,
  },
];

export const UPLOADED_PHOTOS: SitePhotoItem[] = [
  // Classrooms & Digital Teaching
  {
    id: 'cls-smart-board',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.23.08_PM_a6bb6a52.jpeg',
    title: 'Digital Projector Chemistry Lecture',
    subtitle: 'Visual teaching on Coordination Compounds using smart projector board.',
    category: 'classrooms',
    campus: 'excellence',
  },
  {
    id: 'cls-excellence-borgaon',
    src: '/assets/aistudio/borgaon_548ecaab.jpeg',
    title: 'Excellence Interactive Classroom',
    subtitle: 'Faculty guiding HSC, MHT-CET & NEET students at Galle Borgaon.',
    category: 'classrooms',
    campus: 'excellence',
  },
  {
    id: 'cls-excellence-session',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.23.41_PM_404e7a8b.jpeg',
    title: 'Concept Clarity & Problem Solving',
    subtitle: 'Live classroom discussion for 11th & 12th Science batches.',
    category: 'classrooms',
    campus: 'excellence',
  },
  {
    id: 'cls-excellence-test-1',
    src: '/assets/aistudio/galle_7b7eaa12.jpeg',
    title: 'Weekly Practice Test Session',
    subtitle: 'Disciplined classroom exam preparation at Excellence Coaching Classes.',
    category: 'classrooms',
    campus: 'excellence',
  },
  {
    id: 'cls-excellence-test-2',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.15.08_PM_dd1ed8eb.jpeg',
    title: 'Focused Written Evaluation',
    subtitle: 'Students completing timed board & competitive exam sheets.',
    category: 'classrooms',
    campus: 'excellence',
  },
  {
    id: 'cls-saraswati-devgaon',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.23.22_PM_eaafb0ea.jpeg',
    title: 'Saraswati Coaching Classroom',
    subtitle: 'Active batch learning and supervised test session at Devgaon Rangari.',
    category: 'classrooms',
    campus: 'saraswati',
  },

  // Achievers Poster (Real Published Results)
  {
    id: 'ach-saraswati-doctors',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.23.44_PM_3ded2994.jpeg',
    title: 'Our Medical Achievers — Pride of Saraswati',
    subtitle: 'Successful students pursuing BAMS & BHMS at reputed medical colleges.',
    category: 'achievers',
    campus: 'saraswati',
  },

  // Seminars, Parent Meetings & Felicitation Events
  {
    id: 'evt-seminar-hall',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.21.58_PM_20af800b.jpeg',
    title: 'Parents & Students Guidance Seminar',
    subtitle: 'Academic planning session connecting parents, students, and faculty.',
    category: 'events',
    campus: 'shared',
  },
  {
    id: 'evt-seminar-address',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.22.01_PM_be151f59.jpeg',
    title: 'Keynote Address to Parents',
    subtitle: 'Transparent communication on exam roadmap and student progress.',
    category: 'events',
    campus: 'shared',
  },
  {
    id: 'evt-annual-pavilion',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_7.24.23_PM_7a683bed.jpeg',
    title: 'Annual Student & Parent Gathering',
    subtitle: 'Large community seminar celebrating dedication and learning.',
    category: 'events',
    campus: 'shared',
  },
  {
    id: 'evt-stage-speech',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_7.25.05_PM_217c037b.jpeg',
    title: 'Annual Felicitation & Award Ceremony',
    subtitle: 'Honoring achievers and inspiring upcoming board & entrance batches.',
    category: 'events',
    campus: 'shared',
  },
  {
    id: 'evt-honour-1',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.42.18_PM_949f506c.jpeg',
    title: 'Guest Felicitation Ceremony',
    subtitle: 'Traditional shawl honor recognizing guidance and community support.',
    category: 'events',
    campus: 'shared',
  },
  {
    id: 'evt-honour-2',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.42.11_PM_7120b280.jpeg',
    title: 'Mentor Appreciation Moment',
    subtitle: 'Warm recognition of educators and mentors at our campus event.',
    category: 'events',
    campus: 'shared',
  },
  {
    id: 'evt-guest-portrait',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.41.54_PM_71e742c8.jpeg',
    title: 'Senior Guest Dignitary',
    subtitle: 'Blessings and encouragement for our aspiring science students.',
    category: 'events',
    campus: 'shared',
  },
  {
    id: 'evt-podium-front',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.42.27_PM_8380bdf2.jpeg',
    title: 'Prof. Anil Karangle — Address at Podium',
    subtitle: 'Speaking at our campus event.',
    category: 'events',
    campus: 'shared',
  },
  {
    id: 'evt-podium-side',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.42.30_PM_f7fbfcc9.jpeg',
    title: 'Inspiring Students at Annual Function',
    subtitle: 'Sharing exam preparation strategies and success stories.',
    category: 'events',
    campus: 'shared',
  },

  // Educational Trips & Student Tours
  {
    id: 'tour-beach-group',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_7.34.27_PM_d31fbaee.jpeg',
    title: 'Annual Educational Excursion Group',
    subtitle: 'Students and faculty creating lasting memories together by the coast.',
    category: 'tours',
    campus: 'shared',
  },
  {
    id: 'tour-boat-ride',
    src: '/assets/aistudio/121_4e5b548a.jpeg',
    title: 'Student Boat Ride Adventure',
    subtitle: 'Fun bonding trip with faculty and science batch students.',
    category: 'tours',
    campus: 'shared',
  },
  {
    id: 'tour-kayaking',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.07.09_PM_132f4013.jpeg',
    title: 'Kayaking & Outdoor Team Activity',
    subtitle: 'Refreshing outdoor adventure encouraging teamwork and confidence.',
    category: 'tours',
    campus: 'shared',
  },
  {
    id: 'tour-sunset-chain',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.07.10_PM_c7cca51b.jpeg',
    title: 'Unity & Friendship at Sunset',
    subtitle: 'A proud batch standing hand-in-hand celebrating togetherness.',
    category: 'tours',
    campus: 'shared',
  },
  {
    id: 'tour-ferry-boarding',
    src: '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.23.06_PM_0b27412d.jpeg',
    title: 'Coastal Ferry Ride Experience',
    subtitle: 'Students ready with safety gear for an unforgettable excursion.',
    category: 'tours',
    campus: 'shared',
  },
];

export const MEDIA_CATEGORIES: Array<{ key: MediaCategory; label: string }> = [
  { key: 'all', label: 'All Moments' },
  { key: 'classrooms', label: 'Classrooms' },
  { key: 'events', label: 'Events & Seminars' },
  { key: 'achievers', label: 'Achievers' },
  { key: 'tours', label: 'Student Tours' },
];

/**
 * Returns all uploaded photos prioritized for the current campus while keeping every photo visible on all 3 sites.
 */
export function getPrioritizedPhotos(slug: InstituteSlug): SitePhotoItem[] {
  const own = UPLOADED_PHOTOS.filter((p) => p.campus === slug);
  const shared = UPLOADED_PHOTOS.filter((p) => p.campus === 'shared');
  const sister = UPLOADED_PHOTOS.filter((p) => p.campus !== slug && p.campus !== 'shared');
  return [...own, ...shared, ...sister];
}

/**
 * Returns all uploaded videos with featured main campus videos first, prioritizing the current campus.
 */
export function getPrioritizedVideos(slug: InstituteSlug): SiteVideoItem[] {
  const ownFeatured = UPLOADED_VIDEOS.filter((v) => v.featured && v.campus === slug);
  const otherFeatured = UPLOADED_VIDEOS.filter((v) => v.featured && v.campus !== slug);
  const secondary = UPLOADED_VIDEOS.filter((v) => !v.featured);
  return [...ownFeatured, ...otherFeatured, ...secondary];
}
