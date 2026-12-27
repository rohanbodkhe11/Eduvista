import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'crypto';
import zlib from 'zlib';
import multer from 'multer';
import { extractText, getDocumentProxy } from 'unpdf';
import { z } from 'zod';
import { getConnectionMode, getPoolConfigError, isPgConfigured, sanitizePgError, testPgConnection } from './pg.js';
import { getPcmImportRuntimeState } from './mhtcet-pcm-2026-importer.js';
import {
  requirePool,
  hashPassword,
  verifyPassword,
  hashToken,
  isSupabaseAuthConfiguredServer,
  resolveSupabaseJwtUser,
  getCurrentAcademicYearId,
  logAuditPg,
} from './db-service.js';
import { generateQuizQuestions, isGeminiConfigured } from './gemini.js';
import { ensureStandardCourses } from './courses-seed.js';
import { registerQuizRoutes } from './quiz-routes.js';
import { registerQuestionBankRoutes } from './question-bank-routes.js';
import { issueFeePaymentAndReceipt, registerReceiptRoutes } from './receipt-routes.js';
import { ensureStaffPayrollSchema, registerPayrollRoutes } from './payroll-routes.js';
import {
  ensureQuizEngineSchema,
  getQuizSchemaInfo,
  mapQuizPgError,
  resolveValidSubjectAndCourse,
  SUBJECT_INVALID_MSG,
  SUBJECT_REQUIRED_MSG,
} from './quiz-schema.js';
import { ensureSyllabusSchema, syncOfficialSyllabi } from './syllabus-seed.js';
import { registerSyllabusRoutes } from './syllabus-routes.js';
import { ensureUpgradeSchema } from './upgrade-schema.js';
import { registerProvisioningRoutes } from './provisioning-routes.js';
import { registerFeeUpgradeRoutes } from './fee-upgrade-routes.js';
import { registerExamsTestsRoutes } from './exams-tests-routes.js';
import { ensureExamsTestsSchema } from './exams-schema.js';
import {
  examSecurityInputSchema,
  extractSecurityPolicy,
  registerExamSecurityRoutes,
  resolveNewExamSecurity,
} from './exam-security-routes.js';
import { registerChapterwisePracticeRoutes } from './chapterwise-practice-routes.js';
import { registerChapterPracticeRoutes } from './chapter-practice-routes.js';
import { registerBulkPublishRoutes } from './bulk-publish-routes.js';
import { registerAiAuditPyqRoutes } from './ai-audit-pyq-routes.js';
import { registerOnlinePyqRoutes } from './online-pyq-routes.js';
import {
  ensurePerformanceIndexes,
  getServerCache,
  invalidateServerCache,
  setServerCache,
} from './perf-indexes.js';
import {
  ensureStudyMaterialFolderSchema,
  normalizeCategory,
  registerStudyMaterialFolderRoutes,
} from './study-materials-routes.js';
import {
  ALLOWED_MATERIAL_MIMES,
  deleteFromSupabaseStorage,
  downloadFromSupabaseStorage,
  uploadMaterialToSupabaseStorage,
  type AllowedMaterialMime,
} from './storage.js';
import type { AppRole, AuthUser, DashboardSummary } from '../src/types/erp.js';

let cachedQuestionCols: { textCol: 'question_text' | 'stem'; orderCol: 'option_order' | 'sort_order' } | null = null;
let perfIndexesStarted = false;
let upgradeSchemaChecked = false;
let payrollSchemaChecked = false;
let publicEnquiriesReady = false;
let syllabusInitPromise: Promise<unknown> | null = null;

function ensureSyllabusSyncedOnce(pool: ReturnType<typeof requirePool>): Promise<unknown> {
  if (!syllabusInitPromise) {
    syllabusInitPromise = syncOfficialSyllabi(pool, { onlyIfNoChapters: true }).catch((err) => {
      console.error('[EduVista Syllabus Sync Error]', sanitizePgError(err));
      syllabusInitPromise = null;
    });
  }
  return syllabusInitPromise;
}

async function getQuestionSchema(pool: ReturnType<typeof requirePool>) {
  if (cachedQuestionCols) return cachedQuestionCols;
  const res = await pool.query(
    `SELECT table_name, column_name
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name IN ('questions', 'question_options')
       AND column_name IN ('question_text', 'stem', 'option_order', 'sort_order')`
  );
  const hasQuestionText = res.rows.some((r) => r.table_name === 'questions' && r.column_name === 'question_text');
  const hasOptionOrder = res.rows.some((r) => r.table_name === 'question_options' && r.column_name === 'option_order');
  cachedQuestionCols = {
    textCol: hasQuestionText ? 'question_text' : 'stem',
    orderCol: hasOptionOrder ? 'option_order' : 'sort_order',
  };
  return cachedQuestionCols;
}

async function ensurePublicEnquiriesTable(pool: ReturnType<typeof requirePool>) {
  if (publicEnquiriesReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public_enquiries (
      id uuid primary key default gen_random_uuid(),
      institute_id uuid references institutes(id) on delete set null,
      institute_slug text not null,
      full_name text not null,
      phone text not null,
      email text,
      course_interest text,
      student_class text,
      message text,
      source_page text not null default 'admissions',
      status text not null default 'new' check (status in ('new', 'contacted', 'admitted', 'closed')),
      created_at timestamptz not null default now()
    )
  `);
  publicEnquiriesReady = true;
}

function matchInstituteSlug(inst: { code?: string; name?: string }): string {
  const hay = `${inst.code || ''} ${inst.name || ''}`.toLowerCase();
  if (hay.includes('excellence') || hay.includes('ecc')) return 'excellence';
  if (hay.includes('saraswati') || hay.includes('scc')) return 'saraswati';
  if (hay.includes('dsp')) return 'dsp';
  return (inst.code || 'campus').toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

export const apiApp = express();

apiApp.set('trust proxy', 1);
apiApp.use(
  express.json({
    limit: '5mb',
    verify: (req, _res, buf) => {
      (req as AuthedRequest).rawBody = buf;
    },
  })
);

// Security headers on all API responses (no wildcard CORS on authenticated endpoints)
apiApp.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// Lightweight built-in gzip compression for JSON/text payloads >= 1 KB (zero extra dependencies)
apiApp.use((req, res, next) => {
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  if (!acceptEnc.includes('gzip') || req.method === 'HEAD') {
    next();
    return;
  }
  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    try {
      const jsonStr = JSON.stringify(body);
      if (!jsonStr || jsonStr.length < 1024 || res.headersSent || res.getHeader('Content-Encoding')) {
        return origJson(body);
      }
      const rawBuf = Buffer.from(jsonStr, 'utf8');
      zlib.gzip(rawBuf, { level: zlib.constants.Z_BEST_SPEED }, (err, compressed) => {
        if (err || res.headersSent) {
          if (!res.headersSent) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.send(rawBuf);
          }
          return;
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', String(compressed.length));
        res.end(compressed);
      });
      return res;
    } catch {
      return origJson(body);
    }
  }) as Response['json'];
  next();
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isValidUuid(val: unknown): val is string {
  return typeof val === 'string' && UUID_REGEX.test(val);
}

interface AuthedRequest extends Request {
  user?: AuthUser;
  tokenHash?: string;
  rawBody?: Buffer;
}

function sendError(res: Response, err: unknown, fallback = 'Database operation failed.') {
  const status = (err as { status?: number })?.status || 500;
  const raw = err instanceof Error ? err.message : fallback;
  const message = status >= 500 ? sanitizePgError(err) : raw;
  res.status(status).json({ error: message || fallback });
}

function asyncHandler(fn: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void>) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    fn(req, res, next).catch((err) => sendError(res, err));
  };
}

const SESSION_COOKIE_NAME = 'eduvista_session';
const SESSION_TTL_MS = 180 * 24 * 60 * 60 * 1000; // 180 days sliding until explicit logout
const SESSION_RENEW_THRESHOLD_MS = 90 * 24 * 60 * 60 * 1000;
const SESSION_CACHE_TTL_MS = 30_000; // 30s short-lived auth cache keyed by SHA-256 token hash
const MAX_SESSION_CACHE_ENTRIES = 1000;

interface CachedSessionEntry {
  user: AuthUser;
  accountId: string;
  sessionExpiresMs: number;
  cacheExpiresMs: number;
}

const sessionAuthCache = new Map<string, CachedSessionEntry>();

export function invalidateSessionCache(tokenHash?: string): void {
  if (!tokenHash) {
    sessionAuthCache.clear();
    return;
  }
  sessionAuthCache.delete(tokenHash);
}

export function invalidateSessionCacheForAccount(accountId: string): void {
  if (!accountId) return;
  for (const [key, entry] of sessionAuthCache.entries()) {
    if (entry.accountId === accountId) {
      sessionAuthCache.delete(key);
    }
  }
}

export function invalidateSessionCacheForAccounts(accountIds: string[]): void {
  if (!accountIds || accountIds.length === 0) return;
  const set = new Set(accountIds.map(String));
  for (const [key, entry] of sessionAuthCache.entries()) {
    if (set.has(entry.accountId)) {
      sessionAuthCache.delete(key);
    }
  }
}

function getCachedSession(tokenHash: string): CachedSessionEntry | null {
  const entry = sessionAuthCache.get(tokenHash);
  if (!entry) return null;
  const now = Date.now();
  if (now > entry.cacheExpiresMs || now > entry.sessionExpiresMs) {
    sessionAuthCache.delete(tokenHash);
    return null;
  }
  return entry;
}

function setCachedSession(tokenHash: string, entry: CachedSessionEntry): void {
  if (sessionAuthCache.size >= MAX_SESSION_CACHE_ENTRIES) {
    const oldestKey = sessionAuthCache.keys().next().value;
    if (oldestKey) sessionAuthCache.delete(oldestKey);
  }
  sessionAuthCache.set(tokenHash, entry);
}

function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return null;
}

function isSecureRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https' || req.secure) return true;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  return host.startsWith('localhost') || host.startsWith('127.0.0.1');
}

function setSessionCookie(req: Request, res: Response, rawToken: string, expiresAt: Date) {
  const maxAgeSec = Math.max(60, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  const encoded = encodeURIComponent(rawToken);
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const isHttps = proto === 'https' || req.secure;
  if (isHttps || isSecureRequest(req)) {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encoded}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=None; Partitioned`
    );
  } else {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encoded}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; SameSite=Lax`
    );
  }
}

function clearSessionCookie(req: Request, res: Response) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const isHttps = proto === 'https' || req.secure;
  if (isHttps || isSecureRequest(req)) {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`
    );
  } else {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`
    );
  }
}

function verifyCookieCsrf(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  if (req.headers['x-requested-with']) return true;
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    return Boolean(expectedHost && originHost === expectedHost);
  } catch {
    return false;
  }
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  try {
    let token = '';
    let viaCookie = false;
    const auth = req.headers.authorization;
    if (auth && auth.startsWith('Bearer ')) {
      token = auth.slice(7).trim();
    }
    if (!token) {
      const cookieToken = parseCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
      if (cookieToken) {
        token = cookieToken;
        viaCookie = true;
      }
    }
    if (!token) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }

    if (viaCookie && !verifyCookieCsrf(req)) {
      res.status(403).json({ error: 'Cross-site request blocked. Please refresh and try again.' });
      return;
    }

    const pool = requirePool();
    if (!perfIndexesStarted) {
      perfIndexesStarted = true;
      void ensurePerformanceIndexes(pool);
    }

    // Ensure additive upgrade columns exist once per server process
    if (!upgradeSchemaChecked) {
      await ensureUpgradeSchema(pool).catch(() => {});
      upgradeSchemaChecked = true;
    }

    // 1. Check custom hashed PostgreSQL session token (fast short-lived in-memory cache first)
    const tHash = hashToken(token);
    const cachedSess = getCachedSession(tHash);
    if (cachedSess) {
      req.user = cachedSess.user;
      req.tokenHash = tHash;
      next();
      return;
    }

    const sessRes = await pool.query(
      `SELECT a.id, a.email, a.full_name, a.phone, a.role, a.status,
              coalesce(a.account_status, a.status::text) AS account_status,
              a.institute_ids, a.teacher_id, a.student_id, a.last_login_at, s.expires_at
       FROM app_sessions s
       JOIN app_accounts a ON a.id = s.account_id
       WHERE s.token_hash = $1`,
      [tHash]
    );
    const row = sessRes.rows[0];
    if (row) {
      const expiresMs = new Date(row.expires_at).getTime();
      if (expiresMs < Date.now()) {
        invalidateSessionCache(tHash);
        await pool.query('DELETE FROM app_sessions WHERE token_hash = $1', [tHash]);
        if (viaCookie) clearSessionCookie(req, res);
        res.status(401).json({ error: 'Session expired. Please sign in again.' });
        return;
      }
      if (row.account_status === 'revoked') {
        invalidateSessionCacheForAccount(String(row.id));
        await pool.query('DELETE FROM app_sessions WHERE account_id = $1', [row.id]).catch(() => {});
        if (viaCookie) clearSessionCookie(req, res);
        res.status(403).json({ error: 'Your account has been revoked by an administrator. Contact your institute office.' });
        return;
      }
      if (row.status !== 'active') {
        invalidateSessionCacheForAccount(String(row.id));
        if (viaCookie) clearSessionCookie(req, res);
        res.status(403).json({ error: 'Account has been deactivated. Contact your administrator.' });
        return;
      }

      // Sliding renewal: keep user logged in across refreshes until explicit logout
      let effectiveExpiresMs = expiresMs;
      if (expiresMs - Date.now() < SESSION_RENEW_THRESHOLD_MS) {
        const nextExpiry = new Date(Date.now() + SESSION_TTL_MS);
        effectiveExpiresMs = nextExpiry.getTime();
        pool
          .query('UPDATE app_sessions SET expires_at = $1 WHERE token_hash = $2', [nextExpiry, tHash])
          .catch(() => {});
        if (viaCookie && req.headers['x-eduvista-tab-mode'] !== '1') {
          setSessionCookie(req, res, token, nextExpiry);
        }
      }

      const authUser: AuthUser = {
        id: row.id,
        email: row.email,
        full_name: row.full_name,
        phone: row.phone || undefined,
        role: row.role as AppRole,
        status: row.status,
        institute_ids: Array.isArray(row.institute_ids) ? row.institute_ids : [],
        teacher_id: row.teacher_id ?? null,
        student_id: row.student_id ?? null,
        last_login_at: row.last_login_at ? new Date(row.last_login_at).toISOString() : undefined,
      };
      setCachedSession(tHash, {
        user: authUser,
        accountId: String(row.id),
        sessionExpiresMs: effectiveExpiresMs,
        cacheExpiresMs: Date.now() + SESSION_CACHE_TTL_MS,
      });
      req.user = authUser;
      req.tokenHash = tHash;
      next();
      return;
    }

    // 2. Fallback: verify Supabase Auth JWT server-side & load authoritative DB role/memberships
    const supaUser = await resolveSupabaseJwtUser(pool, token);
    if (supaUser) {
      req.user = supaUser;
      next();
      return;
    }

    if (viaCookie) clearSessionCookie(req, res);
    res.status(401).json({ error: 'Invalid or expired session. Please sign in again.' });
  } catch (err) {
    sendError(res, err, 'Authentication verification failed.');
  }
}

function requireRole(...allowed: AppRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.user || !allowed.includes(req.user.role)) {
      res.status(403).json({ error: 'You do not have permission to perform this action.' });
      return;
    }
    next();
  };
}

function canAccessInstitute(user: AuthUser, instituteId: string): boolean {
  if (user.role === 'superadmin') return true;
  return user.institute_ids.includes(instituteId);
}

// ---------------------------------------------------------------------------
// HEALTH CHECK & SYSTEM INFO (Never exposes credentials, hosts, or URLs)
// ---------------------------------------------------------------------------
apiApp.get('/api/health', asyncHandler(async (_req, res) => {
  const configured = isPgConfigured();
  const status = configured ? await testPgConnection() : { ok: false, tableCount: 0, poolMode: 'unconfigured', error: getPoolConfigError() };
  let qbStats: Record<string, unknown> | undefined;
  if (status.ok) {
    try {
      const pool = requirePool();
      const qbRes = await pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false)::int AS total_questions,
           COUNT(*) FILTER (WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false AND approval_status = 'approved')::int AS approved_questions,
           COUNT(*) FILTER (WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false AND approval_status = 'approved' AND COALESCE(practice_published, false) = true)::int AS practice_published,
           COUNT(*) FILTER (WHERE source_bank_question_id IS NULL AND is_flagged = true)::int AS flagged_questions
         FROM public.questions`
      );
      const pcmRes = await pool.query(
        `SELECT s.status, s.total_chapters, s.total_imported, s.total_flagged,
                COUNT(DISTINCT q.id)::int AS db_questions,
                COUNT(DISTINCT q.id) FILTER (WHERE q.subject_name = 'Physics')::int AS physics_count,
                COUNT(DISTINCT q.id) FILTER (WHERE q.subject_name = 'Chemistry')::int AS chemistry_count,
                COUNT(DISTINCT q.id) FILTER (WHERE q.subject_name = 'Mathematics')::int AS mathematics_count,
                COUNT(DISTINCT qa.id)::int AS asset_count
         FROM public.question_bank_sources s
         LEFT JOIN public.questions q ON q.source_pdf_id = s.id AND q.source_bank_question_id IS NULL
         LEFT JOIN public.question_assets qa ON qa.source_pdf_id = s.id
         WHERE s.parser_format = 'classified_pcm_cards'
         GROUP BY s.id
         ORDER BY s.created_at DESC
         LIMIT 1`
      );
      const runtimeState = getPcmImportRuntimeState();
      qbStats = {
        ...(qbRes.rows[0] || {}),
        pcm_2026_bank: pcmRes.rows[0] || null,
        ...(runtimeState.lastError ? { pcm_import_error: runtimeState.lastError } : {}),
      };
    } catch {
      qbStats = undefined;
    }
  }
  res.status(status.ok ? 200 : 503).json({
    status: status.ok ? 'ok' : 'error',
    runtime: process.env.VERCEL ? 'vercel-serverless' : 'node-server',
    database: {
      configured,
      connected: status.ok,
      table_count: status.tableCount,
      pool_mode: status.poolMode,
      latency_ms: status.latencyMs ?? null,
      error: status.ok ? undefined : status.error,
    },
    auth: {
      supabase_auth_configured: isSupabaseAuthConfiguredServer(),
      pg_session_auth_enabled: status.ok,
    },
    ...(qbStats ? { question_bank: qbStats } : {}),
    timestamp: new Date().toISOString(),
  });
}));

let cachedSystemInfo: { data: Record<string, unknown>; expiresAt: number } | null = null;
const publicSiteCache = new Map<string, { data: Record<string, unknown>; expiresAt: number }>();

function clearPublicSiteCache() {
  publicSiteCache.clear();
  cachedSystemInfo = null;
}

apiApp.get('/api/system/info', asyncHandler(async (_req, res) => {
  if (cachedSystemInfo && Date.now() < cachedSystemInfo.expiresAt) {
    res.json(cachedSystemInfo.data);
    return;
  }
  const pgConfigured = isPgConfigured();
  const pgStatus = pgConfigured
    ? await testPgConnection()
    : { ok: false, tableCount: 0, poolMode: getConnectionMode(), error: getPoolConfigError() };
  let needsBootstrap = false;
  let institutesCount = 0;
  let appName = 'EduVista';
  let brandTagline = 'Learn • Practice • Excel';

  if (pgStatus.ok) {
    const pool = requirePool();
    const [accRes, instRes, setRes] = await Promise.all([
      pool.query('SELECT count(*)::int AS cnt FROM app_accounts'),
      pool.query('SELECT count(*)::int AS cnt FROM institutes WHERE is_active = true'),
      pool.query('SELECT app_name, brand_tagline FROM platform_settings ORDER BY created_at ASC LIMIT 1'),
    ]);
    needsBootstrap = (accRes.rows[0]?.cnt ?? 0) === 0;
    institutesCount = instRes.rows[0]?.cnt ?? 0;
    if (setRes.rows[0]) {
      appName = setRes.rows[0].app_name;
      brandTagline = setRes.rows[0].brand_tagline;
    }
  }

  const payload = {
    mode: pgStatus.ok ? 'supabase' : 'unconfigured',
    supabase_configured: isSupabaseAuthConfiguredServer(),
    pg_configured: pgStatus.ok,
    pg_table_count: pgStatus.tableCount,
    pg_pool_mode: pgStatus.poolMode,
    pg_error: pgStatus.ok ? undefined : pgStatus.error,
    needs_bootstrap: needsBootstrap,
    ai_configured: isGeminiConfigured(),
    app_name: appName,
    brand_tagline: brandTagline,
    institutes_count: institutesCount,
  };
  if (pgStatus.ok) {
    cachedSystemInfo = { data: payload, expiresAt: Date.now() + 30_000 };
  }
  res.json(payload);
}));

