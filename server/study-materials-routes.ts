import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sanitizePgError } from './pg.js';
import type { AuthUser } from '../src/types/erp.js';
import { invalidateServerCache } from './perf-indexes.js';

export const DEFAULT_MATERIAL_CATEGORIES = [
  'Notes',
  'MCQs',
  'Question Papers',
  'Videos',
  'Other Materials',
] as const;

export type DefaultMaterialCategory = (typeof DEFAULT_MATERIAL_CATEGORIES)[number];

let folderSchemaPromise: Promise<void> | null = null;
let folderSchemaReady = false;

export function ensureStudyMaterialFolderSchema(pool: Pool): Promise<void> {
  if (folderSchemaReady) return Promise.resolve();
  if (!folderSchemaPromise) {
    folderSchemaPromise = runFolderSchema(pool)
      .then(() => {
        folderSchemaReady = true;
      })
      .catch((err) => {
        folderSchemaPromise = null;
        console.warn('[EduVista Materials Schema] Skipping additive setup:', JSON.stringify({ message: sanitizePgError(err) }));
      });
  }
  return folderSchemaPromise;
}

async function runFolderSchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.study_material_folders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      parent_folder_id uuid REFERENCES public.study_material_folders(id) ON DELETE CASCADE,
      exam_type text,
      course_id uuid REFERENCES public.courses(id) ON DELETE SET NULL,
      subject_id uuid REFERENCES public.subjects(id) ON DELETE SET NULL,
      chapter_id uuid REFERENCES public.chapters(id) ON DELETE SET NULL,
      category text NOT NULL DEFAULT 'Other Materials',
      institute_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
      batch_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
      class_standard text,
      created_by_account_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const alters = [
    `ALTER TABLE public.study_materials ADD COLUMN IF NOT EXISTS folder_category text NOT NULL DEFAULT 'Other Materials'`,
    `ALTER TABLE public.study_materials ADD COLUMN IF NOT EXISTS exam_type text`,
    `ALTER TABLE public.study_materials ADD COLUMN IF NOT EXISTS class_standard text`,
    `ALTER TABLE public.study_materials ADD COLUMN IF NOT EXISTS batch_ids uuid[] NOT NULL DEFAULT '{}'::uuid[]`,
    `ALTER TABLE public.study_materials ADD COLUMN IF NOT EXISTS custom_folder_id uuid REFERENCES public.study_material_folders(id) ON DELETE SET NULL`,
    `ALTER TABLE public.study_materials ADD COLUMN IF NOT EXISTS created_by_account_id uuid`,
    `ALTER TABLE public.study_materials ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()`,
  ];
  for (const sql of alters) {
    await pool.query(sql).catch(() => {});
  }

  // One-time smart backfill for pre-existing materials (strictly non-destructive)
  await pool
    .query(`
      UPDATE public.study_materials m
      SET folder_category = CASE
        WHEN m.material_type::text IN ('youtube', 'video') THEN 'Videos'
        WHEN m.material_type::text = 'practice_sheet' THEN 'MCQs'
        WHEN m.material_type::text IN ('pdf', 'document', 'image') THEN 'Notes'
        ELSE 'Other Materials'
      END
      WHERE m.folder_category = 'Other Materials'
        AND m.material_type::text IN ('youtube', 'video', 'practice_sheet', 'pdf', 'document', 'image')
    `)
    .catch(() => {});

  await pool
    .query(`
      UPDATE public.study_materials m
      SET exam_type = c.exam_target
      FROM public.courses c
      WHERE m.course_id = c.id
        AND (m.exam_type IS NULL OR btrim(m.exam_type) = '')
        AND c.exam_target IS NOT NULL
        AND btrim(c.exam_target) <> ''
    `)
    .catch(() => {});

  const idxs = [
    `CREATE INDEX IF NOT EXISTS idx_study_mat_folder_cat ON public.study_materials(folder_category, exam_type, subject_id, chapter_id)`,
    `CREATE INDEX IF NOT EXISTS idx_study_mat_custom_folder ON public.study_materials(custom_folder_id) WHERE custom_folder_id IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS idx_sm_folders_lookup ON public.study_material_folders(exam_type, subject_id, chapter_id, parent_folder_id)`,
  ];
  for (const sql of idxs) {
    await pool.query(sql).catch(() => {});
  }
}

