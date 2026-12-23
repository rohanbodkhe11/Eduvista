import type { Express, Request, Response } from 'express';
import type { Pool } from 'pg';
import type multer from 'multer';
import { ensureSyllabusSchema, syncOfficialSyllabi } from './syllabus-seed.js';
import type { AppRole, AuthUser } from '../src/types/erp.js';

interface AuthedRequest extends Request {
  user?: AuthUser;
}

interface SyllabusRouteDeps {
  requirePool: () => Pool;
  requireAuth: (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  requireRole: (...roles: AppRole[]) => (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  canAccessInstitute: (user: AuthUser, instituteId: string) => boolean;
  isValidUuid: (val: unknown) => val is string;
  asyncHandler: (fn: (req: AuthedRequest, res: Response) => Promise<void>) => (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  clearPublicSiteCache: () => void;
  upload: multer.Multer;
}

const MAX_SYLLABUS_PDF_BYTES = 15 * 1024 * 1024; // 15 MB

function normalizeStreams(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const allowed = new Set(['PCM', 'PCB', 'PCMB']);
  return Array.from(
    new Set(
      input
        .map((v) => String(v || '').trim().toUpperCase())
        .filter((v) => allowed.has(v))
    )
  );
}

export function registerSyllabusRoutes(apiApp: Express, deps: SyllabusRouteDeps) {
  const {
    requirePool,
    requireAuth,
    requireRole,
    canAccessInstitute,
    isValidUuid,
    asyncHandler,
    clearPublicSiteCache,
    upload,
  } = deps;

  // Public inline PDF download for syllabus documents
  apiApp.get('/api/public/syllabus-pdfs/:id', asyncHandler(async (req, res) => {
    if (!isValidUuid(req.params.id)) {
      res.status(400).json({ error: 'Invalid syllabus PDF ID.' });
      return;
    }
    const pool = requirePool();
    await ensureSyllabusSchema(pool);
    const result = await pool.query(
      'SELECT title, original_filename, mime_type, size_bytes, file_bytes FROM public.course_syllabus_pdfs WHERE id = $1 LIMIT 1',
      [req.params.id]
    );
    const row = result.rows[0];
    if (!row) {
      res.status(404).json({ error: 'Syllabus PDF not found.' });
      return;
    }
    const safeName = String(row.original_filename || 'syllabus.pdf').replace(/[^\w.\- ()]/g, '_');
    res.setHeader('Content-Type', row.mime_type || 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
    res.setHeader('Content-Length', String(row.file_bytes.length));
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(row.file_bytes);
  }));

  // Trigger idempotent official syllabus sync (owner/superadmin)
  apiApp.post('/api/academics/syllabus/seed', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (_req, res) => {
    const pool = requirePool();
    const result = await syncOfficialSyllabi(pool, { onlyIfNoChapters: false });
    clearPublicSiteCache();
    res.json({ ok: true, ...result });
  }));

  // Update subject (code, name, streams, subject_group, sort_order)
  apiApp.patch('/api/academics/subjects/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
    if (!isValidUuid(req.params.id)) {
      res.status(400).json({ error: 'Invalid subject ID.' });
      return;
    }
    const pool = requirePool();
    await ensureSyllabusSchema(pool);
    const { code, name, streams, subject_group, sort_order } = req.body;
    const upd = await pool.query(
      `UPDATE public.subjects
       SET code = coalesce($1, code),
           name = coalesce($2, name),
           streams = coalesce($3::text[], streams),
           subject_group = case when $4::boolean then $5 else subject_group end,
           sort_order = coalesce($6::integer, sort_order)
       WHERE id = $7
       RETURNING *`,
      [
        code ? String(code).trim().toUpperCase() : null,
        name ? String(name).trim() : null,
        Array.isArray(streams) ? normalizeStreams(streams) : null,
        Object.prototype.hasOwnProperty.call(req.body, 'subject_group'),
        subject_group ? String(subject_group).trim() : null,
        sort_order !== undefined && sort_order !== '' ? Number(sort_order) : null,
        req.params.id,
      ]
    );
    if (!upd.rows[0]) {
      res.status(404).json({ error: 'Subject not found.' });
      return;
    }
    clearPublicSiteCache();
    res.json({ item: upd.rows[0] });
  }));

  // Update chapter (name, chapter_number, class_level, section_group, weightage_marks)
  apiApp.patch('/api/academics/chapters/:id', requireAuth, requireRole('superadmin', 'owner', 'teacher'), asyncHandler(async (req, res) => {
    if (!isValidUuid(req.params.id)) {
      res.status(400).json({ error: 'Invalid chapter ID.' });
      return;
    }
    const pool = requirePool();
    await ensureSyllabusSchema(pool);
    const { name, class_level, section_group, weightage_marks } = req.body;
    const upd = await pool.query(
      `UPDATE public.chapters
       SET name = coalesce($1, name),
           class_level = case when $2::boolean then $3 else class_level end,
           section_group = case when $4::boolean then $5 else section_group end,
           weightage_marks = case when $6::boolean then $7::numeric else weightage_marks end
       WHERE id = $8
       RETURNING *`,
      [
        name && String(name).trim() ? String(name).trim() : null,
        Object.prototype.hasOwnProperty.call(req.body, 'class_level'),
        class_level ? String(class_level).trim() : null,
        Object.prototype.hasOwnProperty.call(req.body, 'section_group'),
        section_group ? String(section_group).trim() : null,
        Object.prototype.hasOwnProperty.call(req.body, 'weightage_marks'),
        weightage_marks !== undefined && weightage_marks !== '' && weightage_marks !== null
          ? Number(weightage_marks)
          : null,
        req.params.id,
      ]
    );
    if (!upd.rows[0]) {
      res.status(404).json({ error: 'Chapter not found.' });
      return;
    }
    clearPublicSiteCache();
    res.json({ item: upd.rows[0] });
  }));

  // Delete chapter and re-sequence remaining chapters cleanly
  apiApp.delete('/api/academics/chapters/:id', requireAuth, requireRole('superadmin', 'owner', 'teacher'), asyncHandler(async (req, res) => {
    if (!isValidUuid(req.params.id)) {
      res.status(400).json({ error: 'Invalid chapter ID.' });
      return;
    }
    const pool = requirePool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const del = await client.query('DELETE FROM public.chapters WHERE id = $1 RETURNING id, subject_id', [req.params.id]);
      if (!del.rows[0]) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Chapter not found.' });
        return;
      }
      const rem = await client.query(
        'SELECT id FROM public.chapters WHERE subject_id = $1 ORDER BY chapter_number ASC, name ASC',
        [del.rows[0].subject_id]
      );
      for (let i = 0; i < rem.rows.length; i++) {
        await client.query('UPDATE public.chapters SET chapter_number = $1 WHERE id = $2', [-(i + 1), rem.rows[i].id]);
      }
      for (let i = 0; i < rem.rows.length; i++) {
        await client.query('UPDATE public.chapters SET chapter_number = $1 WHERE id = $2', [i + 1, rem.rows[i].id]);
      }
      await client.query('COMMIT');
      clearPublicSiteCache();
      res.json({ ok: true });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }));