// ---------------------------------------------------------------------------
// PUBLIC INSTITUTE SITES (Read-only campus, courses, syllabus, faculty & enquiry)
// Exposes ONLY intentionally public catalog data — zero private student/fee data
// ---------------------------------------------------------------------------
apiApp.get('/api/public/site/:slug', asyncHandler(async (req, res) => {
  const slug = String(req.params.slug || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{2,40}$/.test(slug)) {
    res.status(400).json({ error: 'Invalid institute site identifier.' });
    return;
  }
  const hit = publicSiteCache.get(slug);
  if (hit && Date.now() < hit.expiresAt) {
    res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=300');
    res.json(hit.data);
    return;
  }
  const pool = requirePool();
  await ensureSyllabusSyncedOnce(pool);
  const [instRes, coursesRes, subjectsRes, chaptersRes, syllabusPdfsRes] = await Promise.all([
    pool.query(
      'SELECT id, code, name, location, address, contact_phone, email, website, academic_year, is_active FROM institutes WHERE is_active = true ORDER BY created_at ASC'
    ),
    pool.query(
      'SELECT id, code, name, exam_target, description, default_fee, academic_year, syllabus_note, is_active FROM courses WHERE is_active = true ORDER BY created_at ASC, code ASC'
    ),
    pool.query(
      'SELECT id, course_id, code, name, sort_order, streams, subject_group FROM subjects WHERE coalesce(is_active, true) = true ORDER BY sort_order ASC, name ASC'
    ),
    pool.query(
      'SELECT id, subject_id, chapter_number, name, class_level, section_group, weightage_marks FROM chapters ORDER BY chapter_number ASC, name ASC'
    ),
    pool
      .query(
        'SELECT id, course_id, title, academic_year, original_filename, size_bytes, created_at FROM course_syllabus_pdfs ORDER BY created_at DESC'
      )
      .catch(() => ({ rows: [] })),
  ]);

  const institute = instRes.rows.find((i) => matchInstituteSlug(i) === slug) || null;
  if (!institute) {
    res.status(404).json({ error: 'Institute website not found.' });
    return;
  }

  // Run public non-PII batch & faculty queries in parallel
  const [batchesRes, facultyRes] = await Promise.all([
    pool
      .query(
        `SELECT b.id, b.course_id, b.name, b.stream, b.schedule_summary, b.start_date, b.capacity, b.faculty_name,
                ay.label AS academic_year,
                coalesce((SELECT count(*)::int FROM enrollments e WHERE e.batch_id = b.id AND e.status = 'active'), 0) AS enrolled_count
         FROM batches b
         LEFT JOIN academic_years ay ON ay.id = b.academic_year_id
         WHERE b.institute_id = $1 AND b.is_active = true
         ORDER BY b.name ASC`,
        [institute.id]
      )
      .catch(() => ({ rows: [] })),
    pool
      .query(
        `SELECT DISTINCT t.id, t.full_name, t.qualification, t.specialization, t.experience_years
         FROM teachers t
         JOIN teacher_assignments ta ON ta.teacher_id = t.id
         WHERE ta.institute_id = $1 AND t.employment_status = 'active'
         ORDER BY t.full_name ASC`,
        [institute.id]
      )
      .catch(() => ({ rows: [] })),
  ]);

  const payload = {
    institute: { ...institute, slug: matchInstituteSlug(institute) },
    sister_institutes: instRes.rows.map((i) => ({
      id: i.id,
      code: i.code,
      name: i.name,
      location: i.location,
      slug: matchInstituteSlug(i),
    })),
    courses: coursesRes.rows,
    subjects: subjectsRes.rows,
    chapters: chaptersRes.rows,
    batches: batchesRes.rows.map((b) => ({
      ...b,
      available_seats: b.capacity != null ? Math.max(0, Number(b.capacity) - Number(b.enrolled_count || 0)) : null,
    })),
    faculty: facultyRes.rows,
    syllabus_pdfs: syllabusPdfsRes.rows,
  };
  publicSiteCache.set(slug, { data: payload, expiresAt: Date.now() + 300_000 });
  res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=300');
  res.json(payload);
}));

apiApp.post('/api/public/enquiry', asyncHandler(async (req, res) => {
  const schema = z.object({
    institute_slug: z.string().min(2).max(40),
    full_name: z.string().trim().min(2).max(120),
    phone: z.string().trim().min(8).max(20),
    email: z.string().trim().email().optional().or(z.literal('')),
    course_interest: z.string().trim().max(120).optional(),
    student_class: z.string().trim().max(40).optional(),
    message: z.string().trim().max(1000).optional(),
    source_page: z.enum(['admissions', 'contact', 'home']).default('admissions'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid name and mobile number (at least 8 digits).' });
    return;
  }
  const d = parsed.data;
  const pool = requirePool();
  await ensurePublicEnquiriesTable(pool);

  const instRes = await pool.query('SELECT id, code, name FROM institutes WHERE is_active = true');
  const inst = instRes.rows.find((i) => matchInstituteSlug(i) === d.institute_slug.toLowerCase());

  const ins = await pool.query(
    `INSERT INTO public_enquiries (institute_id, institute_slug, full_name, phone, email, course_interest, student_class, message, source_page)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING id, institute_slug, full_name, course_interest, created_at`,
    [
      inst?.id || null,
      d.institute_slug.toLowerCase(),
      d.full_name,
      d.phone,
      d.email || null,
      d.course_interest || null,
      d.student_class || null,
      d.message || null,
      d.source_page,
    ]
  );

  await logAuditPg(pool, undefined, 'PUBLIC_ENQUIRY_SUBMITTED', 'public_enquiries', ins.rows[0].id, inst?.id || null, {
    institute_slug: d.institute_slug.toLowerCase(),
    course_interest: d.course_interest || null,
  });

  res.status(201).json({
    ok: true,
    reference_id: ins.rows[0].id.slice(0, 8).toUpperCase(),
    enquiry: ins.rows[0],
  });
}));

apiApp.get('/api/admin/enquiries', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  await ensurePublicEnquiriesTable(pool);
  const user = req.user!;
  const rows =
    user.role === 'superadmin'
      ? await pool.query('SELECT * FROM public_enquiries ORDER BY created_at DESC LIMIT 200')
      : await pool.query(
          'SELECT * FROM public_enquiries WHERE institute_id = ANY($1::uuid[]) OR institute_id IS NULL ORDER BY created_at DESC LIMIT 200',
          [user.institute_ids]
        );
  res.json({ items: rows.rows });
}));

apiApp.patch('/api/admin/enquiries/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid enquiry ID.' });
    return;
  }
  const status = String(req.body?.status || '');
  if (!['new', 'contacted', 'admitted', 'closed'].includes(status)) {
    res.status(400).json({ error: 'Invalid status value.' });
    return;
  }
  const pool = requirePool();
  await ensurePublicEnquiriesTable(pool);
  const existing = await pool.query('SELECT institute_id FROM public_enquiries WHERE id = $1', [req.params.id]);
  if (!existing.rows[0]) {
    res.status(404).json({ error: 'Enquiry not found.' });
    return;
  }
  if (existing.rows[0].institute_id && !canAccessInstitute(req.user!, existing.rows[0].institute_id)) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }
  const upd = await pool.query('UPDATE public_enquiries SET status = $1 WHERE id = $2 RETURNING *', [status, req.params.id]);
  res.json({ item: upd.rows[0] });
}));

// ---------------------------------------------------------------------------
// AUTHENTICATION (PostgreSQL-backed scrypt sessions + Supabase Auth compatible)
// ---------------------------------------------------------------------------
apiApp.post('/api/auth/bootstrap', asyncHandler(async (req, res) => {
  const pool = requirePool();
  const existingCount = await pool.query('SELECT count(*)::int AS cnt FROM app_accounts');
  if ((existingCount.rows[0]?.cnt ?? 0) > 0) {
    res.status(409).json({ error: 'Platform already initialized. Please sign in.' });
    return;
  }
  const schema = z.object({
    full_name: z.string().min(2).max(120),
    email: z.string().email(),
    password: z.string().min(8).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter your name, a valid email, and a password of at least 8 characters.' });
    return;
  }
  const instRes = await pool.query('SELECT id FROM institutes');
  const instIds = instRes.rows.map((r) => r.id as string);
  const { salt, hash } = hashPassword(parsed.data.password);

  const inserted = await pool.query(
    `INSERT INTO app_accounts (email, full_name, role, status, institute_ids, password_salt, password_hash, last_login_at)
     VALUES ($1, $2, 'superadmin', 'active', $3::uuid[], $4, $5, now())
     RETURNING id, email, full_name, phone, role, status, institute_ids, last_login_at`,
    [parsed.data.email.toLowerCase(), parsed.data.full_name.trim(), instIds, salt, hash]
  );
  const acc = inserted.rows[0];
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await pool.query(
    'INSERT INTO app_sessions (token_hash, account_id, expires_at) VALUES ($1, $2, $3)',
    [hashToken(rawToken), acc.id, expiresAt]
  );
  clearPublicSiteCache();
  const isTabScoped = Boolean(req.body?.tabScoped) || req.headers['x-eduvista-tab-mode'] === '1';
  if (!isTabScoped) {
    setSessionCookie(req, res, rawToken, expiresAt);
  }
  await logAuditPg(pool, { id: acc.id, role: acc.role }, 'SUPERADMIN_INITIALIZED', 'app_accounts', acc.id, null, { email: acc.email });
  res.status(201).json({ token: rawToken, expiresAt: expiresAt.toISOString(), user: acc });
}));

apiApp.post('/api/auth/login', asyncHandler(async (req, res) => {
  const pool = requirePool();
  const schema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
    rememberMe: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid email address and password.' });
    return;
  }
  const email = parsed.data.email.toLowerCase();
  await ensureUpgradeSchema(pool).catch(() => {});
  const accRes = await pool.query(
    `SELECT id, email, full_name, phone, role, status,
            coalesce(account_status, status::text) AS account_status,
            institute_ids, teacher_id, student_id, password_salt, password_hash
     FROM app_accounts WHERE email = $1`,
    [email]
  );
  const acc = accRes.rows[0];
  if (!acc) {
    await logAuditPg(pool, undefined, 'LOGIN_FAILED', 'auth', email, null, { email });
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }
  if (acc.account_status === 'revoked') {
    await logAuditPg(pool, undefined, 'LOGIN_BLOCKED_REVOKED', 'auth', acc.id, null, { email });
    res.status(403).json({ error: 'Your account has been revoked by an administrator. Contact your institute office.' });
    return;
  }
  if (acc.account_status === 'pending_activation') {
    res.status(403).json({ error: 'Your account is pending activation. Please click the activation link in your welcome email or ask your administrator to resend the invitation.' });
    return;
  }
  if (!verifyPassword(parsed.data.password, acc.password_salt, acc.password_hash)) {
    await logAuditPg(pool, undefined, 'LOGIN_FAILED', 'auth', email, null, { email });
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }
  if (acc.status !== 'active') {
    res.status(403).json({ error: 'Your account is deactivated. Contact your administrator.' });
    return;
  }
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await pool.query('INSERT INTO app_sessions (token_hash, account_id, expires_at) VALUES ($1, $2, $3)', [
    hashToken(rawToken),
    acc.id,
    expiresAt,
  ]);
  await pool.query('UPDATE app_accounts SET last_login_at = now() WHERE id = $1', [acc.id]);
  await logAuditPg(pool, { id: acc.id, role: acc.role }, 'LOGIN_SUCCESS', 'auth', acc.id);
  const isTabScoped = Boolean(req.body?.tabScoped) || req.headers['x-eduvista-tab-mode'] === '1';
  if (!isTabScoped) {
    setSessionCookie(req, res, rawToken, expiresAt);
  }
  res.json({
    token: rawToken,
    expiresAt: expiresAt.toISOString(),
    user: {
      id: acc.id,
      email: acc.email,
      full_name: acc.full_name,
      phone: acc.phone || undefined,
      role: acc.role,
      status: acc.status,
      institute_ids: acc.institute_ids || [],
      teacher_id: acc.teacher_id ?? null,
      student_id: acc.student_id ?? null,
    },
  });
}));

apiApp.post('/api/auth/logout', asyncHandler(async (req, res) => {
  const pool = isPgConfigured() ? requirePool() : null;
  const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7).trim() : null;
  const cookieToken = parseCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
  const usingCookieOnly = !bearer && Boolean(cookieToken);
  if (usingCookieOnly && !verifyCookieCsrf(req)) {
    res.status(403).json({ error: 'Cross-site logout request blocked.' });
    return;
  }
  const rawToken = bearer || cookieToken;
  if (rawToken && pool) {
    const tHash = hashToken(rawToken);
    invalidateSessionCache(tHash);
    const delRes = await pool.query('DELETE FROM app_sessions WHERE token_hash = $1 RETURNING account_id', [tHash]).catch(() => ({ rows: [] }));
    const accId = delRes.rows[0]?.account_id;
    if (accId) {
      await logAuditPg(pool, { id: String(accId), role: 'user' }, 'LOGOUT', 'auth', String(accId)).catch(() => {});
    }
  }
  if (!bearer && cookieToken) {
    clearSessionCookie(req, res);
  }
  res.json({ ok: true });
}));

apiApp.get('/api/auth/me', requireAuth, asyncHandler(async (req, res) => {
  res.json({ user: req.user });
}));

// Forgot password handled by registerProvisioningRoutes (checks revoked status & sends via Resend)

// ---------------------------------------------------------------------------
// DASHBOARD SUMMARY (100% real SQL aggregations — strictly scoped)
// ---------------------------------------------------------------------------
apiApp.get('/api/dashboard/summary', requireAuth, asyncHandler(async (req, res) => {
  const t0 = Date.now();
  const pool = requirePool();
  const user = req.user!;
  const instParam = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
  if (instParam) {
    if (!isValidUuid(instParam)) {
      res.status(400).json({ error: 'Invalid institute ID.' });
      return;
    }
    if (!canAccessInstitute(user, instParam)) {
      res.status(403).json({ error: 'Unauthorized institute filter.' });
      return;
    }
  }

  const isFinance = user.role === 'superadmin' || user.role === 'owner';
  const cacheKey = `dashboard:${user.role}:${user.id}:${instParam || 'all'}`;
  if (req.query.refresh !== '1') {
    const cached = getServerCache<DashboardSummary>(cacheKey);
    if (cached) {
      res.setHeader('Server-Timing', `dashboard;dur=${Date.now() - t0};desc="cache"`);
      res.json(cached);
      return;
    }
  }

  const allowedInstIds = user.role === 'superadmin'
    ? (await pool.query('SELECT id FROM institutes')).rows.map((r) => r.id as string)
    : user.institute_ids;
  const targetIds = instParam ? [instParam] : allowedInstIds;

  if (targetIds.length === 0) {
    res.json({
      total_institutes: 0, total_owners: 0, total_teachers: 0, total_students: 0,
      active_users: 0, total_courses: 0, active_exams: 0, new_admissions: 0,
      today_present: 0, today_absent: 0, today_late: 0, attendance_rate: 0,
      total_fee_collection: 0, pending_fees: 0, total_payroll_paid: 0,
      storage_used_bytes: 0, storage_quota_bytes: 1073741824,
      bandwidth_30d_bytes: 0, bandwidth_quota_bytes: 2147483648,
      institute_breakdown: [], course_distribution: [], monthly_collection: [], attendance_trend: [],
    } satisfies DashboardSummary);
    return;
  }

  // Consolidated from 18 separate round-trips down to 5 parallel batched queries!
  const kpiPromise = user.role === 'student' && user.student_id
    ? pool.query(
        `SELECT
           (SELECT count(*)::int FROM institutes WHERE is_active = true AND id = ANY($1::uuid[])) AS total_institutes,
           (SELECT count(*)::int FROM app_accounts WHERE role = 'owner') AS total_owners,
           (SELECT count(distinct ta.teacher_id)::int FROM teacher_assignments ta WHERE ta.institute_id = ANY($2::uuid[]) AND ta.is_active = true) AS total_teachers,
           (SELECT count(*)::int FROM students WHERE institute_id = ANY($2::uuid[]) AND status = 'active' AND COALESCE(is_hidden, false) = false) AS total_students,
           (SELECT count(*)::int FROM app_accounts WHERE status = 'active') AS active_users,
           (SELECT count(*)::int FROM courses WHERE is_active = true) AS total_courses,
           (SELECT count(*)::int FROM quizzes WHERE is_published = true OR status = 'published') AS active_exams,
           coalesce((SELECT count(*)::int FROM attendance_records ar JOIN attendance_sessions s ON s.id = ar.session_id WHERE ar.student_id = $3 AND s.session_date = current_date AND ar.status = 'present'), 0) AS present,
           coalesce((SELECT count(*)::int FROM attendance_records ar JOIN attendance_sessions s ON s.id = ar.session_id WHERE ar.student_id = $3 AND s.session_date = current_date AND ar.status = 'absent'), 0) AS absent,
           coalesce((SELECT count(*)::int FROM attendance_records ar JOIN attendance_sessions s ON s.id = ar.session_id WHERE ar.student_id = $3 AND s.session_date = current_date AND ar.status = 'late'), 0) AS late,
           0::numeric AS collected,
           0::numeric AS pending,
           0::numeric AS payroll_paid,
           coalesce((SELECT sum(size_bytes)::bigint FROM file_metadata), 0) AS storage_used,
           coalesce((SELECT sum(bytes_delta)::bigint FROM storage_usage_logs WHERE event_type IN ('download','signed_url') AND created_at >= now() - interval '30 days'), 0) AS bw_30d,
           coalesce((SELECT storage_quota_bytes FROM platform_settings ORDER BY created_at ASC LIMIT 1), 1073741824) AS storage_quota,
           coalesce((SELECT bandwidth_quota_bytes FROM platform_settings ORDER BY created_at ASC LIMIT 1), 2147483648) AS bw_quota`,
        [allowedInstIds, targetIds, user.student_id]
      )
    : isFinance
    ? pool.query(
        `SELECT
           (SELECT count(*)::int FROM institutes WHERE is_active = true AND id = ANY($1::uuid[])) AS total_institutes,
           (SELECT count(*)::int FROM app_accounts WHERE role = 'owner') AS total_owners,
           (SELECT count(distinct ta.teacher_id)::int FROM teacher_assignments ta WHERE ta.institute_id = ANY($2::uuid[]) AND ta.is_active = true) AS total_teachers,
           (SELECT count(*)::int FROM students WHERE institute_id = ANY($2::uuid[]) AND status = 'active' AND COALESCE(is_hidden, false) = false) AS total_students,
           (SELECT count(*)::int FROM app_accounts WHERE status = 'active') AS active_users,
           (SELECT count(*)::int FROM courses WHERE is_active = true) AS total_courses,
           (SELECT count(*)::int FROM quizzes WHERE is_published = true OR status = 'published') AS active_exams,
           coalesce((SELECT count(*)::int FROM attendance_records ar JOIN attendance_sessions s ON s.id = ar.session_id WHERE s.institute_id = ANY($2::uuid[]) AND s.session_date = current_date AND ar.status = 'present'), 0) AS present,
           coalesce((SELECT count(*)::int FROM attendance_records ar JOIN attendance_sessions s ON s.id = ar.session_id WHERE s.institute_id = ANY($2::uuid[]) AND s.session_date = current_date AND ar.status = 'absent'), 0) AS absent,
           coalesce((SELECT count(*)::int FROM attendance_records ar JOIN attendance_sessions s ON s.id = ar.session_id WHERE s.institute_id = ANY($2::uuid[]) AND s.session_date = current_date AND ar.status = 'late'), 0) AS late,
           coalesce((SELECT sum(fa.total_paid)::numeric FROM student_fee_accounts fa JOIN students s ON s.id = fa.student_id WHERE fa.institute_id = ANY($2::uuid[]) AND s.status = 'active' AND COALESCE(s.is_hidden, false) = false), 0) AS collected,
           coalesce((SELECT sum(fa.balance_due)::numeric FROM student_fee_accounts fa JOIN students s ON s.id = fa.student_id WHERE fa.institute_id = ANY($2::uuid[]) AND s.status = 'active' AND COALESCE(s.is_hidden, false) = false), 0) AS pending,
           coalesce((SELECT sum(amount_paid)::numeric FROM staff_payment_records WHERE institute_id = ANY($2::uuid[])), 0) AS payroll_paid,
           coalesce((SELECT sum(size_bytes)::bigint FROM file_metadata), 0) AS storage_used,
           coalesce((SELECT sum(bytes_delta)::bigint FROM storage_usage_logs WHERE event_type IN ('download','signed_url') AND created_at >= now() - interval '30 days'), 0) AS bw_30d,
           coalesce((SELECT storage_quota_bytes FROM platform_settings ORDER BY created_at ASC LIMIT 1), 1073741824) AS storage_quota,
           coalesce((SELECT bandwidth_quota_bytes FROM platform_settings ORDER BY created_at ASC LIMIT 1), 2147483648) AS bw_quota`,
        [allowedInstIds, targetIds]
      )
    : pool.query(
        `SELECT
           (SELECT count(*)::int FROM institutes WHERE is_active = true AND id = ANY($1::uuid[])) AS total_institutes,
           (SELECT count(*)::int FROM app_accounts WHERE role = 'owner') AS total_owners,
           (SELECT count(distinct ta.teacher_id)::int FROM teacher_assignments ta WHERE ta.institute_id = ANY($2::uuid[]) AND ta.is_active = true) AS total_teachers,
           (SELECT count(*)::int FROM students WHERE institute_id = ANY($2::uuid[]) AND status = 'active' AND COALESCE(is_hidden, false) = false) AS total_students,
           (SELECT count(*)::int FROM app_accounts WHERE status = 'active') AS active_users,
           (SELECT count(*)::int FROM courses WHERE is_active = true) AS total_courses,
           (SELECT count(*)::int FROM quizzes WHERE is_published = true OR status = 'published') AS active_exams,
           coalesce((SELECT count(*)::int FROM attendance_records ar JOIN attendance_sessions s ON s.id = ar.session_id WHERE s.institute_id = ANY($2::uuid[]) AND s.session_date = current_date AND ar.status = 'present'), 0) AS present,
           coalesce((SELECT count(*)::int FROM attendance_records ar JOIN attendance_sessions s ON s.id = ar.session_id WHERE s.institute_id = ANY($2::uuid[]) AND s.session_date = current_date AND ar.status = 'absent'), 0) AS absent,
           coalesce((SELECT count(*)::int FROM attendance_records ar JOIN attendance_sessions s ON s.id = ar.session_id WHERE s.institute_id = ANY($2::uuid[]) AND s.session_date = current_date AND ar.status = 'late'), 0) AS late,
           0::numeric AS collected,
           0::numeric AS pending,
           0::numeric AS payroll_paid,
           coalesce((SELECT sum(size_bytes)::bigint FROM file_metadata), 0) AS storage_used,
           coalesce((SELECT sum(bytes_delta)::bigint FROM storage_usage_logs WHERE event_type IN ('download','signed_url') AND created_at >= now() - interval '30 days'), 0) AS bw_30d,
           coalesce((SELECT storage_quota_bytes FROM platform_settings ORDER BY created_at ASC LIMIT 1), 1073741824) AS storage_quota,
           coalesce((SELECT bandwidth_quota_bytes FROM platform_settings ORDER BY created_at ASC LIMIT 1), 2147483648) AS bw_quota`,
        [allowedInstIds, targetIds]
      );

  const [kpiRes, breakdownRes, courseDistRes, monthlyRes, trendRes] = await Promise.all([
    kpiPromise,
    pool.query(
      `SELECT i.id AS institute_id, i.name, i.location,
         coalesce(stu.cnt, 0)::int AS students,
         coalesce(fee.collected, 0)::numeric AS fee_collected,
         coalesce(fee.pending, 0)::numeric AS fee_pending,
         coalesce(att.rate, 0)::numeric AS attendance_rate
       FROM institutes i
       LEFT JOIN (
         SELECT institute_id, count(*)::int AS cnt
         FROM students WHERE status = 'active' AND COALESCE(is_hidden, false) = false AND institute_id = ANY($1::uuid[])
         GROUP BY institute_id
       ) stu ON stu.institute_id = i.id
       LEFT JOIN (
         SELECT fa.institute_id, sum(fa.total_paid)::numeric AS collected, sum(fa.balance_due)::numeric AS pending
         FROM student_fee_accounts fa
         JOIN students s ON s.id = fa.student_id
         WHERE fa.institute_id = ANY($1::uuid[]) AND s.status = 'active' AND COALESCE(s.is_hidden, false) = false
         GROUP BY fa.institute_id
       ) fee ON fee.institute_id = i.id
       LEFT JOIN (
         SELECT institute_id,
                round((count(*) FILTER (WHERE status IN ('present','late'))::numeric / nullif(count(*), 0)) * 100, 1) AS rate
         FROM attendance_records WHERE institute_id = ANY($1::uuid[])
         GROUP BY institute_id
       ) att ON att.institute_id = i.id
       WHERE i.id = ANY($1::uuid[])
       ORDER BY i.name`,
      [allowedInstIds]
    ),
    pool.query(
      `SELECT c.code AS name, count(e.id)::int AS value
       FROM courses c
       LEFT JOIN enrollments e ON e.course_id = c.id AND e.institute_id = ANY($1::uuid[]) AND e.status = 'active'
       GROUP BY c.code ORDER BY c.code`,
      [targetIds]
    ),
    isFinance
      ? pool.query(
          `SELECT to_char(date_trunc('month', ft.payment_date), 'Mon YYYY') AS month,
                  coalesce(sum(ft.amount),0)::numeric AS collected,
                  0::numeric AS pending
           FROM fee_transactions ft
           JOIN students s ON s.id = ft.student_id
           WHERE ft.institute_id = ANY($1::uuid[])
             AND s.status = 'active'
             AND COALESCE(s.is_hidden, false) = false
             AND ft.payment_date >= current_date - interval '6 months'
           GROUP BY date_trunc('month', ft.payment_date)
           ORDER BY date_trunc('month', ft.payment_date)`,
          [targetIds]
        )
      : Promise.resolve({ rows: [] as Array<{ month: string; collected: number; pending: number }> }),
    user.role === 'student' && user.student_id
      ? pool.query(
          `SELECT to_char(s.session_date, 'DD Mon') AS date,
                  count(*) FILTER (WHERE ar.status IN ('present','late'))::int AS present,
                  count(*) FILTER (WHERE ar.status = 'absent')::int AS absent,
                  coalesce(round((count(*) FILTER (WHERE ar.status IN ('present','late'))::numeric / nullif(count(*),0)) * 100, 1), 0)::numeric AS rate
           FROM attendance_sessions s
           JOIN attendance_records ar ON ar.session_id = s.id
           WHERE ar.student_id = $1 AND s.session_date >= current_date - interval '14 days'
           GROUP BY s.session_date
           ORDER BY s.session_date`,
          [user.student_id]
        )
      : pool.query(
          `SELECT to_char(s.session_date, 'DD Mon') AS date,
                  count(*) FILTER (WHERE ar.status IN ('present','late'))::int AS present,
                  count(*) FILTER (WHERE ar.status = 'absent')::int AS absent,
                  coalesce(round((count(*) FILTER (WHERE ar.status IN ('present','late'))::numeric / nullif(count(*),0)) * 100, 1), 0)::numeric AS rate
           FROM attendance_sessions s
           JOIN attendance_records ar ON ar.session_id = s.id
           WHERE s.institute_id = ANY($1::uuid[]) AND s.session_date >= current_date - interval '14 days'
           GROUP BY s.session_date
           ORDER BY s.session_date`,
          [targetIds]
        ),
  ]);

  const k = kpiRes.rows[0] || {};
  const present = Number(k.present ?? 0);
  const absent = Number(k.absent ?? 0);
  const late = Number(k.late ?? 0);
  const totalMarked = present + absent + late;
  const rate = totalMarked > 0 ? Math.round(((present + late) / totalMarked) * 1000) / 10 : 0;

  const payload: DashboardSummary = {
    total_institutes: Number(k.total_institutes ?? 0),
    total_owners: Number(k.total_owners ?? 0),
    total_teachers: Number(k.total_teachers ?? 0),
    total_students: Number(k.total_students ?? 0),
    active_users: Number(k.active_users ?? 0),
    total_courses: Number(k.total_courses ?? 0),
    active_exams: Number(k.active_exams ?? 0),
    new_admissions: Number(k.total_students ?? 0),
    today_present: present,
    today_absent: absent,
    today_late: late,
    attendance_rate: rate,
    total_fee_collection: isFinance ? Number(k.collected ?? 0) : 0,
    pending_fees: isFinance ? Number(k.pending ?? 0) : 0,
    total_payroll_paid: isFinance ? Number(k.payroll_paid ?? 0) : 0,
    storage_used_bytes: Number(k.storage_used ?? 0),
    storage_quota_bytes: Number(k.storage_quota ?? 1073741824),
    bandwidth_30d_bytes: Number(k.bw_30d ?? 0),
    bandwidth_quota_bytes: Number(k.bw_quota ?? 2147483648),
    institute_breakdown: breakdownRes.rows.map((r) => ({
      institute_id: r.institute_id,
      name: r.name,
      location: r.location,
      students: Number(r.students),
      fee_collected: isFinance ? Number(r.fee_collected) : 0,
      fee_pending: isFinance ? Number(r.fee_pending) : 0,
      attendance_rate: Number(r.attendance_rate),
    })),
    course_distribution: courseDistRes.rows,
    monthly_collection: isFinance ? monthlyRes.rows.map((r) => ({ month: r.month, collected: Number(r.collected), pending: Number(r.pending) })) : [],
    attendance_trend: trendRes.rows.map((r) => ({ date: r.date, present: Number(r.present), absent: Number(r.absent), rate: Number(r.rate) })),
  };

  setServerCache(cacheKey, payload, 20_000);
  res.setHeader('Server-Timing', `dashboard;dur=${Date.now() - t0};desc="db"`);
  res.json(payload);
}));

