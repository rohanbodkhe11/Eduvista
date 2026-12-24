import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Pool, PoolClient } from 'pg';
import { ensureExamsTestsSchema } from './exams-schema.js';
import { ensureQuestionBankImportSchema, getQuizSchemaInfo, type QuestionSchemaInfo } from './quiz-schema.js';
import { getQuestionFkColumns, resolveAndEnsureChapterHierarchy } from './chapter-link.js';
import { uploadMaterialToSupabaseStorage } from './storage.js';
import { buildQuestionFingerprint } from './pdf-question-parser.js';
import { getExtraQuestionCols } from './mhtcet-pcm-2026-importer.js';
import { MHTCET_PCB_2026_QUESTIONS, type PcbImportQuestion } from './mhtcet-pcb-extracted-data.js';

export const MHT_CET_2026_PCB_PAPERS = [
  {
    key: 'mhtcet_2026_pcb_apr21_s1',
    filename: '1793786865_MHT-CET-2026-PCB-Apr-21-Shift-1-Question-Paper.pdf',
    relPath: 'public/assets/aistudio/1793786865_MHT-CET-2026-PCB-Apr-21-Shift-1-Question-Paper_41e7ac6f.pdf',
    shift_code: 'apr21_s1',
    shift_name: 'MHT-CET 2026 PCB Apr 21 Shift 1',
  },
  {
    key: 'mhtcet_2026_pcb_apr22_s2',
    filename: '1793786874_MHT-CET-2026-PCB-Apr-22-Shift-2-Question-Paper.pdf',
    relPath: 'public/assets/aistudio/1793786874_MHT-CET-2026-PCB-Apr-22-Shift-2-Question-Paper_f2f87e21.pdf',
    shift_code: 'apr22_s2',
    shift_name: 'MHT-CET 2026 PCB Apr 22 Shift 2',
  },
  {
    key: 'mhtcet_2026_pcb_apr23_s2',
    filename: '1793786878_MHT-CET-2026-PCB-Apr-23-Shift-2-Question-Paper.pdf',
    relPath: 'public/assets/aistudio/1793786878_MHT-CET-2026-PCB-Apr-23-Shift-2-Question-Paper_ea83e268.pdf',
    shift_code: 'apr23_s2',
    shift_name: 'MHT-CET 2026 PCB Apr 23 Shift 2',
  },
  {
    key: 'mhtcet_2026_pcb_apr24_s2',
    filename: '1793786879_MHT-CET-2026-PCB-Apr-24-Shift-2-Question-Paper.pdf',
    relPath: 'public/assets/aistudio/1793786879_MHT-CET-2026-PCB-Apr-24-Shift-2-Question-Paper_bcf95e3c.pdf',
    shift_code: 'apr24_s2',
    shift_name: 'MHT-CET 2026 PCB Apr 24 Shift 2',
  },
  {
    key: 'mhtcet_2026_pcb_apr25_s2',
    filename: '1793786881_MHT-CET-2026-PCB-Apr-25-Shift-2-Question-Paper.pdf',
    relPath: 'public/assets/aistudio/1793786881_MHT-CET-2026-PCB-Apr-25-Shift-2-Question-Paper_bbbc6477.pdf',
    shift_code: 'apr25_s2',
    shift_name: 'MHT-CET 2026 PCB Apr 25 Shift 2',
  },
];

let pcbImportInFlight: Promise<{ imported: number; totalInDb: number; skipped: boolean }> | null = null;

export function ensureMhtCet2026PcbBankImported(
  pool: Pool
): Promise<{ imported: number; totalInDb: number; skipped: boolean }> {
  if (!pcbImportInFlight) {
    pcbImportInFlight = runMhtCet2026PcbBankImport(pool).finally(() => {
      pcbImportInFlight = null;
    });
  }
  return pcbImportInFlight;
}

