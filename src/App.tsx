import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { AuthProvider, useAuth } from './app/AuthContext';
import { LoginPage } from './features/authentication/LoginPage';
import { AppShell, type NavRoute } from './components/layout/AppShell';
import { EduVistaLoadingScreen } from './components/brand/EduVistaBrand';
import { EDUVISTA_BRAND } from './brand/tokens';
import { DashboardOverview } from './features/dashboard/DashboardOverview';
import { InstitutesPage } from './features/institutes/InstitutesPage';
import { StudentsPage } from './features/students/StudentsPage';
import { TeachersPage } from './features/teachers/TeachersPage';
import { AcademicsPage } from './features/academics/AcademicsPage';
import { LmsPage } from './features/lms/LmsPage';
import { AttendancePage } from './features/attendance/AttendancePage';
import { FeesPage } from './features/fees/FeesPage';
import { PayrollPage } from './features/payroll/PayrollPage';
import { AiQuizPage } from './features/ai-quiz/AiQuizPage';
import { ExamsPage } from './features/examinations/ExamsPage';
import { LeaderboardsPage } from './features/examinations/LeaderboardsPage';
import { NotificationsPage } from './features/notifications/NotificationsPage';
import { ReportsPage } from './features/reports/ReportsPage';
import { AdminAndBackupsPage } from './features/superadmin/AdminAndBackupsPage';
import { InstituteWebsite } from './features/sites/InstituteWebsite';
import {
  detectInitialRoute,
  type InstituteSlug,
  type SitePage,
} from './features/sites/siteConfig';
import { apiRequest } from './services/api';
import type { Batch, Chapter, Course, DashboardSummary, Institute, NotificationItem, Subject, SyllabusPdf } from './types/erp';

function AuthenticatedWorkspace() {
  const { user, systemInfo, signOut } = useAuth();
  const [route, setRoute] = useState<NavRoute>('dashboard');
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

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3800);
  }, []);

  const loadWorkspace = useCallback(async () => {
    setLoadingSummary(true);
    try {
      const [instRes, acadRes, notifRes, sumRes] = await Promise.all([
        apiRequest<{ items: Institute[] }>('/api/institutes'),
        apiRequest<{ courses: Course[]; subjects: Subject[]; chapters: Chapter[]; batches: Batch[]; syllabus_pdfs?: SyllabusPdf[] }>(`/api/academics?instituteId=${selectedInstituteId}`),
        apiRequest<{ items: NotificationItem[] }>('/api/notifications'),
        apiRequest<DashboardSummary>(`/api/dashboard/summary?instituteId=${selectedInstituteId}`),
      ]);
      setInstitutes(instRes.items);
      setCourses(acadRes.courses);
      setSubjects(acadRes.subjects);
      setChapters(acadRes.chapters);
      setBatches(acadRes.batches);
      setSyllabusPdfs(acadRes.syllabus_pdfs || []);
      setNotifications(notifRes.items);
      setSummary(sumRes);
    } finally {
      setLoadingSummary(false);
    }
  }, [selectedInstituteId]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  if (!user) return null;

  const selectedInstituteName =
    selectedInstituteId === 'all'
      ? 'All Institutes'
      : institutes.find((i) => i.id === selectedInstituteId)?.name || 'Selected Institute';

  const renderPage = () => {
    switch (route) {
      case 'institutes':
        return <InstitutesPage institutes={institutes} onRefresh={loadWorkspace} onNotify={notify} />;
      case 'students':
        return <StudentsPage role={user.role} institutes={institutes} selectedInstituteId={selectedInstituteId} courses={courses} batches={batches} onNotify={notify} globalSearch={globalSearch} />;
      case 'teachers':
        return <TeachersPage role={user.role} institutes={institutes} selectedInstituteId={selectedInstituteId} onNotify={notify} />;
      case 'academics':
        return <AcademicsPage role={user.role} institutes={institutes} courses={courses} subjects={subjects} chapters={chapters} batches={batches} syllabusPdfs={syllabusPdfs} onRefresh={loadWorkspace} onNotify={notify} />;
      case 'lms':
        return <LmsPage role={user.role} institutes={institutes} selectedInstituteId={selectedInstituteId} courses={courses} subjects={subjects} onNotify={notify} />;
      case 'attendance':
        return <AttendancePage role={user.role} institutes={institutes} selectedInstituteId={selectedInstituteId} batches={batches} onNotify={notify} />;
      case 'fees':
        return <FeesPage role={user.role} institutes={institutes} selectedInstituteId={selectedInstituteId} onNotify={notify} />;
      case 'payroll':
        return <PayrollPage role={user.role} institutes={institutes} selectedInstituteId={selectedInstituteId} onNotify={notify} />;
      case 'ai-quiz':
        return <AiQuizPage institutes={institutes} courses={courses} subjects={subjects} chapters={chapters} batches={batches} onNotify={notify} />;
      case 'exams':
        return <ExamsPage role={user.role} onNotify={notify} />;
      case 'leaderboards':
        return <LeaderboardsPage institutes={institutes} selectedInstituteId={selectedInstituteId} />;
      case 'notifications':
        return <NotificationsPage role={user.role} notifications={notifications} onRefresh={loadWorkspace} onNotify={notify} />;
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
      {renderPage()}

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-900 dark:bg-white px-4 py-2.5 text-xs font-medium text-white dark:text-slate-900 shadow-xl">
          <CheckCircle2 className="h-4 w-4 text-emerald-400 dark:text-emerald-600 shrink-0" />
          <span>{toast}</span>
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
      <InstituteWebsite
        slug={routeState.slug}
        initialPage={routeState.page}
        onOpenErpLogin={openErpLogin}
        onSwitchSite={openInstituteSite}
      />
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