// ---------------------------------------------------------------------------
// INSTITUTES
// ---------------------------------------------------------------------------
apiApp.get('/api/institutes', requireAuth, asyncHandler(async (req, res) => {
  const pool = requirePool();
  const user = req.user!;
  const result = user.role === 'superadmin'
    ? await pool.query('SELECT * FROM institutes ORDER BY created_at ASC')
    : await pool.query('SELECT * FROM institutes WHERE id = ANY($1::uuid[]) ORDER BY created_at ASC', [user.institute_ids]);
  res.json({ items: result.rows });
}));

apiApp.post('/api/institutes', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const schema = z.object({
    code: z.string().min(2).max(20),
    name: z.string().min(3).max(120),
    location: z.string().min(2).max(100),
    address: z.string().optional(),
    contact_phone: z.string().optional(),
    email: z.string().email().optional().or(z.literal('')),
    admission_prefix: z.string().min(2).max(12).optional(),
    receipt_prefix: z.string().min(2).max(12).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please fill in valid institute details.' });
    return;
  }
  const d = parsed.data;
  const code = d.code.toUpperCase();
  const ins = await pool.query(
    `INSERT INTO institutes (code, name, location, address, contact_phone, email, admission_prefix, receipt_prefix)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [code, d.name.trim(), d.location.trim(), d.address || null, d.contact_phone || null, d.email || null, (d.admission_prefix || code).toUpperCase(), (d.receipt_prefix || `${code}-R`).toUpperCase()]
  );
  const inst = ins.rows[0];
  await pool.query('INSERT INTO institute_settings (institute_id) VALUES ($1) ON CONFLICT DO NOTHING', [inst.id]);
  if (req.user) {
    await pool.query(`UPDATE app_accounts SET institute_ids = array_append(institute_ids, $1::uuid) WHERE id = $2 AND NOT ($1::uuid = ANY(institute_ids))`, [inst.id, req.user.id]);
    invalidateSessionCacheForAccount(req.user.id);
  }
  clearPublicSiteCache();
  await logAuditPg(pool, req.user, 'INSTITUTE_CREATED', 'institutes', inst.id, inst.id, { name: inst.name });
  res.status(201).json({ item: inst });
}));

apiApp.patch('/api/institutes/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid institute ID.' });
    return;
  }
  if (!canAccessInstitute(req.user!, req.params.id)) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }
  const pool = requirePool();
  const { name, location, address, contact_phone, is_active } = req.body;
  const upd = await pool.query(
    `UPDATE institutes
     SET name = coalesce($1, name),
         location = coalesce($2, location),
         address = coalesce($3, address),
         contact_phone = coalesce($4, contact_phone),
         is_active = coalesce($5, is_active),
         updated_at = now()
     WHERE id = $6 RETURNING *`,
    [name ?? null, location ?? null, address ?? null, contact_phone ?? null, typeof is_active === 'boolean' ? is_active : null, req.params.id]
  );
  if (!upd.rows[0]) {
    res.status(404).json({ error: 'Institute not found.' });
    return;
  }
  clearPublicSiteCache();
  await logAuditPg(pool, req.user, 'INSTITUTE_UPDATED', 'institutes', req.params.id, req.params.id);
  res.json({ item: upd.rows[0] });
}));

// ---------------------------------------------------------------------------
// ACADEMICS (Courses, Subjects, Chapters, Batches)
// ---------------------------------------------------------------------------
apiApp.get('/api/academics', requireAuth, asyncHandler(async (req, res) => {
  const pool = requirePool();
  const user = req.user!;
  const instParam = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
  if (instParam) {
    if (!isValidUuid(instParam)) {
      res.status(400).json({ error: 'Invalid institute ID.' });
      return;
    }
    if (!canAccessInstitute(user, instParam)) {
      res.status(403).json({ error: 'Unauthorized institute access.' });
      return;
    }
  }
  await ensureSyllabusSyncedOnce(pool);
  const batchesQuery = instParam
    ? pool.query(
        `SELECT b.id, b.institute_id, b.course_id, b.name, b.capacity, b.is_active,
                ay.label AS academic_year,
                coalesce(ec.cnt, 0)::int AS enrolled_count
         FROM batches b
         LEFT JOIN academic_years ay ON ay.id = b.academic_year_id
         LEFT JOIN (SELECT batch_id, count(*)::int AS cnt FROM enrollments WHERE status = 'active' GROUP BY batch_id) ec ON ec.batch_id = b.id
         WHERE b.institute_id = $1 ORDER BY b.name`,
        [instParam]
      )
    : user.role === 'superadmin'
    ? pool.query(
        `SELECT b.id, b.institute_id, b.course_id, b.name, b.capacity, b.is_active,
                ay.label AS academic_year,
                coalesce(ec.cnt, 0)::int AS enrolled_count
         FROM batches b
         LEFT JOIN academic_years ay ON ay.id = b.academic_year_id
         LEFT JOIN (SELECT batch_id, count(*)::int AS cnt FROM enrollments WHERE status = 'active' GROUP BY batch_id) ec ON ec.batch_id = b.id
         ORDER BY b.name`
      )
    : pool.query(
        `SELECT b.id, b.institute_id, b.course_id, b.name, b.capacity, b.is_active,
                ay.label AS academic_year,
                coalesce(ec.cnt, 0)::int AS enrolled_count
         FROM batches b
         LEFT JOIN academic_years ay ON ay.id = b.academic_year_id
         LEFT JOIN (SELECT batch_id, count(*)::int AS cnt FROM enrollments WHERE status = 'active' GROUP BY batch_id) ec ON ec.batch_id = b.id
         WHERE b.institute_id = ANY($1::uuid[]) ORDER BY b.name`,
        [user.institute_ids]
      );

  const [courses, subjects, chapters, batches, syllabusPdfs] = await Promise.all([
    pool.query('SELECT id, code, name, exam_target, description, default_fee, is_active FROM courses ORDER BY created_at ASC, code ASC'),
    pool.query('SELECT id, course_id, code, name, sort_order, is_active FROM subjects ORDER BY sort_order ASC, name ASC'),
    pool.query('SELECT id, subject_id, chapter_number, name FROM chapters ORDER BY chapter_number ASC, name ASC'),
    batchesQuery,
    pool
      .query(
        'SELECT id, course_id, title, academic_year, original_filename, size_bytes, created_at FROM course_syllabus_pdfs ORDER BY created_at DESC'
      )
      .catch(() => ({ rows: [] })),
  ]);
  res.json({
    courses: courses.rows,
    subjects: subjects.rows,
    chapters: chapters.rows,
    batches: batches.rows,
    syllabus_pdfs: syllabusPdfs.rows,
  });
}));

apiApp.post('/api/academics/courses', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const { code, name, exam_target, description, default_fee } = req.body;
  if (!code || !name) {
    res.status(400).json({ error: 'Course code and name are required.' });
    return;
  }
  const ins = await pool.query(
    `INSERT INTO courses (code, name, exam_target, description, default_fee)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [String(code).trim().toUpperCase(), String(name).trim(), exam_target || code, description || null, Number(default_fee || 0)]
  );
  clearPublicSiteCache();
  await logAuditPg(pool, req.user, 'COURSE_CREATED', 'courses', ins.rows[0].id, null, { code: ins.rows[0].code, name: ins.rows[0].name });
  res.status(201).json({ item: ins.rows[0] });
}));

apiApp.post('/api/academics/courses/seed-defaults', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const result = await ensureStandardCourses(pool, { onlyIfEmpty: false });
  clearPublicSiteCache();
  await logAuditPg(pool, req.user, 'STANDARD_COURSES_SYNCED', 'courses', null, null, result);
  res.json({ ok: true, ...result });
}));

apiApp.patch('/api/academics/courses/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid course ID.' });
    return;
  }
  const pool = requirePool();
  await ensureSyllabusSchema(pool);
  const { code, name, exam_target, description, default_fee, is_active, academic_year, syllabus_note } = req.body;
  const upd = await pool.query(
    `UPDATE courses
     SET code = coalesce($1, code),
         name = coalesce($2, name),
         exam_target = coalesce($3, exam_target),
         description = coalesce($4, description),
         default_fee = coalesce($5, default_fee),
         is_active = coalesce($6, is_active),
         academic_year = case when $7::boolean then $8 else academic_year end,
         syllabus_note = case when $9::boolean then $10 else syllabus_note end,
         updated_at = now()
     WHERE id = $11 RETURNING *`,
    [
      code ? String(code).trim().toUpperCase() : null,
      name ? String(name).trim() : null,
      exam_target ?? null,
      description ?? null,
      default_fee !== undefined && default_fee !== '' ? Number(default_fee) : null,
      typeof is_active === 'boolean' ? is_active : null,
      Object.prototype.hasOwnProperty.call(req.body, 'academic_year'),
      academic_year ? String(academic_year).trim() : null,
      Object.prototype.hasOwnProperty.call(req.body, 'syllabus_note'),
      syllabus_note ? String(syllabus_note).trim() : null,
      req.params.id,
    ]
  );
  if (!upd.rows[0]) {
    res.status(404).json({ error: 'Course not found.' });
    return;
  }
  clearPublicSiteCache();
  await logAuditPg(pool, req.user, 'COURSE_UPDATED', 'courses', req.params.id);
  res.json({ item: upd.rows[0] });
}));

apiApp.delete('/api/academics/courses/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid course ID.' });
    return;
  }
  const pool = requirePool();
  try {
    const del = await pool.query('DELETE FROM courses WHERE id = $1 RETURNING id, code, name', [req.params.id]);
    if (!del.rows[0]) {
      res.status(404).json({ error: 'Course not found.' });
      return;
    }
    clearPublicSiteCache();
    await logAuditPg(pool, req.user, 'COURSE_DELETED', 'courses', req.params.id, null, { code: del.rows[0].code });
    res.json({ ok: true, deleted: del.rows[0] });
  } catch (err) {
    const pgCode = (err as { code?: string })?.code;
    if (pgCode === '23503') {
      res.status(409).json({ error: 'This course has active batches or student admissions linked to it. Remove those first or deactivate the course.' });
      return;
    }
    throw err;
  }
}));

apiApp.post('/api/academics/subjects', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  await ensureSyllabusSchema(pool);
  const { course_id, code, name, streams, subject_group } = req.body;
  if (!code || !name) {
    res.status(400).json({ error: 'Subject code and name are required.' });
    return;
  }
  const cleanStreams = Array.isArray(streams)
    ? Array.from(new Set(streams.map((s: unknown) => String(s || '').trim().toUpperCase()).filter((s: string) => ['PCM', 'PCB', 'PCMB'].includes(s))))
    : [];
  const ins = await pool.query(
    `INSERT INTO subjects (course_id, code, name, streams, subject_group, is_active)
     VALUES ($1,$2,$3,$4::text[],$5,true) RETURNING *`,
    [isValidUuid(course_id) ? course_id : null, String(code).trim().toUpperCase(), String(name).trim(), cleanStreams, subject_group ? String(subject_group).trim() : null]
  );
  clearPublicSiteCache();
  res.status(201).json({ item: ins.rows[0] });
}));

apiApp.delete('/api/academics/subjects/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid subject ID.' });
    return;
  }
  const pool = requirePool();
  const del = await pool.query('DELETE FROM subjects WHERE id = $1 RETURNING id', [req.params.id]);
  if (!del.rows[0]) {
    res.status(404).json({ error: 'Subject not found.' });
    return;
  }
  clearPublicSiteCache();
  res.json({ ok: true });
}));