  // Reorder chapters inside a subject atomically (two-pass avoids unique constraint collision)
  apiApp.post('/api/academics/chapters/reorder', requireAuth, requireRole('superadmin', 'owner', 'teacher'), asyncHandler(async (req, res) => {
    const { subject_id, chapter_ids } = req.body;
    if (!isValidUuid(subject_id) || !Array.isArray(chapter_ids) || chapter_ids.length === 0) {
      res.status(400).json({ error: 'Valid subject_id and ordered chapter_ids array are required.' });
      return;
    }
    const validIds = chapter_ids.filter((id: unknown): id is string => isValidUuid(id));
    if (validIds.length !== chapter_ids.length) {
      res.status(400).json({ error: 'One or more chapter IDs are invalid.' });
      return;
    }
    const pool = requirePool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existingRes = await client.query(
        'SELECT id FROM public.chapters WHERE subject_id = $1',
        [subject_id]
      );
      const existingSet = new Set(existingRes.rows.map((r) => r.id as string));
      const ordered = [
        ...validIds.filter((id) => existingSet.has(id)),
        ...Array.from(existingSet).filter((id) => !validIds.includes(id)),
      ];
      for (let i = 0; i < ordered.length; i++) {
        await client.query('UPDATE public.chapters SET chapter_number = $1 WHERE id = $2 AND subject_id = $3', [
          -(i + 1),
          ordered[i],
          subject_id,
        ]);
      }
      for (let i = 0; i < ordered.length; i++) {
        await client.query('UPDATE public.chapters SET chapter_number = $1 WHERE id = $2 AND subject_id = $3', [
          i + 1,
          ordered[i],
          subject_id,
        ]);
      }
      await client.query('COMMIT');
      clearPublicSiteCache();
      res.json({ ok: true });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }));

