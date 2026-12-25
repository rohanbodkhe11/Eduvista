import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react';
import { AuthProvider, useAuth } from './app/AuthContext';
import { LoginPage } from './features/authentication/LoginPage';
import { AppShell, type NavRoute } from './components/layout/AppShell';
import { EduVistaLoadingScreen } from './components/brand/EduVistaBrand';
import { EDUVISTA_BRAND } from './brand/tokens';
import {
  detectInitialRoute,
  type InstituteSlug,
  type SitePage,
} from './features/sites/siteConfig';
import { apiRequest } from './services/api';
import { queryCache } from './services/queryCache';
import type { Batch, Chapter, Course, DashboardSummary, Institute, NotificationItem, Subject, SyllabusPdf } from './types/erp';

const DashboardOverview = lazy(() => import('./features/dashboard/DashboardOverview').then((m) => ({ default: m.DashboardOverview })));
const InstitutesPage = lazy(() => import('./features/institutes/InstitutesPage').then((m) => ({ default: m.InstitutesPage })));
const StudentsPage = lazy(() => import('./features/students/StudentsPage').then((m) => ({ default: m.StudentsPage })));
const TeachersPage = lazy(() => import('./features/teachers/TeachersPage').then((m) => ({ default: m.TeachersPage })));
const AcademicsPage = lazy(() => import('./features/academics/AcademicsPage').then((m) => ({ default: m.AcademicsPage })));
const LmsPage = lazy(() => import('./features/lms/LmsPage').then((m) => ({ default: m.LmsPage })));
const AttendancePage = lazy(() => import('./features/attendance/AttendancePage').then((m) => ({ default: m.AttendancePage })));
const FeesPage = lazy(() => import('./features/fees/FeesPage').then((m) => ({ default: m.FeesPage })));
const PayrollPage = lazy(() => import('./features/payroll/PayrollPage').then((m) => ({ default: m.PayrollPage })));
const AiQuizPage = lazy(() => import('./features/ai-quiz/AiQuizPage').then((m) => ({ default: m.AiQuizPage })));
const ChapterwisePracticePage = lazy(() => import('./features/practice/ChapterwisePracticePage').then((m) => ({ default: m.ChapterwisePracticePage })));
const ExamsPage = lazy(() => import('./features/examinations/ExamsPage').then((m) => ({ default: m.ExamsPage })));
const LeaderboardsPage = lazy(() => import('./features/examinations/LeaderboardsPage').then((m) => ({ default: m.LeaderboardsPage })));
const NotificationsPage = lazy(() => import('./features/notifications/NotificationsPage').then((m) => ({ default: m.NotificationsPage })));
const ReportsPage = lazy(() => import('./features/reports/ReportsPage').then((m) => ({ default: m.ReportsPage })));
const AdminAndBackupsPage = lazy(() => import('./features/superadmin/AdminAndBackupsPage').then((m) => ({ default: m.AdminAndBackupsPage })));
const InstituteWebsite = lazy(() => import('./features/sites/InstituteWebsite').then((m) => ({ default: m.InstituteWebsite })));

interface WorkspacePayload {
  institutes: Institute[];
  courses: Course[];
  subjects: Subject[];
  chapters: Chapter[];
  batches: Batch[];
  syllabusPdfs: SyllabusPdf[];
  notifications: NotificationItem[];
  summary: DashboardSummary | null;
}

function PageSkeleton() {
  return (
    <div className="space-y-4 animate-pulse" aria-busy="true" aria-label="Loading module">
      <div className="h-8 w-56 max-w-full rounded-lg bg-slate-200 dark:bg-slate-800" />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="h-24 rounded-xl bg-slate-200 dark:bg-slate-800" />
        <div className="h-24 rounded-xl bg-slate-200 dark:bg-slate-800" />
        <div className="h-24 rounded-xl bg-slate-200 dark:bg-slate-800" />
        <div className="h-24 rounded-xl bg-slate-200 dark:bg-slate-800" />
      </div>
      <div className="h-56 rounded-xl bg-slate-200 dark:bg-slate-800" />
    </div>
  );
}