apiApp.post('/api/academics/chapters', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  await ensureSyllabusSchema(pool);
  const { subject_id, chapter_number, name, weightage_marks, class_level, section_group } = req.body;
  if (!isValidUuid(subject_id) || !name || !String(name).trim()) {
    res.status(400).json({ error: 'Valid subject and chapter name are required.' });
    return;
  }
  const nextNumRes = await pool.query(
    'SELECT coalesce(max(chapter_number), 0)::int + 1 AS next_num FROM chapters WHERE subject_id = $1',
    [subject_id]
  );
  const num = Number(chapter_number) > 0 ? Number(chapter_number) : nextNumRes.rows[0].next_num;
  const ins = await pool.query(
    `INSERT INTO chapters (subject_id, chapter_number, name, weightage_marks, class_level, section_group)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [
      subject_id,
      num,
      String(name).trim(),
      weightage_marks ? Number(weightage_marks) : null,
      class_level ? String(class_level).trim() : null,
      section_group ? String(section_group).trim() : null,
    ]
  );
  clearPublicSiteCache();
  res.status(201).json({ item: ins.rows[0] });
}));

apiApp.post('/api/academics/batches', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  await ensureSyllabusSchema(pool);
  const { institute_id, course_id, name, stream, schedule_summary, start_date, capacity, faculty_name } = req.body;
  if (!isValidUuid(institute_id) || !isValidUuid(course_id) || !name) {
    res.status(400).json({ error: 'Valid institute, course, and batch name are required.' });
    return;
  }
  if (!canAccessInstitute(req.user!, institute_id)) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }
  const ayId = await getCurrentAcademicYearId(pool);
  const ins = await pool.query(
    `INSERT INTO batches (institute_id, course_id, academic_year_id, name, stream, schedule_summary, start_date, capacity, faculty_name)
     VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9) RETURNING *`,
    [
      institute_id,
      course_id,
      ayId,
      String(name).trim(),
      stream ? String(stream).trim().toUpperCase() : null,
      schedule_summary ? String(schedule_summary).trim() : null,
      start_date ? String(start_date).trim() : null,
      Number(capacity || 60),
      faculty_name ? String(faculty_name).trim() : null,
    ]
  );
  clearPublicSiteCache();
  await logAuditPg(pool, req.user, 'BATCH_CREATED', 'batches', ins.rows[0].id, institute_id, { name });
  res.status(201).json({ item: ins.rows[0] });
}));

apiApp.delete('/api/academics/batches/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  await ensureSyllabusSchema(pool);
  const { id } = req.params;
  if (!isValidUuid(id)) {
    res.status(400).json({ error: 'Valid batch ID is required.' });
    return;
  }
  const check = await pool.query(`SELECT institute_id, name FROM batches WHERE id = $1`, [id]);
  const b = check.rows[0];
  if (!b) {
    res.status(404).json({ error: 'Batch not found.' });
    return;
  }
  if (!canAccessInstitute(req.user!, String(b.institute_id))) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }
  await pool.query(`DELETE FROM batches WHERE id = $1`, [id]);
  clearPublicSiteCache();
  await logAuditPg(pool, req.user, 'BATCH_DELETED', 'batches', id, String(b.institute_id), { name: b.name });
  res.json({ ok: true });
}));

registerSyllabusRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  canAccessInstitute,
  isValidUuid,
  asyncHandler,
  clearPublicSiteCache,
  upload,
});

registerProvisioningRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  canAccessInstitute,
  isValidUuid,
  asyncHandler,
  getCurrentAcademicYearId,
  invalidateSessionCacheForAccount,
});

registerFeeUpgradeRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  canAccessInstitute,
  isValidUuid,
  asyncHandler,
  getCurrentAcademicYearId,
});

// ---------------------------------------------------------------------------
// STUDENTS & ADMISSIONS (Real PostgreSQL, paginated & isolated)
// ---------------------------------------------------------------------------
apiApp.get('/api/students', requireAuth, asyncHandler(async (req, res) => {
  const pool = requirePool();
  const user = req.user!;
  const q = String(req.query.search || '').trim();
  const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
  const courseFilter = typeof req.query.courseId === 'string' && req.query.courseId !== 'all' ? req.query.courseId : null;
  const page = Math.max(1, Number(req.query.page || 1));
  const limit = Math.min(50, Math.max(1, Number(req.query.limit || 20)));
  const offset = (page - 1) * limit;

  const conds: string[] = [];
  const params: unknown[] = [];

  if (user.role === 'student') {
    params.push(user.student_id || '00000000-0000-0000-0000-000000000000');
    conds.push(`s.id = $${params.length}`);
  } else if (instFilter) {
    if (!isValidUuid(instFilter)) {
      res.status(400).json({ error: 'Invalid institute ID.' });
      return;
    }
    if (!canAccessInstitute(user, instFilter)) {
      res.status(403).json({ error: 'Unauthorized institute.' });
      return;
    }
    params.push(instFilter);
    conds.push(`s.institute_id = $${params.length}`);
  } else if (user.role !== 'superadmin') {
    params.push(user.institute_ids);
    conds.push(`s.institute_id = ANY($${params.length}::uuid[])`);
  }

  if (courseFilter) {
    if (!isValidUuid(courseFilter)) {
      res.status(400).json({ error: 'Invalid course ID.' });
      return;
    }
    params.push(courseFilter);
    conds.push(`e.course_id = $${params.length}`);
  }
  if (q) {
    params.push(`%${q}%`);
    conds.push(`(s.full_name ILIKE $${params.length} OR s.admission_number ILIKE $${params.length} OR coalesce(s.phone,'') ILIKE $${params.length})`);
  }
  const showHidden = String(req.query.showHidden || '') === 'true';
  const t0 = Date.now();
  const scopeConds = [...conds];
  const scopeWhere = scopeConds.length ? `WHERE ${scopeConds.join(' AND ')}` : '';
  const rowConds = showHidden ? [...conds] : [...conds, `coalesce(s.is_hidden, false) = false`];
  const where = rowConds.length ? `WHERE ${rowConds.join(' AND ')}` : '';
  const countParams = [...params];
  const rowParams = [...params, limit, offset];

  // Combine total & hidden counts into 1 aggregate query and execute in parallel with rows!
  const [countsRes, rowsRes] = await Promise.all([
    pool.query(
      `SELECT
         count(distinct s.id) FILTER (WHERE coalesce(s.is_hidden, false) = true)::int AS hidden_cnt,
         count(distinct s.id) ${showHidden ? '' : `FILTER (WHERE coalesce(s.is_hidden, false) = false)`}::int AS total_cnt
       FROM students s
       LEFT JOIN enrollments e ON e.student_id = s.id AND e.status = 'active'
       ${scopeWhere}`,
      countParams
    ),
    pool.query(
      `SELECT s.id, s.institute_id, s.admission_number, s.student_code, s.full_name, s.date_of_birth, s.gender,
              coalesce(s.phone, '') AS phone, s.email, s.address, s.target_exam, s.status, s.created_at,
              coalesce(s.is_hidden, false) AS is_hidden, s.hidden_at,
              s.class_standard, s.roll_number, s.exam_preferences, s.custom_exam_preferences,
              s.subject_preferences, s.account_status, s.previous_school, s.previous_academic_details,
              s.admission_remarks,
              e.course_id, e.batch_id,
              coalesce(g.full_name, '') AS guardian_name,
              coalesce(g.relationship, 'Guardian') AS guardian_relationship,
              coalesce(g.phone, '') AS guardian_phone,
              coalesce(a.admission_date, s.created_at::date) AS admission_date,
              acc.id AS account_id
       FROM students s
       LEFT JOIN LATERAL (SELECT course_id, batch_id FROM enrollments WHERE student_id = s.id ORDER BY enrolled_at DESC LIMIT 1) e ON true
       LEFT JOIN LATERAL (SELECT full_name, relationship, phone FROM guardians WHERE student_id = s.id AND is_primary = true LIMIT 1) g ON true
       LEFT JOIN LATERAL (SELECT admission_date FROM admissions WHERE student_id = s.id ORDER BY admission_date DESC LIMIT 1) a ON true
       LEFT JOIN LATERAL (SELECT id FROM app_accounts WHERE student_id = s.id LIMIT 1) acc ON true
       ${where}
       ORDER BY s.created_at DESC
       LIMIT $${rowParams.length - 1} OFFSET $${rowParams.length}`,
      rowParams
    ),
  ]);
  const totalRes = { rows: [{ cnt: countsRes.rows[0]?.total_cnt ?? 0 }] };
  const hiddenCountRes = { rows: [{ cnt: countsRes.rows[0]?.hidden_cnt ?? 0 }] };
  res.setHeader('Server-Timing', `students;dur=${Date.now() - t0}`);

  const items = rowsRes.rows.map((r) =>
    user.role === 'teacher'
      ? {
          id: r.id,
          institute_id: r.institute_id,
          admission_number: r.admission_number,
          student_code: r.student_code || null,
          account_id: null,
          account_status: r.account_status || 'pending_activation',
          class_standard: r.class_standard || null,
          roll_number: r.roll_number || null,
          exam_preferences: [],
          custom_exam_preferences: [],
          subject_preferences: [],
          previous_school: null,
          previous_academic_details: null,
          admission_remarks: null,
          full_name: r.full_name,
          date_of_birth: null,
          gender: r.gender,
          phone: '',
          email: null,
          address: null,
          target_exam: r.target_exam || '',
          course_id: r.course_id || '',
          batch_id: r.batch_id || '',
          academic_year: '2026-27',
          admission_date: r.admission_date,
          guardian: { full_name: '', relationship: 'Guardian', phone: '' },
          status: r.status,
          is_hidden: Boolean(r.is_hidden),
          hidden_at: r.hidden_at || null,
          created_at: r.created_at,
        }
      : {
          id: r.id,
          institute_id: r.institute_id,
          admission_number: r.admission_number,
          student_code: r.student_code || null,
          account_id: r.account_id || null,
          account_status: r.account_status || 'pending_activation',
          class_standard: r.class_standard || null,
          roll_number: r.roll_number || null,
          exam_preferences: Array.isArray(r.exam_preferences) ? r.exam_preferences : [],
          custom_exam_preferences: Array.isArray(r.custom_exam_preferences) ? r.custom_exam_preferences : [],
          subject_preferences: Array.isArray(r.subject_preferences) ? r.subject_preferences : [],
          previous_school: r.previous_school || null,
          previous_academic_details: r.previous_academic_details || null,
          admission_remarks: r.admission_remarks || null,
          full_name: r.full_name,
          date_of_birth: r.date_of_birth,
          gender: r.gender,
          phone: r.phone,
          email: r.email,
          address: r.address,
          target_exam: r.target_exam || '',
          course_id: r.course_id || '',
          batch_id: r.batch_id || '',
          academic_year: '2026-27',
          admission_date: r.admission_date,
          guardian: {
            full_name: r.guardian_name,
            relationship: r.guardian_relationship,
            phone: r.guardian_phone,
          },
          status: r.status,
          is_hidden: Boolean(r.is_hidden),
          hidden_at: r.hidden_at || null,
          created_at: r.created_at,
        }
  );

  const total = totalRes.rows[0]?.cnt ?? 0;
  const hidden_count = hiddenCountRes.rows[0]?.cnt ?? 0;
  res.json({ items, total, hidden_count, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
}));

apiApp.post('/api/students', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const schema = z.object({
    institute_id: z.string().uuid(),
    full_name: z.string().min(2),
    phone: z.string().min(8),
    email: z.string().email().optional().or(z.literal('')),
    gender: z.enum(['male', 'female', 'other']).optional(),
    date_of_birth: z.string().optional(),
    address: z.string().optional(),
    course_id: z.string().uuid(),
    batch_id: z.string().uuid(),
    target_exam: z.string().optional(),
    guardian_name: z.string().min(2),
    guardian_relationship: z.string().default('Father'),
    guardian_phone: z.string().min(8),
    total_fee: z.number().min(0),
    discount_amount: z.number().min(0).default(0),
    scholarship_amount: z.number().min(0).default(0),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please complete all required admission fields (institute, course, batch, student, guardian).' });
    return;
  }
  const d = parsed.data;
  if (!canAccessInstitute(req.user!, d.institute_id)) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ayId = await getCurrentAcademicYearId(client as unknown as typeof pool);
    const instRes = await client.query('SELECT id, admission_prefix, name FROM institutes WHERE id = $1', [d.institute_id]);
    const inst = instRes.rows[0];
    if (!inst) throw Object.assign(new Error('Selected institute not found.'), { status: 404 });

    // Verify batch belongs to the selected institute
    const batchRes = await client.query('SELECT id, institute_id FROM batches WHERE id = $1', [d.batch_id]);
    if (!batchRes.rows[0] || batchRes.rows[0].institute_id !== d.institute_id) {
      throw Object.assign(new Error('Selected batch does not belong to the chosen institute.'), { status: 400 });
    }

    const countRes = await client.query('SELECT count(*)::int AS c FROM students WHERE institute_id = $1', [d.institute_id]);
    const admNo = `${inst.admission_prefix}-26-${String((countRes.rows[0]?.c ?? 0) + 1).padStart(4, '0')}`;

    const stuRes = await client.query(
      `INSERT INTO students (institute_id, admission_number, full_name, date_of_birth, gender, phone, email, address, target_exam, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active') RETURNING *`,
      [d.institute_id, admNo, d.full_name.trim(), d.date_of_birth || null, d.gender || null, d.phone.trim(), d.email || null, d.address || null, d.target_exam || null]
    );
    const student = stuRes.rows[0];

    await client.query(
      `INSERT INTO guardians (student_id, full_name, relationship, phone, is_primary) VALUES ($1,$2,$3,$4,true)`,
      [student.id, d.guardian_name.trim(), d.guardian_relationship, d.guardian_phone.trim()]
    );
    const admRes = await client.query(
      `INSERT INTO admissions (student_id, institute_id, course_id, batch_id, academic_year_id, total_course_fee, discount_amount, scholarship_amount, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'approved') RETURNING id`,
      [student.id, d.institute_id, d.course_id, d.batch_id, ayId, d.total_fee, d.discount_amount, d.scholarship_amount]
    );
    await client.query(
      `INSERT INTO enrollments (student_id, institute_id, course_id, batch_id, academic_year_id, status)
       VALUES ($1,$2,$3,$4,$5,'active')`,
      [student.id, d.institute_id, d.course_id, d.batch_id, ayId]
    );
    const faRes = await client.query(
      `INSERT INTO student_fee_accounts (student_id, institute_id, admission_id, academic_year_id, total_fee, discount_amount, scholarship_amount)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [student.id, d.institute_id, admRes.rows[0].id, ayId, d.total_fee, d.discount_amount, d.scholarship_amount]
    );
    await client.query('COMMIT');
    invalidateServerCache('dashboard:');
    await logAuditPg(pool, req.user, 'STUDENT_ADMITTED', 'students', student.id, d.institute_id, { admission_number: admNo });
    res.status(201).json({ item: student, feeAccount: faRes.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

apiApp.patch('/api/students/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid student ID.' });
    return;
  }
  const pool = requirePool();
  const existing = await pool.query('SELECT id, institute_id FROM students WHERE id = $1', [req.params.id]);
  if (!existing.rows[0]) {
    res.status(404).json({ error: 'Student not found.' });
    return;
  }
  if (!canAccessInstitute(req.user!, existing.rows[0].institute_id)) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }
  const { full_name, phone, email, address, status } = req.body;
  const upd = await pool.query(
    `UPDATE students
     SET full_name = coalesce($1, full_name),
         phone = coalesce($2, phone),
         email = coalesce($3, email),
         address = coalesce($4, address),
         status = coalesce($5::account_status, status),
         updated_at = now()
     WHERE id = $6 RETURNING *`,
    [full_name ?? null, phone ?? null, email ?? null, address ?? null, status ?? null, req.params.id]
  );
  invalidateServerCache('dashboard:');
  await logAuditPg(pool, req.user, 'STUDENT_UPDATED', 'students', req.params.id, existing.rows[0].institute_id);
  res.json({ item: upd.rows[0] });
}));

apiApp.patch('/api/students/:id/visibility', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid student ID.' });
    return;
  }
  const parsed = z.object({ is_hidden: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide is_hidden boolean.' });
    return;
  }
  const pool = requirePool();
  await ensureUpgradeSchema(pool).catch(() => {});
  const existing = (await pool.query('SELECT id, institute_id, full_name FROM students WHERE id = $1', [req.params.id])).rows[0];
  if (!existing) {
    res.status(404).json({ error: 'Student not found.' });
    return;
  }
  if (!canAccessInstitute(req.user!, existing.institute_id)) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }
  const hidden = parsed.data.is_hidden;
  await pool.query(
    `UPDATE students SET is_hidden = $1, hidden_at = CASE WHEN $1 THEN now() ELSE NULL END, updated_at = now() WHERE id = $2`,
    [hidden, req.params.id]
  );
  invalidateServerCache('dashboard:');
  await logAuditPg(pool, req.user, hidden ? 'STUDENT_HIDDEN' : 'STUDENT_UNHIDDEN', 'students', req.params.id, existing.institute_id, {
    full_name: existing.full_name,
  });
  res.json({ ok: true, is_hidden: hidden });
}));

apiApp.delete('/api/students/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid student ID.' });
    return;
  }
  const permanent = String(req.query.permanent || '') === 'true';
  const pool = requirePool();
  await ensureUpgradeSchema(pool).catch(() => {});
  const existing = (await pool.query('SELECT id, institute_id, full_name, admission_number FROM students WHERE id = $1', [req.params.id])).rows[0];
  if (!existing) {
    res.status(404).json({ error: 'Student not found.' });
    return;
  }
  if (!canAccessInstitute(req.user!, existing.institute_id)) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }

  if (!permanent) {
    await pool.query(`UPDATE students SET status = 'inactive', updated_at = now() WHERE id = $1`, [req.params.id]);
    invalidateServerCache('dashboard:');
    await logAuditPg(pool, req.user, 'STUDENT_DEACTIVATED', 'students', req.params.id, existing.institute_id);
    res.json({ ok: true });
    return;
  }

  // Guard financial records: do not permanently delete students with payments or receipts
  const txCount = Number((await pool.query(`SELECT count(*)::int AS cnt FROM fee_transactions WHERE student_id = $1`, [req.params.id])).rows[0]?.cnt || 0);
  const rcCount = Number((await pool.query(`SELECT count(*)::int AS cnt FROM receipts WHERE student_id = $1`, [req.params.id])).rows[0]?.cnt || 0);
  if (txCount > 0 || rcCount > 0) {
    res.status(409).json({
      error: 'This student has recorded fee payments or receipts and cannot be permanently deleted. Use Hide to remove them from the active list while keeping financial records intact.',
    });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const accRows = await client.query(`SELECT id FROM app_accounts WHERE student_id = $1`, [req.params.id]);
    const accIds = accRows.rows.map((r) => r.id);
    if (accIds.length > 0) {
      invalidateSessionCacheForAccounts(accIds.map(String));
      await client.query(`DELETE FROM app_sessions WHERE account_id = ANY($1::uuid[])`, [accIds]);
      await client.query(`DELETE FROM account_activation_tokens WHERE account_id = ANY($1::uuid[])`, [accIds]);
      await client.query(`DELETE FROM app_accounts WHERE id = ANY($1::uuid[])`, [accIds]);
    }
    await client.query(`DELETE FROM students WHERE id = $1`, [req.params.id]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    const pgCode = (err as { code?: string })?.code;
    if (pgCode === '23503') {
      res.status(409).json({
        error: 'This student is linked to historical academic or financial records and cannot be permanently deleted. Use Hide instead to keep history intact.',
      });
      return;
    }
    throw err;
  } finally {
    client.release();
  }

  invalidateServerCache('dashboard:');
  await logAuditPg(pool, req.user, 'STUDENT_DELETED', 'students', req.params.id, existing.institute_id, {
    full_name: existing.full_name,
    admission_number: existing.admission_number,
  });
  res.json({ ok: true, deleted: true });
}));

// ---------------------------------------------------------------------------
// SHARED TEACHERS DIRECTORY
// ---------------------------------------------------------------------------
apiApp.get('/api/teachers', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const user = req.user!;
  const showHidden = String(req.query.showHidden || '') === 'true';
  const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
  if (instFilter) {
    if (!isValidUuid(instFilter)) {
      res.status(400).json({ error: 'Invalid institute ID.' });
      return;
    }
    if (!canAccessInstitute(user, instFilter)) {
      res.status(403).json({ error: 'Unauthorized institute access.' });
      return;
    }
  }
  await ensureUpgradeSchema(pool).catch(() => {});
  const rows = await pool.query(
    `SELECT t.*,
            coalesce(t.is_hidden, false) AS is_hidden,
            coalesce((SELECT array_agg(distinct ta.institute_id) FROM teacher_assignments ta WHERE ta.teacher_id = t.id AND ta.is_active = true), '{}') AS institute_ids,
            coalesce((SELECT array_agg(distinct tba.batch_id) FROM teacher_batch_assignments tba WHERE tba.teacher_id = t.id), '{}') AS batch_ids,
            (SELECT id FROM app_accounts WHERE teacher_id = t.id LIMIT 1) AS account_id
     FROM teachers t
     ORDER BY t.full_name`
  );
  let scoped = rows.rows.map((r) => ({
    id: r.id,
    account_id: r.account_id || null,
    account_status: r.account_status || 'pending_activation',
    is_hidden: Boolean(r.is_hidden),
    hidden_at: r.hidden_at || null,
    employee_code: r.employee_code,
    full_name: r.full_name,
    email: r.email,
    phone: r.phone || '',
    designation: r.designation || '',
    department: r.department || '',
    employment_type: r.employment_type || '',
    joining_date: r.joining_date || null,
    date_of_birth: r.date_of_birth || null,
    address: r.address || '',
    assigned_classes: Array.isArray(r.assigned_classes) ? r.assigned_classes : [],
    qualification: r.qualification || '',
    specialization: r.specialization || '',
    experience_years: Number(r.experience_years || 0),
    subjects: r.specialization ? r.specialization.split(',').map((s: string) => s.trim()) : [],
    institute_ids: r.institute_ids || [],
    batch_ids: r.batch_ids || [],
    employment_status: r.employment_status,
    can_upload_materials: true,
    can_create_quizzes: true,
    can_publish_marks: false,
  }));
  if (instFilter) {
    scoped = scoped.filter((t) => t.institute_ids.includes(instFilter));
  } else if (user.role !== 'superadmin') {
    scoped = scoped.filter((t) => t.institute_ids.some((id: string) => user.institute_ids.includes(id)));
  }
  const hidden_count = scoped.filter((t) => t.is_hidden).length;
  const items = showHidden ? scoped : scoped.filter((t) => !t.is_hidden);
  res.json({ items, hidden_count });
}));

apiApp.patch('/api/teachers/:id/visibility', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid staff ID.' });
    return;
  }
  const parsed = z.object({ is_hidden: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide is_hidden boolean.' });
    return;
  }
  const pool = requirePool();
  await ensureUpgradeSchema(pool).catch(() => {});
  const existing = (
    await pool.query(
      `SELECT t.id, t.full_name,
              coalesce((SELECT array_agg(distinct ta.institute_id) FROM teacher_assignments ta WHERE ta.teacher_id = t.id), '{}') AS institute_ids
       FROM teachers t WHERE t.id = $1`,
      [req.params.id]
    )
  ).rows[0];
  if (!existing) {
    res.status(404).json({ error: 'Staff member not found.' });
    return;
  }
  const instIds: string[] = Array.isArray(existing.institute_ids) ? existing.institute_ids : [];
  if (req.user!.role !== 'superadmin' && instIds.length > 0 && !instIds.some((id) => canAccessInstitute(req.user!, id))) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }
  const hidden = parsed.data.is_hidden;
  await pool.query(
    `UPDATE teachers SET is_hidden = $1, hidden_at = CASE WHEN $1 THEN now() ELSE NULL END, updated_at = now() WHERE id = $2`,
    [hidden, req.params.id]
  );
  await logAuditPg(pool, req.user, hidden ? 'TEACHER_HIDDEN' : 'TEACHER_UNHIDDEN', 'teachers', req.params.id, instIds[0] || null, {
    full_name: existing.full_name,
  });
  res.json({ ok: true, is_hidden: hidden });
}));

apiApp.delete('/api/teachers/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid staff ID.' });
    return;
  }
  const pool = requirePool();
  await ensureUpgradeSchema(pool).catch(() => {});
  const existing = (
    await pool.query(
      `SELECT t.id, t.full_name, t.employee_code,
              coalesce((SELECT array_agg(distinct ta.institute_id) FROM teacher_assignments ta WHERE ta.teacher_id = t.id), '{}') AS institute_ids
       FROM teachers t WHERE t.id = $1`,
      [req.params.id]
    )
  ).rows[0];
  if (!existing) {
    res.status(404).json({ error: 'Staff member not found.' });
    return;
  }
  const instIds: string[] = Array.isArray(existing.institute_ids) ? existing.institute_ids : [];
  if (req.user!.role !== 'superadmin' && instIds.length > 0 && !instIds.some((id) => canAccessInstitute(req.user!, id))) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }

  // Guard payroll history if tables exist
  const payrollTbl = (await pool.query(`SELECT to_regclass('public.teacher_payroll') AS tbl`)).rows[0]?.tbl;
  if (payrollTbl) {
    const cnt = Number((await pool.query(`SELECT count(*)::int AS cnt FROM public.teacher_payroll WHERE teacher_id = $1`, [req.params.id])).rows[0]?.cnt || 0);
    if (cnt > 0) {
      res.status(409).json({
        error: 'This staff member has recorded payroll payments and cannot be permanently deleted. Use Hide to remove them from the active directory while preserving payroll records.',
      });
      return;
    }
  }
  const chapTbl = (await pool.query(`SELECT to_regclass('public.staff_chapter_payments') AS tbl`)).rows[0]?.tbl;
  if (chapTbl) {
    const cnt = Number((await pool.query(`SELECT count(*)::int AS cnt FROM public.staff_chapter_payments WHERE teacher_id = $1`, [req.params.id])).rows[0]?.cnt || 0);
    if (cnt > 0) {
      res.status(409).json({
        error: 'This staff member has recorded chapter payments and cannot be permanently deleted. Use Hide instead to keep payment history intact.',
      });
      return;
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const accRows = await client.query(`SELECT id FROM app_accounts WHERE teacher_id = $1`, [req.params.id]);
    const accIds = accRows.rows.map((r) => r.id);
    if (accIds.length > 0) {
      invalidateSessionCacheForAccounts(accIds.map(String));
      await client.query(`DELETE FROM app_sessions WHERE account_id = ANY($1::uuid[])`, [accIds]);
      await client.query(`DELETE FROM account_activation_tokens WHERE account_id = ANY($1::uuid[])`, [accIds]);
      await client.query(`DELETE FROM app_accounts WHERE id = ANY($1::uuid[])`, [accIds]);
    }
    await client.query(`DELETE FROM teacher_batch_assignments WHERE teacher_id = $1`, [req.params.id]);
    await client.query(`DELETE FROM teacher_assignments WHERE teacher_id = $1`, [req.params.id]);
    await client.query(`DELETE FROM teachers WHERE id = $1`, [req.params.id]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    const pgCode = (err as { code?: string })?.code;
    if (pgCode === '23503') {
      res.status(409).json({
        error: 'This staff member is linked to historical payroll, attendance, or academic records and cannot be permanently deleted. Use Hide instead.',
      });
      return;
    }
    throw err;
  } finally {
    client.release();
  }

  await logAuditPg(pool, req.user, 'TEACHER_DELETED', 'teachers', req.params.id, instIds[0] || null, {
    full_name: existing.full_name,
    employee_code: existing.employee_code,
  });
  res.json({ ok: true, deleted: true });
}));

apiApp.post('/api/teachers', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const { full_name, email, phone, qualification, subjects, institute_ids } = req.body;
  if (!full_name || !email) {
    res.status(400).json({ error: 'Teacher name and email are required.' });
    return;
  }
  const requestedInsts: string[] = Array.isArray(institute_ids) ? institute_ids.filter(isValidUuid) : [];
  const allowedInsts = req.user!.role === 'superadmin'
    ? requestedInsts
    : requestedInsts.filter((id) => canAccessInstitute(req.user!, id));
  if (requestedInsts.length > 0 && allowedInsts.length !== requestedInsts.length) {
    res.status(403).json({ error: 'Unauthorized institute assignment.' });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cRes = await client.query('SELECT count(*)::int AS c FROM teachers');
    const empCode = `EMP-${String((cRes.rows[0]?.c ?? 0) + 1).padStart(3, '0')}`;
    const ins = await client.query(
      `INSERT INTO teachers (employee_code, full_name, email, phone, qualification, specialization, employment_status)
       VALUES ($1,$2,$3,$4,$5,$6,'active') RETURNING *`,
      [empCode, String(full_name).trim(), String(email).toLowerCase(), phone || null, qualification || null, Array.isArray(subjects) ? subjects.join(', ') : String(subjects || '')]
    );
    const teacher = ins.rows[0];
    for (const instId of allowedInsts) {
      await client.query(
        `INSERT INTO teacher_assignments (teacher_id, institute_id, is_active) VALUES ($1,$2,true)`,
        [teacher.id, instId]
      );
    }
    await client.query('COMMIT');
    clearPublicSiteCache();
    await logAuditPg(pool, req.user, 'TEACHER_CREATED', 'teachers', teacher.id, null, { name: teacher.full_name });
    res.status(201).json({ item: teacher });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

// ---------------------------------------------------------------------------
// LMS — SHARED STUDY MATERIALS & ASSIGNMENTS
// ---------------------------------------------------------------------------
let studyMaterialBlobsReady = false;
async function ensureStudyMaterialBlobsTable(pool: ReturnType<typeof requirePool>) {
  if (studyMaterialBlobsReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS study_material_blobs (
      file_id uuid PRIMARY KEY REFERENCES file_metadata(id) ON DELETE CASCADE,
      mime_type text NOT NULL,
      size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
      content bytea NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  studyMaterialBlobsReady = true;
}

function sanitizeDownloadFilename(name: string, fallback = 'study-material'): string {
  const base = (name || fallback).split(/[\\/]/).pop() || fallback;
  const cleaned = base
    .replace(/[\r\n\t"]/g, '')
    .replace(/[^a-zA-Z0-9._\- ()]+/g, '_')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

function detectVerifiedMaterialFile(
  buffer: Buffer,
  originalName: string
): { mimeType: AllowedMaterialMime; materialType: 'pdf' | 'image'; ext: string } | null {
  if (!buffer || buffer.length < 8) return null;

  // PDF: %PDF-
  if (
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return { mimeType: 'application/pdf', materialType: 'pdf', ext: 'pdf' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: 'image/png', materialType: 'image', ext: 'png' };
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', materialType: 'image', ext: 'jpg' };
  }
  // GIF: GIF87a or GIF89a
  if (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' || buffer.subarray(0, 6).toString('ascii') === 'GIF89a') {
    return { mimeType: 'image/gif', materialType: 'image', ext: 'gif' };
  }
  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', materialType: 'image', ext: 'webp' };
  }

  // Reject SVG, HTML, executables, or spoofed extensions
  void originalName;
  return null;
}

function parseInstituteIdsField(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter(isValidUuid);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed.filter(isValidUuid) : [];
      } catch {
        return [];
      }
    }
    return trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(isValidUuid);
  }
  return [];
}

function materialUploadMiddleware(req: Request, res: Response, next: NextFunction) {
  upload.single('file')(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'File is too large. Maximum allowed size is 15 MB.' });
        return;
      }
      res.status(400).json({ error: 'Invalid file upload request.' });
      return;
    }
    if (err) {
      res.status(400).json({ error: 'Unable to process uploaded file.' });
      return;
    }
    next();
  });
}

apiApp.get('/api/materials', requireAuth, asyncHandler(async (req, res) => {
  const t0 = Date.now();
  const pool = requirePool();
  const user = req.user!;
  await ensureStudyMaterialFolderSchema(pool);
  const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
  if (instFilter) {
    if (!isValidUuid(instFilter)) {
      res.status(400).json({ error: 'Invalid institute ID.' });
      return;
    }
    if (!canAccessInstitute(user, instFilter)) {
      res.status(403).json({ error: 'Unauthorized institute access.' });
      return;
    }
  }
  const conds: string[] = [];
  const params: unknown[] = [];
  if (instFilter) {
    params.push(instFilter);
    conds.push(`EXISTS (SELECT 1 FROM material_visibility mv WHERE mv.material_id = m.id AND mv.institute_id = $${params.length})`);
  } else if (user.role !== 'superadmin') {
    params.push(user.institute_ids);
    conds.push(`EXISTS (SELECT 1 FROM material_visibility mv WHERE mv.material_id = m.id AND mv.institute_id = ANY($${params.length}::uuid[]))`);
  }
  if (user.role === 'student') {
    conds.push(`coalesce(m.is_published, true) = true`);
    const enRes = user.student_id
      ? await pool
          .query(`SELECT batch_id FROM public.enrollments WHERE student_id = $1 AND status = 'active' AND batch_id IS NOT NULL`, [
            user.student_id,
          ])
          .catch(() => ({ rows: [] as Array<{ batch_id: string }> }))
      : { rows: [] as Array<{ batch_id: string }> };
    const studentBatchIds = enRes.rows.map((r) => String(r.batch_id));
    if (studentBatchIds.length > 0) {
      params.push(studentBatchIds);
      conds.push(`(coalesce(array_length(m.batch_ids, 1), 0) = 0 OR m.batch_ids && $${params.length}::uuid[])`);
    } else {
      conds.push(`coalesce(array_length(m.batch_ids, 1), 0) = 0`);
    }
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = await pool.query(
    `SELECT m.id, m.course_id, m.subject_id, m.chapter_id, m.title, m.description,
            m.material_type, m.file_id, m.external_url, m.allow_download, m.is_published,
            coalesce(m.folder_category, 'Other Materials') AS folder_category,
            m.exam_type, m.class_standard, coalesce(m.batch_ids, '{}'::uuid[]) AS batch_ids,
            m.custom_folder_id, m.created_at,
            coalesce(fm.size_bytes, 0)::bigint AS size_bytes,
            fm.storage_bucket, fm.storage_path, fm.original_filename, fm.mime_type,
            coalesce(mv_agg.institute_ids, '{}'::uuid[]) AS institute_ids
     FROM study_materials m
     LEFT JOIN file_metadata fm ON fm.id = m.file_id
     LEFT JOIN (
       SELECT material_id, array_agg(institute_id) AS institute_ids
       FROM material_visibility
       GROUP BY material_id
     ) mv_agg ON mv_agg.material_id = m.id
     ${where}
     ORDER BY m.created_at DESC
     LIMIT 300`,
    params
  );
  const items = rows.rows.map((r) => ({
    ...r,
    size_bytes: Number(r.size_bytes || 0),
    has_file: Boolean(r.file_id),
    uploaded_by: 'Faculty',
  }));
  res.setHeader('Server-Timing', `materials;dur=${Date.now() - t0}`);
  res.json({ items });
}));

apiApp.post('/api/materials/upload', requireAuth, requireRole('superadmin', 'owner', 'teacher'), materialUploadMiddleware, asyncHandler(async (req, res) => {
  const file = req.file;
  if (!file || !file.buffer || file.buffer.length === 0) {
    res.status(400).json({ error: 'Please select a PDF or image file to upload.' });
    return;
  }
  const verified = detectVerifiedMaterialFile(file.buffer, file.originalname);
  if (!verified) {
    res.status(400).json({
      error: 'Unsupported file format. Please upload a valid PDF, PNG, JPG, WEBP, or GIF file.',
    });
    return;
  }

  const titleRaw = String(req.body?.title || '').trim();
  const safeOriginalName = sanitizeDownloadFilename(file.originalname, `study-material.${verified.ext}`);
  const title = titleRaw || safeOriginalName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  const description = typeof req.body?.description === 'string' && req.body.description.trim() ? req.body.description.trim().slice(0, 2000) : null;
  const courseId = isValidUuid(req.body?.course_id) ? String(req.body.course_id) : null;
  const subjectId = typeof req.body?.subject_id === 'string' ? req.body.subject_id : '';
  const chapterId = isValidUuid(req.body?.chapter_id) ? String(req.body.chapter_id) : null;
  const allowDownload = req.body?.allow_download !== 'false' && req.body?.allow_download !== false;
  const requestedInsts = Array.from(new Set(parseInstituteIdsField(req.body?.institute_ids)));

  if (!title || title.length < 2 || !isValidUuid(subjectId)) {
    res.status(400).json({ error: 'Title (min 2 chars) and a valid subject are required.' });
    return;
  }
  if (requestedInsts.length === 0) {
    res.status(400).json({ error: 'Select at least one institute to share this material with.' });
    return;
  }
  if (requestedInsts.some((id) => !canAccessInstitute(req.user!, id))) {
    res.status(403).json({ error: 'Unauthorized institute visibility target.' });
    return;
  }

  const pool = requirePool();
  await ensureStudyMaterialBlobsTable(pool);

  const checksum = crypto.createHash('sha256').update(file.buffer).digest('hex');

  // Check for existing identical file (zero duplicate uploads)
  let existingFile: {
    id: string;
    storage_bucket: string;
    storage_path: string;
    original_filename: string;
    mime_type: string;
    size_bytes: number;
  } | null = null;

  const dupRes = await pool.query(
    `SELECT fm.id, fm.storage_bucket, fm.storage_path, fm.original_filename, fm.mime_type, fm.size_bytes,
            EXISTS(SELECT 1 FROM study_material_blobs b WHERE b.file_id = fm.id) AS has_blob
     FROM file_metadata fm
     WHERE fm.checksum_sha256 = $1
     ORDER BY fm.created_at DESC
     LIMIT 1`,
    [checksum]
  );
  if (dupRes.rows[0]) {
    const cand = dupRes.rows[0];
    if (cand.storage_bucket !== 'postgres-storage' || cand.has_blob) {
      existingFile = {
        id: cand.id,
        storage_bucket: cand.storage_bucket,
        storage_path: cand.storage_path,
        original_filename: cand.original_filename,
        mime_type: cand.mime_type,
        size_bytes: Number(cand.size_bytes),
      };
    }
  }

  let uploadedBucket = existingFile?.storage_bucket || '';
  let uploadedPath = existingFile?.storage_path || '';
  let usePgFallback = false;

  if (!existingFile) {
    const storageRes = await uploadMaterialToSupabaseStorage({
      contentHash: checksum,
      filename: safeOriginalName,
      buffer: file.buffer,
      mimeType: verified.mimeType,
      folder: 'study-materials',
    });
    if (storageRes.uploaded && storageRes.bucket && storageRes.path) {
      uploadedBucket = storageRes.bucket;
      uploadedPath = storageRes.path;
    } else {
      usePgFallback = true;
      uploadedBucket = 'postgres-storage';
      uploadedPath = `materials/${checksum.slice(0, 16)}_${safeOriginalName}`;
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let fileRecord = existingFile;
    if (!fileRecord) {
      const fmIns = await client.query(
        `INSERT INTO file_metadata (storage_bucket, storage_path, original_filename, mime_type, size_bytes, checksum_sha256, institute_id, is_public)
         VALUES ($1,$2,$3,$4,$5,$6,$7,false)
         ON CONFLICT (storage_bucket, storage_path)
         DO UPDATE SET original_filename = EXCLUDED.original_filename, mime_type = EXCLUDED.mime_type, size_bytes = EXCLUDED.size_bytes
         RETURNING id, storage_bucket, storage_path, original_filename, mime_type, size_bytes`,
        [uploadedBucket, uploadedPath, safeOriginalName, verified.mimeType, file.buffer.length, checksum, requestedInsts[0] || null]
      );
      const row = fmIns.rows[0];
      fileRecord = {
        id: row.id,
        storage_bucket: row.storage_bucket,
        storage_path: row.storage_path,
        original_filename: row.original_filename,
        mime_type: row.mime_type,
        size_bytes: Number(row.size_bytes),
      };
      if (usePgFallback) {
        await client.query(
          `INSERT INTO study_material_blobs (file_id, mime_type, size_bytes, content)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (file_id) DO NOTHING`,
          [fileRecord.id, verified.mimeType, file.buffer.length, file.buffer]
        );
      }
    }

    await ensureStudyMaterialFolderSchema(pool);
    const folderCategory = normalizeCategory(req.body?.folder_category, verified.materialType);
    const examType = typeof req.body?.exam_type === 'string' && req.body.exam_type.trim() ? req.body.exam_type.trim().slice(0, 60) : null;
    const classStandard = typeof req.body?.class_standard === 'string' && req.body.class_standard.trim() ? req.body.class_standard.trim().slice(0, 40) : null;
    const customFolderId = isValidUuid(req.body?.custom_folder_id) ? String(req.body.custom_folder_id) : null;
    const batchIds = parseInstituteIdsField(req.body?.batch_ids);

    const matIns = await client.query(
      `INSERT INTO study_materials (course_id, subject_id, chapter_id, title, description, material_type, file_id, allow_download, is_published, folder_category, exam_type, class_standard, batch_ids, custom_folder_id, created_by_account_id)
       VALUES ($1,$2,$3,$4,$5,$6::material_type,$7,$8,true,$9,$10,$11,$12::uuid[],$13,$14)
       RETURNING *`,
      [courseId, subjectId, chapterId, title, description, verified.materialType, fileRecord.id, allowDownload, folderCategory, examType, classStandard, batchIds, customFolderId, req.user!.id]
    );
    const mat = matIns.rows[0];
    for (const instId of requestedInsts) {
      await client.query('INSERT INTO material_visibility (material_id, institute_id) VALUES ($1,$2)', [mat.id, instId]);
    }
    await client.query('COMMIT');

    // Non-blocking storage usage tracking & audit log
    pool
      .query(
        `INSERT INTO storage_usage_logs (file_id, institute_id, event_type, bytes_delta)
         VALUES ($1,$2,'upload',$3)`,
        [fileRecord.id, requestedInsts[0] || null, existingFile ? 0 : file.buffer.length]
      )
      .catch(() => {});
    await logAuditPg(pool, req.user, 'MATERIAL_UPLOADED', 'study_materials', mat.id, requestedInsts[0] || null, {
      title,
      material_type: verified.materialType,
      size_bytes: file.buffer.length,
      deduplicated: Boolean(existingFile),
      storage_mode: uploadedBucket === 'postgres-storage' ? 'database' : 'supabase_storage',
    });

    res.status(201).json({
      item: {
        ...mat,
        size_bytes: fileRecord.size_bytes,
        original_filename: fileRecord.original_filename,
        mime_type: fileRecord.mime_type,
        storage_bucket: fileRecord.storage_bucket,
        storage_path: fileRecord.storage_path,
        has_file: true,
        institute_ids: requestedInsts,
        uploaded_by: req.user!.full_name,
      },
      deduplicated: Boolean(existingFile),
      storage_mode: uploadedBucket === 'postgres-storage' ? 'database' : 'supabase_storage',
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

apiApp.get('/api/materials/:id/file', requireAuth, asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid material ID.' });
    return;
  }
  const pool = requirePool();
  const user = req.user!;
  await ensureStudyMaterialFolderSchema(pool);
  const matRes = await pool.query(
    `SELECT m.id, m.title, m.allow_download, m.file_id,
            coalesce(m.is_published, true) AS is_published,
            coalesce(m.batch_ids, '{}'::uuid[]) AS batch_ids,
            fm.storage_bucket, fm.storage_path, fm.original_filename, fm.mime_type, fm.size_bytes,
            coalesce((SELECT array_agg(mv.institute_id) FROM material_visibility mv WHERE mv.material_id = m.id), '{}') AS institute_ids
     FROM study_materials m
     LEFT JOIN file_metadata fm ON fm.id = m.file_id
     WHERE m.id = $1`,
    [req.params.id]
  );
  const row = matRes.rows[0];
  if (!row || !row.file_id) {
    res.status(404).json({ error: 'Study material file not found.' });
    return;
  }
  const instIds: string[] = Array.isArray(row.institute_ids) ? row.institute_ids : [];
  if (user.role !== 'superadmin' && !instIds.some((id) => user.institute_ids.includes(id))) {
    res.status(403).json({ error: 'You do not have access to this study material.' });
    return;
  }
  if (user.role === 'student') {
    if (row.is_published === false) {
      res.status(403).json({ error: 'This study material is not published.' });
      return;
    }
    const matBatches: string[] = Array.isArray(row.batch_ids) ? row.batch_ids : [];
    if (matBatches.length > 0) {
      const enRes = user.student_id
        ? await pool.query(
            `SELECT batch_id FROM public.enrollments WHERE student_id = $1 AND status = 'active' AND batch_id IS NOT NULL`,
            [user.student_id]
          ).catch(() => ({ rows: [] as Array<{ batch_id: string }> }))
        : { rows: [] as Array<{ batch_id: string }> };
      const studentBatches = enRes.rows.map((r) => String(r.batch_id));
      if (!matBatches.some((b) => studentBatches.includes(b))) {
        res.status(403).json({ error: 'This study material is restricted to a different batch.' });
        return;
      }
    }
  }
  const isDownload = req.query.download === '1' || req.query.download === 'true';
  if (isDownload && user.role === 'student' && row.allow_download === false) {
    res.status(403).json({ error: 'Downloading is disabled for this study material.' });
    return;
  }

  let fileBuffer: Buffer | null = null;
  if (row.storage_bucket === 'postgres-storage') {
    await ensureStudyMaterialBlobsTable(pool);
    const blobRes = await pool.query('SELECT content FROM study_material_blobs WHERE file_id = $1', [row.file_id]);
    if (blobRes.rows[0]?.content) {
      fileBuffer = Buffer.isBuffer(blobRes.rows[0].content)
        ? blobRes.rows[0].content
        : Buffer.from(blobRes.rows[0].content);
    }
  } else if (row.storage_bucket && row.storage_path) {
    fileBuffer = await downloadFromSupabaseStorage(String(row.storage_bucket), String(row.storage_path));
  }

  if (!fileBuffer) {
    res.status(404).json({ error: 'File contents are currently unavailable in storage.' });
    return;
  }

  const safeMime = (ALLOWED_MATERIAL_MIMES as readonly string[]).includes(String(row.mime_type))
    ? String(row.mime_type)
    : 'application/octet-stream';
  const safeName = sanitizeDownloadFilename(String(row.original_filename || row.title), 'study-material');

  pool
    .query(
      `INSERT INTO storage_usage_logs (file_id, institute_id, event_type, bytes_delta)
       VALUES ($1,$2,'download',$3)`,
      [row.file_id, instIds[0] || null, fileBuffer.length]
    )
    .catch(() => {});

  res.setHeader('Content-Type', safeMime);
  res.setHeader('Content-Length', String(fileBuffer.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="${safeName}"`);
  res.send(fileBuffer);
}));

