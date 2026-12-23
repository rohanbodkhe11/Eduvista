import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Building2,
  GraduationCap,
  Users,
  BookOpen,
  BookOpenCheck,
  FolderOpen,
  ClipboardCheck,
  Wallet,
  Banknote,
  Sparkles,
  FileCheck2,
  Trophy,
  Bell,
  BarChart3,
  ShieldCheck,
  DatabaseBackup,
  Menu,
  X,
  LogOut,
  Sun,
  Moon,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Search,
} from 'lucide-react';
import type { AppRole, Institute, NotificationItem } from '../../types/erp';
import { roleLabel } from '../../utils/format';
import { EduVistaLogo } from '../brand/EduVistaBrand';

export type NavRoute =
  | 'dashboard'
  | 'institutes'
  | 'students'
  | 'teachers'
  | 'academics'
  | 'lms'
  | 'attendance'
  | 'fees'
  | 'payroll'
  | 'ai-quiz'
  | 'practice'
  | 'exams'
  | 'leaderboards'
  | 'notifications'
  | 'reports'
  | 'admin'
  | 'backups';

interface NavItem {
  id: NavRoute;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: AppRole[];
  group: string;
  color: {
    iconBg: string;
    iconText: string;
    hover: string;
    active: string;
    bar: string;
  };
}

const GROUP_ACCENTS: Record<string, string> = {
  Workspace: 'text-blue-600 dark:text-blue-400',
  People: 'text-violet-600 dark:text-violet-400',
  Academics: 'text-emerald-600 dark:text-emerald-400',
  Assessment: 'text-fuchsia-600 dark:text-fuchsia-400',
  Finance: 'text-amber-600 dark:text-amber-400',
  Operations: 'text-sky-600 dark:text-sky-400',
  Platform: 'text-rose-600 dark:text-rose-400',
};