  // Update batch (name, stream, schedule_summary, start_date, capacity, faculty_name, is_active)
  apiApp.patch('/api/academics/batches/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
    if (!isValidUuid(req.params.id)) {
      res.status(400).json({ error: 'Invalid batch ID.' });
      return;
    }
    const pool = requirePool();
    await ensureSyllabusSchema(pool);
    const existing = await pool.query('SELECT institute_id FROM public.batches WHERE id = $1 LIMIT 1', [req.params.id]);
    if (!existing.rows[0]) {
      res.status(404).json({ error: 'Batch not found.' });
      return;
    }
    if (!canAccessInstitute(req.user!, existing.rows[0].institute_id)) {
      res.status(403).json({ error: 'Unauthorized institute access.' });
      return;
    }
    const { name, stream, schedule_summary, start_date, capacity, faculty_name, is_active } = req.body;
    const upd = await pool.query(
      `UPDATE public.batches
       SET name = coalesce($1, name),
           stream = case when $2::boolean then $3 else stream end,
           schedule_summary = case when $4::boolean then $5 else schedule_summary end,
           start_date = case when $6::boolean then $7::date else start_date end,
           capacity = coalesce($8::integer, capacity),
           faculty_name = case when $9::boolean then $10 else faculty_name end,
           is_active = coalesce($11::boolean, is_active),
           updated_at = now()
       WHERE id = $12
       RETURNING *`,
      [
        name && String(name).trim() ? String(name).trim() : null,
        Object.prototype.hasOwnProperty.call(req.body, 'stream'),
        stream ? String(stream).trim().toUpperCase() : null,
        Object.prototype.hasOwnProperty.call(req.body, 'schedule_summary'),
        schedule_summary ? String(schedule_summary).trim() : null,
        Object.prototype.hasOwnProperty.call(req.body, 'start_date'),
        start_date ? String(start_date).trim() : null,
        capacity !== undefined && capacity !== '' ? Math.max(1, Number(capacity)) : null,
        Object.prototype.hasOwnProperty.call(req.body, 'faculty_name'),
        faculty_name ? String(faculty_name).trim() : null,
        typeof is_active === 'boolean' ? is_active : null,
        req.params.id,
      ]
    );
    clearPublicSiteCache();
    res.json({ item: upd.rows[0] });
  }));

  // Delete batch
  apiApp.delete('/api/academics/batches/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
    if (!isValidUuid(req.params.id)) {
      res.status(400).json({ error: 'Invalid batch ID.' });
      return;
    }
    const pool = requirePool();
    const existing = await pool.query('SELECT institute_id FROM public.batches WHERE id = $1 LIMIT 1', [req.params.id]);
    if (!existing.rows[0]) {
      res.status(404).json({ error: 'Batch not found.' });
      return;
    }
    if (!canAccessInstitute(req.user!, existing.rows[0].institute_id)) {
      res.status(403).json({ error: 'Unauthorized institute access.' });
      return;
    }
    try {
      await pool.query('DELETE FROM public.batches WHERE id = $1', [req.params.id]);
      clearPublicSiteCache();
      res.json({ ok: true });
    } catch (err) {
      const pgCode = (err as { code?: string })?.code;
      if (pgCode === '23503') {
        res.status(409).json({ error: 'This batch has students or attendance linked to it. Deactivate it instead.' });
        return;
      }
      throw err;
    }
  }));

  // Upload syllabus PDF for a course (owner/superadmin)
  apiApp.post(
    '/api/academics/syllabus-pdfs',
    requireAuth,
    requireRole('superadmin', 'owner'),
    upload.single('file'),
    asyncHandler(async (req, res) => {
      const file = req.file;
      const { course_id, title, academic_year } = req.body;
      if (!isValidUuid(course_id)) {
        res.status(400).json({ error: 'Please select a valid course.' });
        return;
      }
      if (!file) {
        res.status(400).json({ error: 'Please attach a PDF file.' });
        return;
      }
      if (file.buffer.length > MAX_SYLLABUS_PDF_BYTES) {
        res.status(413).json({ error: 'PDF exceeds the 15 MB limit.' });
        return;
      }
      // Verify PDF magic header (%PDF-)
      if (file.buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
        res.status(400).json({ error: 'Only valid PDF documents are accepted.' });
        return;
      }
      const pool = requirePool();
      await ensureSyllabusSchema(pool);
      const safeName = String(file.originalname || 'syllabus.pdf').replace(/[^\w.\- ()]/g, '_');
      const docTitle = String(title || safeName.replace(/\.pdf$/i, '')).trim().slice(0, 140);
      const ins = await pool.query(
        `INSERT INTO public.course_syllabus_pdfs
           (course_id, title, academic_year, original_filename, mime_type, size_bytes, file_bytes, uploaded_by)
         VALUES ($1, $2, $3, $4, 'application/pdf', $5, $6, $7)
         RETURNING id, course_id, title, academic_year, original_filename, size_bytes, created_at`,
        [
          course_id,
          docTitle,
          academic_year ? String(academic_year).trim() : null,
          safeName,
          file.buffer.length,
          file.buffer,
          req.user?.id || null,
        ]
      );
      clearPublicSiteCache();
      res.status(201).json({ item: ins.rows[0] });
    })
  );

  // Delete syllabus PDF (owner/superadmin)
  apiApp.delete('/api/academics/syllabus-pdfs/:id', requireAuth, requireRole('superadmin', 'owner'), asyncHandler(async (req, res) => {
    if (!isValidUuid(req.params.id)) {
      res.status(400).json({ error: 'Invalid syllabus PDF ID.' });
      return;
    }
    const pool = requirePool();
    await ensureSyllabusSchema(pool);
    const del = await pool.query('DELETE FROM public.course_syllabus_pdfs WHERE id = $1 RETURNING id', [req.params.id]);
    if (!del.rows[0]) {
      res.status(404).json({ error: 'Syllabus PDF not found.' });
      return;
    }
    clearPublicSiteCache();
    res.json({ ok: true });
  }));
}
