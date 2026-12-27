import type { Express, Request, Response, RequestHandler } from 'express';
import type { Pool } from 'pg';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import crypto from 'crypto';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { ensureExamsTestsSchema } from './exams-schema.js';
import { validateQuestionQuality } from './question-quality.js';
import {
  examSecurityInputSchema,
  extractSecurityPolicy,
  resolveNewExamSecurity,
} from './exam-security-routes.js';
import {
  getQuizSchemaInfo,
  mapQuizPgError,
  resolveValidSubjectAndCourse,
  SUBJECT_INVALID_MSG,
  SUBJECT_REQUIRED_MSG,
  type ColumnMeta,
} from './quiz-schema.js';
import { sanitizePgError } from './pg.js';
import {
  uploadMaterialToSupabaseStorage,
  downloadFromSupabaseStorage,
  deleteFromSupabaseStorage,
  type AllowedMaterialMime,
} from './storage.js';
import { extractQuizQuestionsDirectlyWithGemini, isGeminiConfigured } from './gemini.js';
import { getQuestionFkColumns, resolveAndEnsureChapterHierarchy, syncQuestionBankChapterLinks } from './chapter-link.js';
import type { AuthUser } from '../src/types/erp.js';

interface ExamsTestsDeps {
  requirePool: () => Pool;
  requireAuth: RequestHandler;
  requireRole: (...roles: Array<'superadmin' | 'owner' | 'teacher' | 'student'>) => RequestHandler;
  asyncHandler: (fn: (req: Request & { user?: AuthUser }, res: Response) => Promise<void>) => RequestHandler;
  isValidUuid: (val: unknown) => val is string;
  canAccessInstitute: (user: AuthUser, instituteId: string) => boolean;
  writeAudit?: (pool: Pool, req: Request & { user?: AuthUser }, action: string, entity: string, entityId: string | null, details?: Record<string, unknown>) => Promise<void>;
}

interface CachedDiagramBinary {
  assetId: string;
  questionId: string;
  mimeType: string;
  etag: string;
  buf: Buffer;
  size: number;
}

const MAX_DIAGRAM_CACHE_ENTRIES = 220;
const MAX_DIAGRAM_CACHE_BYTES = 32 * 1024 * 1024; // 32 MB cap
const diagramBinaryCache = new Map<string, CachedDiagramBinary>();
let diagramBinaryCacheBytes = 0;

const assetAccessCache = new Map<string, { allowed: boolean; expiresAt: number }>();
const MAX_ACCESS_CACHE_ENTRIES = 1500;
const ACCESS_CACHE_TTL_MS = 60_000;

function getCachedDiagramBinary(assetId: string): CachedDiagramBinary | null {
  const hit = diagramBinaryCache.get(assetId);
  if (!hit) return null;
  diagramBinaryCache.delete(assetId);
  diagramBinaryCache.set(assetId, hit);
  return hit;
}

function setCachedDiagramBinary(entry: CachedDiagramBinary): void {
  if (entry.size > 4 * 1024 * 1024) return; // Don't cache unusually huge assets in RAM
  const existing = diagramBinaryCache.get(entry.assetId);
  if (existing) {
    diagramBinaryCacheBytes -= existing.size;
    diagramBinaryCache.delete(entry.assetId);
  }
  diagramBinaryCache.set(entry.assetId, entry);
  diagramBinaryCacheBytes += entry.size;
  while (diagramBinaryCache.size > MAX_DIAGRAM_CACHE_ENTRIES || diagramBinaryCacheBytes > MAX_DIAGRAM_CACHE_BYTES) {
    const oldestKey = diagramBinaryCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = diagramBinaryCache.get(oldestKey);
    diagramBinaryCache.delete(oldestKey);
    if (oldest) diagramBinaryCacheBytes -= oldest.size;
  }
}

function evictCachedDiagramBinary(assetId: string): void {
  const existing = diagramBinaryCache.get(assetId);
  if (existing) {
    diagramBinaryCacheBytes -= existing.size;
    diagramBinaryCache.delete(assetId);
  }
}

function getCachedAssetAccess(key: string): boolean | null {
  const hit = assetAccessCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    assetAccessCache.delete(key);
    return null;
  }
  return hit.allowed;
}

function setCachedAssetAccess(key: string, allowed: boolean): void {
  if (assetAccessCache.size >= MAX_ACCESS_CACHE_ENTRIES) {
    const oldestKey = assetAccessCache.keys().next().value;
    if (oldestKey) assetAccessCache.delete(oldestKey);
  }
  assetAccessCache.set(key, { allowed, expiresAt: Date.now() + ACCESS_CACHE_TTL_MS });
}

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 10 },
});