export function normalizeCategory(raw: unknown, materialType?: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  const match = DEFAULT_MATERIAL_CATEGORIES.find((c) => c.toLowerCase() === s.toLowerCase());
  if (match) return match;
  if (s && s.length <= 60) return s;
  const mt = typeof materialType === 'string' ? materialType.toLowerCase() : '';
  if (mt === 'youtube' || mt === 'video') return 'Videos';
  if (mt === 'practice_sheet') return 'MCQs';
  if (mt === 'pdf' || mt === 'document' || mt === 'image') return 'Notes';
  return 'Other Materials';
}

interface AuthedRequest extends Request {
  user?: AuthUser;
}

interface StudyMaterialsDeps {
  requirePool: () => Pool;
  requireAuth: RequestHandler;
  requireRole: (...roles: Array<'superadmin' | 'owner' | 'teacher' | 'student'>) => RequestHandler;
  asyncHandler: (fn: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void>) => RequestHandler;
  isValidUuid: (val: unknown) => val is string;
  canAccessInstitute: (user: AuthUser, instituteId: string) => boolean;
}

async function resolveStudentBatchIds(pool: Pool, studentId: string | null | undefined): Promise<string[]> {
  if (!studentId) return [];
  const res = await pool
    .query(
      `SELECT batch_id FROM public.enrollments WHERE student_id = $1 AND status = 'active' AND batch_id IS NOT NULL`,
      [studentId]
    )
    .catch(() => ({ rows: [] as Array<{ batch_id: string }> }));
  return res.rows.map((r) => String(r.batch_id));
}