async function attachDiagramAssets(
  client: PoolClient,
  questionId: string,
  diagramUrls: string[],
  questionCode: string,
  sourcePdfId: string,
  pageNumber: number
) {
  for (let idx = 0; idx < diagramUrls.length; idx++) {
    const relUrl = diagramUrls[idx];
    const localFsPath = path.join(process.cwd(), relUrl.startsWith('/') ? relUrl.slice(1) : relUrl);
    if (!fs.existsSync(localFsPath)) continue;

    const buffer = fs.readFileSync(localFsPath);
    const filename = path.basename(localFsPath);
    const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');

    const storageRes = await uploadMaterialToSupabaseStorage({
      contentHash,
      filename,
      buffer,
      mimeType: 'image/png',
      folder: 'quiz-sources',
    }).catch(() => ({ uploaded: false, bucket: null, path: null }));

    const assetIns = await client.query(
      `INSERT INTO public.question_assets (
         question_id, option_id, source_pdf_id, storage_bucket, storage_path,
         original_filename, mime_type, size_bytes, asset_type,
         page_number, display_order, caption, uploaded_by_account_id
       ) VALUES ($1,NULL,$2,$3,$4,$5,'image/png',$6,'diagram',$7,$8,$9,NULL)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        questionId,
        sourcePdfId,
        storageRes.uploaded ? storageRes.bucket : null,
        storageRes.uploaded ? storageRes.path : null,
        filename,
        buffer.length,
        pageNumber,
        idx,
        `${questionCode} Diagram ${idx + 1}`,
      ]
    );

    const assetId = assetIns.rows[0]?.id ? String(assetIns.rows[0].id) : null;
    if (assetId) {
      await client.query(
        `INSERT INTO public.question_asset_blobs (asset_id, content_bytea, mime_type)
         VALUES ($1,$2,'image/png')
         ON CONFLICT (asset_id) DO NOTHING`,
        [assetId, buffer]
      );
    }
  }

  await client.query(
    `UPDATE public.questions
     SET has_diagram = true, diagram_count = $2
     WHERE id = $1`,
    [questionId, diagramUrls.length]
  );
}

async function runMhtCet2026PcbBankImport(
  pool: Pool
): Promise<{ imported: number; totalInDb: number; skipped: boolean }> {
  await ensureExamsTestsSchema(pool);
  await ensureQuestionBankImportSchema(pool);

  // Check if PCB questions already imported
  const existingCountRes = await pool.query(
    `SELECT count(*)::int AS cnt
     FROM public.questions
     WHERE question_code LIKE 'MHT-CET-2026-PCB%'
       AND source_bank_question_id IS NULL`
  );
  const existingCount = Number(existingCountRes.rows[0]?.cnt || 0);
  if (existingCount >= 1000) {
    return { imported: 0, totalInDb: existingCount, skipped: true };
  }

  console.log('[EduVista PCB Bank] Starting automatic import of 1000 MHT-CET 2026 PCB Questions with diagrams...');

  const qCols = await getQuizSchemaInfo(pool);
  const extraCols = await getExtraQuestionCols(pool);
  const fkCols = await getQuestionFkColumns(pool);

  const contentHash = crypto
    .createHash('sha256')
    .update('MHT_CET_2026_PCB_ALL_5_SHIFTS_QUESTIONS_V1')
    .digest('hex');

  // Register master source entry in question_bank_sources
  const srcRes = await pool.query(
    `INSERT INTO public.question_bank_sources (
       content_hash, filename, mime_type, size_bytes, total_pages,
       exam_name, subject_name, standard, parser_format, extraction_method,
       status, total_chapters, total_detected, total_batches,
       warnings_json, started_at, updated_at
     ) VALUES ($1,'MHT_CET_2026_PCB_Question_Papers.pdf','application/pdf',12000000,111,
               'MHT-CET','PCB','11-12','mhtcet_pcb_papers','pdfjs_deterministic',
               'processing',71,$2,20,'[]'::jsonb,now(),now())
     ON CONFLICT (content_hash) DO UPDATE
       SET status = 'processing',
           updated_at = now()
     RETURNING id`,
    [contentHash, MHTCET_PCB_2026_QUESTIONS.length]
  );
  const sourceId = String(srcRes.rows[0].id);

  // Group and cache hierarchy resolution (Course -> Subject -> Chapter)
  const resolvedHierarchies = new Map<string, { courseId: string; subjectId: string; chapterId: string }>();

  // Process in transactional chunks of 50
  const CHUNK_SIZE = 50;
  const totalChunks = Math.ceil(MHTCET_PCB_2026_QUESTIONS.length / CHUNK_SIZE);
  let totalInserted = 0;

  for (let cIdx = 0; cIdx < totalChunks; cIdx++) {
    const slice = MHTCET_PCB_2026_QUESTIONS.slice(cIdx * CHUNK_SIZE, (cIdx + 1) * CHUNK_SIZE);
    const tx = await pool.connect();

    try {
      await tx.query('BEGIN');

      for (const q of slice) {
        // Resolve Chapter hierarchy
        const hKey = `mht-cet||${q.subject_name.toLowerCase()}||${q.chapter_name.toLowerCase()}`;
        let hierarchy = resolvedHierarchies.get(hKey);
        if (!hierarchy) {
          const resolved = await resolveAndEnsureChapterHierarchy(tx, {
            examName: 'MHT-CET',
            subjectName: q.subject_name,
            chapterName: q.chapter_name,
            standard: q.class_level,
          });
          hierarchy = {
            courseId: resolved.courseId,
            subjectId: resolved.subjectId,
            chapterId: resolved.chapterId,
          };
          resolvedHierarchies.set(hKey, hierarchy);
        }

        const fp = buildQuestionFingerprint({
          exam_name: 'MHT-CET',
          subject_name: q.subject_name,
          standard: q.class_level,
          chapter_name: q.chapter_name,
          question_text: q.stem,
        });

        // Insert question record
        const insertQRes = await tx.query(
          `INSERT INTO public.questions (
             ${qCols.textCol}, question_type, difficulty, difficulty_label,
             explanation, marks, source_method, approval_status,
             exam_name, subject_name, standard, chapter_name,
             source_pdf_id, original_question_number, correct_option_label,
             is_flagged, import_fingerprint, is_ai_generated, language,
             question_code, source_page_number, has_diagram, diagram_count,
             practice_published, practice_published_at, is_archived
             ${fkCols.hasCourseId ? ', course_id' : ''}
             ${fkCols.hasSubjectId ? ', subject_id' : ''}
             ${fkCols.hasChapterId ? ', chapter_id' : ''}
           ) VALUES (
             $1, 'single_mcq', 'medium', 'medium',
             $2, 1, 'imported', 'approved',
             'MHT-CET', $3, $4, $5,
             $6, $7, $8,
             false, $9, false, 'English',
             $10, $11, $12, $13,
             true, now(), false
             ${fkCols.hasCourseId ? `, '${hierarchy.courseId}'` : ''}
             ${fkCols.hasSubjectId ? `, '${hierarchy.subjectId}'` : ''}
             ${fkCols.hasChapterId ? `, '${hierarchy.chapterId}'` : ''}
           )
           ON CONFLICT (import_fingerprint) WHERE source_bank_question_id IS NULL
           DO UPDATE SET
             practice_published = true,
             has_diagram = EXCLUDED.has_diagram,
             diagram_count = EXCLUDED.diagram_count,
             updated_at = now()
           RETURNING id`,
          [
            q.stem,
            q.explanation || `Shift: ${q.shift_name} · Question ${q.question_number}`,
            q.subject_name,
            q.class_level,
            q.chapter_name,
            sourceId,
            q.question_number,
            q.correct_option_label,
            fp,
            q.question_code,
            q.source_page,
            q.has_diagram,
            q.diagram_urls.length,
          ]
        );

        const insertedQuestionId = insertQRes.rows[0]?.id ? String(insertQRes.rows[0].id) : null;
        if (insertedQuestionId) {
          totalInserted++;

          // Insert Options A, B, C, D
          for (let optIdx = 0; optIdx < q.options.length; optIdx++) {
            const opt = q.options[optIdx];
            const isCorrect = q.correct_option_label === opt.label;
            await tx.query(
              `INSERT INTO public.question_options (
                 question_id, option_letter, option_text, is_correct, display_order
               ) VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (question_id, option_letter) DO UPDATE
                 SET option_text = EXCLUDED.option_text,
                     is_correct = EXCLUDED.is_correct`,
              [insertedQuestionId, opt.label, opt.text || `Option ${opt.label}`, isCorrect, optIdx]
            );
          }

          // Link Diagrams if present
          if (q.has_diagram && q.diagram_urls.length > 0) {
            await attachDiagramAssets(
              tx,
              insertedQuestionId,
              q.diagram_urls,
              q.question_code,
              sourceId,
              q.source_page
            );
          }
        }
      }

      await tx.query('COMMIT');
    } catch (err) {
      await tx.query('ROLLBACK').catch(() => {});
      console.error(`[EduVista PCB Bank] Batch ${cIdx + 1}/${totalChunks} failed:`, err);
      throw err;
    } finally {
      tx.release();
    }
  }

  // Update question_bank_sources completion
  await pool.query(
    `UPDATE public.question_bank_sources
     SET status = 'completed',
         total_imported = $1,
         progress_percent = 100,
         completed_batches = $2,
         total_batches = $2,
         review_status = 'completed',
         completed_at = now(),
         updated_at = now()
     WHERE id = $3`,
    [totalInserted, totalChunks, sourceId]
  );

  console.log(`[EduVista PCB Bank] Successfully imported ${totalInserted} questions across all chapters.`);
  return { imported: totalInserted, totalInDb: totalInserted, skipped: false };
}