function detectImageMime(buf: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // WEBP: RIFF....WEBP
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

function sanitizeCsvCell(v: unknown): string {
  const raw = String(v ?? '');
  const trimmed = raw.replace(/\r?\n/g, ' ');
  const neutralized = /^[=+\-@\t\r]/.test(trimmed) ? `'${trimmed}` : trimmed;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function makeQuestionCode(): string {
  return `QB-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function shuffle<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function computeEffectiveExamStatus(row: {
  status?: string | null;
  is_archived?: boolean | null;
  is_published?: boolean | null;
  starts_at?: string | Date | null;
  ends_at?: string | Date | null;
}): 'draft' | 'scheduled' | 'published' | 'live' | 'completed' | 'archived' {
  if (row.is_archived || row.status === 'archived') return 'archived';
  if (row.status === 'completed' || row.status === 'closed') return 'completed';
  const now = Date.now();
  const startMs = row.starts_at ? new Date(row.starts_at).getTime() : null;
  const endMs = row.ends_at ? new Date(row.ends_at).getTime() : null;

  if (row.status === 'scheduled' && (!startMs || startMs > now)) return 'scheduled';
  if (row.is_published || row.status === 'published' || row.status === 'live') {
    if (endMs && endMs < now) return 'completed';
    if (startMs && startMs > now) return 'scheduled';
    if (startMs && startMs <= now && (!endMs || endMs >= now)) return 'live';
    return 'published';
  }
  return 'draft';
}

async function syncQuestionDiagramCounts(pool: Pool, questionId: string): Promise<number> {
  const cntRes = await pool.query(
    `SELECT count(*)::int AS c FROM public.question_assets WHERE question_id = $1`,
    [questionId]
  );
  const count = Number(cntRes.rows[0]?.c || 0);
  await pool.query(
    `UPDATE public.questions SET has_diagram = $1, diagram_count = $2, updated_at = now() WHERE id = $3`,
    [count > 0, count, questionId]
  );
  return count;
}

function safeAudit(deps: ExamsTestsDeps, pool: Pool, req: Request & { user?: AuthUser }, action: string, entity: string, entityId: string | null, details?: Record<string, unknown>) {
  if (!deps.writeAudit) return Promise.resolve();
  return deps.writeAudit(pool, req, action, entity, entityId, details).catch(() => {});
}

function parseOptionalTimestamp(raw: string | null | undefined): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  const trimmed = String(raw).trim();
  if (!trimmed) return { ok: true, value: null };
  const ms = new Date(trimmed).getTime();
  if (!Number.isFinite(ms)) return { ok: false };
  return { ok: true, value: trimmed };
}

function sanitizeDbDetail(detail: unknown): string | undefined {
  if (typeof detail !== 'string' || !detail.trim()) return undefined;
  return detail
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[redacted-db-url]')
    .replace(/password=[^\s&;'"]+/gi, 'password=[redacted]')
    .slice(0, 240);
}

function numericMax(meta: ColumnMeta | undefined): number | null {
  if (!meta || meta.numericPrecision == null) return null;
  const intDigits = meta.numericPrecision - (meta.numericScale ?? 0);
  if (intDigits <= 0) return null;
  return Math.pow(10, intDigits) - 1;
}

function pickDifficultyValue(enumValues: string[]): string {
  if (enumValues.length === 0) return 'mixed';
  for (const preferred of ['mixed', 'medium', 'moderate', 'easy', 'hard']) {
    if (enumValues.includes(preferred)) return preferred;
  }
  return enumValues[0];
}

function buildGuardedInsert(
  colMap: Record<string, ColumnMeta>,
  entries: Array<{ col: string; value: unknown; cast?: string }>
): { cols: string[]; placeholders: string[]; vals: unknown[] } {
  const cols: string[] = [];
  const placeholders: string[] = [];
  const vals: unknown[] = [];
  for (const entry of entries) {
    const meta = colMap[entry.col];
    if (!meta) continue;
    // Omit undefined entries and let PostgreSQL apply its configured DEFAULT on NOT NULL columns instead of passing explicit NULL.
    if (entry.value === undefined) continue;
    if (entry.value === null && !meta.isNullable && meta.hasDefault) continue;
    cols.push(entry.col);
    vals.push(entry.value);
    const safeCast = entry.cast && /^[a-z0-9_\[\]]+$/i.test(entry.cast) ? `::${entry.cast}` : '';
    placeholders.push(`$${vals.length}${safeCast}`);
  }
  return { cols, placeholders, vals };
}

export function registerExamsTestsRoutes(apiApp: Express, deps: ExamsTestsDeps) {
  const { requirePool, requireAuth, requireRole, asyncHandler, isValidUuid, canAccessInstitute } = deps;

  // =========================================================================
  // 1. QUESTION ASSETS (DIAGRAMS, PAGE CROPS, OPTION IMAGES)
  // =========================================================================
  apiApp.post(
    '/api/question-bank/questions/:id/assets',
    requireAuth,
    requireRole('superadmin', 'owner'),
    imageUpload.single('file'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      const file = req.file;
      if (!file || !file.buffer?.length) {
        res.status(400).json({ error: 'Please upload a PNG, JPG, or WEBP image file.' });
        return;
      }
      const detectedMime = detectImageMime(file.buffer);
      if (!detectedMime) {
        res.status(400).json({ error: 'Invalid image file. Only genuine PNG, JPEG, and WEBP diagrams are allowed.' });
        return;
      }

      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      const qCheck = await pool.query(`SELECT id, source_pdf_id FROM public.questions WHERE id = $1`, [req.params.id]);
      if (!qCheck.rows[0]) {
        res.status(404).json({ error: 'Question not found.' });
        return;
      }

      const optionId = typeof req.body?.option_id === 'string' && isValidUuid(req.body.option_id) ? req.body.option_id : null;
      if (optionId) {
        const optCheck = await pool.query(
          `SELECT id FROM public.question_options WHERE id = $1 AND question_id = $2`,
          [optionId, req.params.id]
        );
        if (!optCheck.rows[0]) {
          res.status(400).json({ error: 'Selected option does not belong to this question.' });
          return;
        }
      }

      const allowedTypes = new Set(['diagram', 'page_crop', 'option_image', 'manual_upload']);
      const rawType = String(req.body?.asset_type || (optionId ? 'option_image' : 'diagram'));
      const assetType = allowedTypes.has(rawType) ? rawType : 'diagram';
      const pageNum = req.body?.page_number ? Number.parseInt(String(req.body.page_number), 10) : null;
      const caption = typeof req.body?.caption === 'string' ? req.body.caption.trim().slice(0, 240) : null;

      const orderRes = await pool.query(
        `SELECT COALESCE(MAX(display_order), -1)::int + 1 AS next_ord FROM public.question_assets WHERE question_id = $1`,
        [req.params.id]
      );
      const displayOrder = Number(orderRes.rows[0]?.next_ord || 0);

      const hash = crypto.createHash('sha256').update(file.buffer).digest('hex');
      const uploadRes = await uploadMaterialToSupabaseStorage({
        contentHash: hash,
        filename: file.originalname || 'diagram.png',
        buffer: file.buffer,
        mimeType: detectedMime as AllowedMaterialMime,
        folder: 'study-materials',
      });

      const ins = await pool.query(
        `INSERT INTO public.question_assets (
           question_id, option_id, source_pdf_id, storage_bucket, storage_path,
           original_filename, mime_type, size_bytes, asset_type, page_number,
           display_order, caption, uploaded_by_account_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         RETURNING *`,
        [
          req.params.id,
          optionId,
          qCheck.rows[0].source_pdf_id || null,
          uploadRes.uploaded ? uploadRes.bucket : null,
          uploadRes.uploaded ? uploadRes.path : null,
          (file.originalname || 'diagram.png').slice(0, 180),
          detectedMime,
          file.buffer.length,
          assetType,
          Number.isFinite(pageNum) && (pageNum || 0) > 0 ? pageNum : null,
          displayOrder,
          caption,
          req.user!.id,
        ]
      );
      const asset = ins.rows[0];

      // Always keep DB fallback when Storage upload did not run (missing SUPABASE_SERVICE_ROLE_KEY)
      if (!uploadRes.uploaded) {
        await pool.query(
          `INSERT INTO public.question_asset_blobs (asset_id, content_bytea, mime_type)
           VALUES ($1, $2, $3)
           ON CONFLICT (asset_id) DO UPDATE SET content_bytea = excluded.content_bytea, mime_type = excluded.mime_type`,
          [asset.id, file.buffer, detectedMime]
        );
      }

      const diagramCount = await syncQuestionDiagramCounts(pool, req.params.id);
      await safeAudit(deps, pool, req, 'question_asset_uploaded', 'question_assets', asset.id, {
        question_id: req.params.id,
        storage: uploadRes.uploaded ? 'supabase_storage' : 'db_blob_fallback',
      });

      res.status(201).json({
        asset: {
          ...asset,
          url: `/api/question-bank/assets/${asset.id}`,
          stored_in: uploadRes.uploaded ? 'supabase_storage' : 'database_fallback',
        },
        diagram_count: diagramCount,
      });
    })
  );

  apiApp.get(
    '/api/question-bank/assets/:assetId',
    requireAuth,
    asyncHandler(async (req, res) => {
      const assetId = String(req.params.assetId || '');
      if (!isValidUuid(assetId)) {
        res.status(400).json({ error: 'Invalid asset ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      let cachedBin = getCachedDiagramBinary(assetId);
      let questionId = cachedBin?.questionId || null;
      let assetRow: Record<string, any> | null = null;

      if (!cachedBin) {
        const aRes = await pool.query(`SELECT id, question_id, mime_type, original_filename, storage_bucket, storage_path FROM public.question_assets WHERE id = $1`, [assetId]);
        assetRow = aRes.rows[0] || null;
        if (!assetRow) {
          res.status(404).json({ error: 'Diagram asset not found.' });
          return;
        }
        questionId = String(assetRow.question_id);
      }

      // Security check: students may only fetch diagrams belonging to an exam assigned to their institute
      // OR an approved, published Chapterwise Practice question visible to their institute/course/batch/class
      if (req.user!.role === 'student' && questionId) {
        const studentInstIds = req.user!.institute_ids || [];
        const accessKey = `st:${req.user!.id}:${req.user!.student_id || ''}:${studentInstIds.join(',')}:${questionId}`;
        let allowed = getCachedAssetAccess(accessKey);

        if (allowed === null) {
          const studentId = req.user!.student_id || null;
          const allowedRes = await pool.query(
            `WITH student_scope AS (
               SELECT s.institute_id, e.course_id, e.batch_id, s.class_standard
               FROM public.students s
               LEFT JOIN LATERAL (
                 SELECT course_id, batch_id
                 FROM public.enrollments
                 WHERE student_id = s.id
                 ORDER BY (status = 'active') DESC, enrolled_at DESC
                 LIMIT 1
               ) e ON true
               WHERE $3::uuid IS NOT NULL AND s.id = $3::uuid
               LIMIT 1
             )
             SELECT (
               EXISTS (
                 SELECT 1 FROM public.exam_questions eq
                 JOIN public.quizzes qz ON qz.id = eq.exam_id
                 LEFT JOIN public.quiz_institutes qi ON qi.quiz_id = qz.id
                 WHERE eq.question_id = $1
                   AND (qz.is_published = true OR qz.status IN ('published','live','completed'))
                   AND (qi.institute_id IS NULL OR qi.institute_id = ANY($2::uuid[]))
               )
               OR (
                 $3::uuid IS NOT NULL AND EXISTS (
                   SELECT 1 FROM public.questions q
                   LEFT JOIN student_scope st ON true
                   WHERE q.id = $1
                     AND q.source_bank_question_id IS NULL
                     AND COALESCE(q.is_archived, false) = false
                     AND q.approval_status = 'approved'
                     AND COALESCE(q.practice_published, false) = true
                     AND (q.practice_institute_ids IS NULL OR array_length(q.practice_institute_ids, 1) IS NULL OR (st.institute_id IS NOT NULL AND st.institute_id = ANY(q.practice_institute_ids)))
                     AND (q.practice_course_ids IS NULL OR array_length(q.practice_course_ids, 1) IS NULL OR (st.course_id IS NOT NULL AND st.course_id = ANY(q.practice_course_ids)))
                     AND (q.practice_batch_ids IS NULL OR array_length(q.practice_batch_ids, 1) IS NULL OR (st.batch_id IS NOT NULL AND st.batch_id = ANY(q.practice_batch_ids)))
                     AND (q.practice_class_standards IS NULL OR array_length(q.practice_class_standards, 1) IS NULL OR (st.class_standard IS NOT NULL AND st.class_standard = ANY(q.practice_class_standards)))
                 )
               )
             ) AS allowed`,
            [questionId, studentInstIds, studentId]
          );
          allowed = Boolean(allowedRes.rows[0]?.allowed);
          setCachedAssetAccess(accessKey, allowed);
        }

        if (!allowed) {
          res.status(403).json({ error: 'You do not have access to this diagram.' });
          return;
        }
      }

      if (!cachedBin && assetRow) {
        let buf: Buffer | null = null;
        // 1. Check local bundled diagram files first (<1ms disk read, avoids remote Storage round-trip)
        if (assetRow.original_filename) {
          const safeBase = path.basename(String(assetRow.original_filename));
          const localCandidates = [
            path.resolve(process.cwd(), 'public/assets/diagrams/pcb', safeBase),
            path.resolve(process.cwd(), 'public/assets/diagrams', safeBase),
          ];
          for (const loc of localCandidates) {
            if (fs.existsSync(loc)) {
              try {
                buf = fs.readFileSync(loc);
                break;
              } catch {
                // fallback to DB/Storage
              }
            }
          }
        }
        // 2. Check Postgres bytea blob table (single fast indexed PK lookup)
        if (!buf) {
          const blobRes = await pool.query(
            `SELECT content_bytea FROM public.question_asset_blobs WHERE asset_id = $1`,
            [assetRow.id]
          );
          if (blobRes.rows[0]?.content_bytea) {
            buf = Buffer.from(blobRes.rows[0].content_bytea);
          }
        }
        // 3. Fallback to Supabase Storage only when not bundled locally or in DB blobs
        if (!buf && assetRow.storage_bucket && assetRow.storage_path) {
          buf = await downloadFromSupabaseStorage(assetRow.storage_bucket, assetRow.storage_path);
        }
        if (!buf) {
          res.status(404).json({ error: 'Diagram image binary is unavailable.' });
          return;
        }

        const etag = `"${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 20)}"`;
        cachedBin = {
          assetId: String(assetRow.id),
          questionId: String(assetRow.question_id),
          mimeType: assetRow.mime_type || 'image/png',
          etag,
          buf,
          size: buf.length,
        };
        setCachedDiagramBinary(cachedBin);
      }

      if (!cachedBin) {
        res.status(404).json({ error: 'Diagram image binary is unavailable.' });
        return;
      }

      res.setHeader('Content-Type', cachedBin.mimeType);
      res.setHeader('ETag', cachedBin.etag);
      res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      if (req.headers['if-none-match'] === cachedBin.etag) {
        res.status(304).end();
        return;
      }
      res.send(cachedBin.buf);
    })
  );

  apiApp.patch(
    '/api/question-bank/assets/reorder',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        question_id: z.string().uuid(),
        asset_ids: z.array(z.string().uuid()).min(1),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid asset reorder request.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      for (let i = 0; i < parsed.data.asset_ids.length; i++) {
        await pool.query(
          `UPDATE public.question_assets SET display_order = $1 WHERE id = $2 AND question_id = $3`,
          [i, parsed.data.asset_ids[i], parsed.data.question_id]
        );
      }
      res.json({ ok: true });
    })
  );

  apiApp.patch(
    '/api/question-bank/assets/:assetId',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.assetId)) {
        res.status(400).json({ error: 'Invalid asset ID.' });
        return;
      }
      const schema = z.object({
        caption: z.string().max(240).nullable().optional(),
        option_id: z.string().uuid().nullable().optional(),
        asset_type: z.enum(['diagram', 'page_crop', 'option_image', 'manual_upload']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid diagram update.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (parsed.data.caption !== undefined) {
        vals.push(parsed.data.caption);
        sets.push(`caption = $${vals.length}`);
      }
      if (parsed.data.option_id !== undefined) {
        vals.push(parsed.data.option_id);
        sets.push(`option_id = $${vals.length}`);
      }
      if (parsed.data.asset_type !== undefined) {
        vals.push(parsed.data.asset_type);
        sets.push(`asset_type = $${vals.length}`);
      }
      if (sets.length === 0) {
        res.json({ ok: true });
        return;
      }
      vals.push(req.params.assetId);
      const upd = await pool.query(
        `UPDATE public.question_assets SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING *`,
        vals
      );
      if (!upd.rows[0]) {
        res.status(404).json({ error: 'Diagram asset not found.' });
        return;
      }
      evictCachedDiagramBinary(String(upd.rows[0].id));
      res.json({ asset: { ...upd.rows[0], url: `/api/question-bank/assets/${upd.rows[0].id}` } });
    })
  );

  apiApp.delete(
    '/api/question-bank/assets/:assetId',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.assetId)) {
        res.status(400).json({ error: 'Invalid asset ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const del = await pool.query(`DELETE FROM public.question_assets WHERE id = $1 RETURNING *`, [req.params.assetId]);
      const removed = del.rows[0];
      if (!removed) {
        res.status(404).json({ error: 'Diagram asset not found.' });
        return;
      }
      if (removed.storage_bucket && removed.storage_path) {
        await deleteFromSupabaseStorage(removed.storage_bucket, removed.storage_path);
      }
      evictCachedDiagramBinary(String(removed.id));
      const diagramCount = await syncQuestionDiagramCounts(pool, removed.question_id);
      await safeAudit(deps, pool, req, 'question_asset_deleted', 'question_assets', removed.id, {
        question_id: removed.question_id,
      });
      res.json({ ok: true, diagram_count: diagramCount });
    })
  );

  // =========================================================================
  // 2. CENTRAL QUESTION BANK V2 (SUMMARY, FILTERS, MANUAL CREATE, EDIT, ARCHIVE, SAFE DELETE)
  // =========================================================================
  apiApp.get(
    '/api/question-bank/v2/summary',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      const [totalsRes, pdfRes, facetsRes] = await Promise.all([
        pool.query(`
          SELECT
            count(*) FILTER (WHERE COALESCE(is_archived, false) = false)::int AS total_questions,
            count(*) FILTER (WHERE COALESCE(is_archived, false) = false AND approval_status = 'approved')::int AS verified_questions,
            count(*) FILTER (WHERE COALESCE(is_archived, false) = false AND approval_status IN ('pending_review','draft'))::int AS pending_review_questions,
            count(*) FILTER (WHERE COALESCE(is_archived, false) = false AND COALESCE(is_flagged, false) = true)::int AS flagged_questions,
            count(*) FILTER (WHERE COALESCE(is_archived, false) = false AND COALESCE(has_diagram, false) = true)::int AS with_diagrams,
            count(*) FILTER (WHERE COALESCE(is_archived, false) = false AND COALESCE(has_diagram, false) = false)::int AS text_only,
            count(*) FILTER (WHERE COALESCE(is_archived, false) = true)::int AS archived_questions
          FROM public.questions
          WHERE source_bank_question_id IS NULL
        `),
        pool.query(`SELECT count(*)::int AS imported_pdfs FROM public.question_bank_sources`),
        pool.query(`
          SELECT
            ARRAY_REMOVE(ARRAY_AGG(DISTINCT exam_name), NULL) AS exams,
            ARRAY_REMOVE(ARRAY_AGG(DISTINCT subject_name), NULL) AS subjects,
            ARRAY_REMOVE(ARRAY_AGG(DISTINCT chapter_name), NULL) AS chapters,
            ARRAY_REMOVE(ARRAY_AGG(DISTINCT standard), NULL) AS standards
          FROM public.questions
          WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
        `),
      ]);

      const t = totalsRes.rows[0] || {};
      const f = facetsRes.rows[0] || {};
      res.json({
        total_questions: Number(t.total_questions || 0),
        verified_questions: Number(t.verified_questions || 0),
        pending_review_questions: Number(t.pending_review_questions || 0),
        flagged_questions: Number(t.flagged_questions || 0),
        with_diagrams: Number(t.with_diagrams || 0),
        text_only: Number(t.text_only || 0),
        archived_questions: Number(t.archived_questions || 0),
        imported_pdfs: Number(pdfRes.rows[0]?.imported_pdfs || 0),
        facets: {
          exams: (f.exams || []).sort(),
          subjects: (f.subjects || []).sort(),
          chapters: (f.chapters || []).sort(),
          standards: (f.standards || []).sort(),
        },
      });
    })
  );

  apiApp.get(
    '/api/question-bank/v2/chapters',
    requireAuth,
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const subject = typeof req.query.subjectName === 'string' ? req.query.subjectName.trim() : '';
      const examName = typeof req.query.examName === 'string' ? req.query.examName.trim() : '';
      const conds: string[] = [
        `source_bank_question_id IS NULL`,
        `COALESCE(is_archived, false) = false`,
        `chapter_name IS NOT NULL`,
        `trim(chapter_name) != ''`,
      ];
      const params: unknown[] = [];
      if (subject && subject !== 'all') {
        params.push(subject);
        conds.push(`lower(COALESCE(subject_name, '')) = lower($${params.length})`);
      }
      if (examName && examName !== 'all') {
        params.push(examName);
        conds.push(`(exam_name = $${params.length} OR exam_category = $${params.length})`);
      }
      const r = await pool.query(
        `SELECT chapter_name, count(*)::int AS question_count
         FROM public.questions
         WHERE ${conds.join(' AND ')}
         GROUP BY chapter_name
         ORDER BY chapter_name ASC`,
        params
      );
      res.json({
        items: r.rows.map((row) => ({
          chapter_name: String(row.chapter_name),
          question_count: Number(row.question_count || 0),
        })),
      });
    })
  );

  apiApp.get(
    '/api/question-bank/v2/questions',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const conds: string[] = [`q.source_bank_question_id IS NULL`];
      const params: unknown[] = [];

      const showArchived = String(req.query.showArchived || 'false') === 'true';
      if (!showArchived) {
        conds.push(`COALESCE(q.is_archived, false) = false`);
      }

      const strParam = (key: string): string | null => {
        const v = typeof req.query[key] === 'string' ? (req.query[key] as string).trim() : '';
        return v && v !== 'all' ? v : null;
      };

      const examName = strParam('examName');
      if (examName) {
        params.push(examName);
        conds.push(`(q.exam_name = $${params.length} OR q.exam_category = $${params.length})`);
      }
      const subjectId = strParam('subjectId');
      const subjectName = strParam('subjectName');
      if (subjectId && isValidUuid(subjectId)) {
        const subjRow = await pool.query(`SELECT name FROM public.subjects WHERE id = $1 LIMIT 1`, [subjectId]);
        const resolvedName = subjRow.rows[0]?.name ? String(subjRow.rows[0].name) : null;
        if (qCols.hasQuestionSubjectId && resolvedName) {
          params.push(subjectId);
          const idParamIdx = params.length;
          params.push(resolvedName);
          const nameParamIdx = params.length;
          conds.push(`(q.subject_id = $${idParamIdx} OR lower(COALESCE(q.subject_name, '')) = lower($${nameParamIdx}))`);
        } else if (qCols.hasQuestionSubjectId) {
          params.push(subjectId);
          conds.push(`q.subject_id = $${params.length}`);
        } else if (resolvedName) {
          params.push(resolvedName);
          conds.push(`lower(COALESCE(q.subject_name, '')) = lower($${params.length})`);
        }
      } else if (subjectName) {
        params.push(subjectName);
        conds.push(`lower(COALESCE(q.subject_name, '')) = lower($${params.length})`);
      }
      const standard = strParam('standard');
      if (standard) {
        params.push(standard);
        conds.push(`q.standard = $${params.length}`);
      }
      const chapterName = strParam('chapterName');
      if (chapterName) {
        params.push(chapterName);
        conds.push(`q.chapter_name = $${params.length}`);
      }
      const topic = strParam('topic');
      if (topic) {
        params.push(`%${topic}%`);
        conds.push(`q.topic ILIKE $${params.length}`);
      }
      const difficulty = strParam('difficulty');
      if (difficulty) {
        params.push(difficulty);
        conds.push(`(q.difficulty = $${params.length} OR q.difficulty_label = $${params.length})`);
      }
      const questionType = strParam('questionType');
      if (questionType) {
        params.push(questionType);
        conds.push(`q.question_type = $${params.length}`);
      }
      const diagramFilter = strParam('diagramFilter');
      if (diagramFilter === 'with_diagram') {
        conds.push(`COALESCE(q.has_diagram, false) = true`);
      } else if (diagramFilter === 'text_only') {
        conds.push(`COALESCE(q.has_diagram, false) = false`);
      }
      const status = strParam('status');
      if (status === 'flagged') {
        conds.push(`COALESCE(q.is_flagged, false) = true`);
      } else if (status === 'verified' || status === 'approved') {
        conds.push(`q.approval_status = 'approved'`);
      } else if (status === 'pending_review') {
        conds.push(`q.approval_status IN ('pending_review','draft')`);
      } else if (status === 'rejected') {
        conds.push(`q.approval_status = 'rejected'`);
      } else if (status === 'archived') {
        conds.push(`COALESCE(q.is_archived, false) = true`);
      }
      const sourcePdfId = strParam('sourcePdfId');
      if (sourcePdfId && isValidUuid(sourcePdfId)) {
        params.push(sourcePdfId);
        conds.push(`q.source_pdf_id = $${params.length}`);
      }
      const sourceMethod = strParam('sourceMethod');
      if (sourceMethod) {
        params.push(sourceMethod);
        conds.push(`q.source_method = $${params.length}`);
      }
      const createdBy = strParam('createdBy');
      if (createdBy && isValidUuid(createdBy)) {
        params.push(createdBy);
        conds.push(`q.created_by_account_id = $${params.length}`);
      }
      const search = strParam('search');
      if (search) {
        params.push(`%${search}%`);
        conds.push(
          `(q.${qCols.textCol} ILIKE $${params.length} OR q.question_code ILIKE $${params.length} OR q.chapter_name ILIKE $${params.length} OR q.topic ILIKE $${params.length})`
        );
      }

      const limit = Math.min(200, Math.max(1, Number.parseInt(String(req.query.limit || '50'), 10) || 50));
      const offset = Math.max(0, Number.parseInt(String(req.query.offset || '0'), 10) || 0);

      const countRes = await pool.query(
        `SELECT count(*)::int AS total FROM public.questions q WHERE ${conds.join(' AND ')}`,
        params
      );
      const total = Number(countRes.rows[0]?.total || 0);

      const dataParams = [...params, limit, offset];
      const rowsRes = await pool.query(
        `SELECT q.id, q.question_code, q.${qCols.textCol} AS stem, q.question_type, q.difficulty, q.difficulty_label,
                q.marks, q.negative_marks, q.explanation, q.correct_answer_text, q.correct_option_label,
                q.exam_name, q.exam_category, ${qCols.hasQuestionSubjectId ? 'q.subject_id,' : 'NULL::uuid AS subject_id,'} q.subject_name, q.standard, q.chapter_name, q.chapter_number, q.topic,
                q.language, q.source_method, q.source_pdf_id, q.source_page_number, q.original_question_number,
                q.has_diagram, q.diagram_count, q.is_flagged, q.flag_reason, q.approval_status, q.verification_status,
                COALESCE(q.practice_published, false) AS practice_published, q.practice_published_at,
                q.practice_institute_ids, q.practice_course_ids, q.practice_batch_ids, q.practice_class_standards,
                q.is_archived, q.archived_at, q.created_by_account_id, q.created_at, q.updated_at,
                src.filename AS source_pdf_filename,
                (SELECT count(*)::int FROM public.exam_questions eq WHERE eq.question_id = q.id) AS exam_usage_count
         FROM public.questions q
         LEFT JOIN public.question_bank_sources src ON src.id = q.source_pdf_id
         WHERE ${conds.join(' AND ')}
         ORDER BY q.created_at DESC
         LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
        dataParams
      );

      const qIds = rowsRes.rows.map((r) => String(r.id));
      const optsByQ = new Map<string, Array<{ id: string; label: string; text: string; is_correct: boolean; assets: unknown[] }>>();
      const assetsByQ = new Map<string, unknown[]>();
      const assetsByOpt = new Map<string, unknown[]>();

      if (qIds.length > 0) {
        const [optsRes, keysRes, assetsRes] = await Promise.all([
          pool.query(
            `SELECT id, question_id, option_label AS label, option_text AS text
             FROM public.question_options
             WHERE question_id = ANY($1::uuid[])
             ORDER BY "${qCols.orderCol}" ASC`,
            [qIds]
          ),
          pool.query(`SELECT question_id, option_id FROM public.answer_keys WHERE question_id = ANY($1::uuid[])`, [qIds]),
          pool.query(
            `SELECT id, question_id, option_id, original_filename, mime_type, size_bytes, asset_type, page_number, display_order, caption
             FROM public.question_assets
             WHERE question_id = ANY($1::uuid[])
             ORDER BY display_order ASC, created_at ASC`,
            [qIds]
          ),
        ]);

        const keySet = new Set(keysRes.rows.map((k) => `${k.question_id}:${k.option_id}`));
        for (const a of assetsRes.rows) {
          const item = {
            ...a,
            url: `/api/question-bank/assets/${a.id}`,
          };
          if (a.option_id) {
            const list = assetsByOpt.get(String(a.option_id)) || [];
            list.push(item);
            assetsByOpt.set(String(a.option_id), list);
          } else {
            const list = assetsByQ.get(String(a.question_id)) || [];
            list.push(item);
            assetsByQ.set(String(a.question_id), list);
          }
        }
        for (const o of optsRes.rows) {
          const list = optsByQ.get(String(o.question_id)) || [];
          list.push({
            id: o.id,
            label: o.label,
            text: o.text,
            is_correct: keySet.has(`${o.question_id}:${o.id}`),
            assets: assetsByOpt.get(String(o.id)) || [],
          });
          optsByQ.set(String(o.question_id), list);
        }
      }

      res.json({
        total,
        limit,
        offset,
        items: rowsRes.rows.map((q) => ({
          ...q,
          marks: Number(q.marks || 1),
          negative_marks: Number(q.negative_marks || 0),
          options: optsByQ.get(String(q.id)) || [],
          assets: assetsByQ.get(String(q.id)) || [],
        })),
      });
    })
  );

  // Create a question manually straight into the CENTRAL Question Bank (quiz_id = NULL)
  apiApp.post(
    '/api/question-bank/questions',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        stem: z.string().min(4).max(4000),
        question_type: z
          .enum(['single_mcq', 'multi_mcq', 'true_false', 'numerical', 'descriptive', 'fill_blank', 'assertion_reason'])
          .default('single_mcq'),
        difficulty: z.enum(['easy', 'medium', 'hard']).default('medium'),
        marks: z.coerce.number().positive().max(100).default(1),
        negative_marks: z.coerce.number().min(0).max(50).default(0),
        explanation: z.string().max(4000).optional().default(''),
        correct_answer_text: z.string().max(1000).optional().nullable(),
        exam_name: z.string().min(1).max(80).default('MHT-CET'),
        subject_name: z.string().min(1).max(80).default('Physics'),
        standard: z.string().max(20).optional().default('12'),
        chapter_name: z.string().max(180).optional().nullable(),
        chapter_number: z.coerce.number().int().positive().max(200).optional().nullable(),
        course_id: z.string().uuid().optional().nullable(),
        subject_id: z.string().uuid().optional().nullable(),
        chapter_id: z.string().uuid().optional().nullable(),
        practice_published: z.boolean().optional(),
        topic: z.string().max(180).optional().nullable(),
        language: z.enum(['English', 'Marathi', 'Hindi']).default('English'),
        approval_status: z.enum(['draft', 'pending_review', 'approved']).default('pending_review'),
        options: z
          .array(
            z.object({
              label: z.string().min(1).max(4),
              text: z.string().min(1).max(1000),
              is_correct: z.boolean().default(false),
            })
          )
          .default([]),
      });

      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please complete the question text, type, and valid options.' });
        return;
      }
      const d = parsed.data;
      const needsOptions =
        d.question_type === 'single_mcq' ||
        d.question_type === 'multi_mcq' ||
        d.question_type === 'true_false' ||
        d.question_type === 'assertion_reason';

      if (needsOptions && d.options.length < 2) {
        res.status(400).json({ error: 'MCQ and True/False questions require at least 2 options.' });
        return;
      }
      if (needsOptions && !d.options.some((o) => o.is_correct)) {
        res.status(400).json({ error: 'Mark at least one correct option.' });
        return;
      }
      if ((d.question_type === 'numerical' || d.question_type === 'fill_blank') && !String(d.correct_answer_text || '').trim()) {
        res.status(400).json({ error: 'Provide the correct answer for numerical / fill-in-the-blank questions.' });
        return;
      }

      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const fkCols = await getQuestionFkColumns(pool);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const resolvedHierarchy = await resolveAndEnsureChapterHierarchy(client, {
          examName: d.exam_name,
          subjectName: d.subject_name,
          chapterName: d.chapter_name || d.topic || 'General',
          chapterNumber: d.chapter_number ?? null,
          standard: d.standard,
          courseId: d.course_id ?? null,
          subjectId: d.subject_id ?? null,
          chapterId: d.chapter_id ?? null,
        });

        const qCode = makeQuestionCode();
        const correctLabels = d.options.filter((o) => o.is_correct).map((o) => o.label.toUpperCase());
        const correctLabel = needsOptions ? correctLabels.join(',') : null;

        const cols = [
          qCols.textCol,
          'question_code',
          'question_type',
          'difficulty',
          'difficulty_label',
          'marks',
          'negative_marks',
          'explanation',
          'correct_answer_text',
          'correct_option_label',
          'exam_name',
          'exam_category',
          'subject_name',
          'standard',
          'chapter_name',
          'chapter_number',
          'topic',
          'language',
          'source_method',
          'approval_status',
          'verification_status',
          'practice_published',
          'practice_published_at',
          'is_ai_generated',
          'created_by_account_id',
        ];
        const qcCreate = validateQuestionQuality({
          stem: d.stem.trim(),
          question_type: d.question_type,
          subject_name: resolvedHierarchy.subjectName,
          chapter_name: resolvedHierarchy.chapterName,
          options: d.options.map((o) => ({ label: o.label.toUpperCase(), text: o.text.trim(), is_correct: o.is_correct })),
          correct_option_label: correctLabel,
          correct_answer_text: d.correct_answer_text,
          explanation: d.explanation || '',
          is_ai_generated: false,
          manually_verified: d.approval_status === 'approved',
        });
        const effectiveStatus = d.approval_status === 'approved' && !qcCreate.ok ? 'pending_review' : d.approval_status;
        const isApproved = effectiveStatus === 'approved' && qcCreate.ok;
        const isPracticePublished = d.practice_published !== undefined ? Boolean(d.practice_published && isApproved) : isApproved;
        const vals: unknown[] = [
          d.stem.trim(),
          qCode,
          d.question_type,
          d.difficulty,
          d.difficulty,
          d.marks,
          d.negative_marks,
          d.explanation || '',
          needsOptions ? null : (d.correct_answer_text || '').trim() || null,
          correctLabel,
          resolvedHierarchy.examName,
          resolvedHierarchy.examName,
          resolvedHierarchy.subjectName,
          d.standard || '12',
          resolvedHierarchy.chapterName,
          d.chapter_number || resolvedHierarchy.chapterNumber || null,
          d.topic || resolvedHierarchy.chapterName || null,
          d.language,
          'manual',
          effectiveStatus,
          isApproved ? 'verified' : 'pending_review',
          isPracticePublished,
          isPracticePublished ? new Date().toISOString() : null,
          false,
          req.user!.id,
        ];
        if (fkCols.hasCourseId) {
          cols.push('course_id');
          vals.push(resolvedHierarchy.courseId);
        }
        if (fkCols.hasSubjectId) {
          cols.push('subject_id');
          vals.push(resolvedHierarchy.subjectId);
        }
        if (fkCols.hasChapterId) {
          cols.push('chapter_id');
          vals.push(resolvedHierarchy.chapterId);
        }
        const ph = vals.map((_, i) => `$${i + 1}`).join(',');
        const qIns = await client.query(`INSERT INTO public.questions (${cols.join(',')}) VALUES (${ph}) RETURNING id`, vals);
        const questionId = String(qIns.rows[0].id);

        const createdOptions: Array<{ id: string; label: string; text: string; is_correct: boolean }> = [];
        if (needsOptions) {
          for (let i = 0; i < d.options.length; i++) {
            const opt = d.options[i];
            const oIns = await client.query(
              `INSERT INTO public.question_options (question_id, option_label, option_text, "${qCols.orderCol}")
               VALUES ($1,$2,$3,$4) RETURNING id`,
              [questionId, opt.label.toUpperCase(), opt.text.trim(), i]
            );
            const optId = String(oIns.rows[0].id);
            if (opt.is_correct) {
              await client.query(
                `INSERT INTO public.answer_keys (question_id, option_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
                [questionId, optId]
              );
            }
            createdOptions.push({ id: optId, label: opt.label.toUpperCase(), text: opt.text.trim(), is_correct: opt.is_correct });
          }
        }

        await client.query('COMMIT');
        await safeAudit(deps, pool, req, 'question_created', 'questions', questionId, {
          question_code: qCode,
          exam_name: d.exam_name,
          subject_name: d.subject_name,
          question_type: d.question_type,
        });

        res.status(201).json({
          id: questionId,
          question_code: qCode,
          options: createdOptions,
          approval_status: d.approval_status,
        });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  apiApp.patch(
    '/api/question-bank/v2/questions/:id',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      const schema = z.object({
        stem: z.string().min(4).max(4000).optional(),
        question_type: z
          .enum(['single_mcq', 'multi_mcq', 'true_false', 'numerical', 'descriptive', 'fill_blank', 'assertion_reason'])
          .optional(),
        difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
        marks: z.coerce.number().positive().max(100).optional(),
        negative_marks: z.coerce.number().min(0).max(50).optional(),
        explanation: z.string().max(4000).optional(),
        correct_answer_text: z.string().max(1000).nullable().optional(),
        exam_name: z.string().min(1).max(80).optional(),
        subject_name: z.string().min(1).max(80).optional(),
        standard: z.string().max(20).optional(),
        chapter_name: z.string().max(180).nullable().optional(),
        chapter_number: z.coerce.number().int().positive().max(200).nullable().optional(),
        course_id: z.string().uuid().nullable().optional(),
        subject_id: z.string().uuid().nullable().optional(),
        chapter_id: z.string().uuid().nullable().optional(),
        practice_published: z.boolean().optional(),
        topic: z.string().max(180).nullable().optional(),
        approval_status: z.enum(['draft', 'pending_review', 'approved', 'rejected']).optional(),
        is_flagged: z.boolean().optional(),
        flag_reason: z.string().max(300).nullable().optional(),
        options: z
          .array(
            z.object({
              id: z.string().uuid().optional(),
              label: z.string().min(1).max(4),
              text: z.string().min(1).max(1000),
              is_correct: z.boolean(),
            })
          )
          .optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid question update fields.' });
        return;
      }
      const d = parsed.data;
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const fkCols = await getQuestionFkColumns(pool);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const exists = await client.query(
          `SELECT id, ${qCols.textCol} AS stem, question_type, explanation, correct_option_label, correct_answer_text,
                  exam_name, exam_category, subject_name, chapter_name, chapter_number, standard, is_ai_generated,
                  ${fkCols.hasCourseId ? 'course_id,' : 'NULL::uuid AS course_id,'}
                  ${fkCols.hasSubjectId ? 'subject_id,' : 'NULL::uuid AS subject_id,'}
                  ${fkCols.hasChapterId ? 'chapter_id,' : 'NULL::uuid AS chapter_id,'}
                  approval_status
           FROM public.questions WHERE id = $1`,
          [req.params.id]
        );
        const curRow = exists.rows[0];
        if (!curRow) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Question not found.' });
          return;
        }

        if (d.approval_status === 'approved' || d.practice_published === true) {
          const [optsCurRes, assetsCurRes] = await Promise.all([
            client.query(`SELECT option_label AS label, option_text AS text FROM public.question_options WHERE question_id = $1`, [req.params.id]),
            client.query(`SELECT count(*)::int AS c FROM public.question_assets WHERE question_id = $1`, [req.params.id]).catch(() => ({ rows: [{ c: 0 }] })),
          ]);
          const effectiveOptions = d.options
            ? d.options.map((o) => ({ label: o.label.toUpperCase(), text: o.text.trim(), is_correct: o.is_correct }))
            : optsCurRes.rows.map((o: { label: string; text: string }) => ({
                label: o.label,
                text: o.text,
                is_correct: curRow.correct_option_label === o.label,
              }));
          const effCorrectLabel = d.options
            ? d.options.filter((o) => o.is_correct).map((o) => o.label.toUpperCase()).join(',')
            : curRow.correct_option_label;
          const qc = validateQuestionQuality({
            stem: d.stem ?? curRow.stem ?? '',
            question_type: d.question_type ?? curRow.question_type ?? 'single_mcq',
            subject_name: d.subject_name ?? curRow.subject_name ?? '',
            chapter_name: (d.chapter_name !== undefined ? d.chapter_name : curRow.chapter_name) || '',
            options: effectiveOptions,
            correct_option_label: effCorrectLabel,
            correct_answer_text: d.correct_answer_text !== undefined ? d.correct_answer_text : curRow.correct_answer_text,
            explanation: d.explanation !== undefined ? d.explanation : curRow.explanation,
            asset_count: Number(assetsCurRes.rows[0]?.c || 0),
            is_ai_generated: Boolean(curRow.is_ai_generated),
            manually_verified: true,
          });
          if (!qc.ok) {
            await client.query('ROLLBACK');
            res.status(400).json({
              error: `Question cannot be approved yet: ${qc.issues.join(' ')}`,
              issues: qc.issues,
              warnings: qc.warnings,
            });
            return;
          }
        }

        const sets: string[] = [`updated_at = now()`];
        const vals: unknown[] = [];
        const add = (col: string, val: unknown) => {
          vals.push(val);
          sets.push(`${col} = $${vals.length}`);
        };
        if (d.stem !== undefined) add(qCols.textCol, d.stem.trim());
        if (d.question_type !== undefined) add('question_type', d.question_type);
        if (d.difficulty !== undefined) {
          add('difficulty', d.difficulty);
          add('difficulty_label', d.difficulty);
        }
        if (d.marks !== undefined) add('marks', d.marks);
        if (d.negative_marks !== undefined) add('negative_marks', d.negative_marks);
        if (d.explanation !== undefined) add('explanation', d.explanation);
        if (d.correct_answer_text !== undefined) add('correct_answer_text', d.correct_answer_text);
        if (d.exam_name !== undefined) {
          add('exam_name', d.exam_name);
          add('exam_category', d.exam_name);
        }
        if (d.subject_name !== undefined) add('subject_name', d.subject_name);
        if (d.standard !== undefined) add('standard', d.standard);
        if (d.chapter_name !== undefined) add('chapter_name', d.chapter_name);
        if (d.chapter_number !== undefined) add('chapter_number', d.chapter_number);
        if (d.topic !== undefined) add('topic', d.topic);
        if (d.is_flagged !== undefined) add('is_flagged', d.is_flagged);
        if (d.flag_reason !== undefined) add('flag_reason', d.flag_reason);

        const hierarchyTouched =
          d.exam_name !== undefined ||
          d.subject_name !== undefined ||
          d.chapter_name !== undefined ||
          d.chapter_number !== undefined ||
          d.course_id !== undefined ||
          d.subject_id !== undefined ||
          d.chapter_id !== undefined ||
          !curRow.chapter_id;

        if (hierarchyTouched) {
          const resolved = await resolveAndEnsureChapterHierarchy(client, {
            examName: d.exam_name ?? curRow.exam_name ?? curRow.exam_category ?? 'General',
            subjectName: d.subject_name ?? curRow.subject_name ?? 'General',
            chapterName: (d.chapter_name !== undefined ? d.chapter_name : curRow.chapter_name) || 'General',
            chapterNumber: d.chapter_number !== undefined ? d.chapter_number : curRow.chapter_number,
            standard: d.standard ?? curRow.standard ?? null,
            courseId: d.course_id ?? null,
            subjectId: d.subject_id ?? null,
            chapterId: d.chapter_id ?? null,
          });
          if (fkCols.hasCourseId) add('course_id', resolved.courseId);
          if (fkCols.hasSubjectId) add('subject_id', resolved.subjectId);
          if (fkCols.hasChapterId) add('chapter_id', resolved.chapterId);
          if (d.exam_name === undefined && !curRow.exam_name) {
            add('exam_name', resolved.examName);
            add('exam_category', resolved.examName);
          }
          if (d.subject_name === undefined && !curRow.subject_name) add('subject_name', resolved.subjectName);
          if (d.chapter_name === undefined && !curRow.chapter_name) add('chapter_name', resolved.chapterName);
        }

        if (d.approval_status !== undefined) {
          add('approval_status', d.approval_status);
          add(
            'verification_status',
            d.approval_status === 'approved' ? 'verified' : d.approval_status === 'rejected' ? 'rejected' : 'pending_review'
          );
          if (d.approval_status === 'approved') {
            add('reviewed_by_account_id', req.user!.id);
            sets.push(`reviewed_at = now()`);
            if (d.practice_published === undefined) {
              sets.push(`practice_published = true`);
              sets.push(`practice_published_at = COALESCE(practice_published_at, now())`);
            }
          } else if (d.practice_published === undefined) {
            sets.push(`practice_published = false`);
          }
        }
        if (d.practice_published !== undefined) {
          add('practice_published', d.practice_published);
          if (d.practice_published) {
            sets.push(`practice_published_at = COALESCE(practice_published_at, now())`);
          } else {
            sets.push(`practice_published_at = NULL`);
          }
        }

        if (d.options) {
          // Preserve existing option IDs when provided so option-linked diagrams survive edits!
          const keepIds: string[] = [];
          await client.query(`DELETE FROM public.answer_keys WHERE question_id = $1`, [req.params.id]);
          const correctLabels: string[] = [];
          for (let i = 0; i < d.options.length; i++) {
            const opt = d.options[i];
            let optId: string;
            if (opt.id && isValidUuid(opt.id)) {
              const upd = await client.query(
                `UPDATE public.question_options SET option_label = $1, option_text = $2, "${qCols.orderCol}" = $3
                 WHERE id = $4 AND question_id = $5 RETURNING id`,
                [opt.label.toUpperCase(), opt.text.trim(), i, opt.id, req.params.id]
              );
              if (upd.rows[0]) {
                optId = String(upd.rows[0].id);
              } else {
                const ins = await client.query(
                  `INSERT INTO public.question_options (question_id, option_label, option_text, "${qCols.orderCol}")
                   VALUES ($1,$2,$3,$4) RETURNING id`,
                  [req.params.id, opt.label.toUpperCase(), opt.text.trim(), i]
                );
                optId = String(ins.rows[0].id);
              }
            } else {
              const ins = await client.query(
                `INSERT INTO public.question_options (question_id, option_label, option_text, "${qCols.orderCol}")
                 VALUES ($1,$2,$3,$4) RETURNING id`,
                [req.params.id, opt.label.toUpperCase(), opt.text.trim(), i]
              );
              optId = String(ins.rows[0].id);
            }
            keepIds.push(optId);
            if (opt.is_correct) {
              correctLabels.push(opt.label.toUpperCase());
              await client.query(
                `INSERT INTO public.answer_keys (question_id, option_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
                [req.params.id, optId]
              );
            }
          }
          if (keepIds.length > 0) {
            await client.query(
              `DELETE FROM public.question_options WHERE question_id = $1 AND NOT (id = ANY($2::uuid[]))`,
              [req.params.id, keepIds]
            );
          }
          add('correct_option_label', correctLabels.length > 0 ? correctLabels.join(',') : null);
        }

        vals.push(req.params.id);
        await client.query(`UPDATE public.questions SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
        await client.query('COMMIT');
        await safeAudit(deps, pool, req, 'question_updated', 'questions', req.params.id);
        res.json({ ok: true });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  apiApp.patch(
    '/api/question-bank/questions/:id/archive',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      const isArchived = Boolean(req.body?.is_archived);
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const upd = await pool.query(
        `UPDATE public.questions
         SET is_archived = $1, archived_at = $2, updated_at = now()
         WHERE id = $3
         RETURNING id, is_archived`,
        [isArchived, isArchived ? new Date().toISOString() : null, req.params.id]
      );
      if (!upd.rows[0]) {
        res.status(404).json({ error: 'Question not found.' });
        return;
      }
      await safeAudit(deps, pool, req, isArchived ? 'question_archived' : 'question_restored', 'questions', req.params.id);
      res.json(upd.rows[0]);
    })
  );

  apiApp.delete(
    '/api/question-bank/questions/:id',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      const depsRes = await pool.query(
        `SELECT qz.id, qz.title
         FROM public.exam_questions eq
         JOIN public.quizzes qz ON qz.id = eq.exam_id
         WHERE eq.question_id = $1
         UNION
         SELECT qz.id, qz.title
         FROM public.questions qc
         JOIN public.quizzes qz ON qz.id = qc.quiz_id
         WHERE qc.source_bank_question_id = $1`,
        [req.params.id]
      );
      if (depsRes.rows.length > 0) {
        res.status(409).json({
          error: `This question is referenced by ${depsRes.rows.length} exam(s) and cannot be permanently deleted. Archive it instead to preserve historical results.`,
          referencing_exams: depsRes.rows,
        });
        return;
      }

      const assetsRes = await pool.query(
        `SELECT storage_bucket, storage_path FROM public.question_assets WHERE question_id = $1`,
        [req.params.id]
      );
      const del = await pool.query(`DELETE FROM public.questions WHERE id = $1 RETURNING id`, [req.params.id]);
      if (!del.rows[0]) {
        res.status(404).json({ error: 'Question not found.' });
        return;
      }
      for (const a of assetsRes.rows) {
        if (a.storage_bucket && a.storage_path) {
          await deleteFromSupabaseStorage(a.storage_bucket, a.storage_path);
        }
      }
      await safeAudit(deps, pool, req, 'question_deleted', 'questions', req.params.id);
      res.json({ ok: true });
    })
  );

  apiApp.post(
    '/api/question-bank/questions/bulk-action',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        question_ids: z.array(z.string().uuid()).min(1).max(200),
        action: z.enum([
          'approve',
          'pending_review',
          'reject',
          'archive',
          'restore',
          'publish_practice',
          'unpublish_practice',
        ]),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Select valid questions and a bulk action.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const { question_ids: ids, action } = parsed.data;
      let count = 0;
      if (action === 'archive' || action === 'restore') {
        const flag = action === 'archive';
        const r = await pool.query(
          `UPDATE public.questions SET is_archived = $1, archived_at = $2, updated_at = now() WHERE id = ANY($3::uuid[])`,
          [flag, flag ? new Date().toISOString() : null, ids]
        );
        count = r.rowCount || 0;
      } else if (action === 'publish_practice') {
        const r = await pool.query(
          `UPDATE public.questions
           SET practice_published = true,
               practice_published_at = COALESCE(practice_published_at, now()),
               approval_status = CASE WHEN approval_status IN ('draft','pending_review') THEN 'approved' ELSE approval_status END,
               verification_status = CASE WHEN verification_status IN ('draft','pending_review') THEN 'verified' ELSE verification_status END,
               reviewed_by_account_id = COALESCE(reviewed_by_account_id, $1),
               reviewed_at = COALESCE(reviewed_at, now()),
               updated_at = now()
           WHERE id = ANY($2::uuid[])
             AND source_bank_question_id IS NULL
             AND COALESCE(is_archived, false) = false`,
          [req.user!.id, ids]
        );
        count = r.rowCount || 0;
      } else if (action === 'unpublish_practice') {
        const r = await pool.query(
          `UPDATE public.questions
           SET practice_published = false,
               practice_published_at = NULL,
               updated_at = now()
           WHERE id = ANY($1::uuid[])`,
          [ids]
        );
        count = r.rowCount || 0;
      } else {
        const status = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'pending_review';
        const ver = status === 'approved' ? 'verified' : status === 'rejected' ? 'rejected' : 'pending_review';
        const pubSql =
          status === 'approved'
            ? `, practice_published = true, practice_published_at = COALESCE(practice_published_at, now())`
            : '';
        const r = await pool.query(
          `UPDATE public.questions
           SET approval_status = $1, verification_status = $2, reviewed_by_account_id = $3, reviewed_at = now(), updated_at = now()${pubSql}
           WHERE id = ANY($4::uuid[])`,
          [status, ver, req.user!.id, ids]
        );
        count = r.rowCount || 0;
      }
      if (action === 'approve' || action === 'publish_practice') {
        await syncQuestionBankChapterLinks(pool).catch(() => {});
      }
      await safeAudit(deps, pool, req, `question_bulk_${action}`, 'questions', null, { count });
      res.json({ ok: true, updated: count });
    })
  );

  // =========================================================================
  // 3. ORIGINAL PDF DOWNLOAD, PAGE METADATA & OPTIONAL AI-ASSISTED EXTRACTION
  // =========================================================================
  apiApp.get(
    '/api/question-bank/imports/:importId/pdf',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.importId)) {
        res.status(400).json({ error: 'Invalid import ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const srcRes = await pool.query(`SELECT * FROM public.question_bank_sources WHERE id = $1`, [req.params.importId]);
      const src = srcRes.rows[0];
      if (!src) {
        res.status(404).json({ error: 'Imported PDF record not found.' });
        return;
      }
      let buf: Buffer | null = null;
      if (src.storage_bucket && src.storage_path) {
        buf = await downloadFromSupabaseStorage(src.storage_bucket, src.storage_path);
      }
      if (!buf) {
        const blobRes = await pool.query(
          `SELECT content_bytea FROM public.question_bank_source_blobs WHERE source_pdf_id = $1`,
          [src.id]
        );
        if (blobRes.rows[0]?.content_bytea) {
          buf = Buffer.from(blobRes.rows[0].content_bytea);
        }
      }
      if (!buf) {
        res.status(404).json({ error: 'Original PDF file is not stored for this import.' });
        return;
      }
      const safeName = String(src.filename || 'source.pdf').replace(/[^a-zA-Z0-9._-]+/g, '_');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buf);
    })
  );

  apiApp.get(
    '/api/question-bank/imports/:importId/pages',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.importId)) {
        res.status(400).json({ error: 'Invalid import ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const r = await pool.query(
        `SELECT * FROM public.question_import_pages WHERE source_pdf_id = $1 ORDER BY page_number ASC`,
        [req.params.importId]
      );
      res.json({ items: r.rows });
    })
  );

  // Hybrid AI-assisted extraction for scanned/unstructured PDFs saved directly into Central Question Bank as pending_review
  apiApp.post(
    '/api/question-bank/imports/:importId/ai-extract',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.importId)) {
        res.status(400).json({ error: 'Invalid import ID.' });
        return;
      }
      if (!isGeminiConfigured()) {
        res.status(503).json({
          error: 'GEMINI_API_KEY is not configured on the server. Deterministic text extraction remains available, or add GEMINI_API_KEY for AI-assisted OCR extraction.',
        });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const srcRes = await pool.query(`SELECT * FROM public.question_bank_sources WHERE id = $1`, [req.params.importId]);
      const src = srcRes.rows[0];
      if (!src) {
        res.status(404).json({ error: 'PDF import record not found.' });
        return;
      }
      let buf: Buffer | null = null;
      if (src.storage_bucket && src.storage_path) {
        buf = await downloadFromSupabaseStorage(src.storage_bucket, src.storage_path);
      }
      if (!buf) {
        const blobRes = await pool.query(
          `SELECT content_bytea FROM public.question_bank_source_blobs WHERE source_pdf_id = $1`,
          [src.id]
        );
        if (blobRes.rows[0]?.content_bytea) buf = Buffer.from(blobRes.rows[0].content_bytea);
      }
      if (!buf) {
        res.status(404).json({ error: 'Stored PDF binary not found for AI extraction.' });
        return;
      }

      const extracted = await extractQuizQuestionsDirectlyWithGemini({
        fileBase64: buf.toString('base64'),
        mimeType: 'application/pdf',
        maxQuestions: 40,
      });

      const client = await pool.connect();
      let inserted = 0;
      let duplicates = 0;
      try {
        await client.query('BEGIN');
        for (let i = 0; i < extracted.questions.length; i++) {
          const q = extracted.questions[i];
          const fp = crypto
            .createHash('sha256')
            .update(`${src.exam_name}|${src.subject_name}|${q.stem.toLowerCase().replace(/\s+/g, ' ').trim()}`)
            .digest('hex')
            .slice(0, 32);
          const dupCheck = await client.query(
            `SELECT id FROM public.questions WHERE import_fingerprint = $1 AND source_bank_question_id IS NULL LIMIT 1`,
            [fp]
          );
          if (dupCheck.rows[0]) {
            duplicates++;
            continue;
          }
          const correctLabels = q.options.filter((o) => o.is_correct).map((o) => o.label);
          const qIns = await client.query(
            `INSERT INTO public.questions (
               ${qCols.textCol}, question_code, question_type, difficulty, difficulty_label,
               marks, explanation, correct_answer_text, correct_option_label,
               exam_name, exam_category, subject_name, standard, chapter_name,
               source_pdf_id, original_question_number, source_method,
               approval_status, verification_status, is_flagged, flag_reason,
               import_fingerprint, is_ai_generated, created_by_account_id
             ) VALUES (
               $1,$2,$3,$4,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12,$13,$14,'pdf_import',
               'pending_review','pending_review',true,
               'Extracted via AI assistance — verify wording, diagram, and answer key before approving.',
               $15,true,$16
             ) RETURNING id`,
            [
              q.stem,
              makeQuestionCode(),
              q.question_type,
              q.difficulty,
              q.marks || 1,
              q.explanation || '',
              q.correct_answer_text || null,
              correctLabels.join(',') || null,
              src.exam_name || 'MHT-CET',
              src.subject_name || 'Physics',
              src.standard || '12',
              src.chapter_name || null,
              src.id,
              i + 1,
              fp,
              req.user!.id,
            ]
          );
          const qid = String(qIns.rows[0].id);
          for (let oi = 0; oi < q.options.length; oi++) {
            const opt = q.options[oi];
            const oIns = await client.query(
              `INSERT INTO public.question_options (question_id, option_label, option_text, "${qCols.orderCol}")
               VALUES ($1,$2,$3,$4) RETURNING id`,
              [qid, opt.label, opt.text, oi]
            );
            if (opt.is_correct) {
              await client.query(
                `INSERT INTO public.answer_keys (question_id, option_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
                [qid, oIns.rows[0].id]
              );
            }
          }
          inserted++;
        }

        await client.query(
          `UPDATE public.question_bank_sources
           SET total_detected = total_detected + $1,
               total_imported = total_imported + $2,
               total_duplicates = total_duplicates + $3,
               total_flagged = total_flagged + $2,
               extraction_method = 'hybrid_gemini_ocr',
               status = 'review_required',
               review_status = 'pending_review',
               updated_at = now()
           WHERE id = $4`,
          [extracted.questions.length, inserted, duplicates, src.id]
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      res.json({
        detected: extracted.questions.length,
        inserted,
        duplicates,
        note: 'All AI-assisted extracted questions were saved to the Central Question Bank as Pending Review. Verify answer keys and upload any cropped diagrams before approving.',
      });
    })
  );

  // =========================================================================
  // 4. EXAMS & TESTS DASHBOARD + CREATION (LINKING VIA exam_questions ONLY!)
  // =========================================================================
  apiApp.get(
    '/api/exams/dashboard',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      const user = req.user!;
      const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
      if (instFilter) {
        if (!isValidUuid(instFilter)) {
          res.status(400).json({ error: 'Invalid institute ID.' });
          return;
        }
        if (!canAccessInstitute(user, instFilter)) {
          res.status(403).json({ error: 'Unauthorized institute filter.' });
          return;
        }
      }

      const tab = typeof req.query.tab === 'string' ? req.query.tab.toLowerCase() : 'all';
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

      const rowsRes = await pool.query(`
        SELECT qz.*,
               s.name AS joined_subject_name,
               GREATEST(
                 (SELECT count(*)::int FROM public.exam_questions eq WHERE eq.exam_id = qz.id),
                 (SELECT count(*)::int FROM public.questions qs WHERE qs.quiz_id = qz.id AND qs.approval_status != 'rejected')
               ) AS question_count,
               (SELECT count(*)::int FROM public.quiz_attempts qa WHERE qa.quiz_id = qz.id AND qa.status IN ('submitted','evaluated','expired')) AS attempt_count,
               (SELECT round(avg(qr.percentage)::numeric, 1) FROM public.quiz_results qr WHERE qr.quiz_id = qz.id) AS avg_percentage,
               coalesce((SELECT array_agg(DISTINCT qi.institute_id) FROM public.quiz_institutes qi WHERE qi.quiz_id = qz.id), '{}') AS institute_ids,
               (SELECT count(*)::int FROM public.quiz_assignments qas WHERE qas.quiz_id = qz.id) AS assignment_count
        FROM public.quizzes qz
        LEFT JOIN public.subjects s ON s.id = qz.subject_id
        ORDER BY qz.created_at DESC
      `);

      const allItems = rowsRes.rows
        .filter((r) => {
          if (instFilter) {
            const ids: string[] = Array.isArray(r.institute_ids) ? r.institute_ids : [];
            return ids.length === 0 || ids.includes(instFilter);
          }
          if (user.role !== 'superadmin' && user.institute_ids.length > 0) {
            const ids: string[] = Array.isArray(r.institute_ids) ? r.institute_ids : [];
            return ids.length === 0 || ids.some((id) => user.institute_ids.includes(id));
          }
          return true;
        })
        .map((r) => {
          const effectiveStatus = computeEffectiveExamStatus(r);
          return {
            id: r.id,
            title: r.title,
            description: r.description || r.instructions || '',
            exam_category: r.exam_category || r.exam_name || 'General Practice',
            subject_id: r.subject_id || '',
            subject_name: r.joined_subject_name || r.subject_name || '',
            course_id: r.course_id || '',
            standard: r.standard || r.target_class || '',
            mode: r.mode || 'assessment',
            is_timed: r.is_timed !== false,
            duration_minutes: Number(r.duration_minutes || 30),
            total_marks: Number(r.total_marks || 0),
            passing_marks: r.passing_marks != null ? Number(r.passing_marks) : null,
            negative_marking: Boolean(r.negative_marking),
            negative_marks_per_wrong: Number(r.negative_marks_per_wrong || 0),
            max_attempts: Number(r.max_attempts || 1),
            results_release_mode: r.results_release_mode || 'after_end_time',
            uses_question_bank_refs: Boolean(r.uses_question_bank_refs),
            question_count: Number(r.question_count || 0),
            attempt_count: Number(r.attempt_count || 0),
            assignment_count: Number(r.assignment_count || 0),
            avg_percentage: r.avg_percentage != null ? Number(r.avg_percentage) : null,
            institute_ids: Array.isArray(r.institute_ids) ? r.institute_ids : [],
            starts_at: r.starts_at,
            ends_at: r.ends_at,
            status: effectiveStatus,
            raw_status: r.status,
            is_archived: Boolean(r.is_archived),
            security: extractSecurityPolicy(r),
            strict_mode: Boolean(r.strict_mode),
            created_at: r.created_at,
          };
        });

      const stats = {
        total_exams: allItems.filter((x) => x.status !== 'archived').length,
        draft_exams: allItems.filter((x) => x.status === 'draft').length,
        scheduled_exams: allItems.filter((x) => x.status === 'scheduled').length,
        published_exams: allItems.filter((x) => x.status === 'published').length,
        live_exams: allItems.filter((x) => x.status === 'live').length,
        completed_exams: allItems.filter((x) => x.status === 'completed').length,
        archived_exams: allItems.filter((x) => x.status === 'archived').length,
        total_attempts: allItems.reduce((acc, x) => acc + x.attempt_count, 0),
        average_score: (() => {
          const withScores = allItems.filter((x) => x.avg_percentage != null && x.attempt_count > 0);
          if (withScores.length === 0) return null;
          const totalAtt = withScores.reduce((a, b) => a + b.attempt_count, 0);
          const weighted = withScores.reduce((a, b) => a + (b.avg_percentage || 0) * b.attempt_count, 0);
          return totalAtt > 0 ? Math.round((weighted / totalAtt) * 10) / 10 : null;
        })(),
      };

      const filtered = allItems.filter((item) => {
        if (tab !== 'all' && item.status !== tab) return false;
        if (tab === 'all' && item.status === 'archived') return false;
        if (search) {
          const hay = `${item.title} ${item.exam_category} ${item.subject_name} ${item.standard}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      });

      res.json({ stats, items: filtered });
    })
  );

  // Create Exam by REFERENCING Central Question Bank IDs via public.exam_questions (NO duplication!)
  apiApp.post(
    '/api/exams',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      // Validate subject_id explicitly before schema parsing so users get exact actionable errors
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
        title: z.string().min(2).max(180),
        description: z.string().max(2000).optional().default(''),
        exam_category: z.string().min(1).max(80).default('MHT-CET'),
        subject_id: z.string().uuid(),
        subject_name: z.string().max(80).optional().default(''),
        standard: z.string().max(30).optional().default(''),
        mode: z.enum(['practice', 'assessment']).default('assessment'),
        is_timed: z.boolean().default(true),
        duration_minutes: z.coerce.number().int().min(1).max(360).default(30),
        marks_per_correct: z.coerce.number().positive().max(100).default(1),
        negative_marking: z.boolean().default(false),
        negative_marks_per_wrong: z.coerce.number().min(0).max(50).default(0),
        passing_marks: z.coerce.number().min(0).optional().nullable(),
        max_attempts: z.coerce.number().int().min(1).max(100).default(1),
        mock_pattern: z.enum(['pcm_200', 'pcb_200', 'single_chapter', 'single_subject', 'custom']).optional().default('custom'),
        leaderboard_rank_metric: z.enum(['first_attempt', 'highest_score', 'latest_attempt']).default('first_attempt'),
        randomize_questions: z.boolean().default(false),
        randomize_options: z.boolean().default(false),
        show_answers_after_submit: z.boolean().default(false),
        show_explanations_after_submit: z.boolean().default(false),
        show_leaderboard: z.boolean().default(true),
        anonymize_leaderboard: z.boolean().default(false),
        results_release_mode: z.enum(['immediately', 'after_end_time', 'manual']).default('after_end_time'),
        starts_at: z.string().optional().nullable(),
        ends_at: z.string().optional().nullable(),
        status: z.enum(['draft', 'scheduled', 'published']).default('draft'),
        question_ids: z.array(z.string().uuid()).default([]),
        auto_select: z
          .object({
            exam_name: z.string().optional(),
            subject_id: z.string().uuid().optional(),
            subject_name: z.string().optional(),
            chapter_names: z.array(z.string()).default([]),
            difficulty: z.enum(['all', 'easy', 'medium', 'hard']).default('all'),
            count: z.coerce.number().int().min(1).max(200),
          })
          .optional(),
        institute_ids: z.array(z.string().uuid()).default([]),
        course_id: z.string().uuid().optional().nullable(),
        batch_ids: z.array(z.string().uuid()).default([]),
        student_ids: z.array(z.string().uuid()).default([]),
        security: examSecurityInputSchema.optional(),
      });

      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        if (firstIssue?.path[0] === 'subject_id') {
          res.status(400).json({ error: SUBJECT_INVALID_MSG });
          return;
        }
        const fieldName = firstIssue?.path?.length ? firstIssue.path.join('.') : 'form';
        res.status(400).json({
          error: firstIssue
            ? `Invalid value for "${fieldName}": ${firstIssue.message}`
            : 'Please verify exam title, timing, and question selection.',
        });
        return;
      }
      const d = parsed.data;
      const startParsed = parseOptionalTimestamp(d.starts_at);
      const endParsed = parseOptionalTimestamp(d.ends_at);
      if (!startParsed.ok || !endParsed.ok) {
        res.status(400).json({ error: 'Invalid exam start or end date/time format. Please re-select the schedule.' });
        return;
      }
      const startsAt = startParsed.value;
      const endsAt = endParsed.value;
      if (startsAt && endsAt) {
        const startMs = new Date(startsAt).getTime();
        const endMs = new Date(endsAt).getTime();
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs <= startMs) {
          res.status(400).json({ error: 'Exam end time must be after the start time.' });
          return;
        }
      }
      const targetInstIds =
        d.institute_ids.length > 0 ? d.institute_ids : (req.user!.institute_ids || []).filter(isValidUuid);
      for (const id of targetInstIds) {
        if (!canAccessInstitute(req.user!, id)) {
          res.status(403).json({ error: 'Unauthorized institute assignment.' });
          return;
        }
      }

      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const resolved = await resolveValidSubjectAndCourse(
        pool,
        d.subject_id,
        d.course_id || undefined,
        qCols.hasQuizCourseId && !qCols.quizCourseIdNullable
      );
      if (resolved.ok === false) {
        res.status(resolved.status).json({ error: resolved.error });
        return;
      }
      const { subjectId, subjectName: authoritativeSubjectName, courseId: resolvedCourseId } = resolved;

      let selectedIds: string[] = Array.from(new Set(d.question_ids));
      const warnings: string[] = [];

      if (selectedIds.length === 0 && d.mock_pattern === 'pcm_200') {
        // MHT-CET PCM Combined Mock: 50 Physics (1M), 50 Chemistry (1M), 50 Math (2M) = 150 Qs, 200 Marks
        const pRes = await pool.query(
          `SELECT id, marks, subject_name FROM public.questions
           WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
             AND approval_status = 'approved'
             AND lower(COALESCE(subject_name, '')) LIKE '%physic%'
           ORDER BY RANDOM() LIMIT 50`
        );
        const cRes = await pool.query(
          `SELECT id, marks, subject_name FROM public.questions
           WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
             AND approval_status = 'approved'
             AND lower(COALESCE(subject_name, '')) LIKE '%chem%'
           ORDER BY RANDOM() LIMIT 50`
        );
        const mRes = await pool.query(
          `SELECT id, marks, subject_name FROM public.questions
           WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
             AND approval_status = 'approved'
             AND lower(COALESCE(subject_name, '')) LIKE '%math%'
           ORDER BY RANDOM() LIMIT 50`
        );
        const pIds = pRes.rows.map((r) => String(r.id));
        const cIds = cRes.rows.map((r) => String(r.id));
        const mIds = mRes.rows.map((r) => String(r.id));
        selectedIds = [...pIds, ...cIds, ...mIds];
        if (selectedIds.length === 0) {
          res.status(409).json({
            error: 'No approved Physics, Chemistry, or Mathematics questions found in Central Question Bank for PCM 200 Mock Test.',
          });
          return;
        }
        warnings.push(`PCM Mock Test auto-assembled: ${pIds.length} Physics (1M), ${cIds.length} Chemistry (1M), ${mIds.length} Mathematics (2M).`);
      } else if (selectedIds.length === 0 && d.mock_pattern === 'pcb_200') {
        // MHT-CET PCB Combined Mock: 50 Physics (1M), 50 Chemistry (1M), 100 Biology (1M) = 200 Qs, 200 Marks
        const pRes = await pool.query(
          `SELECT id, marks, subject_name FROM public.questions
           WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
             AND approval_status = 'approved'
             AND lower(COALESCE(subject_name, '')) LIKE '%physic%'
           ORDER BY RANDOM() LIMIT 50`
        );
        const cRes = await pool.query(
          `SELECT id, marks, subject_name FROM public.questions
           WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
             AND approval_status = 'approved'
             AND lower(COALESCE(subject_name, '')) LIKE '%chem%'
           ORDER BY RANDOM() LIMIT 50`
        );
        const bRes = await pool.query(
          `SELECT id, marks, subject_name FROM public.questions
           WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
             AND approval_status = 'approved'
             AND (lower(COALESCE(subject_name, '')) LIKE '%bio%' OR lower(COALESCE(subject_name, '')) LIKE '%botan%' OR lower(COALESCE(subject_name, '')) LIKE '%zool%')
           ORDER BY RANDOM() LIMIT 100`
        );
        const pIds = pRes.rows.map((r) => String(r.id));
        const cIds = cRes.rows.map((r) => String(r.id));
        const bIds = bRes.rows.map((r) => String(r.id));
        selectedIds = [...pIds, ...cIds, ...bIds];
        if (selectedIds.length === 0) {
          res.status(409).json({
            error: 'No approved Physics, Chemistry, or Biology questions found in Central Question Bank for PCB 200 Mock Test.',
          });
          return;
        }
        warnings.push(`PCB Mock Test auto-assembled: ${pIds.length} Physics (1M), ${cIds.length} Chemistry (1M), ${bIds.length} Biology (1M).`);
      } else if (selectedIds.length === 0 && d.auto_select) {
        const a = d.auto_select;
        const conds: string[] = [
          `source_bank_question_id IS NULL`,
          `COALESCE(is_archived, false) = false`,
          `approval_status = 'approved'`,
        ];
        const params: unknown[] = [];
        if (a.exam_name && a.exam_name !== 'all') {
          params.push(a.exam_name);
          conds.push(`(exam_name = $${params.length} OR exam_category = $${params.length})`);
        }
        const effectiveAutoSubjName = (a.subject_name && a.subject_name !== 'all') ? a.subject_name : authoritativeSubjectName;
        if (qCols.hasQuestionSubjectId) {
          params.push(subjectId);
          const subjIdIdx = params.length;
          params.push(effectiveAutoSubjName);
          const subjNameIdx = params.length;
          conds.push(`(subject_id = $${subjIdIdx} OR lower(COALESCE(subject_name, '')) = lower($${subjNameIdx}))`);
        } else {
          params.push(effectiveAutoSubjName);
          conds.push(`lower(COALESCE(subject_name, '')) = lower($${params.length})`);
        }
        if (a.chapter_names.length > 0) {
          params.push(a.chapter_names);
          conds.push(`chapter_name = ANY($${params.length}::text[])`);
        }
        if (a.difficulty !== 'all') {
          params.push(a.difficulty);
          conds.push(`(difficulty = $${params.length} OR difficulty_label = $${params.length})`);
        }
        const matchRes = await pool.query(
          `SELECT id FROM public.questions WHERE ${conds.join(' AND ')}`,
          params
        );
        if (matchRes.rows.length === 0) {
          const fallbackParams: unknown[] = qCols.hasQuestionSubjectId ? [subjectId, effectiveAutoSubjName] : [effectiveAutoSubjName];
          const fallbackCond = qCols.hasQuestionSubjectId
            ? `(subject_id = $1 OR lower(COALESCE(subject_name, '')) = lower($2))`
            : `lower(COALESCE(subject_name, '')) = lower($1)`;
          const anyExamRes = await pool.query(
            `SELECT count(*)::int AS cnt FROM public.questions
             WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
               AND approval_status = 'approved' AND ${fallbackCond}`,
            fallbackParams
          );
          const anyCnt = Number(anyExamRes.rows[0]?.cnt || 0);
          res.status(409).json({
            error:
              anyCnt > 0 && a.exam_name && a.exam_name !== 'all'
                ? `No verified ${authoritativeSubjectName} questions match exam category "${a.exam_name}" (${anyCnt} verified question(s) exist under other exam categories). Switch to Manual Pick or change Exam Category.`
                : `No verified/approved ${authoritativeSubjectName} questions match your criteria in the Central Question Bank.`,
          });
          return;
        }
        if (matchRes.rows.length < a.count) {
          warnings.push(`Only ${matchRes.rows.length} verified question(s) matched (requested ${a.count}). Added all ${matchRes.rows.length}.`);
        }
        selectedIds = shuffle(matchRes.rows.map((r) => String(r.id))).slice(0, a.count);
      }

      if (selectedIds.length === 0) {
        res.status(400).json({ error: 'Select at least one question from the Central Question Bank.' });
        return;
      }

      // Verify every referenced ID exists in Central Question Bank & is not archived
      const validQRes = await pool.query(
        `SELECT id, marks, ${qCols.hasQuestionSubjectId ? 'subject_id,' : 'NULL::uuid AS subject_id,'} subject_name FROM public.questions
         WHERE id = ANY($1::uuid[]) AND source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false`,
        [selectedIds]
      );
      if (validQRes.rows.length === 0) {
        res.status(400).json({ error: 'Selected question IDs were not found in the active Central Question Bank.' });
        return;
      }
      const isCombinedMock = d.mock_pattern === 'pcm_200' || d.mock_pattern === 'pcb_200';
      const mismatchedCount = isCombinedMock ? 0 : validQRes.rows.filter((r) => {
        if (r.subject_id && String(r.subject_id) === subjectId) return false;
        if (r.subject_name && String(r.subject_name).trim().toLowerCase() === authoritativeSubjectName.trim().toLowerCase()) return false;
        return Boolean(r.subject_id || r.subject_name);
      }).length;
      if (mismatchedCount > 0) {
        warnings.push(`${mismatchedCount} selected question(s) belong to a different subject than ${authoritativeSubjectName}.`);
      }

      const marksMap = new Map<string, number>(
        validQRes.rows.map((r) => {
          const isMath = Boolean(r.subject_name && /math/i.test(r.subject_name));
          const markVal = (d.mock_pattern === 'pcm_200' && isMath)
            ? 2
            : Number(r.marks || d.marks_per_correct);
          return [String(r.id), markVal];
        })
      );
      const finalOrder = selectedIds.filter((id) => marksMap.has(id));
      const totalMarks = Math.round(
        finalOrder.reduce((sum, id) => sum + (marksMap.get(id) || d.marks_per_correct), 0) * 100
      ) / 100;

      const numericChecks: Array<[string, number | null | undefined, ColumnMeta | undefined]> = [
        ['total marks', totalMarks, qCols.quizColumns.total_marks],
        ['maximum marks', totalMarks, qCols.quizColumns.max_marks],
        ['marks per correct answer', d.marks_per_correct, qCols.quizColumns.marks_per_correct],
        ['negative marks', d.negative_marking ? d.negative_marks_per_wrong : 0, qCols.quizColumns.negative_marks_per_wrong],
        ['passing marks', d.passing_marks, qCols.quizColumns.passing_marks],
      ];
      for (const [label, val, meta] of numericChecks) {
        if (val == null) continue;
        const maxAllowed = numericMax(meta);
        if (maxAllowed !== null && Math.abs(val) > maxAllowed) {
          res.status(400).json({
            error: `Exam ${label} (${val}) exceeds the database column limit (${maxAllowed}). Reduce marks per question or question count.`,
          });
          return;
        }
      }

      const safeText = (val: string | null | undefined, meta: ColumnMeta | undefined): string | null | undefined => {
        const trimmed = typeof val === 'string' ? val.trim() : '';
        if (trimmed) return trimmed;
        if (meta && !meta.isNullable) {
          return meta.hasDefault ? undefined : '';
        }
        return null;
      };

      const quizColMap = qCols.quizColumns;
      const diffMeta = quizColMap.difficulty;
      const diffCast =
        diffMeta && diffMeta.dataType === 'USER-DEFINED' && /^[a-z0-9_]+$/i.test(diffMeta.udtName)
          ? diffMeta.udtName
          : undefined;
      const negativeMarksValue = d.negative_marking ? d.negative_marks_per_wrong : 0;
      const passingMarksValue =
        d.passing_marks != null
          ? d.passing_marks
          : quizColMap.passing_marks && !quizColMap.passing_marks.isNullable
            ? quizColMap.passing_marks.hasDefault
              ? undefined
              : 0
            : null;

      const quizEntries: Array<{ col: string; value: unknown; cast?: string }> = [
        { col: 'title', value: d.title.trim() },
        { col: 'description', value: d.description || '' },
        { col: 'instructions', value: d.description || '' },
        { col: 'course_id', value: resolvedCourseId },
        { col: 'subject_id', value: subjectId },
        { col: 'exam_category', value: d.exam_category },
        { col: 'exam_name', value: d.exam_category },
        { col: 'subject_name', value: authoritativeSubjectName },
        { col: 'standard', value: safeText(d.standard, quizColMap.standard) },
        { col: 'target_class', value: safeText(d.standard, quizColMap.target_class) },
        { col: 'difficulty', value: pickDifficultyValue(qCols.quizDifficultyEnumValues), cast: diffCast },
        { col: 'language', value: 'English' },
        { col: 'mode', value: d.mode },
        { col: 'is_timed', value: d.is_timed },
        { col: 'duration_minutes', value: d.duration_minutes },
        { col: 'total_questions', value: finalOrder.length },
        { col: 'total_marks', value: totalMarks },
        { col: 'max_marks', value: totalMarks },
        { col: 'marks_per_correct', value: d.marks_per_correct },
        { col: 'marks_per_question', value: d.marks_per_correct },
        { col: 'negative_marking', value: d.negative_marking },
        { col: 'negative_marks_per_wrong', value: negativeMarksValue },
        { col: 'unanswered_marks', value: 0 },
        { col: 'passing_marks', value: passingMarksValue },
        { col: 'max_attempts', value: d.max_attempts },
        { col: 'allow_multiple_attempts', value: d.max_attempts > 1 },
        { col: 'mock_pattern', value: d.mock_pattern },
        { col: 'leaderboard_rank_metric', value: d.leaderboard_rank_metric },
        { col: 'randomize_questions', value: d.randomize_questions },
        { col: 'randomize_options', value: d.randomize_options },
        { col: 'show_answers_after_submit', value: d.mode === 'practice' ? true : d.show_answers_after_submit },
        { col: 'show_explanations_after_submit', value: d.mode === 'practice' ? true : d.show_explanations_after_submit },
        { col: 'show_leaderboard', value: d.show_leaderboard },
        { col: 'anonymize_leaderboard', value: d.anonymize_leaderboard },
        { col: 'results_release_mode', value: d.results_release_mode },
        { col: 'starts_at', value: startsAt },
        { col: 'ends_at', value: endsAt },
        { col: 'status', value: d.status },
        { col: 'uses_question_bank_refs', value: true },
        { col: 'created_by_account_id', value: req.user!.id },
        { col: 'is_published', value: d.status === 'published' },
        ...(() => {
          const sec = resolveNewExamSecurity(d.security || {});
          return [
            { col: 'strict_mode', value: sec.strict_mode },
            { col: 'require_fullscreen', value: sec.require_fullscreen },
            { col: 'max_tab_warnings', value: sec.max_tab_warnings },
            { col: 'auto_submit_on_max_warnings', value: sec.auto_submit_on_max_warnings },
            { col: 'allow_mobile_auto_submit', value: sec.allow_mobile_auto_submit },
            { col: 'disable_copy_paste', value: sec.disable_copy_paste },
            { col: 'disable_context_menu', value: sec.disable_context_menu },
            { col: 'enable_watermark', value: sec.enable_watermark },
            { col: 'enable_activity_monitoring', value: sec.enable_activity_monitoring },
          ];
        })(),
      ];

      const client = await pool.connect();
      let step = 'begin';
      try {
        await client.query('BEGIN');

        step = 'insert_quiz';
        const quizInsert = buildGuardedInsert(quizColMap, quizEntries);
        if (quizInsert.cols.length === 0) {
          throw new Error('Table "quizzes" columns could not be inspected.');
        }
        const qzIns = await client.query(
          `INSERT INTO public.quizzes (${quizInsert.cols.join(',')}) VALUES (${quizInsert.placeholders.join(',')}) RETURNING id`,
          quizInsert.vals
        );
        const examId = String(qzIns.rows[0].id);

        // Link Question Bank IDs via exam_questions — ZERO duplication of master question rows!
        step = 'insert_exam_questions';
        const eqColMap = qCols.examQuestionColumns;
        for (let i = 0; i < finalOrder.length; i++) {
          const questionMark = marksMap.get(finalOrder[i]) ?? d.marks_per_correct;
          const eqInsert = buildGuardedInsert(eqColMap, [
            { col: 'exam_id', value: examId },
            { col: 'question_id', value: finalOrder[i] },
            { col: 'question_order', value: i + 1 },
            { col: 'marks_override', value: questionMark },
            { col: 'negative_marks_override', value: negativeMarksValue },
          ]);
          if (eqInsert.cols.length === 0) {
            await client.query(
              `INSERT INTO public.exam_questions (exam_id, question_id, question_order, marks_override, negative_marks_override)
               VALUES ($1,$2,$3,$4,$5)
               ON CONFLICT (exam_id, question_id) DO NOTHING`,
              [examId, finalOrder[i], i + 1, questionMark, negativeMarksValue]
            );
          } else {
            await client.query(
              `INSERT INTO public.exam_questions (${eqInsert.cols.join(',')})
               VALUES (${eqInsert.placeholders.join(',')})
               ON CONFLICT (exam_id, question_id) DO NOTHING`,
              eqInsert.vals
            );
          }
        }

        // Separate exam assignment layer
        const qaColMap = qCols.quizAssignmentColumns;
        for (const instId of targetInstIds) {
          step = 'insert_quiz_institutes';
          await client.query(
            `INSERT INTO public.quiz_institutes (quiz_id, institute_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
            [examId, instId]
          );

          step = 'insert_quiz_assignments';
          const batchTargets: Array<string | null> = d.batch_ids.length > 0 ? d.batch_ids : [null];
          for (const bId of batchTargets) {
            const qaEntries: Array<{ col: string; value: unknown; cast?: string }> = [
              { col: 'quiz_id', value: examId },
              { col: 'institute_id', value: instId },
              { col: 'course_id', value: resolvedCourseId },
              { col: 'target_class', value: safeText(d.standard, qaColMap.target_class) },
              { col: 'class_standard', value: safeText(d.standard, qaColMap.class_standard) },
              { col: 'student_ids', value: d.student_ids, cast: 'uuid[]' },
              { col: 'available_from', value: startsAt },
              { col: 'deadline_at', value: endsAt },
              { col: 'assigned_by_account_id', value: req.user!.id },
            ];
            if (bId) {
              qaEntries.push({ col: 'batch_id', value: bId });
            }
            const qaInsert = buildGuardedInsert(qaColMap, qaEntries);
            if (qaInsert.cols.length > 0) {
              await client.query(
                `INSERT INTO public.quiz_assignments (${qaInsert.cols.join(',')})
                 VALUES (${qaInsert.placeholders.join(',')})
                 ON CONFLICT DO NOTHING`,
                qaInsert.vals
              );
            }
          }
        }

        step = 'commit';
        await client.query('COMMIT');
        await safeAudit(deps, pool, req, 'exam_created', 'quizzes', examId, {
          title: d.title.trim(),
          subject_id: subjectId,
          course_id: resolvedCourseId,
          status: d.status,
          linked_question_count: finalOrder.length,
          uses_question_bank_refs: true,
        });

        res.status(201).json({
          id: examId,
          title: d.title.trim(),
          subject_id: subjectId,
          subject_name: authoritativeSubjectName,
          course_id: resolvedCourseId,
          status: d.status,
          question_count: finalOrder.length,
          total_marks: totalMarks,
          warning: warnings.length > 0 ? warnings.join(' ') : null,
        });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        const pgErr = err as { code?: string; table?: string; column?: string; constraint?: string; detail?: string; message?: string };
        console.error(
          '[EduVista Exams] Failed to create exam:',
          JSON.stringify({
            step,
            code: pgErr?.code,
            table: pgErr?.table,
            column: pgErr?.column,
            constraint: pgErr?.constraint,
            detail: sanitizeDbDetail(pgErr?.detail),
            message: sanitizePgError(err),
          })
        );
        const mapped = mapQuizPgError(err);
        if (mapped) {
          const codePart = pgErr?.code && /^[A-Z0-9]+$/i.test(pgErr.code) ? `, code ${pgErr.code}` : '';
          res.status(mapped.status).json({ error: `${mapped.error} (step: ${step}${codePart})` });
          return;
        }
        if (pgErr?.code && /^[A-Z0-9]+$/i.test(pgErr.code)) {
          res.status(500).json({ error: `Unable to save examination at step "${step}" (database code ${pgErr.code}).` });
          return;
        }
        throw err;
      } finally {
        client.release();
      }
    })
  );

  apiApp.get(
    '/api/exams/:examId/detail',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.examId)) {
        res.status(400).json({ error: 'Invalid exam ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const qzRes = await pool.query(`SELECT * FROM public.quizzes WHERE id = $1`, [req.params.examId]);
      const quiz = qzRes.rows[0];
      if (!quiz) {
        res.status(404).json({ error: 'Exam not found.' });
        return;
      }

      const eqRes = await pool.query(
        `SELECT eq.id AS link_id, eq.question_order, eq.marks_override, eq.negative_marks_override, eq.section_label,
                q.id, q.question_code, q.${qCols.textCol} AS stem, q.question_type, q.difficulty, q.marks,
                q.chapter_name, q.subject_name, q.has_diagram, q.diagram_count, q.approval_status, q.correct_option_label,
                q.correct_answer_text, q.explanation
         FROM public.exam_questions eq
         JOIN public.questions q ON q.id = eq.question_id
         WHERE eq.exam_id = $1
         ORDER BY eq.question_order ASC`,
        [req.params.examId]
      );

      let questions = eqRes.rows;
      if (questions.length === 0) {
        // Backward-compatible read for legacy quizzes
        const legRes = await pool.query(
          `SELECT id, question_code, ${qCols.textCol} AS stem, question_type, difficulty, marks,
                  chapter_name, subject_name, has_diagram, diagram_count, approval_status, correct_option_label,
                  correct_answer_text, explanation
           FROM public.questions
           WHERE quiz_id = $1 AND approval_status != 'rejected'
           ORDER BY ${qCols.hasQuestionNumber ? 'question_number ASC,' : ''} created_at ASC`,
          [req.params.examId]
        );
        questions = legRes.rows.map((r, i) => ({ ...r, question_order: i + 1, marks_override: r.marks }));
      }

      const qIds = questions.map((q) => String(q.id));
      const assetsByQ = new Map<string, unknown[]>();
      if (qIds.length > 0) {
        const aRes = await pool.query(
          `SELECT id, question_id, option_id, original_filename, mime_type, caption, asset_type
           FROM public.question_assets WHERE question_id = ANY($1::uuid[]) ORDER BY display_order ASC`,
          [qIds]
        );
        for (const a of aRes.rows) {
          const list = assetsByQ.get(String(a.question_id)) || [];
          list.push({ ...a, url: `/api/question-bank/assets/${a.id}` });
          assetsByQ.set(String(a.question_id), list);
        }
      }

      const [assignRes, attCountRes] = await Promise.all([
        pool.query(
          `SELECT qa.*, i.name AS institute_name, b.name AS batch_name, c.name AS course_name
           FROM public.quiz_assignments qa
           LEFT JOIN public.institutes i ON i.id = qa.institute_id
           LEFT JOIN public.batches b ON b.id = qa.batch_id
           LEFT JOIN public.courses c ON c.id = qa.course_id
           WHERE qa.quiz_id = $1
           ORDER BY qa.created_at DESC`,
          [req.params.examId]
        ),
        pool.query(`SELECT count(*)::int AS c FROM public.quiz_attempts WHERE quiz_id = $1`, [req.params.examId]),
      ]);

      res.json({
        exam: { ...quiz, effective_status: computeEffectiveExamStatus(quiz) },
        attempt_count: Number(attCountRes.rows[0]?.c || 0),
        questions: questions.map((q) => ({ ...q, assets: assetsByQ.get(String(q.id)) || [] })),
        assignments: assignRes.rows,
      });
    })
  );

  apiApp.patch(
    '/api/exams/:examId/detail',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.examId)) {
        res.status(400).json({ error: 'Invalid exam ID.' });
        return;
      }
      const schema = z.object({
        title: z.string().min(2).max(180).optional(),
        description: z.string().max(2000).optional(),
        duration_minutes: z.coerce.number().int().min(1).max(360).optional(),
        status: z.enum(['draft', 'scheduled', 'published', 'live', 'completed', 'closed', 'archived']).optional(),
        is_archived: z.boolean().optional(),
        starts_at: z.string().nullable().optional(),
        ends_at: z.string().nullable().optional(),
        results_release_mode: z.enum(['immediately', 'after_end_time', 'manual']).optional(),
        show_answers_after_submit: z.boolean().optional(),
        show_explanations_after_submit: z.boolean().optional(),
        question_ids: z.array(z.string().uuid()).optional(),
        security: examSecurityInputSchema.optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid exam update payload.' });
        return;
      }
      const d = parsed.data;
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const attRes = await pool.query(`SELECT count(*)::int AS c FROM public.quiz_attempts WHERE quiz_id = $1`, [req.params.examId]);
      const attemptCount = Number(attRes.rows[0]?.c || 0);
      if (d.question_ids && attemptCount > 0) {
        res.status(409).json({
          error: 'Cannot change linked questions after students have already attempted this exam.',
        });
        return;
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const sets: string[] = [];
        const vals: unknown[] = [];
        const add = (col: string, val: unknown) => {
          vals.push(val);
          sets.push(`${col} = $${vals.length}`);
        };
        if (d.title !== undefined) add('title', d.title.trim());
        if (d.description !== undefined) add(qCols.hasQuizDescription ? 'description' : 'instructions', d.description);
        if (d.duration_minutes !== undefined) add('duration_minutes', d.duration_minutes);
        if (d.starts_at !== undefined) add('starts_at', d.starts_at);
        if (d.ends_at !== undefined) add('ends_at', d.ends_at);
        if (d.results_release_mode !== undefined) add('results_release_mode', d.results_release_mode);
        if (d.show_answers_after_submit !== undefined) add('show_answers_after_submit', d.show_answers_after_submit);
        if (d.show_explanations_after_submit !== undefined) add('show_explanations_after_submit', d.show_explanations_after_submit);
        if (d.status !== undefined) {
          add('status', d.status);
          if (qCols.hasQuizIsPublished) {
            add('is_published', d.status === 'published' || d.status === 'live');
          }
          if (d.status === 'archived') {
            add('is_archived', true);
            add('archived_at', new Date().toISOString());
          } else if (d.status === 'draft' || d.status === 'published' || d.status === 'scheduled') {
            add('is_archived', false);
            add('archived_at', null);
          }
        }
        if (d.is_archived !== undefined) {
          add('is_archived', d.is_archived);
          add('archived_at', d.is_archived ? new Date().toISOString() : null);
          if (d.is_archived) add('status', 'archived');
        }

        if (d.question_ids) {
          await client.query(`DELETE FROM public.exam_questions WHERE exam_id = $1`, [req.params.examId]);
          const qMarks = await client.query(`SELECT id, marks FROM public.questions WHERE id = ANY($1::uuid[])`, [d.question_ids]);
          const map = new Map(qMarks.rows.map((r) => [String(r.id), Number(r.marks || 1)]));
          let totalMarks = 0;
          let ord = 1;
          for (const qid of d.question_ids) {
            if (!map.has(qid)) continue;
            totalMarks += map.get(qid) || 1;
            await client.query(
              `INSERT INTO public.exam_questions (exam_id, question_id, question_order) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
              [req.params.examId, qid, ord++]
            );
          }
          add('total_marks', Math.round(totalMarks * 100) / 100);
          add('uses_question_bank_refs', true);
        }

        if (d.security) {
          if (d.security.strict_mode !== undefined) add('strict_mode', d.security.strict_mode);
          if (d.security.require_fullscreen !== undefined) add('require_fullscreen', d.security.require_fullscreen);
          if (d.security.max_tab_warnings !== undefined) add('max_tab_warnings', d.security.max_tab_warnings);
          if (d.security.auto_submit_on_max_warnings !== undefined) add('auto_submit_on_max_warnings', d.security.auto_submit_on_max_warnings);
          if (d.security.allow_mobile_auto_submit !== undefined) add('allow_mobile_auto_submit', d.security.allow_mobile_auto_submit);
          if (d.security.disable_copy_paste !== undefined) add('disable_copy_paste', d.security.disable_copy_paste);
          if (d.security.disable_context_menu !== undefined) add('disable_context_menu', d.security.disable_context_menu);
          if (d.security.enable_watermark !== undefined) add('enable_watermark', d.security.enable_watermark);
          if (d.security.enable_activity_monitoring !== undefined) add('enable_activity_monitoring', d.security.enable_activity_monitoring);
        }

        if (sets.length > 0) {
          vals.push(req.params.examId);
          await client.query(`UPDATE public.quizzes SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
        }
        await client.query('COMMIT');
        await safeAudit(deps, pool, req, 'exam_updated', 'quizzes', req.params.examId, {
          status: d.status,
          security_updated: Boolean(d.security),
        });
        res.json({ ok: true, had_existing_attempts: attemptCount > 0 });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  apiApp.post(
    '/api/exams/:examId/assignments',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.examId)) {
        res.status(400).json({ error: 'Invalid exam ID.' });
        return;
      }
      const schema = z.object({
        institute_id: z.string().uuid(),
        course_id: z.string().uuid().optional().nullable(),
        batch_id: z.string().uuid().optional().nullable(),
        class_standard: z.string().max(40).optional().nullable(),
        available_from: z.string().optional().nullable(),
        deadline_at: z.string().optional().nullable(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Select a valid institute for assignment.' });
        return;
      }
      const d = parsed.data;
      if (!canAccessInstitute(req.user!, d.institute_id)) {
        res.status(403).json({ error: 'Unauthorized institute assignment.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      await pool.query(
        `INSERT INTO public.quiz_institutes (quiz_id, institute_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [req.params.examId, d.institute_id]
      );
      const qaColMap = qCols.quizAssignmentColumns;
      const qaInsert = buildGuardedInsert(qaColMap, [
        { col: 'quiz_id', value: req.params.examId },
        { col: 'institute_id', value: d.institute_id },
        { col: 'course_id', value: d.course_id || null },
        { col: 'batch_id', value: d.batch_id || null },
        { col: 'target_class', value: d.class_standard || (qaColMap.target_class && !qaColMap.target_class.isNullable && !qaColMap.target_class.hasDefault ? '' : null) },
        { col: 'class_standard', value: d.class_standard || (qaColMap.class_standard && !qaColMap.class_standard.isNullable && !qaColMap.class_standard.hasDefault ? '' : null) },
        { col: 'available_from', value: d.available_from || null },
        { col: 'deadline_at', value: d.deadline_at || null },
        { col: 'assigned_by_account_id', value: req.user!.id },
      ]);
      const ins = await pool.query(
        `INSERT INTO public.quiz_assignments (${qaInsert.cols.join(',')})
         VALUES (${qaInsert.placeholders.join(',')})
         RETURNING *`,
        qaInsert.vals
      );
      await safeAudit(deps, pool, req, 'exam_assigned', 'quiz_assignments', ins.rows[0]?.id || null, {
        exam_id: req.params.examId,
        institute_id: d.institute_id,
        batch_id: d.batch_id || null,
      });
      res.status(201).json({ assignment: ins.rows[0] });
    })
  );

  apiApp.delete(
    '/api/exams/:examId/assignments/:assignmentId',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.examId) || !isValidUuid(req.params.assignmentId)) {
        res.status(400).json({ error: 'Invalid ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      await pool.query(
        `DELETE FROM public.quiz_assignments WHERE id = $1 AND quiz_id = $2`,
        [req.params.assignmentId, req.params.examId]
      );
      res.json({ ok: true });
    })
  );

  // =========================================================================
  // 5. ATTEMPTS, RESULTS & RANKINGS (CONSISTENT TIE-HANDLING) & EXPORTS
  // =========================================================================
  apiApp.get(
    '/api/exams/attempts/list',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      const examId = typeof req.query.examId === 'string' && isValidUuid(req.query.examId) ? req.query.examId : null;
      const status = typeof req.query.status === 'string' && req.query.status !== 'all' ? req.query.status : null;
      const instFilter = typeof req.query.instituteId === 'string' && isValidUuid(req.query.instituteId) ? req.query.instituteId : null;

      if (instFilter && !canAccessInstitute(req.user!, instFilter)) {
        res.status(403).json({ error: 'Unauthorized institute filter.' });
        return;
      }

      const conds: string[] = ['1=1'];
      const params: unknown[] = [];
      if (examId) {
        params.push(examId);
        conds.push(`qa.quiz_id = $${params.length}`);
      }
      if (status) {
        params.push(status);
        conds.push(`qa.status = $${params.length}`);
      }
      if (instFilter) {
        params.push(instFilter);
        conds.push(`qa.institute_id = $${params.length}`);
      } else if (req.user!.role !== 'superadmin' && req.user!.institute_ids.length > 0) {
        params.push(req.user!.institute_ids);
        conds.push(`qa.institute_id = ANY($${params.length}::uuid[])`);
      }

      const r = await pool.query(
        `SELECT qa.id, qa.quiz_id, qa.student_id, qa.institute_id, qa.status, qa.started_at, qa.submitted_at,
                qa.auto_submitted, qa.time_taken_seconds, qa.violation_count, qa.submission_reason,
                qz.title AS exam_title, qz.exam_category, qz.strict_mode, qz.max_tab_warnings,
                s.full_name AS student_name, s.admission_number,
                i.name AS institute_name,
                qr.marks_obtained, qr.max_marks, qr.percentage, qr.correct_count, qr.incorrect_count, qr.unanswered_count,
                COALESCE(al.tab_switch_count, 0)::int AS tab_switch_count,
                COALESCE(al.fullscreen_exit_count, 0)::int AS fullscreen_exit_count,
                COALESCE(al.copy_paste_count, 0)::int AS copy_paste_count,
                COALESCE(al.total_events, 0)::int AS activity_event_count
         FROM public.quiz_attempts qa
         JOIN public.quizzes qz ON qz.id = qa.quiz_id
         LEFT JOIN public.students s ON s.id = qa.student_id
         LEFT JOIN public.institutes i ON i.id = qa.institute_id
         LEFT JOIN public.quiz_results qr ON qr.attempt_id = qa.id
         LEFT JOIN LATERAL (
           SELECT
             count(*)::int AS total_events,
             count(*) FILTER (WHERE event_type IN ('tab_hidden','page_hide','window_blur'))::int AS tab_switch_count,
             count(*) FILTER (WHERE event_type = 'fullscreen_exited')::int AS fullscreen_exit_count,
             count(*) FILTER (WHERE event_type IN ('copy_attempt','cut_attempt','paste_attempt'))::int AS copy_paste_count
           FROM public.exam_activity_logs l
           WHERE l.attempt_id = qa.id
         ) al ON true
         WHERE ${conds.join(' AND ')}
         ORDER BY qa.started_at DESC
         LIMIT 250`,
        params
      );
      res.json({
        items: r.rows.map((x) => ({
          ...x,
          violation_count: Number(x.violation_count || 0),
          max_tab_warnings: Number(x.max_tab_warnings || 3),
          strict_mode: Boolean(x.strict_mode),
          submission_reason: x.submission_reason || (x.auto_submitted ? 'timer_expired' : 'manual'),
          marks_obtained: x.marks_obtained != null ? Number(x.marks_obtained) : null,
          max_marks: x.max_marks != null ? Number(x.max_marks) : null,
          percentage: x.percentage != null ? Number(x.percentage) : null,
        })),
      });
    })
  );

  apiApp.get(
    '/api/exams/:examId/results-v2',
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.examId)) {
        res.status(400).json({ error: 'Invalid exam ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const user = req.user!;
      const instFilter = typeof req.query.instituteId === 'string' && isValidUuid(req.query.instituteId) ? req.query.instituteId : null;
      if (instFilter && !canAccessInstitute(user, instFilter)) {
        res.status(403).json({ error: 'Unauthorized institute filter.' });
        return;
      }

      const conds: string[] = [`qr.quiz_id = $1`];
      const params: unknown[] = [req.params.examId];
      if (instFilter) {
        params.push(instFilter);
        conds.push(`qr.institute_id = $${params.length}`);
      } else if (user.role !== 'superadmin' && user.role !== 'student' && user.institute_ids.length > 0) {
        params.push(user.institute_ids);
        conds.push(`qr.institute_id = ANY($${params.length}::uuid[])`);
      }

      const qzRes = await pool.query(
        `SELECT title, anonymize_leaderboard, total_marks, leaderboard_rank_metric FROM public.quizzes WHERE id = $1`,
        [req.params.examId]
      );
      const anonymize = Boolean(qzRes.rows[0]?.anonymize_leaderboard) && user.role === 'student';
      const rankMetric = qzRes.rows[0]?.leaderboard_rank_metric || 'first_attempt';

      const attemptOrderClause =
        rankMetric === 'highest_score'
          ? 'ORDER BY qr.marks_obtained DESC, qr.time_taken_seconds ASC, qr.evaluated_at ASC'
          : rankMetric === 'latest_attempt'
          ? 'ORDER BY qr.evaluated_at DESC, qr.id DESC'
          : 'ORDER BY COALESCE(qa.started_at, qr.evaluated_at) ASC, qr.id ASC';

      const r = await pool.query(
        `WITH ranked_attempts AS (
           SELECT qr.*,
                  s.full_name AS student_name, s.admission_number,
                  i.name AS institute_name,
                  ROW_NUMBER() OVER (
                    PARTITION BY qr.quiz_id, qr.student_id
                    ${attemptOrderClause}
                  ) AS attempt_order
           FROM public.quiz_results qr
           LEFT JOIN public.quiz_attempts qa ON qa.id = qr.attempt_id
           LEFT JOIN public.students s ON s.id = qr.student_id
           LEFT JOIN public.institutes i ON i.id = qr.institute_id
           WHERE ${conds.join(' AND ')}
         )
         SELECT DENSE_RANK() OVER (ORDER BY marks_obtained DESC, time_taken_seconds ASC)::int AS rank,
                attempt_id, student_id, institute_id,
                marks_obtained, max_marks, percentage,
                correct_count, incorrect_count, unanswered_count,
                time_taken_seconds, evaluated_at,
                student_name, admission_number,
                institute_name
         FROM ranked_attempts
         WHERE attempt_order = 1
         ORDER BY marks_obtained DESC, time_taken_seconds ASC`,
        params
      );

      const items = r.rows.map((x, idx) => ({
        rank: Number(x.rank),
        attempt_id: x.attempt_id,
        student_name: anonymize ? `Student #${idx + 1}` : (x.student_name || 'Student'),
        admission_number: anonymize ? '—' : (x.admission_number || '—'),
        institute_name: x.institute_name || '—',
        marks_obtained: Number(x.marks_obtained),
        max_marks: Number(x.max_marks),
        percentage: Number(x.percentage),
        correct_count: Number(x.correct_count || 0),
        incorrect_count: Number(x.incorrect_count || 0),
        unanswered_count: Number(x.unanswered_count || 0),
        time_taken_seconds: Number(x.time_taken_seconds || 0),
        evaluated_at: x.evaluated_at,
      }));

      res.json({
        exam_title: qzRes.rows[0]?.title || 'Examination',
        items,
      });
    })
  );

  apiApp.get(
    '/api/exams/reports/export',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const format = String(req.query.format || 'csv').toLowerCase();
      const examId = typeof req.query.examId === 'string' && isValidUuid(req.query.examId) ? req.query.examId : null;
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      const conds: string[] = ['1=1'];
      const params: unknown[] = [];
      if (examId) {
        params.push(examId);
        conds.push(`qr.quiz_id = $${params.length}`);
      }
      if (req.user!.role !== 'superadmin' && req.user!.institute_ids.length > 0) {
        params.push(req.user!.institute_ids);
        conds.push(`qr.institute_id = ANY($${params.length}::uuid[])`);
      }

      const r = await pool.query(
        `SELECT DENSE_RANK() OVER (PARTITION BY qr.quiz_id ORDER BY qr.marks_obtained DESC, qr.time_taken_seconds ASC)::int AS rank,
                qz.title AS exam_title, s.full_name AS student_name, s.admission_number, i.name AS institute_name,
                qr.marks_obtained, qr.max_marks, qr.percentage,
                qr.correct_count, qr.incorrect_count, qr.unanswered_count, qr.time_taken_seconds, qr.evaluated_at
         FROM public.quiz_results qr
         JOIN public.quizzes qz ON qz.id = qr.quiz_id
         LEFT JOIN public.students s ON s.id = qr.student_id
         LEFT JOIN public.institutes i ON i.id = qr.institute_id
         WHERE ${conds.join(' AND ')}
         ORDER BY qz.created_at DESC, qr.marks_obtained DESC, qr.time_taken_seconds ASC
         LIMIT 2000`,
        params
      );

      if (format === 'xlsx') {
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet('Exam Results');
        ws.columns = [
          { header: 'Rank', key: 'rank', width: 8 },
          { header: 'Exam', key: 'exam_title', width: 30 },
          { header: 'Student', key: 'student_name', width: 24 },
          { header: 'Admission No', key: 'admission_number', width: 16 },
          { header: 'Institute', key: 'institute_name', width: 22 },
          { header: 'Marks', key: 'marks_obtained', width: 12 },
          { header: 'Max Marks', key: 'max_marks', width: 12 },
          { header: 'Percentage', key: 'percentage', width: 12 },
          { header: 'Correct', key: 'correct_count', width: 10 },
          { header: 'Incorrect', key: 'incorrect_count', width: 10 },
          { header: 'Unanswered', key: 'unanswered_count', width: 12 },
          { header: 'Time (sec)', key: 'time_taken_seconds', width: 12 },
        ];
        for (const row of r.rows) {
          ws.addRow({
            ...row,
            marks_obtained: Number(row.marks_obtained),
            max_marks: Number(row.max_marks),
            percentage: Number(row.percentage),
          });
        }
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="eduvista-exam-results.xlsx"');
        await wb.xlsx.write(res);
        res.end();
        return;
      }

      if (format === 'pdf') {
        const doc = new PDFDocument({ margin: 36, size: 'A4', layout: 'landscape' });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename="eduvista-exam-results.pdf"');
        doc.pipe(res);
        doc.fontSize(16).fillColor('#101B3D').text('EduVista Coaching ERP — Exam Results Report');
        doc.fontSize(9).fillColor('#64748B').text(`Generated: ${new Date().toLocaleString()} · Records: ${r.rows.length}`);
        doc.moveDown(1);
        doc.fontSize(9).fillColor('#101B3D');
        if (r.rows.length === 0) {
          doc.text('No submitted exam results found for the selected filter.');
        } else {
          for (const row of r.rows.slice(0, 200)) {
            doc.text(
              `#${row.rank} | ${row.exam_title} | ${row.student_name || 'Student'} (${row.admission_number || '-'}) | ${row.institute_name || '-'} | ${Number(row.marks_obtained)}/${Number(row.max_marks)} (${Number(row.percentage)}%)`
            );
          }
        }
        doc.end();
        return;
      }

      const headers = ['Rank', 'Exam', 'Student', 'Admission No', 'Institute', 'Marks', 'Max Marks', 'Percentage', 'Correct', 'Incorrect', 'Unanswered', 'Time (sec)', 'Evaluated At'];
      const lines = [headers.map(sanitizeCsvCell).join(',')];
      for (const row of r.rows) {
        lines.push(
          [
            row.rank, row.exam_title, row.student_name, row.admission_number, row.institute_name,
            row.marks_obtained, row.max_marks, row.percentage,
            row.correct_count, row.incorrect_count, row.unanswered_count,
            row.time_taken_seconds, row.evaluated_at,
          ]
            .map(sanitizeCsvCell)
            .join(',')
        );
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="eduvista-exam-results.csv"');
      res.send(lines.join('\r\n'));
    })
  );
}