export function registerStudyMaterialFolderRoutes(apiApp: Express, deps: StudyMaterialsDeps) {
  const { requirePool, requireAuth, requireRole, asyncHandler, isValidUuid, canAccessInstitute } = deps;

  /**
   * GET /api/materials/library
   * Fast SQL-filtered library endpoint returning custom folders, materials, and real DB counts
   * scoped strictly by institute (and active student batch assignments).
   */
  apiApp.get(
    '/api/materials/library',
    requireAuth,
    asyncHandler(async (req, res) => {
      const t0 = Date.now();
      const pool = requirePool();
      const user = req.user!;
      await ensureStudyMaterialFolderSchema(pool);

      const instFilter =
        typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all'
          ? req.query.instituteId
          : null;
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

      const examType = typeof req.query.examType === 'string' && req.query.examType !== 'all' ? req.query.examType.trim() : null;
      const courseId = typeof req.query.courseId === 'string' && req.query.courseId !== 'all' ? req.query.courseId.trim() : null;
      const subjectId = typeof req.query.subjectId === 'string' && req.query.subjectId !== 'all' ? req.query.subjectId.trim() : null;
      const chapterId = typeof req.query.chapterId === 'string' && req.query.chapterId !== 'all' ? req.query.chapterId.trim() : null;
      const category = typeof req.query.category === 'string' && req.query.category !== 'all' ? req.query.category.trim() : null;
      const customFolderId = typeof req.query.customFolderId === 'string' && req.query.customFolderId !== 'all' ? req.query.customFolderId.trim() : null;
      const batchIdFilter = typeof req.query.batchId === 'string' && req.query.batchId !== 'all' ? req.query.batchId.trim() : null;
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

      if (courseId && !isValidUuid(courseId)) {
        res.status(400).json({ error: 'Invalid course ID.' });
        return;
      }
      if (subjectId && !isValidUuid(subjectId)) {
        res.status(400).json({ error: 'Invalid subject ID.' });
        return;
      }
      if (chapterId && !isValidUuid(chapterId)) {
        res.status(400).json({ error: 'Invalid chapter ID.' });
        return;
      }
      if (customFolderId && !isValidUuid(customFolderId)) {
        res.status(400).json({ error: 'Invalid folder ID.' });
        return;
      }
      if (batchIdFilter && !isValidUuid(batchIdFilter)) {
        res.status(400).json({ error: 'Invalid batch ID.' });
        return;
      }

      const studentBatchIds = user.role === 'student' ? await resolveStudentBatchIds(pool, user.student_id) : [];

      // Base visibility condition (institute + student publish + student batch restriction)
      const baseConds: string[] = [];
      const baseParams: unknown[] = [];

      if (instFilter) {
        baseParams.push(instFilter);
        baseConds.push(`EXISTS (SELECT 1 FROM public.material_visibility mv WHERE mv.material_id = m.id AND mv.institute_id = $${baseParams.length})`);
      } else if (user.role !== 'superadmin') {
        if (user.institute_ids.length === 0) {
          res.json({
            items: [],
            folders: [],
            default_categories: [...DEFAULT_MATERIAL_CATEGORIES],
            counts: { total: 0, by_category: {}, by_exam: {}, by_subject: {}, by_chapter: {}, by_custom_folder: {} },
          });
          return;
        }
        baseParams.push(user.institute_ids);
        baseConds.push(`EXISTS (SELECT 1 FROM public.material_visibility mv WHERE mv.material_id = m.id AND mv.institute_id = ANY($${baseParams.length}::uuid[]))`);
      }

      if (user.role === 'student') {
        baseConds.push(`coalesce(m.is_published, true) = true`);
        if (studentBatchIds.length > 0) {
          baseParams.push(studentBatchIds);
          baseConds.push(`(coalesce(array_length(m.batch_ids, 1), 0) = 0 OR m.batch_ids && $${baseParams.length}::uuid[])`);
        } else {
          baseConds.push(`coalesce(array_length(m.batch_ids, 1), 0) = 0`);
        }
      }

      // Narrowed material list conditions
      const matConds = [...baseConds];
      const matParams = [...baseParams];
      if (examType) {
        matParams.push(examType);
        matConds.push(`lower(coalesce(nullif(btrim(m.exam_type), ''), nullif(btrim(c.exam_target), ''), c.code, 'General')) = lower($${matParams.length})`);
      }
      if (courseId) {
        matParams.push(courseId);
        matConds.push(`m.course_id = $${matParams.length}`);
      }
      if (subjectId) {
        matParams.push(subjectId);
        matConds.push(`m.subject_id = $${matParams.length}`);
      }
      if (chapterId) {
        matParams.push(chapterId);
        matConds.push(`m.chapter_id = $${matParams.length}`);
      }
      if (category) {
        matParams.push(category);
        matConds.push(`lower(coalesce(m.folder_category, 'Other Materials')) = lower($${matParams.length})`);
      }
      if (customFolderId) {
        matParams.push(customFolderId);
        matConds.push(`m.custom_folder_id = $${matParams.length}`);
      }
      if (batchIdFilter) {
        matParams.push(batchIdFilter);
        matConds.push(`(coalesce(array_length(m.batch_ids, 1), 0) = 0 OR $${matParams.length}::uuid = ANY(m.batch_ids))`);
      }
      if (search) {
        matParams.push(`%${search}%`);
        const idx = matParams.length;
        matConds.push(`(m.title ILIKE $${idx} OR coalesce(m.description, '') ILIKE $${idx} OR coalesce(fm.original_filename, '') ILIKE $${idx} OR coalesce(s.name, '') ILIKE $${idx} OR coalesce(ch.name, '') ILIKE $${idx})`);
      }

      const baseWhere = baseConds.length ? `WHERE ${baseConds.join(' AND ')}` : '';
      const matWhere = matConds.length ? `WHERE ${matConds.join(' AND ')}` : '';

      // Folder visibility condition
      const fConds: string[] = [];
      const fParams: unknown[] = [];
      if (instFilter) {
        fParams.push(instFilter);
        fConds.push(`(coalesce(array_length(f.institute_ids, 1), 0) = 0 OR $${fParams.length}::uuid = ANY(f.institute_ids))`);
      } else if (user.role !== 'superadmin') {
        fParams.push(user.institute_ids);
        fConds.push(`(coalesce(array_length(f.institute_ids, 1), 0) = 0 OR f.institute_ids && $${fParams.length}::uuid[])`);
      }
      if (user.role === 'student') {
        if (studentBatchIds.length > 0) {
          fParams.push(studentBatchIds);
          fConds.push(`(coalesce(array_length(f.batch_ids, 1), 0) = 0 OR f.batch_ids && $${fParams.length}::uuid[])`);
        } else {
          fConds.push(`coalesce(array_length(f.batch_ids, 1), 0) = 0`);
        }
      }
      const fWhere = fConds.length ? `WHERE ${fConds.join(' AND ')}` : '';

      // Run 3 lean SQL queries in parallel — zero N+1, accurate DB counts!
      const [matRes, countRes, folderRes] = await Promise.all([
        pool.query(
          `SELECT m.id, m.course_id, m.subject_id, m.chapter_id, m.title,
                  coalesce(m.description, '') AS description,
                  m.material_type, m.file_id, m.external_url, m.allow_download,
                  coalesce(m.is_published, true) AS is_published,
                  coalesce(m.folder_category, 'Other Materials') AS folder_category,
                  coalesce(nullif(btrim(m.exam_type), ''), nullif(btrim(c.exam_target), ''), c.code, 'General') AS exam_type,
                  m.class_standard,
                  coalesce(m.batch_ids, '{}'::uuid[]) AS batch_ids,
                  m.custom_folder_id,
                  m.created_at,
                  coalesce(fm.size_bytes, 0)::bigint AS size_bytes,
                  fm.storage_bucket, fm.storage_path, fm.original_filename, fm.mime_type,
                  c.code AS course_code, c.name AS course_name,
                  s.name AS subject_name,
                  ch.name AS chapter_name,
                  coalesce(mv_agg.institute_ids, '{}'::uuid[]) AS institute_ids
           FROM public.study_materials m
           LEFT JOIN public.file_metadata fm ON fm.id = m.file_id
           LEFT JOIN public.courses c ON c.id = m.course_id
           LEFT JOIN public.subjects s ON s.id = m.subject_id
           LEFT JOIN public.chapters ch ON ch.id = m.chapter_id
           LEFT JOIN (
             SELECT material_id, array_agg(institute_id) AS institute_ids
             FROM public.material_visibility
             GROUP BY material_id
           ) mv_agg ON mv_agg.material_id = m.id
           ${matWhere}
           ORDER BY m.created_at DESC
           LIMIT 300`,
          matParams
        ),
        pool.query(
          `SELECT
             coalesce(nullif(btrim(m.exam_type), ''), nullif(btrim(c.exam_target), ''), c.code, 'General') AS exam_type,
             m.subject_id,
             m.chapter_id,
             coalesce(m.folder_category, 'Other Materials') AS folder_category,
             m.custom_folder_id,
             count(*)::int AS cnt
           FROM public.study_materials m
           LEFT JOIN public.courses c ON c.id = m.course_id
           ${baseWhere}
           GROUP BY 1, 2, 3, 4, 5`,
          baseParams
        ),
        pool.query(
          `SELECT f.id, f.name, f.parent_folder_id, f.exam_type, f.course_id, f.subject_id,
                  f.chapter_id, f.category, f.institute_ids, f.batch_ids, f.class_standard, f.created_at
           FROM public.study_material_folders f
           ${fWhere}
           ORDER BY f.name ASC`,
          fParams
        ),
      ]);

      const byExam: Record<string, number> = {};
      const bySubject: Record<string, number> = {};
      const byChapter: Record<string, number> = {};
      const byCategory: Record<string, number> = {};
      const byCustomFolder: Record<string, number> = {};
      for (const def of DEFAULT_MATERIAL_CATEGORIES) byCategory[def] = 0;

      // Also build scoped counts matching current exam/subject/chapter selection so folder badges match the current view
      const scopedCategoryCounts: Record<string, number> = {};
      for (const def of DEFAULT_MATERIAL_CATEGORIES) scopedCategoryCounts[def] = 0;

      let total = 0;
      for (const r of countRes.rows) {
        const c = Number(r.cnt || 0);
        total += c;
        const ex = String(r.exam_type || 'General');
        const sub = r.subject_id ? String(r.subject_id) : '';
        const ch = r.chapter_id ? String(r.chapter_id) : '';
        const cat = String(r.folder_category || 'Other Materials');
        const cf = r.custom_folder_id ? String(r.custom_folder_id) : '';

        byExam[ex] = (byExam[ex] || 0) + c;
        if (sub && (!examType || ex.toLowerCase() === examType.toLowerCase())) {
          bySubject[sub] = (bySubject[sub] || 0) + c;
        }
        if (ch && (!examType || ex.toLowerCase() === examType.toLowerCase()) && (!subjectId || sub === subjectId)) {
          byChapter[ch] = (byChapter[ch] || 0) + c;
        }
        byCategory[cat] = (byCategory[cat] || 0) + c;
        if (
          (!examType || ex.toLowerCase() === examType.toLowerCase()) &&
          (!subjectId || sub === subjectId) &&
          (!chapterId || ch === chapterId)
        ) {
          scopedCategoryCounts[cat] = (scopedCategoryCounts[cat] || 0) + c;
        }
        if (cf) byCustomFolder[cf] = (byCustomFolder[cf] || 0) + c;
      }

      const items = matRes.rows.map((r) => ({
        id: r.id,
        course_id: r.course_id || '',
        course_code: r.course_code || '',
        course_name: r.course_name || '',
        subject_id: r.subject_id || '',
        subject_name: r.subject_name || '',
        chapter_id: r.chapter_id || null,
        chapter_name: r.chapter_name || null,
        title: r.title,
        description: r.description || '',
        material_type: r.material_type,
        folder_category: r.folder_category || 'Other Materials',
        exam_type: r.exam_type || 'General',
        class_standard: r.class_standard || null,
        batch_ids: Array.isArray(r.batch_ids) ? r.batch_ids : [],
        custom_folder_id: r.custom_folder_id || null,
        file_id: r.file_id || null,
        original_filename: r.original_filename || null,
        mime_type: r.mime_type || null,
        storage_bucket: r.storage_bucket || null,
        storage_path: r.storage_path || null,
        has_file: Boolean(r.file_id),
        size_bytes: Number(r.size_bytes || 0),
        external_url: r.external_url || null,
        allow_download: r.allow_download !== false,
        is_published: r.is_published !== false,
        institute_ids: Array.isArray(r.institute_ids) ? r.institute_ids : [],
        tags: [],
        uploaded_by: 'Faculty',
        created_at: r.created_at,
      }));

      res.setHeader('Server-Timing', `library;dur=${Date.now() - t0}`);
      res.json({
        items,
        folders: folderRes.rows.map((f) => ({
          ...f,
          file_count: byCustomFolder[String(f.id)] || 0,
        })),
        default_categories: [...DEFAULT_MATERIAL_CATEGORIES],
        counts: {
          total,
          by_exam: byExam,
          by_subject: bySubject,
          by_chapter: byChapter,
          by_category: byCategory,
          scoped_category: scopedCategoryCounts,
          by_custom_folder: byCustomFolder,
        },
      });
    })
  );

  /**
   * POST /api/materials/folders — Create a custom folder or subfolder
   */
  apiApp.post(
    '/api/materials/folders',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        name: z.string().trim().min(1).max(80),
        parent_folder_id: z.string().uuid().optional().nullable(),
        exam_type: z.string().trim().max(60).optional().nullable(),
        course_id: z.string().uuid().optional().nullable(),
        subject_id: z.string().uuid().optional().nullable(),
        chapter_id: z.string().uuid().optional().nullable(),
        category: z.string().trim().max(60).default('Other Materials'),
        institute_ids: z.array(z.string().uuid()).default([]),
        batch_ids: z.array(z.string().uuid()).default([]),
        class_standard: z.string().trim().max(40).optional().nullable(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid folder name.' });
        return;
      }
      const d = parsed.data;
      const targetInsts = d.institute_ids.length > 0 ? d.institute_ids : req.user!.institute_ids.filter(isValidUuid);
      if (targetInsts.some((id) => !canAccessInstitute(req.user!, id))) {
        res.status(403).json({ error: 'Unauthorized institute target.' });
        return;
      }
      const pool = requirePool();
      await ensureStudyMaterialFolderSchema(pool);
      const ins = await pool.query(
        `INSERT INTO public.study_material_folders
          (name, parent_folder_id, exam_type, course_id, subject_id, chapter_id, category, institute_ids, batch_ids, class_standard, created_by_account_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::uuid[],$9::uuid[],$10,$11)
         RETURNING id, name, parent_folder_id, exam_type, course_id, subject_id, chapter_id, category, institute_ids, batch_ids, class_standard, created_at`,
        [
          d.name,
          d.parent_folder_id || null,
          d.exam_type || null,
          d.course_id || null,
          d.subject_id || null,
          d.chapter_id || null,
          normalizeCategory(d.category),
          targetInsts,
          d.batch_ids,
          d.class_standard || null,
          req.user!.id,
        ]
      );
      invalidateServerCache('dashboard:');
      res.status(201).json({ folder: { ...ins.rows[0], file_count: 0 } });
    })
  );

  /**
   * DELETE /api/materials/folders/:id — Remove custom folder (materials are preserved with custom_folder_id = NULL)
   */
  apiApp.delete(
    '/api/materials/folders/:id',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid folder ID.' });
        return;
      }
      const pool = requirePool();
      await ensureStudyMaterialFolderSchema(pool);
      const fRes = await pool.query('SELECT id, institute_ids, created_by_account_id FROM public.study_material_folders WHERE id = $1', [req.params.id]);
      const folder = fRes.rows[0];
      if (!folder) {
        res.status(404).json({ error: 'Folder not found.' });
        return;
      }
      const fInsts: string[] = Array.isArray(folder.institute_ids) ? folder.institute_ids : [];
      if (req.user!.role !== 'superadmin' && fInsts.length > 0 && !fInsts.some((id) => canAccessInstitute(req.user!, id))) {
        res.status(403).json({ error: 'Unauthorized to delete this folder.' });
        return;
      }
      if (req.user!.role === 'teacher' && (!folder.created_by_account_id || String(folder.created_by_account_id) !== String(req.user!.id))) {
        res.status(403).json({ error: 'You can only delete folders you created.' });
        return;
      }
      await pool.query('DELETE FROM public.study_material_folders WHERE id = $1', [folder.id]);
      res.json({ ok: true });
    })
  );

  /**
   * PATCH /api/materials/:id — Rename, edit description, move between folders/categories, update visibility/batches
   */
  apiApp.patch(
    '/api/materials/:id',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid material ID.' });
        return;
      }
      const schema = z.object({
        title: z.string().trim().min(2).max(180).optional(),
        description: z.string().trim().max(2000).optional().nullable(),
        folder_category: z.string().trim().max(60).optional(),
        exam_type: z.string().trim().max(60).optional().nullable(),
        course_id: z.string().uuid().optional().nullable(),
        subject_id: z.string().uuid().optional(),
        chapter_id: z.string().uuid().optional().nullable(),
        class_standard: z.string().trim().max(40).optional().nullable(),
        batch_ids: z.array(z.string().uuid()).optional(),
        custom_folder_id: z.string().uuid().optional().nullable(),
        allow_download: z.boolean().optional(),
        is_published: z.boolean().optional(),
        external_url: z.string().trim().optional().nullable(),
        institute_ids: z.array(z.string().uuid()).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid material update payload.' });
        return;
      }
      const d = parsed.data;
      if (d.external_url && !/^https?:\/\//i.test(d.external_url)) {
        res.status(400).json({ error: 'External link must start with https:// or http://.' });
        return;
      }
      const pool = requirePool();
      await ensureStudyMaterialFolderSchema(pool);

      const curRes = await pool.query(
        `SELECT m.id, m.created_by_account_id,
                coalesce((SELECT array_agg(mv.institute_id) FROM public.material_visibility mv WHERE mv.material_id = m.id), '{}'::uuid[]) AS institute_ids
         FROM public.study_materials m WHERE m.id = $1`,
        [req.params.id]
      );
      const cur = curRes.rows[0];
      if (!cur) {
        res.status(404).json({ error: 'Study material not found.' });
        return;
      }
      const curInsts: string[] = Array.isArray(cur.institute_ids) ? cur.institute_ids : [];
      if (req.user!.role !== 'superadmin' && !curInsts.some((id) => canAccessInstitute(req.user!, id))) {
        res.status(403).json({ error: 'Unauthorized to edit this material.' });
        return;
      }
      if (req.user!.role === 'teacher' && (!cur.created_by_account_id || String(cur.created_by_account_id) !== String(req.user!.id))) {
        res.status(403).json({ error: 'You can only edit study materials you uploaded.' });
        return;
      }
      if (d.institute_ids && d.institute_ids.some((id) => !canAccessInstitute(req.user!, id))) {
        res.status(403).json({ error: 'Unauthorized institute target.' });
        return;
      }

      const sets: string[] = ['updated_at = now()'];
      const vals: unknown[] = [];
      const add = (col: string, val: unknown, cast = '') => {
        vals.push(val);
        sets.push(`${col} = $${vals.length}${cast}`);
      };
      if (d.title !== undefined) add('title', d.title);
      if (d.description !== undefined) add('description', d.description || null);
      if (d.folder_category !== undefined) add('folder_category', normalizeCategory(d.folder_category));
      if (d.exam_type !== undefined) add('exam_type', d.exam_type || null);
      if (d.course_id !== undefined) add('course_id', d.course_id || null);
      if (d.subject_id !== undefined) add('subject_id', d.subject_id);
      if (d.chapter_id !== undefined) add('chapter_id', d.chapter_id || null);
      if (d.class_standard !== undefined) add('class_standard', d.class_standard || null);
      if (d.batch_ids !== undefined) add('batch_ids', d.batch_ids, '::uuid[]');
      if (d.custom_folder_id !== undefined) add('custom_folder_id', d.custom_folder_id || null);
      if (d.allow_download !== undefined) add('allow_download', d.allow_download);
      if (d.is_published !== undefined) add('is_published', d.is_published);
      if (d.external_url !== undefined) add('external_url', d.external_url || null);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        vals.push(cur.id);
        await client.query(`UPDATE public.study_materials SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
        if (d.institute_ids && d.institute_ids.length > 0) {
          await client.query('DELETE FROM public.material_visibility WHERE material_id = $1', [cur.id]);
          for (const instId of Array.from(new Set(d.institute_ids))) {
            await client.query('INSERT INTO public.material_visibility (material_id, institute_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [
              cur.id,
              instId,
            ]);
          }
        }
        await client.query('COMMIT');
        res.json({ ok: true });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );
}
