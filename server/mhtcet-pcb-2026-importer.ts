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
let pcbImportVerifiedCount = 0;

export function ensureMhtCet2026PcbBankImported(
  pool: Pool
): Promise<{ imported: number; totalInDb: number; skipped: boolean }> {
  if (pcbImportVerifiedCount >= MHTCET_PCB_2026_QUESTIONS.length) {
    return Promise.resolve({ imported: 0, totalInDb: pcbImportVerifiedCount, skipped: true });
  }
  if (!pcbImportInFlight) {
    pcbImportInFlight = runMhtCet2026PcbBankImport(pool).finally(() => {
      pcbImportInFlight = null;
    });
  }
  return pcbImportInFlight;
}

interface PreparedDiagramAsset {
  relUrl: string;
  filename: string;
  buffer: Buffer;
  storageBucket: string | null;
  storagePath: string | null;
}

async function prepareDiagramAssets(diagramUrls: string[]): Promise<PreparedDiagramAsset[]> {
  const prepared: PreparedDiagramAsset[] = [];
  for (const relUrl of diagramUrls) {
    const localFsPath = path.join(process.cwd(), relUrl.startsWith('/') ? relUrl.slice(1) : relUrl);
    if (!fs.existsSync(localFsPath)) continue;

    const buffer = fs.readFileSync(localFsPath);
    if (buffer.length === 0) continue;

    const filename = path.basename(localFsPath);
    const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');

    const storageRes = await uploadMaterialToSupabaseStorage({
      contentHash,
      filename,
      buffer,
      mimeType: 'image/png',
      folder: 'quiz-sources',
    }).catch(() => ({ uploaded: false, bucket: null, path: null }));

    prepared.push({
      relUrl,
      filename,
      buffer,
      storageBucket: storageRes.uploaded ? storageRes.bucket : null,
      storagePath: storageRes.uploaded ? storageRes.path : null,
    });
  }
  return prepared;
}