const NAV_ITEMS: NavItem[] = [
  {
    id: 'dashboard', label: 'Overview', icon: LayoutDashboard, roles: ['superadmin', 'owner', 'teacher', 'student'], group: 'Workspace',
    color: {
      iconBg: 'bg-blue-100 dark:bg-blue-500/20', iconText: 'text-blue-600 dark:text-blue-300',
      hover: 'hover:bg-blue-50/80 hover:text-blue-700 dark:hover:bg-blue-500/10 dark:hover:text-blue-200',
      active: 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-500/25',
      bar: 'bg-blue-300',
    },
  },
  {
    id: 'institutes', label: 'Institutes', icon: Building2, roles: ['superadmin', 'owner'], group: 'Workspace',
    color: {
      iconBg: 'bg-indigo-100 dark:bg-indigo-500/20', iconText: 'text-indigo-600 dark:text-indigo-300',
      hover: 'hover:bg-indigo-50/80 hover:text-indigo-700 dark:hover:bg-indigo-500/10 dark:hover:text-indigo-200',
      active: 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-500/25',
      bar: 'bg-indigo-300',
    },
  },
  {
    id: 'students', label: 'Admissions & Students', icon: GraduationCap, roles: ['superadmin', 'owner', 'teacher'], group: 'People',
    color: {
      iconBg: 'bg-violet-100 dark:bg-violet-500/20', iconText: 'text-violet-600 dark:text-violet-300',
      hover: 'hover:bg-violet-50/80 hover:text-violet-700 dark:hover:bg-violet-500/10 dark:hover:text-violet-200',
      active: 'bg-gradient-to-r from-violet-600 to-purple-600 text-white shadow-md shadow-violet-500/25',
      bar: 'bg-violet-300',
    },
  },
  {
    id: 'teachers', label: 'Teachers Directory', icon: Users, roles: ['superadmin', 'owner', 'teacher'], group: 'People',
    color: {
      iconBg: 'bg-cyan-100 dark:bg-cyan-500/20', iconText: 'text-cyan-600 dark:text-cyan-300',
      hover: 'hover:bg-cyan-50/80 hover:text-cyan-700 dark:hover:bg-cyan-500/10 dark:hover:text-cyan-200',
      active: 'bg-gradient-to-r from-cyan-600 to-blue-600 text-white shadow-md shadow-cyan-500/25',
      bar: 'bg-cyan-300',
    },
  },
  {
    id: 'academics', label: 'Courses & Batches', icon: BookOpen, roles: ['superadmin', 'owner', 'teacher', 'student'], group: 'Academics',
    color: {
      iconBg: 'bg-emerald-100 dark:bg-emerald-500/20', iconText: 'text-emerald-600 dark:text-emerald-300',
      hover: 'hover:bg-emerald-50/80 hover:text-emerald-700 dark:hover:bg-emerald-500/10 dark:hover:text-emerald-200',
      active: 'bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-md shadow-emerald-500/25',
      bar: 'bg-emerald-300',
    },
  },
  {
    id: 'lms', label: 'Study Materials & LMS', icon: FolderOpen, roles: ['superadmin', 'owner', 'teacher', 'student'], group: 'Academics',
    color: {
      iconBg: 'bg-teal-100 dark:bg-teal-500/20', iconText: 'text-teal-600 dark:text-teal-300',
      hover: 'hover:bg-teal-50/80 hover:text-teal-700 dark:hover:bg-teal-500/10 dark:hover:text-teal-200',
      active: 'bg-gradient-to-r from-teal-600 to-cyan-600 text-white shadow-md shadow-teal-500/25',
      bar: 'bg-teal-300',
    },
  },
  {
    id: 'attendance', label: 'Attendance', icon: ClipboardCheck, roles: ['superadmin', 'owner', 'teacher', 'student'], group: 'Academics',
    color: {
      iconBg: 'bg-lime-100 dark:bg-lime-500/20', iconText: 'text-lime-700 dark:text-lime-300',
      hover: 'hover:bg-lime-50/80 hover:text-lime-800 dark:hover:bg-lime-500/10 dark:hover:text-lime-200',
      active: 'bg-gradient-to-r from-green-600 to-emerald-600 text-white shadow-md shadow-green-500/25',
      bar: 'bg-lime-300',
    },
  },
  {
    id: 'ai-quiz', label: 'Exams & Tests', icon: Sparkles, roles: ['superadmin', 'owner', 'teacher'], group: 'Assessment',
    color: {
      iconBg: 'bg-purple-100 dark:bg-purple-500/20', iconText: 'text-purple-600 dark:text-purple-300',
      hover: 'hover:bg-purple-50/80 hover:text-purple-700 dark:hover:bg-purple-500/10 dark:hover:text-purple-200',
      active: 'bg-gradient-to-r from-[#7C3AED] to-fuchsia-600 text-white shadow-md shadow-purple-500/25',
      bar: 'bg-fuchsia-300',
    },
  },
  {
    id: 'practice', label: 'Chapterwise Practice', icon: BookOpenCheck, roles: ['student'], group: 'Assessment',
    color: {
      iconBg: 'bg-sky-100 dark:bg-sky-500/20', iconText: 'text-sky-600 dark:text-sky-300',
      hover: 'hover:bg-sky-50/80 hover:text-sky-700 dark:hover:bg-sky-500/10 dark:hover:text-sky-200',
      active: 'bg-gradient-to-r from-[#2563EB] to-[#7C3AED] text-white shadow-md shadow-blue-500/25',
      bar: 'bg-sky-300',
    },
  },
  {
    id: 'exams', label: 'Examinations', icon: FileCheck2, roles: ['superadmin', 'owner', 'teacher', 'student'], group: 'Assessment',
    color: {
      iconBg: 'bg-fuchsia-100 dark:bg-fuchsia-500/20', iconText: 'text-fuchsia-600 dark:text-fuchsia-300',
      hover: 'hover:bg-fuchsia-50/80 hover:text-fuchsia-700 dark:hover:bg-fuchsia-500/10 dark:hover:text-fuchsia-200',
      active: 'bg-gradient-to-r from-fuchsia-600 to-pink-600 text-white shadow-md shadow-fuchsia-500/25',
      bar: 'bg-pink-300',
    },
  },
  {
    id: 'leaderboards', label: 'Leaderboards', icon: Trophy, roles: ['superadmin', 'owner', 'teacher', 'student'], group: 'Assessment',
    color: {
      iconBg: 'bg-amber-100 dark:bg-amber-500/20', iconText: 'text-amber-600 dark:text-amber-300',
      hover: 'hover:bg-amber-50/80 hover:text-amber-700 dark:hover:bg-amber-500/10 dark:hover:text-amber-200',
      active: 'bg-gradient-to-r from-amber-500 to-orange-500 text-white shadow-md shadow-amber-500/25',
      bar: 'bg-yellow-200',
    },
  },
  {
    id: 'fees', label: 'Fees & Receipts', icon: Wallet, roles: ['superadmin', 'owner', 'student'], group: 'Finance',
    color: {
      iconBg: 'bg-orange-100 dark:bg-orange-500/20', iconText: 'text-orange-600 dark:text-orange-300',
      hover: 'hover:bg-orange-50/80 hover:text-orange-700 dark:hover:bg-orange-500/10 dark:hover:text-orange-200',
      active: 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md shadow-orange-500/25',
      bar: 'bg-amber-200',
    },
  },
  {
    id: 'payroll', label: 'Staff Payroll', icon: Banknote, roles: ['superadmin', 'owner', 'teacher'], group: 'Finance',
    color: {
      iconBg: 'bg-yellow-100 dark:bg-yellow-500/20', iconText: 'text-yellow-700 dark:text-yellow-300',
      hover: 'hover:bg-yellow-50/80 hover:text-yellow-800 dark:hover:bg-yellow-500/10 dark:hover:text-yellow-200',
      active: 'bg-gradient-to-r from-amber-600 to-yellow-500 text-white shadow-md shadow-amber-500/25',
      bar: 'bg-yellow-200',
    },
  },
  {
    id: 'notifications', label: 'Notifications', icon: Bell, roles: ['superadmin', 'owner', 'teacher', 'student'], group: 'Operations',
    color: {
      iconBg: 'bg-pink-100 dark:bg-pink-500/20', iconText: 'text-pink-600 dark:text-pink-300',
      hover: 'hover:bg-pink-50/80 hover:text-pink-700 dark:hover:bg-pink-500/10 dark:hover:text-pink-200',
      active: 'bg-gradient-to-r from-pink-600 to-rose-500 text-white shadow-md shadow-pink-500/25',
      bar: 'bg-pink-200',
    },
  },
  {
    id: 'reports', label: 'Reports & Export', icon: BarChart3, roles: ['superadmin', 'owner', 'teacher'], group: 'Operations',
    color: {
      iconBg: 'bg-sky-100 dark:bg-sky-500/20', iconText: 'text-sky-600 dark:text-sky-300',
      hover: 'hover:bg-sky-50/80 hover:text-sky-700 dark:hover:bg-sky-500/10 dark:hover:text-sky-200',
      active: 'bg-gradient-to-r from-sky-600 to-blue-600 text-white shadow-md shadow-sky-500/25',
      bar: 'bg-sky-200',
    },
  },
  {
    id: 'admin', label: 'Users & Audit Logs', icon: ShieldCheck, roles: ['superadmin'], group: 'Platform',
    color: {
      iconBg: 'bg-rose-100 dark:bg-rose-500/20', iconText: 'text-rose-600 dark:text-rose-300',
      hover: 'hover:bg-rose-50/80 hover:text-rose-700 dark:hover:bg-rose-500/10 dark:hover:text-rose-200',
      active: 'bg-gradient-to-r from-rose-600 to-red-500 text-white shadow-md shadow-rose-500/25',
      bar: 'bg-rose-200',
    },
  },
  {
    id: 'backups', label: 'Backups & Storage', icon: DatabaseBackup, roles: ['superadmin', 'owner'], group: 'Platform',
    color: {
      iconBg: 'bg-slate-200 dark:bg-indigo-500/20', iconText: 'text-indigo-700 dark:text-indigo-300',
      hover: 'hover:bg-indigo-50/80 hover:text-indigo-700 dark:hover:bg-indigo-500/10 dark:hover:text-indigo-200',
      active: 'bg-gradient-to-r from-[#101B3D] via-[#2563EB] to-[#7C3AED] text-white shadow-md shadow-blue-500/25',
      bar: 'bg-[#F5B942]',
    },
  },
];

