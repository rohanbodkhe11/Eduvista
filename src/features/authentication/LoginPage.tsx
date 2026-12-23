import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Eye,
  EyeOff,
  Loader2,
  ArrowRight,
  Lock,
  Mail,
  User,
  CheckCircle2,
  AlertCircle,
  ArrowLeft,
  ShieldCheck,
  Database,
  GraduationCap,
  BookOpen,
  Sparkles,
  Award,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../../app/AuthContext';
import { apiRequest } from '../../services/api';
import { EduVistaLogo } from '../../components/brand/EduVistaBrand';
import { EDUVISTA_BRAND } from '../../brand/tokens';

import { INSTITUTE_SITE_CONFIGS, INSTITUTE_SLUGS, type InstituteSlug } from '../sites/siteConfig';
import { isSupabaseConfigured, supabase } from '../../lib/supabase';

type AuthView = 'login' | 'forgot' | 'bootstrap' | 'activate';

const LOGIN_VISUAL = '/src/assets/images/academy_login_visual_1797870077479.jpg';

export function LoginPage({ onOpenInstituteSite }: { onOpenInstituteSite?: (slug: InstituteSlug) => void }) {
  const { signIn, bootstrapAdmin, systemInfo, sessionExpired, clearSessionExpired, refreshSystemInfo } = useAuth();
  const [retryingDb, setRetryingDb] = useState(false);
  const [view, setView] = useState<AuthView>(systemInfo?.needs_bootstrap ? 'bootstrap' : 'login');
  const [viewTouched, setViewTouched] = useState(false);

  useEffect(() => {
    if (!viewTouched && systemInfo?.needs_bootstrap) {
      setView('bootstrap');
    }
  }, [systemInfo?.needs_bootstrap, viewTouched]);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [actionToken, setActionToken] = useState<string | null>(null);
  const [tokenMode, setTokenMode] = useState<'activate' | 'reset'>('activate');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const act = params.get('activate');
    const rst = params.get('reset-token');
    if (act) {
      setActionToken(act);
      setTokenMode('activate');
      setView('activate');
      setViewTouched(true);
    } else if (rst) {
      setActionToken(rst);
      setTokenMode('reset');
      setView('activate');
      setViewTouched(true);
    }
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setInfoMessage(null);
    if (!email.trim() || !password) {
      setError('Please enter both your email address and password.');
      return;
    }
    setSubmitting(true);
    try {
      await signIn(email.trim(), password, rememberMe);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in. Check your credentials.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    if (fullName.trim().length < 2 || !email.trim() || password.length < 8) {
      setError('Enter your name, a valid email, and a password of at least 8 characters.');
      return;
    }
    setSubmitting(true);
    try {
      await bootstrapAdmin({
        full_name: fullName.trim(),
        email: email.trim(),
        password,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Initialization failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setInfoMessage(null);
    if (!email.trim()) {
      setError('Please enter your registered email address.');
      return;
    }
    setSubmitting(true);
    try {
      // Check revoked status server-side first
      await apiRequest('/api/auth/check-recovery-eligibility', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim() }),
      });
      const res = await apiRequest<{ message: string; delivery_status?: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim() }),
      });
      if (isSupabaseConfigured && supabase && res.delivery_status === 'not_configured') {
        const { error: sbErr } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${window.location.origin}/`,
        });
        if (sbErr) throw new Error(sbErr.message);
        setInfoMessage('Password reset link requested via Supabase Auth. Check your inbox (and note any free-tier email restrictions).');
      } else {
        setInfoMessage(res.message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not request password reset.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleActivatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !actionToken) return;
    setError(null);
    setInfoMessage(null);
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match. Please re-enter carefully.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>('/api/auth/activate', {
        method: 'POST',
        body: JSON.stringify({ token: actionToken, password }),
      });
      setInfoMessage(res.message);
      setPassword('');
      setConfirmPassword('');
      if (typeof window !== 'undefined') {
        window.history.replaceState({}, '', '/');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not activate or reset your password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative min-h-screen w-full overflow-hidden bg-gradient-to-br from-[#0B1228] via-[#101B3D] to-[#0B1228] text-white flex flex-col lg:flex-row">
      {/* Ambient Navy / Blue / Purple / Gold lighting */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        <div
          className="animate-mesh-drift absolute -top-1/3 -left-1/4 h-[680px] w-[680px] rounded-full opacity-35 blur-[120px]"
          style={{ background: 'radial-gradient(circle, #2563EB 0%, transparent 70%)' }}
        />
        <div
          className="animate-mesh-drift absolute -bottom-1/3 -right-1/4 h-[640px] w-[640px] rounded-full opacity-30 blur-[120px]"
          style={{ background: 'radial-gradient(circle, #7C3AED 0%, transparent 70%)', animationDelay: '-8s' }}
        />
        <div
          className="absolute top-[18%] right-[14%] h-[260px] w-[260px] rounded-full opacity-15 blur-[95px]"
          style={{ background: 'radial-gradient(circle, #F5B942 0%, transparent 70%)' }}
        />
        <div
          className="absolute inset-0 opacity-[0.045]"
          style={{
            backgroundImage: 'radial-gradient(circle at 1px 1px, #ffffff 1px, transparent 0)',
            backgroundSize: '36px 36px',
          }}
        />
      </div>

      {/* Left Column: EduVista Architectural Identity & Floating Academic Elements */}
      <section className="relative hidden lg:flex lg:w-[54%] flex-col justify-between p-12 xl:p-16 border-r border-white/10">
        <img
          src={LOGIN_VISUAL}
          alt="Contemporary academic learning environment"
          referrerPolicy="no-referrer"
          className="absolute inset-0 h-full w-full object-cover opacity-20 mix-blend-luminosity"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#0B1228] via-[#101B3D]/80 to-[#0B1228]/70" />

        {/* Subtle floating academic symbols */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <div className="animate-float-slow absolute top-[18%] right-[11%] flex h-12 w-12 items-center justify-center rounded-2xl border border-white/12 bg-white/[0.04] backdrop-blur-md">
            <GraduationCap className="h-6 w-6 text-[#F5B942]" />
          </div>
          <div
            className="animate-float-slow absolute top-[44%] right-[7%] flex h-11 w-11 items-center justify-center rounded-2xl border border-white/12 bg-white/[0.04] backdrop-blur-md"
            style={{ animationDelay: '-2.6s' }}
          >
            <BookOpen className="h-5 w-5 text-blue-300" />
          </div>
          <div
            className="animate-float-slow absolute bottom-[22%] right-[15%] flex h-10 w-10 items-center justify-center rounded-2xl border border-white/12 bg-white/[0.04] backdrop-blur-md"
            style={{ animationDelay: '-4.8s' }}
          >
            <Award className="h-5 w-5 text-purple-300" />
          </div>
        </div>

        {/* Official EduVista Wordmark */}
        <motion.div
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
          className="relative z-10"
        >
          <EduVistaLogo variant="full" theme="dark" size="lg" showTagline animated />
        </motion.div>

        {/* Center editorial statement */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.65, delay: 0.1, ease: [0.16, 1, 0.3, 1] }}
          className="relative z-10 max-w-xl"
        >
          <div className="mb-4 inline-flex items-center gap-2 text-xs font-semibold tracking-[0.14em] uppercase text-[#F5B942]">
            <Sparkles className="h-3.5 w-3.5" />
            <span>{EDUVISTA_BRAND.tagline}</span>
          </div>
          <h1 className="font-display text-4xl xl:text-[2.9rem] font-extrabold leading-[1.12] tracking-tight text-white">
            One unified campus platform for modern coaching institutes.
          </h1>
          <p className="mt-5 text-base leading-relaxed text-slate-300 max-w-lg">
            Manage admissions, attendance, immutable fee ledgers, shared faculty, study materials, AI-assisted question banks, and server-timed examinations from a single secure workspace.
          </p>

          <div className="mt-10 grid grid-cols-3 gap-6 border-t border-white/15 pt-7">
            <div>
              <div className="font-mono text-2xl font-bold text-white tabular-nums">
                {systemInfo?.pg_configured ? systemInfo.institutes_count : 0}
              </div>
              <div className="mt-1 text-xs text-slate-300">Active institutes</div>
            </div>
            <div>
              <div className="font-mono text-2xl font-bold text-white tabular-nums">4</div>
              <div className="mt-1 text-xs text-slate-300">Role-based portals</div>
            </div>
            <div>
              <div className="font-mono text-2xl font-bold text-[#F5B942] tabular-nums">
                {systemInfo?.pg_configured ? `${systemInfo.pg_table_count ?? 0}` : 'RLS'}
              </div>
              <div className="mt-1 text-xs text-slate-300">
                {systemInfo?.pg_configured ? 'PostgreSQL tables' : 'Row-level isolation'}
              </div>
            </div>
          </div>
        </motion.div>

        {/* Footer trust line */}
        <motion.div
          className="relative z-10 flex items-center gap-3 text-xs text-slate-400"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.3 }}
        >
          <ShieldCheck className="h-4 w-4 text-[#F5B942] shrink-0" />
          <span>Role authorization enforced exclusively by the backend database</span>
          <span aria-hidden="true">·</span>
          <span>MHT-CET / NEET / JEE / HSC</span>
        </motion.div>
      </section>

      {/* Right Column: Glassmorphism Auth Card */}
      <section className="relative flex flex-1 flex-col items-center justify-center px-4 py-8 sm:px-8 lg:px-14">
        {/* Compact mobile EduVista header */}
        <motion.div
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          className="mb-7 flex flex-col items-center text-center lg:hidden"
        >
          <EduVistaLogo variant="full" theme="dark" size="lg" showTagline animated />
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
          className="relative w-full max-w-[440px] rounded-2xl border border-white/14 bg-[#101B3D]/70 p-6 sm:p-9 backdrop-blur-xl shadow-2xl shadow-black/50"
        >
          {/* Gold hairline crown accent */}
          <div className="absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-[#F5B942]/80 to-transparent" />

          {sessionExpired && (
            <div className="mb-5 flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-[#F5B942]" />
              <div className="flex-1">Your previous session expired. Sign in again to continue.</div>
              <button type="button" onClick={clearSessionExpired} className="text-amber-300 hover:text-white">
                Dismiss
              </button>
            </div>
          )}

          {systemInfo && !systemInfo.pg_configured && (
            <div className="mb-5 flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100 leading-relaxed">
              <Database className="h-4 w-4 shrink-0 mt-0.5 text-[#F5B942]" />
              <div className="flex-1 min-w-0">
                <div className="font-semibold text-amber-200">
                  {systemInfo.pg_error && !systemInfo.pg_error.includes('not configured')
                    ? 'Database connection check failed'
                    : 'Database connection required'}
                </div>
                <p className="mt-0.5 text-amber-100/80">
                  Set <code className="font-mono text-[11px] bg-black/30 px-1 py-0.5 rounded">SUPABASE_DB_URL</code> (Supabase Transaction Pooler, port 6543) in your Vercel Environment Variables (Production) or Settings → Secrets, then redeploy.
                </p>
                {systemInfo.pg_error && (
                  <p className="mt-1 font-mono text-[10px] text-amber-200/90 break-words">
                    {systemInfo.pg_error}
                  </p>
                )}
                <button
                  type="button"
                  disabled={retryingDb}
                  onClick={async () => {
                    setRetryingDb(true);
                    try {
                      await refreshSystemInfo();
                    } finally {
                      setRetryingDb(false);
                    }
                  }}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/25 transition disabled:opacity-60"
                >
                  <RefreshCw className={`h-3 w-3 ${retryingDb ? 'animate-spin' : ''}`} />
                  {retryingDb ? 'Checking connection...' : 'Retry connection'}
                </button>
              </div>
            </div>
          )}

          <AnimatePresence mode="wait">
            {view === 'bootstrap' ? (
              <motion.form
                key="bootstrap"
                onSubmit={handleBootstrap}
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                transition={{ duration: 0.25 }}
                className="space-y-4"
              >
                <div>
                  <h2 className="font-display text-2xl font-bold text-white">Initialize EduVista</h2>
                  <p className="mt-1.5 text-sm text-slate-300">
                    Create your Superadmin account to unlock the live PostgreSQL workspace.
                  </p>
                </div>

                {error && (
                  <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Full name</label>
                  <div className="relative group">
                    <User className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 transition group-focus-within:text-[#F5B942]" />
                    <input
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Your full name"
                      required
                      className="w-full rounded-lg border border-white/15 bg-[#0B1228]/70 pl-10 pr-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/35"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Admin email address</label>
                  <div className="relative group">
                    <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 transition group-focus-within:text-[#F5B942]" />
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="admin@yourinstitute.edu"
                      required
                      className="w-full rounded-lg border border-white/15 bg-[#0B1228]/70 pl-10 pr-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/35"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Choose password</label>
                  <div className="relative group">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 transition group-focus-within:text-[#F5B942]" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      minLength={8}
                      required
                      className="w-full rounded-lg border border-white/15 bg-[#0B1228]/70 pl-10 pr-10 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/35"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white transition"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting || (!systemInfo?.pg_configured && !systemInfo?.supabase_configured)}
                  className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-900/40 transition hover:brightness-110 active:scale-[0.99] disabled:opacity-60"
                >
                  {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
                  <span>{submitting ? 'Initializing...' : 'Create Admin & Enter EduVista'}</span>
                </button>
              </motion.form>
            ) : view === 'forgot' ? (
              <motion.form
                key="forgot"
                onSubmit={handleForgot}
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                transition={{ duration: 0.25 }}
                className="space-y-4"
              >
                <div>
                  <h2 className="font-display text-2xl font-bold text-white">Reset password</h2>
                  <p className="mt-1.5 text-sm text-slate-300">
                    Enter your registered EduVista email to receive secure reset instructions.
                  </p>
                </div>

                {error && (
                  <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}
                {infoMessage && (
                  <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-200">
                    <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{infoMessage}</span>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Email address</label>
                  <div className="relative group">
                    <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 transition group-focus-within:text-[#F5B942]" />
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@institute.edu"
                      required
                      className="w-full rounded-lg border border-white/15 bg-[#0B1228]/70 pl-10 pr-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/35"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2.5 text-sm font-semibold text-white transition hover:brightness-110 disabled:opacity-60"
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>Send Reset Instructions</span>
                </button>

                <button
                  type="button"
                  onClick={() => { setError(null); setInfoMessage(null); setViewTouched(true); setView('login'); }}
                  className="flex w-full items-center justify-center gap-1.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white transition"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back to sign in
                </button>
              </motion.form>
            ) : view === 'activate' ? (
              <motion.form
                key="activate"
                onSubmit={handleActivatePassword}
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                transition={{ duration: 0.25 }}
                className="space-y-4"
              >
                <div>
                  <h2 className="font-display text-2xl font-bold text-white">
                    {tokenMode === 'reset' ? 'Set new password' : 'Activate your account'}
                  </h2>
                  <p className="mt-1.5 text-sm text-slate-300">
                    Choose a strong password (minimum 8 characters) to access your EduVista portal.
                  </p>
                </div>

                {error && (
                  <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}
                {infoMessage && (
                  <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-200">
                    <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{infoMessage}</span>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">New password</label>
                  <div className="relative group">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      minLength={8}
                      placeholder="Minimum 8 characters"
                      required
                      className="w-full rounded-lg border border-white/15 bg-[#0B1228]/70 pl-10 pr-10 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/35"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Confirm password</label>
                  <div className="relative group">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      minLength={8}
                      placeholder="Re-enter password"
                      required
                      className="w-full rounded-lg border border-white/15 bg-[#0B1228]/70 pl-10 pr-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/35"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting || Boolean(infoMessage)}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2.5 text-sm font-semibold text-white transition hover:brightness-110 disabled:opacity-60"
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>{tokenMode === 'reset' ? 'Save New Password' : 'Activate Account'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => { setError(null); setInfoMessage(null); setViewTouched(true); setView('login'); }}
                  className="flex w-full items-center justify-center gap-1.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white transition"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back to sign in
                </button>
              </motion.form>
            ) : (
              <motion.form
                key="login"
                onSubmit={handleLogin}
                initial={{ opacity: 0, x: -12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 12 }}
                transition={{ duration: 0.25 }}
                className="space-y-4"
              >
                <div>
                  <h2 className="font-display text-2xl font-bold text-white">Sign in to EduVista</h2>
                  <p className="mt-1.5 text-sm text-slate-300">
                    Enter your credentials to open your authorized institute dashboard.
                  </p>
                </div>

                {error && (
                  <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Email address</label>
                  <div className="relative group">
                    <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 transition group-focus-within:text-[#F5B942]" />
                    <input
                      type="email"
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@institute.edu"
                      required
                      className="w-full rounded-lg border border-white/15 bg-[#0B1228]/70 pl-10 pr-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/35"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-medium text-slate-300">Password</label>
                    <button
                      type="button"
                      onClick={() => { setError(null); setViewTouched(true); setView('forgot'); }}
                      className="text-xs font-medium text-blue-300 hover:text-[#F5B942] transition"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative group">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 transition group-focus-within:text-[#F5B942]" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      required
                      className="w-full rounded-lg border border-white/15 bg-[#0B1228]/70 pl-10 pr-10 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/35"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white transition"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pt-0.5">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="rounded border-white/20 bg-[#0B1228] text-[#2563EB] focus:ring-[#2563EB]"
                  />
                  <span>Keep me signed in on this device</span>
                </label>

                <button
                  type="submit"
                  disabled={submitting}
                  className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-900/40 transition hover:brightness-110 active:scale-[0.99] disabled:opacity-60"
                >
                  {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
                  <span>{submitting ? 'Signing in...' : 'Sign In'}</span>
                </button>

                {systemInfo?.needs_bootstrap && (
                  <button
                    type="button"
                    onClick={() => { setError(null); setViewTouched(true); setView('bootstrap'); }}
                    className="w-full pt-2 text-center text-xs text-[#F5B942] hover:underline transition"
                  >
                    First time here? Initialize Superadmin account
                  </button>
                )}
              </motion.form>
            )}
          </AnimatePresence>

          <div className="mt-6 flex items-center justify-between gap-2 border-t border-white/10 pt-4 text-[11px] text-slate-400">
            <span className="truncate font-medium text-slate-300">
              {EDUVISTA_BRAND.name} · {EDUVISTA_BRAND.tagline}
            </span>
            <span className="shrink-0">Secure RBAC</span>
          </div>
        </motion.div>

        {onOpenInstituteSite && (
          <div className="mt-6 w-full max-w-[440px] text-center">
            <div className="text-[11px] text-slate-400 mb-2">Visit Coaching Institute Websites</div>
            <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs">
              {INSTITUTE_SLUGS.map((slug) => (
                <button
                  key={slug}
                  type="button"
                  onClick={() => onOpenInstituteSite(slug)}
                  className="text-slate-300 hover:text-[#F5B942] transition underline-offset-4 hover:underline"
                >
                  {INSTITUTE_SITE_CONFIGS[slug].shortName} Classes
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