apiApp.post('/api/materials', requireAuth, requireRole('superadmin', 'owner', 'teacher'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const { course_id, subject_id, chapter_id, title, description, material_type, external_url, institute_ids, folder_category, exam_type, class_standard, batch_ids, custom_folder_id } = req.body;
  if (!title || !isValidUuid(subject_id)) {
    res.status(400).json({ error: 'Title and valid subject are required.' });
    return;
  }
  const requestedInsts: string[] = Array.isArray(institute_ids) ? institute_ids.filter(isValidUuid) : [];
  if (requestedInsts.length === 0) {
    res.status(400).json({ error: 'Select at least one institute to share this material with.' });
    return;
  }
  if (requestedInsts.some((id) => !canAccessInstitute(req.user!, id))) {
    res.status(403).json({ error: 'Unauthorized institute visibility target.' });
    return;
  }
  const safeUrl = external_url && /^https?:\/\//i.test(String(external_url)) ? String(external_url) : null;
  if (!safeUrl) {
    res.status(400).json({ error: 'Provide a valid http(s) link, or use the file uploader for PDFs and images.' });
    return;
  }
  await ensureStudyMaterialFolderSchema(pool);
  const safeType = material_type === 'youtube' ? 'youtube' : material_type === 'video' ? 'video' : 'external_link';
  const safeCategory = normalizeCategory(folder_category, safeType);
  const safeBatches = Array.isArray(batch_ids) ? batch_ids.filter(isValidUuid) : [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ins = await client.query(
      `INSERT INTO study_materials (course_id, subject_id, chapter_id, title, description, material_type, external_url, is_published, folder_category, exam_type, class_standard, batch_ids, custom_folder_id, created_by_account_id)
       VALUES ($1,$2,$3,$4,$5,$6::material_type,$7,true,$8,$9,$10,$11::uuid[],$12,$13) RETURNING *`,
      [
        isValidUuid(course_id) ? course_id : null,
        subject_id,
        isValidUuid(chapter_id) ? chapter_id : null,
        String(title).trim(),
        description || null,
        safeType,
        safeUrl,
        safeCategory,
        typeof exam_type === 'string' && exam_type.trim() ? exam_type.trim().slice(0, 60) : null,
        typeof class_standard === 'string' && class_standard.trim() ? class_standard.trim().slice(0, 40) : null,
        safeBatches,
        isValidUuid(custom_folder_id) ? custom_folder_id : null,
        req.user!.id,
      ]
    );
    const mat = ins.rows[0];
    for (const instId of requestedInsts) {
      await client.query('INSERT INTO material_visibility (material_id, institute_id) VALUES ($1,$2)', [mat.id, instId]);
    }
    await client.query('COMMIT');
    res.status(201).json({ item: { ...mat, has_file: false, size_bytes: 0, institute_ids: requestedInsts } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

apiApp.delete('/api/materials/:id', requireAuth, requireRole('superadmin', 'owner', 'teacher'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid material ID.' });
    return;
  }
  const pool = requirePool();
  await ensureStudyMaterialFolderSchema(pool);
  const matRes = await pool.query(
    `SELECT m.id, m.title, m.file_id, m.created_by_account_id,
            fm.storage_bucket, fm.storage_path,
            coalesce((SELECT array_agg(mv.institute_id) FROM material_visibility mv WHERE mv.material_id = m.id), '{}') AS institute_ids
     FROM study_materials m
     LEFT JOIN file_metadata fm ON fm.id = m.file_id
     WHERE m.id = $1`,
    [req.params.id]
  );
  const row = matRes.rows[0];
  if (!row) {
    res.status(404).json({ error: 'Study material not found.' });
    return;
  }
  const instIds: string[] = Array.isArray(row.institute_ids) ? row.institute_ids : [];
  if (req.user!.role !== 'superadmin' && !instIds.some((id) => canAccessInstitute(req.user!, id))) {
    res.status(403).json({ error: 'You do not have permission to delete this material.' });
    return;
  }
  if (req.user!.role === 'teacher' && (!row.created_by_account_id || String(row.created_by_account_id) !== String(req.user!.id))) {
    res.status(403).json({ error: 'You can only delete study materials you uploaded.' });
    return;
  }

  let deleteStorage: { bucket: string; path: string } | null = null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM study_materials WHERE id = $1', [row.id]);
    if (row.file_id) {
      const refRes = await client.query('SELECT count(*)::int AS c FROM study_materials WHERE file_id = $1', [row.file_id]);
      if (Number(refRes.rows[0]?.c || 0) === 0) {
        await client.query('DELETE FROM file_metadata WHERE id = $1', [row.file_id]);
        if (row.storage_bucket && row.storage_path && row.storage_bucket !== 'postgres-storage') {
          deleteStorage = { bucket: String(row.storage_bucket), path: String(row.storage_path) };
        }
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  if (deleteStorage) {
    await deleteFromSupabaseStorage(deleteStorage.bucket, deleteStorage.path);
  }
  await logAuditPg(pool, req.user, 'MATERIAL_DELETED', 'study_materials', row.id, instIds[0] || null, { title: row.title });
  res.json({ ok: true });
}));

apiApp.get('/api/assignments', requireAuth, asyncHandler(async (req, res) => {
  const pool = requirePool();
  const user = req.user!;
  const [aRes, sRes] = await Promise.all([
    user.role === 'superadmin'
      ? pool.query('SELECT * FROM assignments ORDER BY created_at DESC')
      : pool.query('SELECT * FROM assignments WHERE institute_id IS NULL OR institute_id = ANY($1::uuid[]) ORDER BY created_at DESC', [user.institute_ids]),
    user.role === 'student'
      ? pool.query('SELECT * FROM assignment_submissions WHERE student_id = $1', [user.student_id || '00000000-0000-0000-0000-000000000000'])
      : user.role === 'superadmin'
      ? pool.query('SELECT * FROM assignment_submissions ORDER BY submitted_at DESC')
      : pool.query('SELECT * FROM assignment_submissions WHERE institute_id = ANY($1::uuid[]) ORDER BY submitted_at DESC', [user.institute_ids]),
  ]);
  res.json({ items: aRes.rows.map((a) => ({ ...a, created_by: 'Faculty' })), submissions: sRes.rows });
}));

apiApp.post('/api/assignments', requireAuth, requireRole('superadmin', 'owner', 'teacher'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const schema = z.object({
    institute_id: z.string().uuid().optional().nullable(),
    course_id: z.string().uuid().optional().nullable(),
    subject_id: z.string().uuid(),
    batch_id: z.string().uuid().optional().nullable(),
    title: z.string().min(2).max(160),
    description: z.string().min(2),
    max_marks: z.number().positive().default(10),
    due_at: z.string().min(4),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide title, description, subject, and due date for the assignment.' });
    return;
  }
  const d = parsed.data;
  if (d.institute_id && !canAccessInstitute(req.user!, d.institute_id)) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }
  const ins = await pool.query(
    `INSERT INTO assignments (institute_id, course_id, subject_id, batch_id, title, description, max_marks, due_at, is_published)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true) RETURNING *`,
    [d.institute_id || null, d.course_id || null, d.subject_id, d.batch_id || null, d.title.trim(), d.description.trim(), d.max_marks, d.due_at]
  );
  await logAuditPg(pool, req.user, 'ASSIGNMENT_CREATED', 'assignments', ins.rows[0].id, d.institute_id || null, { title: d.title });
  res.status(201).json({ item: { ...ins.rows[0], created_by: req.user!.full_name } });
}));

apiApp.post('/api/assignments/:id/submit', requireAuth, requireRole('student'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid assignment ID.' });
    return;
  }
  const pool = requirePool();
  const text = String(req.body?.text_response || '').trim();
  if (!text || !req.user!.student_id) {
    res.status(400).json({ error: 'Submission text is required.' });
    return;
  }
  const instId = req.user!.institute_ids[0];
  if (!instId) {
    res.status(403).json({ error: 'No active institute linked to your student account.' });
    return;
  }
  const ins = await pool.query(
    `INSERT INTO assignment_submissions (assignment_id, student_id, institute_id, text_response, status)
     VALUES ($1,$2,$3,$4,'submitted')
     ON CONFLICT (assignment_id, student_id) DO UPDATE SET text_response = excluded.text_response, submitted_at = now()
     RETURNING *`,
    [req.params.id, req.user!.student_id, instId, text]
  );
  res.status(201).json({ item: ins.rows[0] });
}));

apiApp.patch('/api/assignments/submissions/:submissionId/evaluate', requireAuth, requireRole('superadmin', 'owner', 'teacher'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.submissionId)) {
    res.status(400).json({ error: 'Invalid submission ID.' });
    return;
  }
  const pool = requirePool();
  const schema = z.object({
    marks_obtained: z.number().min(0),
    feedback: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter valid marks obtained.' });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const subRes = await client.query('SELECT id, institute_id FROM assignment_submissions WHERE id = $1', [req.params.submissionId]);
    if (!subRes.rows[0]) throw Object.assign(new Error('Submission not found.'), { status: 404 });
    if (!canAccessInstitute(req.user!, subRes.rows[0].institute_id)) throw Object.assign(new Error('Unauthorized institute access.'), { status: 403 });
    await client.query(
      `INSERT INTO assignment_evaluations (submission_id, marks_obtained, feedback, evaluated_at)
       VALUES ($1,$2,$3,now())
       ON CONFLICT (submission_id) DO UPDATE SET marks_obtained = excluded.marks_obtained, feedback = excluded.feedback, evaluated_at = now()`,
      [req.params.submissionId, parsed.data.marks_obtained, parsed.data.feedback || null]
    );
    await client.query(`UPDATE assignment_submissions SET status = 'evaluated' WHERE id = $1`, [req.params.submissionId]);
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

// ---------------------------------------------------------------------------
// ATTENDANCE (Institute-isolated & student-private)
// ---------------------------------------------------------------------------
apiApp.get('/api/attendance', requireAuth, asyncHandler(async (req, res) => {
  const t0 = Date.now();
  const pool = requirePool();
  const user = req.user!;
  const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
  if (instFilter) {
    if (!isValidUuid(instFilter)) {
      res.status(400).json({ error: 'Invalid institute ID.' });
      return;
    }
    if (!canAccessInstitute(user, instFilter)) {
      res.status(403).json({ error: 'Unauthorized institute access.' });
      return;
    }
  }

  // Eliminated N+1 loop (was 51 sequential queries → now 2 total queries!)
  const rows = instFilter
    ? await pool.query(
        `SELECT id, institute_id, course_id, batch_id, subject_id, session_date, slot_label, created_at
         FROM attendance_sessions WHERE institute_id = $1 ORDER BY session_date DESC LIMIT 50`,
        [instFilter]
      )
    : user.role === 'superadmin'
    ? await pool.query(
        `SELECT id, institute_id, course_id, batch_id, subject_id, session_date, slot_label, created_at
         FROM attendance_sessions ORDER BY session_date DESC LIMIT 50`
      )
    : await pool.query(
        `SELECT id, institute_id, course_id, batch_id, subject_id, session_date, slot_label, created_at
         FROM attendance_sessions WHERE institute_id = ANY($1::uuid[]) ORDER BY session_date DESC LIMIT 50`,
        [user.institute_ids]
      );

  const sessionIds = rows.rows.map((s) => String(s.id));
  const recordsBySession = new Map<string, Array<{ student_id: string; status: string; remarks: string | null }>>();
  if (sessionIds.length > 0) {
    const recRes = user.role === 'student'
      ? await pool.query(
          `SELECT session_id, student_id, status, remarks
           FROM attendance_records
           WHERE session_id = ANY($1::uuid[]) AND student_id = $2`,
          [sessionIds, user.student_id || '00000000-0000-0000-0000-000000000000']
        )
      : await pool.query(
          `SELECT session_id, student_id, status, remarks
           FROM attendance_records
           WHERE session_id = ANY($1::uuid[])`,
          [sessionIds]
        );
    for (const r of recRes.rows) {
      const sid = String(r.session_id);
      const bucket = recordsBySession.get(sid) || [];
      bucket.push({ student_id: r.student_id, status: r.status, remarks: r.remarks });
      recordsBySession.set(sid, bucket);
    }
  }

  const items = rows.rows.map((s) => ({
    ...s,
    marked_by: 'Faculty',
    records: recordsBySession.get(String(s.id)) || [],
  }));
  res.setHeader('Server-Timing', `attendance;dur=${Date.now() - t0}`);
  res.json({ items });
}));

apiApp.post('/api/attendance', requireAuth, requireRole('superadmin', 'owner', 'teacher'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const { institute_id, course_id, batch_id, session_date, slot_label, records } = req.body;
  if (!isValidUuid(institute_id) || !isValidUuid(batch_id) || !session_date || !Array.isArray(records) || records.length === 0) {
    res.status(400).json({ error: 'Valid institute, batch, date, and at least one student record are required.' });
    return;
  }
  if (!canAccessInstitute(req.user!, institute_id)) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const batchRes = await client.query('SELECT id, institute_id FROM batches WHERE id = $1', [batch_id]);
    if (!batchRes.rows[0] || batchRes.rows[0].institute_id !== institute_id) {
      throw Object.assign(new Error('Batch does not belong to the specified institute.'), { status: 400 });
    }
    const sessRes = await client.query(
      `INSERT INTO attendance_sessions (institute_id, course_id, batch_id, session_date, slot_label)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (batch_id, session_date, slot_label) DO UPDATE SET updated_at = now()
       RETURNING id`,
      [institute_id, course_id, batch_id, session_date, slot_label || 'Morning']
    );
    const sessId = sessRes.rows[0].id;
    const studentIds = Array.from(
      new Set(
        records
          .map((r) => (r && typeof r.student_id === 'string' ? r.student_id : ''))
          .filter((id) => isValidUuid(id))
      )
    );
    const validStudRes =
      studentIds.length > 0
        ? await client.query(
            `SELECT id FROM students WHERE id = ANY($1::uuid[]) AND institute_id = $2`,
            [studentIds, institute_id]
          )
        : { rows: [] };
    const allowedStudentIds = new Set(validStudRes.rows.map((row) => String(row.id)));
    for (const r of records) {
      if (!isValidUuid(r.student_id) || !allowedStudentIds.has(String(r.student_id))) continue;
      await client.query(
        `INSERT INTO attendance_records (session_id, institute_id, student_id, status, remarks)
         VALUES ($1,$2,$3,$4::attendance_status,$5)
         ON CONFLICT (session_id, student_id) DO UPDATE SET status = excluded.status, remarks = excluded.remarks, updated_at = now()`,
        [sessId, institute_id, r.student_id, r.status, r.remarks || null]
      );
    }
    await client.query('COMMIT');
    await logAuditPg(pool, req.user, 'ATTENDANCE_RECORDED', 'attendance_sessions', sessId, institute_id, { count: records.length });
    res.status(201).json({ ok: true, id: sessId });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

// ---------------------------------------------------------------------------
// FEES & IMMUTABLE LEDGER (Strictly isolated by institute & student)
// ---------------------------------------------------------------------------
apiApp.get('/api/fees', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const user = req.user!;
  const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
  if (instFilter) {
    if (!isValidUuid(instFilter)) {
      res.status(400).json({ error: 'Invalid institute ID.' });
      return;
    }
    if (!canAccessInstitute(user, instFilter)) {
      res.status(403).json({ error: 'Unauthorized institute access.' });
      return;
    }
  }

  const includeHidden = String(req.query.includeHidden || '') === 'true';
  const activeStuFilter = includeHidden ? '' : `AND s.status = 'active' AND COALESCE(s.is_hidden, false) = false`;
  const t0 = Date.now();
  // Run fee accounts & transactions queries in parallel with explicit columns & active/visible student filter
  const accSelect = `SELECT fa.id, fa.student_id, fa.institute_id, fa.total_fee, fa.discount_amount, fa.scholarship_amount,
                            fa.net_payable, fa.total_paid, fa.balance_due,
                            s.full_name AS student_name, s.admission_number, s.phone AS student_phone,
                            s.status AS student_status, COALESCE(s.is_hidden, false) AS student_is_hidden,
                            i.name AS institute_name,
                            (SELECT min(fi.due_date)
                             FROM public.fee_installments fi
                             WHERE fi.fee_account_id = fa.id AND fi.status IN ('pending', 'partial', 'overdue')) AS next_due_date,
                            fa.created_at, fa.updated_at
                     FROM student_fee_accounts fa
                     JOIN public.students s ON s.id = fa.student_id
                     LEFT JOIN public.institutes i ON i.id = fa.institute_id`;
  const accPromise = user.role === 'student'
    ? pool.query(
        `${accSelect} WHERE fa.student_id = $1 ORDER BY fa.created_at DESC LIMIT 200`,
        [user.student_id || '00000000-0000-0000-0000-000000000000']
      )
    : instFilter
    ? pool.query(
        `${accSelect} WHERE fa.institute_id = $1 ${activeStuFilter} ORDER BY fa.created_at DESC LIMIT 500`,
        [instFilter]
      )
    : user.role === 'superadmin'
    ? pool.query(
        `${accSelect} WHERE 1=1 ${activeStuFilter} ORDER BY fa.created_at DESC LIMIT 500`
      )
    : pool.query(
        `${accSelect} WHERE fa.institute_id = ANY($1::uuid[]) ${activeStuFilter} ORDER BY fa.created_at DESC LIMIT 500`,
        [user.institute_ids]
      );

  const txBase = `SELECT t.id, t.idempotency_key, t.fee_account_id, t.institute_id, t.student_id, t.amount,
                         t.payment_method, t.payment_date, t.reference_number, t.notes, t.created_at,
                         coalesce(r.receipt_number, '') AS receipt_number,
                         coalesce(t.collected_by_name, 'Admin') AS recorded_by
                  FROM fee_transactions t
                  JOIN public.students s ON s.id = t.student_id
                  LEFT JOIN receipts r ON r.transaction_id = t.id`;
  const txPromise = user.role === 'student'
    ? pool.query(
        `${txBase} WHERE t.student_id = $1 ORDER BY t.created_at DESC LIMIT 200`,
        [user.student_id || '00000000-0000-0000-0000-000000000000']
      )
    : instFilter
    ? pool.query(
        `${txBase} WHERE t.institute_id = $1 ${activeStuFilter} ORDER BY t.created_at DESC LIMIT 500`,
        [instFilter]
      )
    : user.role === 'superadmin'
    ? pool.query(
        `${txBase} WHERE 1=1 ${activeStuFilter} ORDER BY t.created_at DESC LIMIT 500`
      )
    : pool.query(
        `${txBase} WHERE t.institute_id = ANY($1::uuid[]) ${activeStuFilter} ORDER BY t.created_at DESC LIMIT 500`,
        [user.institute_ids]
      );

  const [accRes, txRes] = await Promise.all([accPromise, txPromise]);
  res.setHeader('Server-Timing', `fees;dur=${Date.now() - t0}`);

  res.json({
    accounts: accRes.rows.map((a) => ({
      ...a,
      academic_year: '2026-27',
      total_fee: Number(a.total_fee),
      discount_amount: Number(a.discount_amount),
      scholarship_amount: Number(a.scholarship_amount),
      net_payable: Number(a.net_payable),
      total_paid: Number(a.total_paid),
      balance_due: Number(a.balance_due),
    })),
    transactions: txRes.rows.map((t) => ({ ...t, amount: Number(t.amount), recorded_by: t.recorded_by || 'Admin' })),
  });
}));

apiApp.patch('/api/fees/accounts/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid fee account ID.' });
    return;
  }
  const schema = z.object({
    total_fee: z.coerce.number().min(0).max(50_000_000).optional(),
    discount_amount: z.coerce.number().min(0).max(50_000_000).optional(),
    scholarship_amount: z.coerce.number().min(0).max(50_000_000).optional(),
    total_paid: z.coerce.number().min(0).max(50_000_000).optional(),
    reason: z.string().max(400).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide valid non-negative fee amounts.' });
    return;
  }
  const d = parsed.data;
  const pool = requirePool();
  const client = await pool.connect();
  let updated: Record<string, unknown> | null = null;
  let beforeSnap: Record<string, unknown> | null = null;
  let instId = '';
  try {
    await client.query('BEGIN');
    const curRes = await client.query(`SELECT * FROM public.student_fee_accounts WHERE id = $1 FOR UPDATE`, [req.params.id]);
    const cur = curRes.rows[0];
    if (!cur) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Fee account not found.' });
      return;
    }
    instId = String(cur.institute_id);
    if (!canAccessInstitute(req.user!, instId)) {
      await client.query('ROLLBACK');
      res.status(403).json({ error: 'Unauthorized institute access.' });
      return;
    }

    const nextTotalFee = d.total_fee ?? Number(cur.total_fee || 0);
    const nextDiscount = d.discount_amount ?? Number(cur.discount_amount || 0);
    const nextScholarship = d.scholarship_amount ?? Number(cur.scholarship_amount || 0);
    const nextNet = Math.max(0, Math.round((nextTotalFee - nextDiscount - nextScholarship) * 100) / 100);
    const nextPaid = d.total_paid ?? Number(cur.total_paid || 0);

    if (nextDiscount + nextScholarship > nextTotalFee) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'Discount plus scholarship cannot exceed total fee.' });
      return;
    }
    if (nextPaid > nextNet + 0.01) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: `Already paid amount (Rs. ${nextPaid.toFixed(2)}) cannot exceed net payable fee (Rs. ${nextNet.toFixed(2)}).` });
      return;
    }

    beforeSnap = {
      total_fee: Number(cur.total_fee || 0),
      discount_amount: Number(cur.discount_amount || 0),
      scholarship_amount: Number(cur.scholarship_amount || 0),
      net_payable: Number(cur.net_payable || 0),
      total_paid: Number(cur.total_paid || 0),
      balance_due: Number(cur.balance_due || 0),
    };

    const updRes = await client.query(
      `UPDATE public.student_fee_accounts
       SET total_fee = $1,
           discount_amount = $2,
           scholarship_amount = $3,
           total_paid = $4,
           updated_at = now()
       WHERE id = $5
       RETURNING *`,
      [nextTotalFee, nextDiscount, nextScholarship, nextPaid, req.params.id]
    );
    updated = updRes.rows[0];
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  invalidateServerCache('dashboard:');
  if (updated) {
    await logAuditPg(pool, req.user, 'FEE_ACCOUNT_UPDATED', 'student_fee_accounts', req.params.id, instId, {
      before: beforeSnap,
      after: {
        total_fee: Number(updated.total_fee),
        discount_amount: Number(updated.discount_amount),
        scholarship_amount: Number(updated.scholarship_amount),
        net_payable: Number(updated.net_payable),
        total_paid: Number(updated.total_paid),
        balance_due: Number(updated.balance_due),
      },
      reason: d.reason?.trim() || 'Manual fee adjustment',
    });
    res.json({
      account: {
        ...updated,
        total_fee: Number(updated.total_fee),
        discount_amount: Number(updated.discount_amount),
        scholarship_amount: Number(updated.scholarship_amount),
        net_payable: Number(updated.net_payable),
        total_paid: Number(updated.total_paid),
        balance_due: Number(updated.balance_due),
      },
    });
  }
}));