const VALID_NAV_ROUTES: ReadonlySet<NavRoute> = new Set<NavRoute>([
  'dashboard',
  'institutes',
  'students',
  'teachers',
  'academics',
  'lms',
  'attendance',
  'fees',
  'payroll',
  'ai-quiz',
  'practice',
  'exams',
  'leaderboards',
  'notifications',
  'reports',
  'admin',
  'backups',
]);

const ALLOWED_ROUTES_BY_ROLE: Record<string, ReadonlySet<NavRoute>> = {
  superadmin: VALID_NAV_ROUTES,
  owner: new Set<NavRoute>([
    'dashboard',
    'institutes',
    'students',
    'teachers',
    'academics',
    'lms',
    'attendance',
    'fees',
    'payroll',
    'ai-quiz',
    'exams',
    'leaderboards',
    'notifications',
    'reports',
    'backups',
  ]),
  teacher: new Set<NavRoute>([
    'dashboard',
    'academics',
    'lms',
    'attendance',
    'practice',
    'exams',
    'leaderboards',
    'notifications',
  ]),
  student: new Set<NavRoute>([
    'dashboard',
    'academics',
    'lms',
    'attendance',
    'practice',
    'exams',
    'leaderboards',
    'notifications',
  ]),
};

function isRouteAllowedForRole(role: string | undefined, next: NavRoute): boolean {
  if (!role) return next === 'dashboard';
  return (ALLOWED_ROUTES_BY_ROLE[role] || ALLOWED_ROUTES_BY_ROLE.student).has(next);
}