async function attachDiagramAssets(
  client: PoolClient,
  questionId: string,
  preparedAssets: PreparedDiagramAsset[],
  optionImageMap: Map<string, string>,
  extraCols: Awaited<ReturnType<typeof getExtraQuestionCols>>,
  questionCode: string,
  sourcePdfId: string,
  pageNumber: number
) {
  if (preparedAssets.length === 0) return;

  const existingAssetsRes = await client.query(
    `SELECT original_filename FROM public.question_assets WHERE question_id = $1`,
    [questionId]
  );
  const existingFilenames = new Set(existingAssetsRes.rows.map((r) => String(r.original_filename)));

  let attachedCount = existingFilenames.size;

  for (let idx = 0; idx < preparedAssets.length; idx++) {
    const asset = preparedAssets[idx];
    if (existingFilenames.has(asset.filename)) continue;

    const matchedOptionId = optionImageMap.get(asset.relUrl) ?? null;
    const assetType = matchedOptionId ? 'option_image' : 'diagram';

    const assetIns = await client.query(
      `INSERT INTO public.question_assets (
         question_id, option_id, source_pdf_id, storage_bucket, storage_path,
         original_filename, mime_type, size_bytes, asset_type,
         page_number, display_order, caption, uploaded_by_account_id
       ) VALUES ($1,$2,$3,$4,$5,$6,'image/png',$7,$8,$9,$10,$11,NULL)
       RETURNING id`,
      [
        questionId,
        matchedOptionId,
        sourcePdfId,
        asset.storageBucket,
        asset.storagePath,
        asset.filename,
        asset.buffer.length,
        assetType,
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
        [assetId, asset.buffer]
      );
      existingFilenames.add(asset.filename);
      attachedCount++;
    }
  }

  if (attachedCount > 0 && (extraCols.hasHasDiagram || extraCols.hasDiagramCount)) {
    const updates: string[] = [];
    const params: unknown[] = [questionId];
    if (extraCols.hasHasDiagram) updates.push(`has_diagram = true`);
    if (extraCols.hasDiagramCount) {
      params.push(attachedCount);
      updates.push(`diagram_count = $${params.length}`);
    }
    await client.query(
      `UPDATE public.questions SET ${updates.join(', ')} WHERE id = $1`,
      params
    );
  }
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
  if (existingCount >= MHTCET_PCB_2026_QUESTIONS.length) {
    pcbImportVerifiedCount = existingCount;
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

    // Prepare any diagram assets outside the DB transaction so HTTP storage uploads don't hold PG locks
    const preparedByCode = new Map<string, PreparedDiagramAsset[]>();
    for (const q of slice) {
      if (q.has_diagram && q.diagram_urls.length > 0) {
        preparedByCode.set(q.question_code, await prepareDiagramAssets(q.diagram_urls));
      }
    }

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

        // Include unique question_code in fingerprint so identical-stem Assertion-Reason questions do not collide
        const fp = buildQuestionFingerprint({
          exam_name: 'MHT-CET',
          subject_name: q.subject_name,
          standard: q.class_level,
          chapter_name: q.chapter_name,
          question_text: `${q.question_code} | ${q.stem}`,
        });

        const qtCast =
          extraCols.questionTypeUdt && /^[a-z0-9_]+$/i.test(extraCols.questionTypeUdt)
            ? `::${extraCols.questionTypeUdt}`
            : '';
        const diffCast =
          extraCols.difficultyUdt && /^[a-z0-9_]+$/i.test(extraCols.difficultyUdt)
            ? `::${extraCols.difficultyUdt}`
            : '';

        const cols: string[] = [
          qCols.textCol,
          'question_type',
          'difficulty',
          'difficulty_label',
          'explanation',
          'marks',
          'source_method',
          'approval_status',
          'exam_name',
          'subject_name',
          'standard',
          'chapter_name',
          'source_pdf_id',
          'original_question_number',
          'correct_option_label',
          'is_flagged',
          'import_fingerprint',
          'is_ai_generated',
          'language',
        ];
        const params: unknown[] = [
          q.stem,
          'single_mcq',
          'medium',
          'medium',
          q.explanation || `Shift: ${q.shift_name} · Question ${q.question_number}`,
          q.marks ?? 1,
          'imported',
          'approved',
          'MHT-CET',
          q.subject_name,
          q.class_level,
          q.chapter_name,
          sourceId,
          q.question_number,
          q.correct_option_label,
          false,
          fp,
          false,
          'English',
        ];
        const valueExprs: string[] = [
          '$1',
          `$2${qtCast}`,
          `$3${diffCast}`,
          '$4',
          '$5',
          '$6',
          '$7',
          '$8',
          '$9',
          '$10',
          '$11',
          '$12',
          '$13',
          '$14',
          '$15',
          '$16',
          '$17',
          '$18',
          '$19',
        ];

        const addCol = (name: string, val: unknown, cast = '') => {
          cols.push(name);
          params.push(val);
          valueExprs.push(`$${params.length}${cast}`);
        };

        if (qCols.hasQuestionNumber) addCol('question_number', q.question_number);
        if (qCols.hasQuestionNegativeMarks) addCol('negative_marks', 0);
        if (qCols.hasQuestionIsPublished) addCol('is_published', true);
        if (extraCols.hasCode) addCol('question_code', q.question_code);
        if (extraCols.hasPage) addCol('source_page_number', q.source_page);
        if (extraCols.hasHasDiagram) addCol('has_diagram', Boolean(q.has_diagram && q.diagram_urls.length > 0));
        if (extraCols.hasDiagramCount) addCol('diagram_count', q.diagram_urls.length);
        if (extraCols.hasVerStatus) addCol('verification_status', 'verified');
        if (extraCols.hasExamCategory) addCol('exam_category', 'MHT-CET');
        if (extraCols.hasPracticePublished) addCol('practice_published', true);
        if (extraCols.hasPracticePublishedAt) addCol('practice_published_at', new Date().toISOString(), '::timestamptz');
        if (extraCols.hasIsArchived) addCol('is_archived', false);
        if (fkCols.hasCourseId) addCol('course_id', hierarchy.courseId, '::uuid');
        if (fkCols.hasSubjectId) addCol('subject_id', hierarchy.subjectId, '::uuid');
        if (fkCols.hasChapterId) addCol('chapter_id', hierarchy.chapterId, '::uuid');

        const conflictUpdates: string[] = [
          `approval_status = 'approved'`,
          `explanation = EXCLUDED.explanation`,
          `correct_option_label = EXCLUDED.correct_option_label`,
          `updated_at = now()`,
        ];
        if (qCols.hasQuestionIsPublished) conflictUpdates.push(`is_published = true`);
        if (extraCols.hasCode) conflictUpdates.push(`question_code = EXCLUDED.question_code`);
        if (extraCols.hasPage) conflictUpdates.push(`source_page_number = EXCLUDED.source_page_number`);
        if (extraCols.hasHasDiagram) conflictUpdates.push(`has_diagram = EXCLUDED.has_diagram`);
        if (extraCols.hasDiagramCount) conflictUpdates.push(`diagram_count = EXCLUDED.diagram_count`);
        if (extraCols.hasVerStatus) conflictUpdates.push(`verification_status = 'verified'`);
        if (extraCols.hasExamCategory) conflictUpdates.push(`exam_category = EXCLUDED.exam_category`);
        if (extraCols.hasPracticePublished) conflictUpdates.push(`practice_published = true`);
        if (extraCols.hasPracticePublishedAt) {
          conflictUpdates.push(`practice_published_at = COALESCE(public.questions.practice_published_at, now())`);
        }
        if (extraCols.hasIsArchived) conflictUpdates.push(`is_archived = false`);
        if (fkCols.hasCourseId) conflictUpdates.push(`course_id = COALESCE(public.questions.course_id, EXCLUDED.course_id)`);
        if (fkCols.hasSubjectId) conflictUpdates.push(`subject_id = COALESCE(public.questions.subject_id, EXCLUDED.subject_id)`);
        if (fkCols.hasChapterId) conflictUpdates.push(`chapter_id = COALESCE(public.questions.chapter_id, EXCLUDED.chapter_id)`);

        const insertQRes = await tx.query(
          `INSERT INTO public.questions (${cols.join(', ')})
           VALUES (${valueExprs.join(', ')})
           ON CONFLICT (import_fingerprint) WHERE import_fingerprint IS NOT NULL AND source_bank_question_id IS NULL
           DO UPDATE SET
             ${conflictUpdates.join(',\n             ')}
           RETURNING id`,
          params
        );

        const insertedQuestionId = insertQRes.rows[0]?.id ? String(insertQRes.rows[0].id) : null;
        if (insertedQuestionId) {
          totalInserted++;

          // Fetch existing options for idempotent option + answer_key sync
          const existingOptsRes = await tx.query(
            `SELECT id, option_label FROM public.question_options WHERE question_id = $1`,
            [insertedQuestionId]
          );
          const optIdByLabel = new Map<string, string>(
            existingOptsRes.rows.map((r) => [String(r.option_label), String(r.id)])
          );

          for (let optIdx = 0; optIdx < q.options.length; optIdx++) {
            const opt = q.options[optIdx];
            const optText = opt.text || `Option ${opt.label}`;
            const existingOptId = optIdByLabel.get(opt.label);
            if (existingOptId) {
              await tx.query(
                `UPDATE public.question_options
                 SET option_text = $2, "${qCols.orderCol}" = $3
                 WHERE id = $1`,
                [existingOptId, optText, optIdx + 1]
              );
            } else {
              const insOpt = await tx.query(
                `INSERT INTO public.question_options (
                   question_id, option_label, option_text, "${qCols.orderCol}"
                 ) VALUES ($1, $2, $3, $4)
                 RETURNING id`,
                [insertedQuestionId, opt.label, optText, optIdx + 1]
              );
              if (insOpt.rows[0]?.id) {
                optIdByLabel.set(opt.label, String(insOpt.rows[0].id));
              }
            }
          }

          // Link correct answer in answer_keys when known
          const correctOptId = q.correct_option_label ? optIdByLabel.get(q.correct_option_label) : undefined;
          if (correctOptId) {
            await tx.query(
              `INSERT INTO public.answer_keys (question_id, option_id)
               SELECT $1, $2
               WHERE NOT EXISTS (
                 SELECT 1 FROM public.answer_keys ak WHERE ak.question_id = $1 AND ak.option_id = $2
               )`,
              [insertedQuestionId, correctOptId]
            );
          }

          // Link Diagrams (including option-level images where option.image_url matches)
          const preparedAssets = preparedByCode.get(q.question_code) || [];
          if (preparedAssets.length > 0) {
            const optionImageMap = new Map<string, string>();
            for (const opt of q.options) {
              if (opt.image_url) {
                const oid = optIdByLabel.get(opt.label);
                if (oid) optionImageMap.set(opt.image_url, oid);
              }
            }
            await attachDiagramAssets(
              tx,
              insertedQuestionId,
              preparedAssets,
              optionImageMap,
              extraCols,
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