interface AppShellProps {
  appName: string;
  userRole: AppRole;
  userName: string;
  userEmail: string;
  activeRoute: NavRoute;
  onNavigate: (route: NavRoute) => void;
  institutes: Institute[];
  selectedInstituteId: string;
  onSelectInstitute: (id: string) => void;
  notifications: NotificationItem[];
  onSignOut: () => void;
  supabaseConfigured: boolean;
  globalSearch: string;
  onGlobalSearch: (v: string) => void;
  children: React.ReactNode;
}

export function AppShell({
  appName,
  userRole,
  userName,
  userEmail,
  activeRoute,
  onNavigate,
  institutes,
  selectedInstituteId,
  onSelectInstitute,
  notifications,
  onSignOut,
  globalSearch,
  onGlobalSearch,
  children,
}: AppShellProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(() =>
    typeof window !== 'undefined' ? document.documentElement.classList.contains('dark') : false
  );
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const visibleItems = NAV_ITEMS.filter((i) => i.roles.includes(userRole));
  const groups = Array.from(new Set(visibleItems.map((i) => i.group)));
  const unreadCount = notifications.filter((n) => !n.is_read).length;
  const activeItem = visibleItems.find((i) => i.id === activeRoute) || visibleItems[0];

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  // Lock background scrolling and preserve scroll position while mobile drawer is open
  useEffect(() => {
    if (!mobileOpen) return;
    const scrollY = window.scrollY || window.pageYOffset || 0;
    const prevOverflow = document.body.style.overflow;
    const prevPosition = document.body.style.position;
    const prevTop = document.body.style.top;
    const prevLeft = document.body.style.left;
    const prevRight = document.body.style.right;
    const prevWidth = document.body.style.width;

    document.body.style.overflow = 'hidden';
    document.body.style.position = 'fixed';
    document.body.style.top = `-${scrollY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';

    return () => {
      document.body.style.overflow = prevOverflow;
      document.body.style.position = prevPosition;
      document.body.style.top = prevTop;
      document.body.style.left = prevLeft;
      document.body.style.right = prevRight;
      document.body.style.width = prevWidth;
      window.scrollTo(0, scrollY);
    };
  }, [mobileOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileOpen(false);
        setProfileOpen(false);
        setConfirmLogout(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleNav = (route: NavRoute) => {
    onNavigate(route);
    setMobileOpen(false);
    setProfileOpen(false);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: 'auto' }));
    }
  };

  const currentInstName =
    selectedInstituteId === 'all'
      ? userRole === 'superadmin' || userRole === 'owner'
        ? `All Institutes (${institutes.length})`
        : institutes[0]?.name || 'Assigned Campus'
      : institutes.find((i) => i.id === selectedInstituteId)?.name || 'Selected Campus';

  const SidebarContent = (
    <div className="flex h-full flex-col bg-white dark:bg-[#0E1733] border-r border-slate-200/90 dark:border-white/10">
      <div className="flex min-h-16 flex-col justify-center px-4 py-3 border-b border-slate-200/90 dark:border-white/10 shrink-0">
        <div className="flex items-center justify-between gap-2">
          {sidebarCollapsed ? (
            <EduVistaLogo variant="icon" size="sm" />
          ) : (
            <EduVistaLogo variant="full" theme="auto" size="sm" />
          )}
          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            className="hidden lg:inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-[#101B3D] dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white transition shrink-0"
            aria-label="Toggle sidebar width"
          >
            {sidebarCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="lg:hidden inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-white/10 shrink-0"
            aria-label="Close navigation menu"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {!sidebarCollapsed && (
          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-100 dark:border-white/10 pt-2 text-[11px]">
            <span className="font-semibold text-[#2563EB] dark:text-[#F5B942] truncate">{roleLabel(userRole)}</span>
            <span className="text-slate-500 dark:text-slate-400 truncate max-w-[130px]">{currentInstName}</span>
          </div>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {groups.map((group) => (
          <div key={group}>
            {!sidebarCollapsed && (
              <div className={`px-2.5 mb-2 text-[10px] font-bold uppercase tracking-[0.14em] ${GROUP_ACCENTS[group] || 'text-slate-400'}`}>
                {group}
              </div>
            )}
            <div className="space-y-1">
              {visibleItems
                .filter((i) => i.group === group)
                .map((item) => {
                  const Icon = item.icon;
                  const active = activeRoute === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleNav(item.id)}
                      title={sidebarCollapsed ? item.label : undefined}
                      className={`group relative flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-sm font-medium transition-all duration-150 whitespace-nowrap ${
                        active
                          ? item.color.active
                          : `text-slate-700 dark:text-slate-200 ${item.color.hover}`
                      }`}
                    >
                      {active && !sidebarCollapsed && (
                        <span className={`absolute left-0 top-1/2 -translate-y-1/2 h-5 w-1 rounded-r-full ${item.color.bar}`} />
                      )}
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${
                          active
                            ? 'bg-white/20 text-white'
                            : `${item.color.iconBg} ${item.color.iconText}`
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                      </span>
                      {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                    </button>
                  );
                })}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-slate-200 dark:border-slate-800 p-3 shrink-0">
        <button
          type="button"
          onClick={() => setConfirmLogout(true)}
          className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-sm font-medium text-slate-600 hover:bg-rose-50 hover:text-rose-700 dark:text-slate-300 dark:hover:bg-rose-500/10 dark:hover:text-rose-300 transition"
        >
          <LogOut className="h-4 w-4 shrink-0" />
          {!sidebarCollapsed && <span>Sign out</span>}
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen w-full bg-[#F5F7FC] dark:bg-[#0B1228] text-[#101B3D] dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden lg:block sticky top-0 h-screen shrink-0 transition-all duration-200 ${
          sidebarCollapsed ? 'w-[68px]' : 'w-[248px]'
        }`}
      >
        {SidebarContent}
      </aside>

      {/* Mobile Drawer */}
      <div
        className={`fixed inset-0 z-50 lg:hidden flex transition-opacity duration-200 ${
          mobileOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
        }`}
        aria-hidden={!mobileOpen}
      >
        <div
          className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setMobileOpen(false)}
        />
        <div
          className={`relative w-[276px] max-w-[86vw] h-[100dvh] shadow-2xl transition-transform duration-200 ease-out will-change-transform ${
            mobileOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          {SidebarContent}
        </div>
      </div>

      {/* Main Area */}
      <div className="flex flex-1 flex-col min-w-0">
        <header className="sticky top-0 z-30 border-b border-slate-200/90 dark:border-white/10 bg-white/95 dark:bg-[#0E1733]/95 backdrop-blur-sm">
          <div className="h-1 w-full bg-gradient-to-r from-[#2563EB] via-[#7C3AED] to-[#F5B942]" aria-hidden="true" />
          <div className="flex h-14 sm:h-16 items-center justify-between gap-1.5 sm:gap-3 px-2.5 sm:px-6 min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setMobileOpen(true)}
                className="lg:hidden inline-flex h-10 w-10 items-center justify-center rounded-lg border border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-300 shrink-0 active:scale-95 transition"
                aria-label="Open menu"
                aria-expanded={mobileOpen}
              >
                <Menu className="h-5 w-5" />
              </button>
              <div className="lg:hidden shrink-0 hidden min-[370px]:block">
                <EduVistaLogo variant="icon" size="xs" />
              </div>
              <div className="min-w-0 flex items-center gap-2">
                {activeItem && (
                  <span className={`hidden sm:inline-flex h-7 w-7 items-center justify-center rounded-lg ${activeItem.color.iconBg} ${activeItem.color.iconText} shrink-0`}>
                    <activeItem.icon className="h-4 w-4" />
                  </span>
                )}
                <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 min-w-0">
                  <span className="hidden sm:inline font-semibold text-[#7C3AED] dark:text-[#F5B942]">{roleLabel(userRole)}</span>
                  <span className="hidden sm:inline" aria-hidden="true">/</span>
                  <span className="font-semibold text-[#101B3D] dark:text-white truncate max-w-[110px] min-[390px]:max-w-[150px] sm:max-w-none">{activeItem?.label}</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
              {/* Search (Desktop) */}
              <div className="hidden md:flex relative items-center">
                <Search className="absolute left-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="search"
                  value={globalSearch}
                  onChange={(e) => onGlobalSearch(e.target.value)}
                  placeholder="Search students, notes..."
                  className="w-44 lg:w-56 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder-slate-400 outline-none focus:border-blue-500"
                />
              </div>

              {/* Dynamic Institute Selector (Owner & Superadmin) */}
              {(userRole === 'owner' || userRole === 'superadmin') && (
                <select
                  value={selectedInstituteId}
                  onChange={(e) => onSelectInstitute(e.target.value)}
                  aria-label="Select Institute"
                  className="hidden sm:block max-w-[160px] lg:max-w-[220px] truncate rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500"
                >
                  <option value="all">All Institutes</option>
                  {institutes.map((inst) => (
                    <option key={inst.id} value={inst.id}>
                      {inst.name}
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={() => onNavigate('notifications')}
                aria-label="Notifications"
                className="relative inline-flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-lg border border-pink-200 dark:border-pink-500/30 bg-pink-50 dark:bg-pink-500/10 text-pink-600 dark:text-pink-300 hover:bg-pink-100 dark:hover:bg-pink-500/20 transition shrink-0"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-gradient-to-r from-pink-600 to-rose-500 px-1 font-mono text-[10px] font-semibold text-white">
                    {unreadCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
                className="inline-flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-lg border border-amber-200 dark:border-amber-400/30 bg-amber-50 dark:bg-amber-400/10 text-amber-600 dark:text-[#F5B942] hover:bg-amber-100 dark:hover:bg-amber-400/20 transition shrink-0"
              >
                {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>

              {/* Profile Menu */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setProfileOpen((p) => !p)}
                  aria-label="Account menu"
                  aria-expanded={profileOpen}
                  className="flex h-10 sm:h-9 items-center gap-1.5 sm:gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-2 sm:px-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 transition shrink-0"
                >
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-blue-600 text-[11px] font-bold text-white sm:hidden">
                    {(userName || 'U').trim().charAt(0).toUpperCase()}
                  </span>
                  <div className="hidden sm:block max-w-[120px] truncate">
                    <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">{userName}</div>
                  </div>
                  <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                </button>
                {profileOpen && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setProfileOpen(false)} aria-hidden="true" />
                    <div className="absolute right-0 mt-2 w-60 max-w-[calc(100vw-24px)] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl py-2 z-50">
                      <div className="px-3.5 py-2 border-b border-slate-100 dark:border-slate-800">
                        <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">{userName}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 truncate">{userEmail}</div>
                        <div className="mt-1 text-xs font-medium text-blue-600 dark:text-blue-400">{roleLabel(userRole)}</div>
                      </div>
                      {(userRole === 'owner' || userRole === 'superadmin') && (
                        <div className="sm:hidden px-3.5 py-2 border-b border-slate-100 dark:border-slate-800">
                          <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Institute</label>
                          <select
                            value={selectedInstituteId}
                            onChange={(e) => { onSelectInstitute(e.target.value); setProfileOpen(false); }}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 outline-none"
                          >
                            <option value="all">All Institutes</option>
                            {institutes.map((inst) => (
                              <option key={inst.id} value={inst.id}>
                                {inst.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => { setProfileOpen(false); setConfirmLogout(true); }}
                        className="flex w-full items-center gap-2 px-3.5 py-2.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        Sign out
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </header>

        <main className="flex-1 px-3 py-4 sm:px-6 sm:py-6 lg:px-8 max-w-[1440px] w-full mx-auto min-w-0 overflow-x-clip">
          {children}
        </main>
      </div>

      {/* Sign Out Confirmation Dialog */}
      {confirmLogout && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl">
            <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Sign out of workspace?</h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Your authenticated session will be closed safely on this browser.
            </p>
            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmLogout(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => { setConfirmLogout(false); onSignOut(); }}
                className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
              >
                Sign out
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