apiApp.post('/api/fees/payments', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const schema = z.object({
    idempotency_key: z.string().min(6),
    fee_account_id: z.string().uuid(),
    amount: z.coerce.number().positive(),
    payment_method: z.enum(['cash', 'upi', 'bank_transfer', 'cheque', 'other']),
    installment_label: z.string().max(120).optional(),
    reference_number: z.string().optional(),
    notes: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid payment payload.' });
    return;
  }
  const d = parsed.data;
  const acc = (await pool.query('SELECT institute_id FROM student_fee_accounts WHERE id = $1', [d.fee_account_id])).rows[0];
  if (!acc) {
    res.status(404).json({ error: 'Fee account not found.' });
    return;
  }
  if (!canAccessInstitute(req.user!, String(acc.institute_id))) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }
  const result = await issueFeePaymentAndReceipt(pool, {
    idempotencyKey: d.idempotency_key,
    feeAccountId: d.fee_account_id,
    amount: d.amount,
    paymentMethod: d.payment_method,
    installmentLabel: d.installment_label || null,
    referenceNumber: d.reference_number || null,
    notes: d.notes || null,
    collectedByAccountId: req.user!.id,
    collectedByName: req.user!.full_name,
  });
  if (!result.duplicate) {
    invalidateServerCache('dashboard:');
    await logAuditPg(pool, req.user, 'FEE_PAYMENT_RECORDED', 'fee_transactions', String(result.transaction.id), String(acc.institute_id), {
      amount: d.amount,
      receipt_number: result.receipt.receipt_number,
    });
  }
  res.status(result.duplicate ? 200 : 201).json(result);
}));

registerReceiptRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  canAccessInstitute,
  isValidUuid,
  asyncHandler,
});

// ---------------------------------------------------------------------------
// STAFF PAYROLL (Isolated by institute; teachers see own records only)
// ---------------------------------------------------------------------------
apiApp.get('/api/payroll', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  if (!payrollSchemaChecked) {
    await ensureStaffPayrollSchema(pool);
    payrollSchemaChecked = true;
  }
  const user = req.user!;
  const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
  if (instFilter) {
    if (!isValidUuid(instFilter)) {
      res.status(400).json({ error: 'Invalid institute ID.' });
      return;
    }
    if (!canAccessInstitute(user, instFilter)) {
      res.status(403).json({ error: 'Unauthorized institute access.' });
      return;
    }
  }
  const cols = `id, teacher_id, institute_id, period_label, model, units_count, base_amount,
                advance_amount, deduction_amount, bonus_amount, net_payable, amount_paid,
                payment_method, payment_date, reference_number, status, created_at`;
  const rows = user.role === 'teacher'
    ? await pool.query(`SELECT ${cols} FROM staff_payment_records WHERE teacher_id = $1 ORDER BY period_label DESC LIMIT 200`, [user.teacher_id || '00000000-0000-0000-0000-000000000000'])
    : instFilter
    ? await pool.query(`SELECT ${cols} FROM staff_payment_records WHERE institute_id = $1 ORDER BY period_label DESC LIMIT 500`, [instFilter])
    : user.role === 'superadmin'
    ? await pool.query(`SELECT ${cols} FROM staff_payment_records ORDER BY period_label DESC LIMIT 500`)
    : await pool.query(`SELECT ${cols} FROM staff_payment_records WHERE institute_id = ANY($1::uuid[]) ORDER BY period_label DESC LIMIT 500`, [user.institute_ids]);
  res.json({
    items: rows.rows.map((r) => ({
      ...r,
      units_count: Number(r.units_count),
      base_amount: Number(r.base_amount),
      advance_amount: Number(r.advance_amount),
      deduction_amount: Number(r.deduction_amount),
      bonus_amount: Number(r.bonus_amount),
      net_payable: Number(r.net_payable),
      amount_paid: Number(r.amount_paid),
    })),
  });
}));

apiApp.post('/api/payroll', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const { teacher_id, institute_id, period_label, model, units_count, base_amount, amount_paid } = req.body;
  if (!isValidUuid(teacher_id) || !isValidUuid(institute_id) || !period_label) {
    res.status(400).json({ error: 'Valid teacher, institute, and period are required.' });
    return;
  }
  if (!canAccessInstitute(req.user!, institute_id)) {
    res.status(403).json({ error: 'Unauthorized institute access.' });
    return;
  }
  const base = Number(base_amount || 0);
  const paid = Math.min(base, Math.max(0, Number(amount_paid || 0)));
  const status = paid >= base && base > 0 ? 'paid' : paid > 0 ? 'partial' : 'pending';
  const ins = await pool.query(
    `INSERT INTO staff_payment_records (teacher_id, institute_id, period_label, model, units_count, base_amount, amount_paid, status, payment_date)
     VALUES ($1,$2,$3,$4::salary_model,$5::numeric,$6::numeric,$7::numeric,$8,case when $7::numeric > 0 then current_date else null end)
     RETURNING *`,
    [teacher_id, institute_id, String(period_label), model || 'monthly_fixed', Number(units_count || 1), base, paid, status]
  );
  res.status(201).json({ item: ins.rows[0] });
}));

registerPayrollRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  canAccessInstitute,
  isValidUuid,
  asyncHandler,
});

// ---------------------------------------------------------------------------
// AI QUIZ GENERATOR (Real Gemini API + Real PostgreSQL persistence)
// ---------------------------------------------------------------------------
apiApp.post('/api/ai/extract-pdf', requireAuth, requireRole('superadmin', 'owner'), upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'Please upload a PDF file.' });
    return;
  }
  if (req.file.mimetype !== 'application/pdf' && !req.file.originalname.toLowerCase().endsWith('.pdf')) {
    res.status(400).json({ error: 'Only PDF documents are supported.' });
    return;
  }
  const pdf = await getDocumentProxy(new Uint8Array(req.file.buffer));
  const result = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(result.text) ? result.text : [String(result.text || '')];
  res.json({
    filename: req.file.originalname,
    totalPages: result.totalPages,
    pages: pages.map((text, idx) => ({ page: idx + 1, text: text.trim() })),
    pdfBase64: req.file.buffer.toString('base64'),
  });
}));

apiApp.post('/api/ai/generate-quiz', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: 'GEMINI_API_KEY is not configured in server environment variables.' });
    return;
  }

  const schema = z.object({
    sourceMethod: z.enum(['topic', 'text', 'pdf']).default('topic'),
    courseId: z.string().optional().nullable(),
    subjectId: z.string().optional().nullable(),
    chapterId: z.string().optional().nullable(),
    topic: z.string().max(400).optional().default(''),
    sourceText: z.string().max(50000).optional().default(''),
    pdfBase64: z.string().optional(),
    count: z.coerce.number().int().min(1).max(30).default(5),
    difficulty: z.enum(['easy', 'medium', 'hard', 'mixed']).default('mixed'),
    questionType: z.enum(['single_mcq', 'multi_mcq', 'numerical', 'assertion_reason', 'descriptive']).default('single_mcq'),
    marksPerQuestion: z.coerce.number().min(0.5).max(20).default(1),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please check your quiz generator settings (question count 1–30, marks 0.5–20).' });
    return;
  }
  const d = parsed.data;

  const validCourseId = isValidUuid(d.courseId) ? d.courseId : null;
  const validSubjectId = isValidUuid(d.subjectId) ? d.subjectId : null;
  const validChapterId = isValidUuid(d.chapterId) ? d.chapterId : null;

  if (d.sourceMethod === 'topic' && !d.topic.trim() && !validChapterId && !validSubjectId) {
    res.status(400).json({ error: 'Please select a subject/chapter or enter a topic focus to generate questions.' });
    return;
  }
  if (d.sourceMethod === 'text' && d.sourceText.trim().length < 20) {
    res.status(400).json({ error: 'Please paste at least a short paragraph of study notes (20+ characters).' });
    return;
  }
  if (d.sourceMethod === 'pdf' && !d.pdfBase64 && d.sourceText.trim().length < 20) {
    res.status(400).json({ error: 'Please upload a PDF file first so its content can be analyzed.' });
    return;
  }

  const [subRes, crsRes, chRes, qCols] = await Promise.all([
    validSubjectId ? pool.query('SELECT name FROM subjects WHERE id = $1', [validSubjectId]) : Promise.resolve({ rows: [] }),
    validCourseId ? pool.query('SELECT name FROM courses WHERE id = $1', [validCourseId]) : Promise.resolve({ rows: [] }),
    validChapterId ? pool.query('SELECT name FROM chapters WHERE id = $1', [validChapterId]) : Promise.resolve({ rows: [] }),
    getQuestionSchema(pool),
  ]);

  let jobId: string | null = null;
  try {
    const jobRes = await pool.query(
      `INSERT INTO quiz_generation_jobs (source_method, course_id, subject_id, chapter_id, topic_prompt, difficulty, requested_count, generated_count, status, provider)
       VALUES ($1,$2,$3,$4,$5,$6::difficulty_level,$7,0,'processing','gemini') RETURNING id`,
      [d.sourceMethod, validCourseId, validSubjectId, validChapterId, d.topic.trim() || null, d.difficulty, d.count]
    );
    jobId = jobRes.rows[0]?.id || null;
  } catch {
    // Allow generation even if optional job-tracking row fails due to enum mismatch
  }

  let out: Awaited<ReturnType<typeof generateQuizQuestions>>;
  try {
    out = await generateQuizQuestions({
      sourceMethod: d.sourceMethod,
      courseName: crsRes.rows[0]?.name || 'MHT-CET / NEET / JEE',
      subjectName: subRes.rows[0]?.name || 'General Science',
      chapterName: chRes.rows[0]?.name,
      topic: d.topic.trim(),
      sourceText: d.sourceText,
      pdfBase64: d.sourceMethod === 'pdf' ? d.pdfBase64 : undefined,
      count: d.count,
      difficulty: d.difficulty,
      questionType: d.questionType,
      marksPerQuestion: d.marksPerQuestion,
    });
  } catch (err) {
    if (jobId) {
      await pool.query(
        `UPDATE quiz_generation_jobs SET status = 'failed', error_message = $1, updated_at = now() WHERE id = $2`,
        [sanitizePgError(err), jobId]
      ).catch(() => {});
    }
    throw err;
  }

  const client = await pool.connect();
  const saved: unknown[] = [];
  try {
    await client.query('BEGIN');
    if (jobId) {
      await client.query(
        `UPDATE quiz_generation_jobs SET generated_count = $1, status = 'review_required', model_name = $2, updated_at = now() WHERE id = $3`,
        [out.questions.length, out.model, jobId]
      );
    }

    for (let i = 0; i < out.questions.length; i++) {
      const q = out.questions[i];
      const explanationWithAnswer =
        q.correct_answer_text && q.options.length === 0
          ? `Answer: ${q.correct_answer_text}\n\n${q.explanation}`
          : q.explanation;

      const qRes =
        qCols.textCol === 'question_text'
          ? await client.query(
              `INSERT INTO questions (question_text, explanation, marks, negative_marks, question_number, question_type, is_published, chapter_id, subject_id, difficulty, source_method, approval_status, generation_job_id)
               VALUES ($1,$2,$3,0,$4,$5,false,$6,$7,$8::difficulty_level,$9,'pending_review',$10) RETURNING *`,
              [q.stem, explanationWithAnswer, q.marks || d.marksPerQuestion, i + 1, q.question_type, validChapterId, validSubjectId, q.difficulty, `ai_${d.sourceMethod}`, jobId]
            )
          : await client.query(
              `INSERT INTO questions (stem, explanation, marks, question_type, chapter_id, subject_id, difficulty, source_method, approval_status, generation_job_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7::difficulty_level,$8,'pending_review',$9) RETURNING *`,
              [q.stem, explanationWithAnswer, q.marks || d.marksPerQuestion, q.question_type, validChapterId, validSubjectId, q.difficulty, `ai_${d.sourceMethod}`, jobId]
            );
      const qRow = qRes.rows[0];
      const opts = [];
      for (let oi = 0; oi < q.options.length; oi++) {
        const o = q.options[oi];
        const oRes = await client.query(
          `INSERT INTO question_options (question_id, option_label, option_text, "${qCols.orderCol}")
           VALUES ($1,$2,$3,$4) RETURNING id, option_label, option_text`,
          [qRow.id, o.label, o.text, oi + 1]
        );
        const oRow = oRes.rows[0];
        if (o.is_correct) {
          await client.query('INSERT INTO answer_keys (question_id, option_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [qRow.id, oRow.id]);
        }
        opts.push({ id: oRow.id, label: oRow.option_label, text: oRow.option_text, is_correct: Boolean(o.is_correct) });
      }
      saved.push({
        id: qRow.id,
        course_id: validCourseId || '',
        subject_id: validSubjectId || '',
        chapter_id: qRow.chapter_id,
        question_type: qRow.question_type,
        difficulty: qRow.difficulty,
        stem: qRow[qCols.textCol] || q.stem,
        options: opts,
        explanation: qRow.explanation || '',
        marks: Number(qRow.marks),
        negative_marks: Number(qRow.negative_marks || 0),
        source_method: qRow.source_method,
        approval_status: qRow.approval_status,
        created_by: req.user!.full_name,
        created_at: qRow.created_at,
      });
    }
    await client.query(
      `INSERT INTO ai_usage_logs (provider, model_name, operation, status) VALUES ('gemini', $1, 'quiz_generation', 'success')`,
      [out.model]
    ).catch(() => {});
    await client.query('COMMIT');
    res.json({ questions: saved, model: out.model });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

// ---------------------------------------------------------------------------
// QUESTION BANK, QUIZZES, SERVER-AUTHORITATIVE EXAMS & LEADERBOARDS
// ---------------------------------------------------------------------------
apiApp.get('/api/questions', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const qCols = await getQuestionSchema(pool);
  const status = typeof req.query.status === 'string' && req.query.status !== 'all' ? req.query.status : null;

  const qRes = status
    ? await pool.query(
        `SELECT q.*,
                coalesce(
                  (SELECT json_agg(json_build_object(
                     'id', o.id,
                     'label', o.option_label,
                     'text', o.option_text,
                     'is_correct', exists(SELECT 1 FROM answer_keys ak WHERE ak.question_id = o.question_id AND ak.option_id = o.id)
                   ) ORDER BY o."${qCols.orderCol}")
                   FROM question_options o WHERE o.question_id = q.id),
                  '[]'::json
                ) AS options_json
         FROM questions q
         WHERE q.approval_status = $1
         ORDER BY q.created_at DESC
         LIMIT 150`,
        [status]
      )
    : await pool.query(
        `SELECT q.*,
                coalesce(
                  (SELECT json_agg(json_build_object(
                     'id', o.id,
                     'label', o.option_label,
                     'text', o.option_text,
                     'is_correct', exists(SELECT 1 FROM answer_keys ak WHERE ak.question_id = o.question_id AND ak.option_id = o.id)
                   ) ORDER BY o."${qCols.orderCol}")
                   FROM question_options o WHERE o.question_id = q.id),
                  '[]'::json
                ) AS options_json
         FROM questions q
         ORDER BY q.created_at DESC
         LIMIT 150`
      );

  const items = qRes.rows.map((q) => ({
    id: q.id,
    course_id: '',
    subject_id: q.subject_id || '',
    chapter_id: q.chapter_id,
    question_type: q.question_type || 'single_mcq',
    difficulty: q.difficulty || 'medium',
    stem: q[qCols.textCol] || q.question_text || q.stem || '',
    options: Array.isArray(q.options_json) ? q.options_json : [],
    explanation: q.explanation || '',
    marks: Number(q.marks || 1),
    negative_marks: Number(q.negative_marks || 0),
    source_method: q.source_method || 'manual',
    approval_status: q.approval_status || 'pending_review',
    created_by: 'Faculty',
    created_at: q.created_at,
  }));
  res.json({ items });
}));

apiApp.patch('/api/questions/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid question ID.' });
    return;
  }
  const pool = requirePool();
  const qCols = await getQuestionSchema(pool);
  const { approval_status, stem, explanation, difficulty, marks } = req.body;
  const upd =
    qCols.textCol === 'question_text'
      ? await pool.query(
          `UPDATE questions
           SET approval_status = coalesce($1, approval_status),
               is_published = case when $1 = 'approved' then true else is_published end,
               question_text = coalesce($2, question_text),
               explanation = coalesce($3, explanation),
               difficulty = coalesce($4::difficulty_level, difficulty),
               marks = coalesce($5, marks)
           WHERE id = $6 RETURNING *`,
          [approval_status ?? null, stem ?? null, explanation ?? null, difficulty ?? null, marks ? Number(marks) : null, req.params.id]
        )
      : await pool.query(
          `UPDATE questions
           SET approval_status = coalesce($1, approval_status),
               stem = coalesce($2, stem),
               explanation = coalesce($3, explanation),
               difficulty = coalesce($4::difficulty_level, difficulty),
               marks = coalesce($5, marks)
           WHERE id = $6 RETURNING *`,
          [approval_status ?? null, stem ?? null, explanation ?? null, difficulty ?? null, marks ? Number(marks) : null, req.params.id]
        );
  if (!upd.rows[0]) {
    res.status(404).json({ error: 'Question not found.' });
    return;
  }
  res.json({ item: upd.rows[0] });
}));