function AuthenticatedWorkspace() {
  const { user, systemInfo, signOut } = useAuth();
  const routeStorageKey = user ? `eduvista_active_route_${user.id}` : null;
  const [route, setRouteState] = useState<NavRoute>(() => {
    if (!routeStorageKey || typeof window === 'undefined') return 'dashboard';
    try {
      const saved = window.sessionStorage.getItem(routeStorageKey) as NavRoute | null;
      return saved && VALID_NAV_ROUTES.has(saved) ? saved : 'dashboard';
    } catch {
      return 'dashboard';
    }
  });
  const setRoute = useCallback(
    (next: NavRoute) => {
      const safeNext = isRouteAllowedForRole(user?.role, next) ? next : 'dashboard';
      setRouteState(safeNext);
      if (routeStorageKey && typeof window !== 'undefined') {
        try {
          window.sessionStorage.setItem(routeStorageKey, safeNext);
        } catch {
          // ignore storage quota errors
        }
      }
    },
    [routeStorageKey, user?.role]
  );

  useEffect(() => {
    if (user && !isRouteAllowedForRole(user.role, route)) {
      setRoute('dashboard');
    }
  }, [user, route, setRoute]);
  const [selectedInstituteId, setSelectedInstituteId] = useState<string>('all');
  const [globalSearch, setGlobalSearch] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  const [institutes, setInstitutes] = useState<Institute[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [syllabusPdfs, setSyllabusPdfs] = useState<SyllabusPdf[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3800);
  }, []);

  const applyWorkspace = useCallback((data: WorkspacePayload) => {
    setInstitutes(data.institutes);
    setCourses(data.courses);
    setSubjects(data.subjects);
    setChapters(data.chapters);
    setBatches(data.batches);
    setSyllabusPdfs(data.syllabusPdfs);
    setNotifications(data.notifications);
    setSummary(data.summary);
  }, []);

  const loadWorkspace = useCallback(
    async (force = false) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const cacheKey = `workspace:${selectedInstituteId}`;
      const hit = queryCache.get<WorkspacePayload>(cacheKey);
      if (hit) {
        applyWorkspace(hit.data);
        if (!force && Date.now() - hit.updatedAt < 30_000) {
          setLoadingSummary(false);
          setWorkspaceError(null);
          return;
        }
      } else {
        setLoadingSummary(true);
      }

      setWorkspaceError(null);
      try {
        const qs = `instituteId=${encodeURIComponent(selectedInstituteId)}`;
        const [instRes, acadRes, notifRes, sumRes] = await Promise.all([
          apiRequest<{ items: Institute[] }>('/api/institutes', { signal: controller.signal }),
          apiRequest<{ courses: Course[]; subjects: Subject[]; chapters: Chapter[]; batches: Batch[]; syllabus_pdfs?: SyllabusPdf[] }>(
            `/api/academics?${qs}`,
            { signal: controller.signal }
          ),
          apiRequest<{ items: NotificationItem[] }>('/api/notifications', { signal: controller.signal }),
          apiRequest<DashboardSummary>(`/api/dashboard/summary?${qs}`, { signal: controller.signal }),
        ]);
        if (controller.signal.aborted) return;
        const payload: WorkspacePayload = {
          institutes: instRes.items,
          courses: acadRes.courses,
          subjects: acadRes.subjects,
          chapters: acadRes.chapters,
          batches: acadRes.batches,
          syllabusPdfs: acadRes.syllabus_pdfs || [],
          notifications: notifRes.items,
          summary: sumRes,
        };
        queryCache.set(cacheKey, payload);
        applyWorkspace(payload);
      } catch (err) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
        setWorkspaceError(err instanceof Error ? err.message : 'Unable to load workspace data.');
      } finally {
        if (!controller.signal.aborted) setLoadingSummary(false);
      }
    },
    [selectedInstituteId, applyWorkspace]
  );

  useEffect(() => {
    void loadWorkspace(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [loadWorkspace]);

  const handleRefreshWorkspace = useCallback(async () => {
    queryCache.invalidate('workspace:');
    await loadWorkspace(true);
  }, [loadWorkspace]);

  if (!user) return null;

  const selectedInstituteName =
    selectedInstituteId === 'all'
      ? 'All Institutes'
      : institutes.find((i) => i.id === selectedInstituteId)?.name || 'Selected Institute';

  const renderPage = () => {
    const safeRoute: NavRoute = isRouteAllowedForRole(user.role, route) ? route : 'dashboard';
    switch (safeRoute) {
      case 'institutes':
        return <InstitutesPage institutes={institutes} onRefresh={handleRefreshWorkspace} onNotify={notify} />;
      case 'students':
        return <StudentsPage role={user.role} institutes={institutes} selectedInstituteId={selectedInstituteId} courses={courses} batches={batches} onNotify={notify} onDataChanged={handleRefreshWorkspace} globalSearch={globalSearch} />;
      case 'teachers':
        return <TeachersPage role={user.role} institutes={institutes} selectedInstituteId={selectedInstituteId} onNotify={notify} />;
      case 'academics':
        return <AcademicsPage role={user.role} institutes={institutes} courses={courses} subjects={subjects} chapters={chapters} batches={batches} syllabusPdfs={syllabusPdfs} onRefresh={handleRefreshWorkspace} onNotify={notify} />;
      case 'lms':
        return <LmsPage role={user.role} institutes={institutes} selectedInstituteId={selectedInstituteId} courses={courses} subjects={subjects} chapters={chapters} batches={batches} onNotify={notify} />;
      case 'attendance':
        return <AttendancePage role={user.role} institutes={institutes} selectedInstituteId={selectedInstituteId} batches={batches} onNotify={notify} />;
      case 'fees':
        return <FeesPage role={user.role} institutes={institutes} selectedInstituteId={selectedInstituteId} onNotify={notify} onDataChanged={handleRefreshWorkspace} />;
      case 'payroll':
        return <PayrollPage role={user.role} institutes={institutes} selectedInstituteId={selectedInstituteId} onNotify={notify} />;
      case 'ai-quiz':
        return <AiQuizPage institutes={institutes} courses={courses} subjects={subjects} chapters={chapters} batches={batches} onNotify={notify} />;
      case 'practice':
        return <ChapterwisePracticePage onNotify={notify} />;
      case 'exams':
        return <ExamsPage role={user.role} onNotify={notify} />;
      case 'leaderboards':
        return <LeaderboardsPage institutes={institutes} selectedInstituteId={selectedInstituteId} />;
      case 'notifications':
        return <NotificationsPage role={user.role} notifications={notifications} onRefresh={handleRefreshWorkspace} onNotify={notify} />;
      case 'reports':
        return <ReportsPage summary={summary} />;
      case 'admin':
        return <AdminAndBackupsPage mode="admin" institutes={institutes} onNotify={notify} />;
      case 'backups':
        return <AdminAndBackupsPage mode="backups" institutes={institutes} onNotify={notify} />;
      default:
        return (
          <DashboardOverview
            role={user.role}
            userName={user.full_name}
            summary={summary}
            loading={loadingSummary}
            selectedInstituteName={selectedInstituteName}
            onNavigate={setRoute}
          />
        );
    }
  };

  return (
    <AppShell
      appName={systemInfo?.app_name || EDUVISTA_BRAND.name}
      userRole={user.role}
      userName={user.full_name}
      userEmail={user.email}
      activeRoute={route}
      onNavigate={setRoute}
      institutes={institutes}
      selectedInstituteId={selectedInstituteId}
      onSelectInstitute={setSelectedInstituteId}
      notifications={notifications}
      onSignOut={signOut}
      supabaseConfigured={Boolean(systemInfo?.supabase_configured)}
      globalSearch={globalSearch}
      onGlobalSearch={setGlobalSearch}
    >
      {workspaceError && (
        <div className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-200">
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span className="break-words">{workspaceError}</span>
          </div>
          <button
            type="button"
            onClick={() => void handleRefreshWorkspace()}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-rose-900/40 px-3 py-1.5 font-semibold hover:bg-rose-100 dark:hover:bg-rose-900/70 shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </button>
        </div>
      )}

      <Suspense fallback={<PageSkeleton />}>{renderPage()}</Suspense>

      {toast && (
        <div className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-5 sm:bottom-5 z-50 flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-900 dark:bg-white px-4 py-2.5 text-xs font-medium text-white dark:text-slate-900 shadow-xl">
          <CheckCircle2 className="h-4 w-4 text-emerald-400 dark:text-emerald-600 shrink-0" />
          <span className="break-words">{toast}</span>
        </div>
      )}
    </AppShell>
  );
}

function RootRouter() {
  const { user, loading } = useAuth();
  const [routeState, setRouteState] = useState<{ mode: 'erp' | 'site'; slug: InstituteSlug | null; page: SitePage }>(
    () => detectInitialRoute()
  );

  useEffect(() => {
    const onPopState = () => {
      setRouteState(detectInitialRoute());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const openErpLogin = useCallback(() => {
    setRouteState({ mode: 'erp', slug: null, page: 'home' });
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', '/');
      document.title = 'EduVista | Coaching ERP + LMS';
    }
  }, []);

  const openInstituteSite = useCallback((slug: InstituteSlug) => {
    setRouteState({ mode: 'site', slug, page: 'home' });
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', `/${slug}`);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  if (routeState.mode === 'site' && routeState.slug) {
    return (
      <Suspense fallback={<EduVistaLoadingScreen message="Loading campus site..." subtext="Preparing EduVista page..." />}>
        <InstituteWebsite
          slug={routeState.slug}
          initialPage={routeState.page}
          onOpenErpLogin={openErpLogin}
          onSwitchSite={openInstituteSite}
        />
      </Suspense>
    );
  }

  if (loading) {
    return <EduVistaLoadingScreen message="EduVista is loading..." subtext="Preparing your dashboard securely..." />;
  }
  return user ? <AuthenticatedWorkspace /> : <LoginPage onOpenInstituteSite={openInstituteSite} />;
}

export default function App() {
  return (
    <AuthProvider>
      <RootRouter />
    </AuthProvider>
  );
}