apiApp.delete('/api/questions/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid question ID.' });
    return;
  }
  const pool = requirePool();
  await pool.query('DELETE FROM questions WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

apiApp.get('/api/quizzes', requireAuth, asyncHandler(async (req, res) => {
  const pool = requirePool();
  await ensureExamsTestsSchema(pool);
  const studentId = req.user?.student_id || null;
  const rows = await pool.query(
    `SELECT q.*,
            s.name AS joined_subject_name,
            GREATEST(
              (SELECT count(*)::int FROM public.exam_questions eq WHERE eq.exam_id = q.id),
              (SELECT count(*)::int FROM questions qs WHERE qs.quiz_id = q.id AND qs.approval_status != 'rejected')
            ) AS total_questions,
            coalesce((SELECT array_agg(qi.institute_id) FROM quiz_institutes qi WHERE qi.quiz_id = q.id), '{}') AS institute_ids,
            ${studentId ? `(SELECT count(*)::int FROM quiz_attempts qa WHERE qa.quiz_id = q.id AND qa.student_id = $1 AND qa.status IN ('submitted','evaluated','expired'))` : '0'} AS attempts_used,
            ${studentId ? `exists(SELECT 1 FROM quiz_attempts qa WHERE qa.quiz_id = q.id AND qa.student_id = $1 AND qa.status = 'in_progress')` : 'false'} AS has_in_progress
     FROM quizzes q
     LEFT JOIN public.subjects s ON s.id = q.subject_id
     WHERE COALESCE(q.is_archived, false) = false ORDER BY q.created_at DESC`,
    studentId ? [studentId] : []
  );
  res.json({
    items: rows.rows.map((q) => ({
      id: q.id,
      title: q.title,
      instructions: q.description || q.instructions || '',
      exam_category: q.exam_category || 'General Practice',
      course_id: q.course_id || '',
      subject_id: q.subject_id || '',
      subject_name: q.joined_subject_name || q.subject_name || '',
      target_class: q.target_class || '',
      language: q.language || 'English',
      difficulty: q.difficulty || 'mixed',
      mode: q.mode || 'assessment',
      is_timed: q.is_timed !== false,
      duration_minutes: Number(q.duration_minutes || 30),
      total_questions: Number(q.total_questions || 0),
      marks_per_question: Number(q.marks_per_correct || 1),
      negative_marking: Boolean(q.negative_marking),
      negative_marks_per_wrong: Number(q.negative_marks_per_wrong || 0),
      unanswered_marks: Number(q.unanswered_marks || 0),
      max_marks: Number(q.total_marks || 0),
      max_attempts: Number(q.max_attempts || (q.allow_multiple_attempts ? 5 : 1)),
      attempts_used: Number(q.attempts_used || 0),
      has_in_progress: Boolean(q.has_in_progress),
      allow_multiple_attempts: Boolean(q.allow_multiple_attempts),
      show_leaderboard: q.show_leaderboard !== false,
      anonymize_leaderboard: Boolean(q.anonymize_leaderboard),
      starts_at: q.starts_at,
      ends_at: q.ends_at,
      status: q.is_published && q.status !== 'closed' && q.status !== 'completed' ? 'published' : q.status || 'draft',
      results_release_mode: q.results_release_mode || 'after_end_time',
      strict_mode: Boolean(q.strict_mode),
      security: extractSecurityPolicy(q),
      institute_ids: Array.isArray(q.institute_ids) ? q.institute_ids : [],
      question_ids: [],
      created_by: 'Faculty',
      created_at: q.created_at,
    })),
  });
}));

apiApp.post('/api/quizzes', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();

  const rawSubjectId = req.body?.subject_id;
  if (rawSubjectId === undefined || rawSubjectId === null || (typeof rawSubjectId === 'string' && !rawSubjectId.trim())) {
    res.status(400).json({ error: SUBJECT_REQUIRED_MSG });
    return;
  }
  if (typeof rawSubjectId !== 'string' || !isValidUuid(rawSubjectId.trim())) {
    res.status(400).json({ error: SUBJECT_INVALID_MSG });
    return;
  }

  const schema = z.object({
    title: z.string().min(3).max(180),
    instructions: z.string().optional(),
    course_id: z.string().uuid().optional().nullable(),
    subject_id: z.string().uuid(),
    difficulty: z.enum(['easy', 'medium', 'hard', 'mixed']).default('mixed'),
    duration_minutes: z.coerce.number().int().min(5).max(300).default(30),
    negative_marking: z.boolean().default(false),
    negative_marks_per_wrong: z.coerce.number().min(0).default(0),
    anonymize_leaderboard: z.boolean().default(false),
    status: z.enum(['draft', 'published']).default('published'),
    institute_ids: z.array(z.string().uuid()).optional(),
    question_ids: z.array(z.string().uuid()).min(1),
    results_release_mode: z.enum(['immediately', 'after_end_time', 'manual']).optional(),
    security: examSecurityInputSchema.optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    const subjectIssue = parsed.error.issues.find((i) => i.path[0] === 'subject_id');
    if (subjectIssue) {
      res.status(400).json({ error: SUBJECT_INVALID_MSG });
      return;
    }
    res.status(400).json({ error: 'Provide an exam title and select at least one approved question.' });
    return;
  }
  const d = parsed.data;
  const targetInsts = d.institute_ids && d.institute_ids.length > 0 ? d.institute_ids : req.user!.institute_ids;
  if (targetInsts.some((id) => !canAccessInstitute(req.user!, id))) {
    res.status(403).json({ error: 'Unauthorized institute target.' });
    return;
  }

  const resolved = await resolveValidSubjectAndCourse(pool, d.subject_id, d.course_id || undefined);
  if (resolved.ok === false) {
    res.status(resolved.status).json({ error: resolved.error });
    return;
  }
  const { subjectId, subjectName, courseId } = resolved;
  const qCols = await getQuizSchemaInfo(pool);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const qSum = await client.query(
      `SELECT coalesce(sum(marks), 0)::numeric AS total_marks, count(*)::int AS cnt
       FROM questions WHERE id = ANY($1::uuid[])`,
      [d.question_ids]
    );
    const totalMarks = Number(qSum.rows[0]?.total_marks || d.question_ids.length);
    const isPublished = d.status === 'published';
    const descCol = qCols.hasQuizDescription ? 'description' : 'instructions';

    const cols: string[] = ['title', descCol];
    const vals: unknown[] = [
      d.title.trim(),
      d.instructions || 'Read each question carefully. Timer is enforced by the server.',
    ];
    if (qCols.hasQuizCourseId) {
      cols.push('course_id');
      vals.push(courseId);
    }
    if (qCols.hasQuizSubjectId) {
      cols.push('subject_id');
      vals.push(subjectId);
    }
    if (qCols.hasQuizSubjectName) {
      cols.push('subject_name');
      vals.push(subjectName);
    }
    cols.push('difficulty', 'duration_minutes');
    vals.push(d.difficulty, d.duration_minutes);
    if (qCols.hasQuizTotalQuestions) {
      cols.push('total_questions');
      vals.push(d.question_ids.length);
    }
    if (qCols.hasQuizTotalMarks) {
      cols.push('total_marks');
      vals.push(totalMarks);
    }
    if (qCols.hasQuizMaxMarks) {
      cols.push('max_marks');
      vals.push(totalMarks);
    }
    const sec = resolveNewExamSecurity(d.security || {});
    cols.push(
      'negative_marking',
      'negative_marks_per_wrong',
      'anonymize_leaderboard',
      'status',
      'strict_mode',
      'require_fullscreen',
      'max_tab_warnings',
      'auto_submit_on_max_warnings',
      'allow_mobile_auto_submit',
      'disable_copy_paste',
      'disable_context_menu',
      'enable_watermark',
      'enable_activity_monitoring'
    );
    vals.push(
      d.negative_marking,
      d.negative_marks_per_wrong,
      d.anonymize_leaderboard,
      d.status,
      sec.strict_mode,
      sec.require_fullscreen,
      sec.max_tab_warnings,
      sec.auto_submit_on_max_warnings,
      sec.allow_mobile_auto_submit,
      sec.disable_copy_paste,
      sec.disable_context_menu,
      sec.enable_watermark,
      sec.enable_activity_monitoring
    );
    if (d.results_release_mode) {
      cols.push('results_release_mode');
      vals.push(d.results_release_mode);
    }
    if (qCols.hasQuizIsPublished) {
      cols.push('is_published');
      vals.push(isPublished);
    }
    const ph = cols.map((c, i) => (c === 'difficulty' ? `$${i + 1}::difficulty_level` : `$${i + 1}`)).join(',');
    const ins = await client.query(
      `INSERT INTO quizzes (${cols.join(', ')}) VALUES (${ph}) RETURNING *`,
      vals
    );
    const quiz = ins.rows[0];
    for (let i = 0; i < d.question_ids.length; i++) {
      await client.query('UPDATE questions SET quiz_id = $1, question_number = $2 WHERE id = $3', [quiz.id, i + 1, d.question_ids[i]]);
    }
    for (const instId of targetInsts) {
      await client.query('INSERT INTO quiz_institutes (quiz_id, institute_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [quiz.id, instId]);
    }
    await client.query('COMMIT');
    await logAuditPg(pool, req.user, 'QUIZ_CREATED', 'quizzes', quiz.id, null, {
      title: quiz.title,
      subject_id: subjectId,
      course_id: courseId,
      questions: d.question_ids.length,
    });
    res.status(201).json({ item: { ...quiz, subject_id: subjectId, subject_name: subjectName, course_id: courseId } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    const pgErr = err as { code?: string; column?: string; constraint?: string; message?: string };
    console.error('[EduVista Quizzes] Failed to create quiz:', {
      code: pgErr?.code,
      column: pgErr?.column,
      constraint: pgErr?.constraint,
      message: pgErr?.message,
    });
    const mapped = mapQuizPgError(err);
    if (mapped) {
      res.status(mapped.status).json({ error: mapped.error });
      return;
    }
    throw err;
  } finally {
    client.release();
  }
}));

apiApp.patch('/api/quizzes/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid quiz ID.' });
    return;
  }
  const pool = requirePool();
  const { status } = req.body;
  if (!['draft', 'scheduled', 'published', 'closed'].includes(status)) {
    res.status(400).json({ error: 'Invalid status value.' });
    return;
  }
  const upd = await pool.query(
    `UPDATE quizzes SET status = $1, is_published = ($1 = 'published') WHERE id = $2 RETURNING *`,
    [status, req.params.id]
  );
  if (!upd.rows[0]) {
    res.status(404).json({ error: 'Examination not found.' });
    return;
  }
  res.json({ item: upd.rows[0] });
}));

// Register upgraded AI Quiz Generator v2 & transactional Exam Engine routes
registerQuizRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  canAccessInstitute,
  isValidUuid,
  asyncHandler,
});

registerQuestionBankRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  canAccessInstitute,
  isValidUuid,
  asyncHandler,
});

registerExamsTestsRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  canAccessInstitute,
  isValidUuid,
  asyncHandler,
  writeAudit: (pool, req, action, entity, entityId, details) =>
    logAuditPg(pool, req.user, action, entity, entityId, req.user?.institute_ids?.[0] || null, details || {}),
});

registerExamSecurityRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  canAccessInstitute,
  isValidUuid,
  asyncHandler,
});

registerChapterwisePracticeRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  canAccessInstitute,
  isValidUuid,
  asyncHandler,
  writeAudit: (pool, req, action, entity, entityId, details) =>
    logAuditPg(pool, req.user, action, entity, entityId, req.user?.institute_ids?.[0] || null, details || {}),
});

registerChapterPracticeRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  isValidUuid,
  asyncHandler,
  writeAudit: (pool, req, action, entity, entityId, details) =>
    logAuditPg(pool, req.user, action, entity, entityId, req.user?.institute_ids?.[0] || null, details || {}),
});

registerBulkPublishRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  canAccessInstitute,
  isValidUuid,
  asyncHandler,
  writeAudit: (pool, req, action, entity, entityId, details) =>
    logAuditPg(pool, req.user, action, entity, entityId, req.user?.institute_ids?.[0] || null, details || {}),
});

registerAiAuditPyqRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  canAccessInstitute,
  isValidUuid,
  asyncHandler,
});

registerOnlinePyqRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  isValidUuid,
  asyncHandler,
});

apiApp.get('/api/exams/:quizId/leaderboard', requireAuth, asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.quizId)) {
    res.status(400).json({ error: 'Invalid examination ID.' });
    return;
  }
  const pool = requirePool();
  const user = req.user!;
  const instId = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
  if (instId) {
    if (!isValidUuid(instId)) {
      res.status(400).json({ error: 'Invalid institute ID.' });
      return;
    }
    if (!canAccessInstitute(user, instId)) {
      res.status(403).json({ error: 'Unauthorized institute filter.' });
      return;
    }
  }
  const quizMeta = await pool.query('SELECT anonymize_leaderboard, leaderboard_rank_metric FROM quizzes WHERE id = $1', [req.params.quizId]);
  const anonymize = Boolean(quizMeta.rows[0]?.anonymize_leaderboard) && user.role === 'student';
  const rankMetric = quizMeta.rows[0]?.leaderboard_rank_metric || 'first_attempt';

  const orderClause =
    rankMetric === 'highest_score'
      ? 'ORDER BY r.marks_obtained DESC, r.time_taken_seconds ASC, r.evaluated_at ASC'
      : rankMetric === 'latest_attempt'
      ? 'ORDER BY r.evaluated_at DESC, r.id DESC'
      : 'ORDER BY COALESCE(qa.started_at, r.evaluated_at) ASC, r.id ASC';

  const rows = instId
    ? await pool.query(
        `WITH ranked_attempts AS (
           SELECT r.marks_obtained, r.max_marks, r.percentage, r.time_taken_seconds,
                  s.full_name AS display_name, i.name AS institute_name,
                  ROW_NUMBER() OVER (
                    PARTITION BY r.quiz_id, r.student_id
                    ${orderClause}
                  ) AS attempt_order
           FROM quiz_results r
           LEFT JOIN quiz_attempts qa ON qa.id = r.attempt_id
           JOIN students s ON s.id = r.student_id
           JOIN institutes i ON i.id = r.institute_id
           WHERE r.quiz_id = $1 AND r.institute_id = $2
         )
         SELECT DENSE_RANK() OVER (ORDER BY marks_obtained DESC, time_taken_seconds ASC)::int AS rank,
                marks_obtained, max_marks, percentage, time_taken_seconds,
                display_name, institute_name
         FROM ranked_attempts
         WHERE attempt_order = 1
         ORDER BY marks_obtained DESC, time_taken_seconds ASC`,
        [req.params.quizId, instId]
      )
    : await pool.query(
        `WITH ranked_attempts AS (
           SELECT r.marks_obtained, r.max_marks, r.percentage, r.time_taken_seconds,
                  s.full_name AS display_name, i.name AS institute_name,
                  ROW_NUMBER() OVER (
                    PARTITION BY r.quiz_id, r.student_id
                    ${orderClause}
                  ) AS attempt_order
           FROM quiz_results r
           LEFT JOIN quiz_attempts qa ON qa.id = r.attempt_id
           JOIN students s ON s.id = r.student_id
           JOIN institutes i ON i.id = r.institute_id
           WHERE r.quiz_id = $1
         )
         SELECT DENSE_RANK() OVER (ORDER BY marks_obtained DESC, time_taken_seconds ASC)::int AS rank,
                marks_obtained, max_marks, percentage, time_taken_seconds,
                display_name, institute_name
         FROM ranked_attempts
         WHERE attempt_order = 1
         ORDER BY marks_obtained DESC, time_taken_seconds ASC`,
        [req.params.quizId]
      );
  res.json({
    items: rows.rows.map((r, i) => ({
      rank: Number(r.rank),
      display_name: anonymize ? `Student #${i + 1}` : r.display_name,
      institute_name: r.institute_name,
      marks_obtained: Number(r.marks_obtained),
      max_marks: Number(r.max_marks),
      percentage: Number(r.percentage),
      time_taken_seconds: Number(r.time_taken_seconds),
    })),
  });
}));

// ---------------------------------------------------------------------------
// NOTIFICATIONS, ADMIN OVERVIEW, AUDIT LOGS & BACKUPS
// ---------------------------------------------------------------------------
apiApp.get('/api/notifications', requireAuth, asyncHandler(async (req, res) => {
  const pool = requirePool();
  const user = req.user!;
  const rows = user.role === 'superadmin'
    ? await pool.query(
        `SELECT id, recipient_role, institute_id, event_key, title, body, created_at,
                ($1::uuid = ANY(read_by)) AS is_read
         FROM app_broadcasts
         ORDER BY created_at DESC LIMIT 50`,
        [user.id]
      )
    : await pool.query(
        `SELECT id, recipient_role, institute_id, event_key, title, body, created_at,
                ($1::uuid = ANY(read_by)) AS is_read
         FROM app_broadcasts
         WHERE (recipient_role = 'all' OR recipient_role = $2)
           AND (institute_id IS NULL OR institute_id = ANY($3::uuid[]))
         ORDER BY created_at DESC LIMIT 50`,
        [user.id, user.role, user.institute_ids]
      );
  const isFinanceRole = user.role === 'superadmin' || user.role === 'owner';
  const items = isFinanceRole
    ? rows.rows
    : rows.rows.filter((n) => {
        const key = String(n.event_key || '').toLowerCase();
        const text = `${n.title || ''} ${n.body || ''}`.toLowerCase();
        if (/(fee|receipt|installment|payment|refund|payroll|salary)/.test(key)) return false;
        return !/\b(fee|fees|receipt|installment|payment|refund|payroll|salary)\b/.test(text);
      });
  res.json({ items });
}));

apiApp.post('/api/notifications', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const { title, body, recipient_role, institute_id } = req.body;
  if (!title || !body) {
    res.status(400).json({ error: 'Title and message body are required.' });
    return;
  }
  if (institute_id) {
    if (!isValidUuid(institute_id) || !canAccessInstitute(req.user!, institute_id)) {
      res.status(403).json({ error: 'Unauthorized institute target.' });
      return;
    }
  }
  const ins = await pool.query(
    `INSERT INTO app_broadcasts (recipient_role, institute_id, title, body, created_by)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [recipient_role || 'all', institute_id || null, String(title).trim(), String(body).trim(), req.user!.id]
  );
  res.status(201).json({ item: ins.rows[0] });
}));

apiApp.post('/api/notifications/:id/read', requireAuth, asyncHandler(async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    res.status(400).json({ error: 'Invalid notification ID.' });
    return;
  }
  const pool = requirePool();
  await pool.query(
    `UPDATE app_broadcasts SET read_by = array_append(read_by, $1::uuid)
     WHERE id = $2 AND NOT ($1::uuid = ANY(read_by))`,
    [req.user!.id, req.params.id]
  );
  res.json({ ok: true });
}));

apiApp.get('/api/admin/overview', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const user = req.user!;
  const isSuper = user.role === 'superadmin';
  const [usersRes, auditRes, bkpRes, setRes, aiRes, filesRes, bwRes] = await Promise.all([
    isSuper
      ? pool.query('SELECT id, email, full_name, phone, role, status, institute_ids, last_login_at FROM app_accounts ORDER BY created_at DESC')
      : pool.query('SELECT id, email, full_name, phone, role, status, institute_ids, last_login_at FROM app_accounts WHERE institute_ids && $1::uuid[] ORDER BY created_at DESC', [user.institute_ids]),
    isSuper
      ? pool.query('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100')
      : pool.query('SELECT * FROM audit_logs WHERE institute_id = ANY($1::uuid[]) ORDER BY created_at DESC LIMIT 100', [user.institute_ids]),
    pool.query('SELECT * FROM backup_jobs ORDER BY created_at DESC LIMIT 30'),
    pool.query('SELECT * FROM platform_settings ORDER BY created_at ASC LIMIT 1'),
    pool.query(`SELECT count(*)::int AS reqs, count(*) FILTER (WHERE status = 'error')::int AS errs FROM ai_usage_logs`),
    pool.query('SELECT count(*)::int AS cnt, coalesce(sum(size_bytes),0)::bigint AS used FROM file_metadata'),
    pool.query(`SELECT coalesce(sum(bytes_delta),0)::bigint AS bw FROM storage_usage_logs WHERE event_type IN ('download','signed_url') AND created_at >= now() - interval '30 days'`),
  ]);

  const settings = setRes.rows[0] || {
    app_name: 'EduVista',
    brand_tagline: 'Learn • Practice • Excel',
    primary_color: '#2563EB',
    ai_provider: 'gemini',
    ai_model: 'gemini-helium',
    ai_monthly_quota: 5000,
    storage_quota_bytes: 1073741824,
    bandwidth_quota_bytes: 2147483648,
    whatsapp_enabled: true,
    email_notifications_enabled: false,
  };

  res.json({
    users: usersRes.rows,
    auditLogs: auditRes.rows.map((a) => ({
      id: a.id,
      actor_name: a.metadata?.actor_account_id ? String(a.actor_role || 'user') : String(a.actor_role || 'system'),
      actor_role: a.actor_role || 'system',
      institute_id: a.institute_id,
      action: a.action,
      entity_type: a.entity_type,
      entity_id: a.entity_id,
      metadata: a.metadata || {},
      created_at: a.created_at,
    })),
    backupJobs: bkpRes.rows,
    settings,
    aiStats: {
      requests: aiRes.rows[0]?.reqs ?? 0,
      errors: aiRes.rows[0]?.errs ?? 0,
      configured: isGeminiConfigured(),
    },
    storage: {
      total_files: filesRes.rows[0]?.cnt ?? 0,
      used_bytes: Number(filesRes.rows[0]?.used ?? 0),
      quota_bytes: Number(settings.storage_quota_bytes),
      bandwidth_30d_bytes: Number(bwRes.rows[0]?.bw ?? 0),
      bandwidth_quota_bytes: Number(settings.bandwidth_quota_bytes),
    },
  });
}));

apiApp.post('/api/admin/users', requireAuth, requireRole('superadmin'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const schema = z.object({
    full_name: z.string().min(2),
    email: z.string().email(),
    password: z.string().min(8),
    role: z.enum(['superadmin', 'owner', 'teacher', 'student']),
    institute_ids: z.array(z.string().uuid()).min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide name, valid email, password (min 8 chars), role, and institute access.' });
    return;
  }
  const { salt, hash } = hashPassword(parsed.data.password);
  const ins = await pool.query(
    `INSERT INTO app_accounts (email, full_name, role, status, institute_ids, password_salt, password_hash)
     VALUES ($1,$2,$3::app_role,'active',$4::uuid[],$5,$6)
     RETURNING id, email, full_name, role, status, institute_ids`,
    [parsed.data.email.toLowerCase(), parsed.data.full_name.trim(), parsed.data.role, parsed.data.institute_ids, salt, hash]
  );
  await logAuditPg(pool, req.user, 'USER_PROVISIONED', 'app_accounts', ins.rows[0].id, null, { role: parsed.data.role });
  res.status(201).json({ item: ins.rows[0] });
}));

apiApp.patch('/api/admin/settings', requireAuth, requireRole('superadmin'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const schema = z.object({
    app_name: z.string().min(2).max(120).optional(),
    brand_tagline: z.string().min(2).max(200).optional(),
    whatsapp_enabled: z.boolean().optional(),
    email_notifications_enabled: z.boolean().optional(),
    ai_monthly_quota: z.number().int().min(100).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid settings payload.' });
    return;
  }
  const d = parsed.data;
  const upd = await pool.query(
    `UPDATE platform_settings
     SET app_name = coalesce($1, app_name),
         brand_tagline = coalesce($2, brand_tagline),
         whatsapp_enabled = coalesce($3, whatsapp_enabled),
         email_notifications_enabled = coalesce($4, email_notifications_enabled),
         ai_monthly_quota = coalesce($5, ai_monthly_quota),
         updated_at = now()
     WHERE id = (SELECT id FROM platform_settings ORDER BY created_at ASC LIMIT 1)
     RETURNING *`,
    [d.app_name ?? null, d.brand_tagline ?? null, d.whatsapp_enabled ?? null, d.email_notifications_enabled ?? null, d.ai_monthly_quota ?? null]
  );
  await logAuditPg(pool, req.user, 'SETTINGS_UPDATED', 'platform_settings', upd.rows[0]?.id || null);
  res.json({ settings: upd.rows[0] });
}));

apiApp.post('/api/admin/backups/export', requireAuth, requireRole('superadmin'), asyncHandler(async (req, res) => {
  const pool = requirePool();
  const tables = ['institutes', 'courses', 'subjects', 'batches', 'teachers', 'students', 'guardians', 'admissions', 'enrollments', 'attendance_sessions', 'attendance_records', 'student_fee_accounts', 'fee_transactions', 'receipts', 'staff_payment_records', 'questions', 'quizzes', 'quiz_results'];
  const data: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};
  for (const t of tables) {
    const r = await pool.query(`SELECT * FROM public."${t}" LIMIT 10000`);
    data[t] = r.rows;
    counts[t] = r.rows.length;
  }
  const payload = { exported_at: new Date().toISOString(), counts, data };
  const serialized = JSON.stringify(payload);
  const checksum = crypto.createHash('sha256').update(serialized).digest('hex');
  const jobPath = `db-backups/snapshot_${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  const ins = await pool.query(
    `INSERT INTO backup_jobs (backup_type, storage_path, size_bytes, checksum_sha256, row_counts, status, notes)
     VALUES ('manual_snapshot',$1,$2,$3,$4::jsonb,'completed','On-demand live PostgreSQL snapshot') RETURNING *`,
    [jobPath, Buffer.byteLength(serialized), checksum, JSON.stringify(counts)]
  );
  await logAuditPg(pool, req.user, 'BACKUP_EXPORTED', 'backup_jobs', ins.rows[0].id, null, { checksum });
  res.json({ job: ins.rows[0], payload });
}));

// Register five-category Study Material folder system routes
registerStudyMaterialFolderRoutes(apiApp, {
  requirePool,
  requireAuth,
  requireRole,
  asyncHandler,
  isValidUuid,
  canAccessInstitute,
});

// Safe catch-all JSON 404 for unknown /api/* routes
apiApp.all('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});
