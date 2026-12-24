import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import type { Pool, PoolClient } from 'pg';
import { extractText, getDocumentProxy, getResolvedPDFJS } from 'unpdf';
import { ensureExamsTestsSchema } from './exams-schema.js';
import { ensureQuestionBankImportSchema, getQuizSchemaInfo, type QuestionSchemaInfo } from './quiz-schema.js';
import { getQuestionFkColumns, resolveAndEnsureChapterHierarchy } from './chapter-link.js';
import { uploadMaterialToSupabaseStorage } from './storage.js';
import { buildQuestionFingerprint, type ParsedBankQuestion, type ParsedChapterSummary } from './pdf-question-parser.js';

export const MHT_CET_2026_PCM_REL_PATH = 'public/assets/aistudio/MHT_CET_2026_PCM_Question_Bank_2cbf6732.pdf';
export const MHT_CET_2026_PCM_FILENAME = 'MHT_CET_2026_PCM_Question_Bank.pdf';

interface SubjectMeta {
  prefix: 'PHY' | 'CHE' | 'MAT';
  subject_name: 'Physics' | 'Chemistry' | 'Mathematics';
  marks: number;
}

const SUBJECT_BY_PREFIX: Record<'PHY' | 'CHE' | 'MAT', SubjectMeta> = {
  PHY: { prefix: 'PHY', subject_name: 'Physics', marks: 1 },
  CHE: { prefix: 'CHE', subject_name: 'Chemistry', marks: 1 },
  MAT: { prefix: 'MAT', subject_name: 'Mathematics', marks: 2 },
};

// Standard CRC-32 table for PNG chunks
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.allocUnsafe(4);
  const crcVal = crc32(Buffer.concat([typeBuf, data]));
  crcBuf.writeUInt32BE(crcVal, 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

interface PdfImageObj {
  width: number;
  height: number;
  kind?: number;
  data: Uint8Array | Uint8ClampedArray;
}

function encodePdfImageToPng(img: PdfImageObj): Buffer {
  const width = Number(img.width);
  const height = Number(img.height);
  const data = img.data;
  if (!width || !height || !data || data.length === 0) {
    throw new Error(`Invalid image dimensions (${width}x${height})`);
  }

  let colorType = 2; // RGB
  let bitDepth = 8;
  let rowBytes = width * 3;

  if (data.length === width * height * 4) {
    colorType = 6; // RGBA
    bitDepth = 8;
    rowBytes = width * 4;
  } else if (data.length === width * height * 3) {
    colorType = 2; // RGB
    bitDepth = 8;
    rowBytes = width * 3;
  } else if (data.length === width * height) {
    colorType = 0; // Grayscale 8bpp
    bitDepth = 8;
    rowBytes = width;
  } else if (data.length === Math.ceil(width / 8) * height) {
    colorType = 0; // Grayscale 1bpp
    bitDepth = 1;
    rowBytes = Math.ceil(width / 8);
  } else {
    throw new Error(
      `Unsupported image buffer size ${data.length} for ${width}x${height} (kind=${img.kind})`
    );
  }

  const raw = Buffer.allocUnsafe((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const srcOff = y * rowBytes;
    const dstOff = y * (rowBytes + 1);
    raw[dstOff] = 0; // PNG filter type 0 (None)
    raw.set(data.subarray(srcOff, srcOff + rowBytes), dstOff + 1);
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[10] = 0; // Compression
  ihdr[11] = 0; // Filter
  ihdr[12] = 0; // Interlace

  const compressed = zlib.deflateSync(raw, { level: 6 });
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

interface AnswerKeyEntry {
  code: string;
  answer: 'A' | 'B' | 'C' | 'D' | null;
  rawAnswer: string;
  starred: boolean;
}

interface AnswerKeyParseResult {
  chapterNames: Map<string, string>; // key: `${prefix}-${chNum2}` -> exact chapter name
  answers: Map<string, AnswerKeyEntry>; // key: `${prefix}-${chNum2}-${qNum3}`
  notes: Map<string, string>; // key: `${prefix}-${chNum2}-${qNum3}`
}

function parseAnswerKeySection(pageTexts: string[]): AnswerKeyParseResult {
  const chapterNames = new Map<string, string>();
  const answers = new Map<string, AnswerKeyEntry>();
  const notes = new Map<string, string>();

  // Locate Answer Key pages (starts where Answer Key section begins, e.g. page with "Answer Key" or "1. Units, Measurements and Errors\n01-001")
  let akStartPage = pageTexts.findIndex((t) => /\bAnswer\s+Key\b/i.test(t) || /\b01-001\s+[A-D]/.test(t));
  if (akStartPage < 0) akStartPage = Math.max(0, pageTexts.length - 5);

  const combinedRaw = pageTexts
    .slice(akStartPage)
    .map((p) => p.replace(/MHT\s+CET\s+2026\s+PCM\s+Question\s+Bank\s*\d*/gi, '\n'))
    .join('\n');

  // Split off editorial footnotes section "* Check these before using them"
  const noteMarkerIdx = combinedRaw.indexOf('* Check these before using them');
  const akText = noteMarkerIdx >= 0 ? combinedRaw.slice(0, noteMarkerIdx) : combinedRaw;
  const notesText = noteMarkerIdx >= 0 ? combinedRaw.slice(noteMarkerIdx) : '';

  // Parse notes
  if (notesText) {
    const normalizedNotes = notesText.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ');
    const noteRe = /((?:PHY|CHE|MAT)-\d{2}-\d{3})\s*\(([^)]+)\)\s*:\s*([\s\S]*?)(?=(?:PHY|CHE|MAT)-\d{2}-\d{3}\s*\(|$)/g;
    let nm: RegExpExecArray | null;
    while ((nm = noteRe.exec(normalizedNotes)) !== null) {
      notes.set(nm[1], nm[3].trim());
    }
  }

  // Parse subjects, chapter headers, and keys cleanly line-by-line
  let currentPrefix: 'PHY' | 'CHE' | 'MAT' = 'PHY';
  let currentChapterKey = '';
  const ansPairRe = /(\d{2}-\d{3})\s+([A-D]\*?|--\*?)/g;

  for (const rawLine of akText.replace(/\u00A0/g, ' ').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^Answer\s+Key$/i.test(line)) continue;

    if (/^(Physics|Chemistry|Mathematics)$/i.test(line)) {
      const subj = line.toLowerCase();
      if (subj === 'physics') currentPrefix = 'PHY';
      else if (subj === 'chemistry') currentPrefix = 'CHE';
      else if (subj === 'mathematics') currentPrefix = 'MAT';
      continue;
    }

    const chMatch = line.match(/^(\d{1,2})\.\s+([A-Za-z].+)$/);
    if (chMatch) {
      const chNum2 = chMatch[1].padStart(2, '0');
      currentChapterKey = `${currentPrefix}-${chNum2}`;
      chapterNames.set(currentChapterKey, chMatch[2].trim());
      continue;
    }

    let am: RegExpExecArray | null;
    ansPairRe.lastIndex = 0;
    while ((am = ansPairRe.exec(line)) !== null) {
      const qPair = am[1];
      const rawAns = am[2];
      const qCh2 = qPair.slice(0, 2);
      const fullKey = `${currentPrefix}-${qPair}`;
      if (!currentChapterKey || currentChapterKey.slice(4) !== qCh2) {
        currentChapterKey = `${currentPrefix}-${qCh2}`;
      }
      const starred = rawAns.includes('*');
      const cleanAns = rawAns.replace('*', '');
      const answer =
        cleanAns === 'A' || cleanAns === 'B' || cleanAns === 'C' || cleanAns === 'D'
          ? (cleanAns as 'A' | 'B' | 'C' | 'D')
          : null;
      answers.set(fullKey, {
        code: fullKey,
        answer,
        rawAnswer: rawAns,
        starred,
      });
    }
  }

  return { chapterNames, answers, notes };
}

function mulMatrix(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function getPdfPageImage(page: any, name: string): Promise<PdfImageObj> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for PDF image ${name}`)), 8000);
    try {
      const done = (obj: any) => {
        clearTimeout(timer);
        if (!obj) reject(new Error(`Empty PDF image object ${name}`));
        else resolve(obj as PdfImageObj);
      };
      if (page.objs.has(name)) {
        done(page.objs.get(name));
      } else {
        page.objs.get(name, done);
      }
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

export interface ClassifiedCardExtraction {
  exam_name: string;
  subject_name: string;
  standard: string;
  total_pages: number;
  chapters: ParsedChapterSummary[];
  questions: ParsedBankQuestion[];
  warnings: string[];
  raw_preview: string;
}

export function looksLikeClassifiedPcmCardPdf(fullText: string): boolean {
  return /\b(?:PHY|CHE|MAT)-\d{2}-\d{3}\s*\|/i.test(fullText) && /\b01-001\s+[A-D]/.test(fullText);
}

export async function parseClassifiedPcmCardPdf(buffer: Buffer): Promise<ClassifiedCardExtraction> {
  const textRes = await extractText(new Uint8Array(buffer), { mergePages: false });
  const pageTexts = Array.isArray(textRes.text) ? textRes.text.map((x) => String(x || '')) : [String(textRes.text || '')];
  const totalPages = textRes.totalPages || pageTexts.length || 1;

  const { chapterNames, answers, notes } = parseAnswerKeySection(pageTexts);
  const warnings: string[] = [];

  const pdfDoc = await getDocumentProxy(new Uint8Array(buffer));
  const pdfjs = await getResolvedPDFJS();
  const OPS = pdfjs.OPS;

  const headerRe = /^((PHY|CHE|MAT)-(\d{2})-(\d{3}))\s*\|\s*(.+)$/;
  const extractedByCode = new Map<string, ParsedBankQuestion>();
  const chapterMap = new Map<string, ParsedChapterSummary>();

  try {
    for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      try {
        const textContent = await page.getTextContent();
        const opList = await page.getOperatorList();

        // Collect all question header anchors on this page
        const headers: Array<{
          code: string;
          prefix: 'PHY' | 'CHE' | 'MAT';
          chNum: number;
          qNum: number;
          topic: string;
          x: number;
          y: number;
          col: number;
        }> = [];

        for (const item of textContent.items as Array<any>) {
          const str = String(item?.str || '').trim();
          if (!str) continue;
          const m = str.match(headerRe);
          if (!m) continue;
          const x = Number(item.transform?.[4] ?? 0);
          const y = Number(item.transform?.[5] ?? 0);
          headers.push({
            code: m[1],
            prefix: m[2] as 'PHY' | 'CHE' | 'MAT',
            chNum: Number(m[3]),
            qNum: Number(m[4]),
            topic: m[5].trim(),
            x,
            y,
            col: x < 280 ? 0 : 1,
          });
        }

        if (headers.length === 0) {
          continue;
        }

        // Collect all paintImageXObject bounding anchors on this page via CTM tracking
        const imgs: Array<{ name: string; x: number; yBottom: number; yTop: number; w: number; h: number; col: number }> = [];
        let ctm = [1, 0, 0, 1, 0, 0];
        const stack: number[][] = [];
        for (let idx = 0; idx < opList.fnArray.length; idx++) {
          const fn = opList.fnArray[idx];
          const args = opList.argsArray[idx];
          if (fn === OPS.save) {
            stack.push([...ctm]);
          } else if (fn === OPS.restore) {
            ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
          } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
            ctm = mulMatrix(ctm, args as number[]);
          } else if (fn === OPS.paintImageXObject && Array.isArray(args) && typeof args[0] === 'string') {
            const x = ctm[4];
            const yBottom = ctm[5];
            const h = Math.abs(ctm[3]);
            const w = Math.abs(ctm[0]);
            imgs.push({
              name: args[0],
              x,
              yBottom,
              yTop: yBottom + h,
              w,
              h,
              col: x < 280 ? 0 : 1,
            });
          }
        }

        const usedImgs = new Set<number>();
        for (const hdr of headers) {
          // Pair with the nearest image directly below header in the same column
          let bestIdx = -1;
          let bestScore = Infinity;
          for (let j = 0; j < imgs.length; j++) {
            if (usedImgs.has(j)) continue;
            if (imgs[j].col !== hdr.col) continue;
            const dy = hdr.y - imgs[j].yTop;
            if (dy >= -6 && dy <= 40 && Math.abs(dy) < bestScore) {
              bestScore = Math.abs(dy);
              bestIdx = j;
            }
          }

          if (bestIdx < 0) {
            warnings.push(`Could not match question image card for ${hdr.code} on page ${pageNum}.`);
            continue;
          }
          usedImgs.add(bestIdx);
          const matchedImg = imgs[bestIdx];

          const rawImgObj = await getPdfPageImage(page, matchedImg.name);
          const pngBuf = encodePdfImageToPng(rawImgObj);

          const chNum2 = String(hdr.chNum).padStart(2, '0');
          const chKey = `${hdr.prefix}-${chNum2}`;
          const subjMeta = SUBJECT_BY_PREFIX[hdr.prefix];
          const chapterName = chapterNames.get(chKey) || `Chapter ${hdr.chNum}`;

          const ak = answers.get(hdr.code) || null;
          const note = notes.get(hdr.code) || null;
          const correctLabel = ak?.answer ?? null;

          const flags: string[] = [];
          if (!correctLabel) {
            if (note) flags.push(note);
            else if (ak?.rawAnswer === '--*') flags.push('Printed source paper has no valid option (--*). Exclude from scored quizzes.');
            else flags.push('Missing answer key in PDF Answer Key section.');
          }
          const isFlagged = flags.length > 0;
          const stemText = `[${hdr.code} · ${hdr.topic}] ${chapterName} — Solve the MCQ shown in the attached question card and select the correct option (A, B, C, or D).`;

          const fingerprint = buildQuestionFingerprint({
            exam_name: 'MHT-CET',
            subject_name: subjMeta.subject_name,
            standard: '11-12',
            chapter_name: chapterName,
            question_text: stemText,
          });

          const q: ParsedBankQuestion = {
            exam_name: 'MHT-CET',
            subject_name: subjMeta.subject_name,
            standard: '11-12',
            chapter_number: hdr.chNum,
            chapter_name: chapterName,
            original_question_number: hdr.qNum,
            question_code: hdr.code,
            marks: subjMeta.marks,
            source_page_number: pageNum,
            question_text: stemText,
            options: [
              { label: 'A', text: 'Option A' },
              { label: 'B', text: 'Option B' },
              { label: 'C', text: 'Option C' },
              { label: 'D', text: 'Option D' },
            ],
            correct_option_label: correctLabel,
            explanation: note ? `Paper Note: ${note}` : '',
            difficulty_label: 'unclassified',
            topic: hdr.topic,
            is_flagged: isFlagged,
            flag_reason: isFlagged ? flags.join('; ') : null,
            import_fingerprint: fingerprint,
            approval_status: isFlagged ? 'pending_review' : 'approved',
            practice_published: !isFlagged,
            image_asset: {
              filename: `${hdr.code}.png`,
              mime_type: 'image/png',
              width: rawImgObj.width,
              height: rawImgObj.height,
              page_number: pageNum,
              caption: `${hdr.code} · ${hdr.topic}`,
              buffer: pngBuf,
            },
          };

          extractedByCode.set(hdr.code, q);

          const chBucketKey = `${subjMeta.subject_name}|${chNum2}`;
          let chBucket = chapterMap.get(chBucketKey);
          if (!chBucket) {
            chBucket = {
              chapter_number: hdr.chNum,
              chapter_name: chapterName,
              subject_name: subjMeta.subject_name,
              standard: '11-12',
              question_count: 0,
              answer_key_count: 0,
              flagged_count: 0,
              questions: [],
            };
            chapterMap.set(chBucketKey, chBucket);
          }
          chBucket.questions.push(q);
          chBucket.question_count++;
          if (correctLabel) chBucket.answer_key_count++;
          if (isFlagged) chBucket.flagged_count++;
        }
      } finally {
        try {
          page.cleanup?.();
        } catch {
          // ignore cleanup failure
        }
      }
    }
  } finally {
    try {
      await (pdfDoc as unknown as { destroy?: () => Promise<void> }).destroy?.();
    } catch {
      // ignore destroy error
    }
  }

  const subjectOrder: Record<string, number> = { Physics: 1, Chemistry: 2, Mathematics: 3 };
  const chapters = Array.from(chapterMap.values()).sort((a, b) => {
    const so = (subjectOrder[a.subject_name] ?? 99) - (subjectOrder[b.subject_name] ?? 99);
    if (so !== 0) return so;
    return (a.chapter_number ?? 999) - (b.chapter_number ?? 999);
  });

  for (const ch of chapters) {
    ch.questions.sort((a, b) => a.original_question_number - b.original_question_number);
  }

  const questions = chapters.flatMap((c) => c.questions);

  return {
    exam_name: 'MHT-CET',
    subject_name: 'PCM',
    standard: '11-12',
    total_pages: totalPages,
    chapters,
    questions,
    warnings,
    raw_preview: pageTexts.slice(0, 3).join('\n').slice(0, 1200),
  };
}

export async function insertQuestionImageAsset(
  client: PoolClient,
  params: {
    questionId: string;
    sourcePdfId: string | null;
    accountId: string | null;
    filename: string;
    mimeType: string;
    buffer: Buffer;
    width: number;
    height: number;
    pageNumber: number;
    caption: string;
    contentHash?: string;
  }
): Promise<string> {
  // Check if asset already attached to avoid duplicate image on retry
  const existing = await client.query(
    `SELECT id FROM public.question_assets WHERE question_id = $1 AND original_filename = $2 LIMIT 1`,
    [params.questionId, params.filename]
  );
  if (existing.rows[0]?.id) {
    return String(existing.rows[0].id);
  }

  const imgHash =
    params.contentHash || crypto.createHash('sha256').update(params.buffer).digest('hex');

  // Upload to Supabase Storage if configured, AND store PNG bytes in question_asset_blobs
  // so reads never fail even if Storage credentials or bucket policies vary.
  const storageRes = await uploadMaterialToSupabaseStorage({
    contentHash: imgHash,
    filename: params.filename,
    buffer: params.buffer,
    mimeType: 'image/png',
    folder: 'quiz-sources',
  });

  const assetIns = await client.query(
    `INSERT INTO public.question_assets (
       question_id, option_id, source_pdf_id, storage_bucket, storage_path,
       original_filename, mime_type, size_bytes, asset_type,
       page_number, display_order, caption, width, height, uploaded_by_account_id
     ) VALUES ($1,NULL,$2,$3,$4,$5,$6,$7,'diagram',$8,0,$9,$10,$11,$12)
     RETURNING id`,
    [
      params.questionId,
      params.sourcePdfId,
      storageRes.uploaded ? storageRes.bucket : null,
      storageRes.uploaded ? storageRes.path : null,
      params.filename,
      params.mimeType,
      params.buffer.length,
      params.pageNumber,
      params.caption,
      params.width,
      params.height,
      params.accountId,
    ]
  );
  const assetId = String(assetIns.rows[0].id);

  await client.query(
    `INSERT INTO public.question_asset_blobs (asset_id, content_bytea, mime_type)
     VALUES ($1,$2,$3)
     ON CONFLICT (asset_id) DO NOTHING`,
    [assetId, params.buffer, params.mimeType]
  );

  await client.query(
    `UPDATE public.questions
     SET has_diagram = true, diagram_count = GREATEST(COALESCE(diagram_count, 0), 1)
     WHERE id = $1`,
    [params.questionId]
  );

  return assetId;
}

export async function getExtraQuestionCols(pool: Pool): Promise<{
  hasCode: boolean;
  hasPage: boolean;
  hasHasDiagram: boolean;
  hasDiagramCount: boolean;
  hasVerStatus: boolean;
  hasExamCategory: boolean;
  hasPracticePublished: boolean;
  hasPracticePublishedAt: boolean;
  hasIsArchived: boolean;
  questionTypeUdt: string | null;
  difficultyUdt: string | null;
}> {
  const res = await pool.query(
    `SELECT column_name, data_type, udt_name
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'questions'
       AND column_name IN (
         'question_code','source_page_number','has_diagram','diagram_count',
         'verification_status','exam_category','practice_published',
         'practice_published_at','is_archived','question_type','difficulty'
       )`
  );
  const byCol = new Map<string, { dataType: string; udtName: string }>();
  for (const r of res.rows) {
    byCol.set(String(r.column_name), {
      dataType: String(r.data_type || ''),
      udtName: String(r.udt_name || ''),
    });
  }
  const qt = byCol.get('question_type');
  const df = byCol.get('difficulty');
  return {
    hasCode: byCol.has('question_code'),
    hasPage: byCol.has('source_page_number'),
    hasHasDiagram: byCol.has('has_diagram'),
    hasDiagramCount: byCol.has('diagram_count'),
    hasVerStatus: byCol.has('verification_status'),
    hasExamCategory: byCol.has('exam_category'),
    hasPracticePublished: byCol.has('practice_published'),
    hasPracticePublishedAt: byCol.has('practice_published_at'),
    hasIsArchived: byCol.has('is_archived'),
    questionTypeUdt: qt && qt.dataType === 'USER-DEFINED' ? qt.udtName : null,
    difficultyUdt: df && df.dataType === 'USER-DEFINED' ? df.udtName : null,
  };
}

export async function insertClassifiedQuestionBatch(
  client: PoolClient,
  qCols: QuestionSchemaInfo,
  extraCols: Awaited<ReturnType<typeof getExtraQuestionCols>>,
  questions: ParsedBankQuestion[],
  sourcePdfId: string,
  accountId: string | null
): Promise<{ inserted: number; duplicates: number; flagged: number }> {
  if (questions.length === 0) {
    return { inserted: 0, duplicates: 0, flagged: 0 };
  }

  // Deduplicate incoming slice by fingerprint just in case
  const deduped: ParsedBankQuestion[] = [];
  const seenSliceFp = new Set<string>();
  for (const q of questions) {
    if (seenSliceFp.has(q.import_fingerprint)) continue;
    seenSliceFp.add(q.import_fingerprint);
    deduped.push(q);
  }

  // Check pre-existing fingerprints in bulk so inserted vs duplicate counts stay exact
  const allFps = deduped.map((q) => q.import_fingerprint);
  const preRes = await client.query(
    `SELECT id, import_fingerprint
     FROM public.questions
     WHERE import_fingerprint = ANY($1::text[])
       AND source_bank_question_id IS NULL`,
    [allFps]
  );
  const preExistingByFp = new Map<string, string>();
  for (const r of preRes.rows) {
    preExistingByFp.set(String(r.import_fingerprint), String(r.id));
  }

  const toInsert = deduped.filter((q) => !preExistingByFp.has(q.import_fingerprint));
  let inserted = 0;
  let duplicates = deduped.length - toInsert.length;
  let flagged = 0;

  if (toInsert.length > 0) {
    const fkCols = await getQuestionFkColumns(client);
    const resolvedByKey = new Map<string, { courseId: string; subjectId: string; chapterId: string }>();
    if (fkCols.hasChapterId || fkCols.hasSubjectId || fkCols.hasCourseId) {
      for (const q of toInsert) {
        const key = `${q.exam_name.trim().toLowerCase()}||${q.subject_name.trim().toLowerCase()}||${q.chapter_name.trim().toLowerCase()}`;
        if (!resolvedByKey.has(key)) {
          const resolved = await resolveAndEnsureChapterHierarchy(client, {
            examName: q.exam_name,
            subjectName: q.subject_name,
            chapterName: q.chapter_name,
            chapterNumber: q.chapter_number,
            standard: q.standard,
          });
          resolvedByKey.set(key, {
            courseId: resolved.courseId,
            subjectId: resolved.subjectId,
            chapterId: resolved.chapterId,
          });
        }
      }
    }

    const colDefs: Array<{ name: string; pgType: string; vals: unknown[] }> = [
      { name: qCols.textCol, pgType: 'text', vals: toInsert.map((q) => q.question_text) },
      { name: 'question_type', pgType: 'text', vals: toInsert.map(() => 'single_mcq') },
      { name: 'difficulty', pgType: 'text', vals: toInsert.map(() => 'medium') },
      { name: 'difficulty_label', pgType: 'text', vals: toInsert.map((q) => q.difficulty_label) },
      { name: 'explanation', pgType: 'text', vals: toInsert.map((q) => q.explanation || '') },
      { name: 'marks', pgType: 'numeric', vals: toInsert.map((q) => q.marks ?? 1) },
      { name: 'source_method', pgType: 'text', vals: toInsert.map(() => 'imported') },
      {
        name: 'approval_status',
        pgType: 'text',
        vals: toInsert.map((q) => q.approval_status || (q.is_flagged ? 'pending_review' : 'approved')),
      },
      { name: 'exam_name', pgType: 'text', vals: toInsert.map((q) => q.exam_name) },
      { name: 'subject_name', pgType: 'text', vals: toInsert.map((q) => q.subject_name) },
      { name: 'standard', pgType: 'text', vals: toInsert.map((q) => q.standard) },
      { name: 'chapter_name', pgType: 'text', vals: toInsert.map((q) => q.chapter_name) },
      { name: 'chapter_number', pgType: 'integer', vals: toInsert.map((q) => q.chapter_number) },
      { name: 'source_pdf_id', pgType: 'uuid', vals: toInsert.map(() => sourcePdfId) },
      { name: 'original_question_number', pgType: 'integer', vals: toInsert.map((q) => q.original_question_number) },
      { name: 'correct_option_label', pgType: 'text', vals: toInsert.map((q) => q.correct_option_label) },
      { name: 'is_flagged', pgType: 'boolean', vals: toInsert.map((q) => Boolean(q.is_flagged)) },
      { name: 'flag_reason', pgType: 'text', vals: toInsert.map((q) => q.flag_reason) },
      { name: 'import_fingerprint', pgType: 'text', vals: toInsert.map((q) => q.import_fingerprint) },
      { name: 'created_by_account_id', pgType: 'uuid', vals: toInsert.map(() => accountId) },
      { name: 'topic', pgType: 'text', vals: toInsert.map((q) => q.topic || null) },
      { name: 'language', pgType: 'text', vals: toInsert.map(() => 'English') },
      { name: 'is_ai_generated', pgType: 'boolean', vals: toInsert.map(() => false) },
    ];

    if (qCols.hasQuestionNumber) {
      colDefs.push({
        name: 'question_number',
        pgType: 'integer',
        vals: toInsert.map((q) => q.original_question_number),
      });
    }
    if (qCols.hasQuestionNegativeMarks) {
      colDefs.push({ name: 'negative_marks', pgType: 'numeric', vals: toInsert.map(() => 0) });
    }
    if (qCols.hasQuestionIsPublished) {
      colDefs.push({
        name: 'is_published',
        pgType: 'boolean',
        vals: toInsert.map((q) => q.practice_published ?? !q.is_flagged),
      });
    }
    if (extraCols.hasCode) {
      colDefs.push({ name: 'question_code', pgType: 'text', vals: toInsert.map((q) => q.question_code || null) });
    }
    if (extraCols.hasPage) {
      colDefs.push({
        name: 'source_page_number',
        pgType: 'integer',
        vals: toInsert.map((q) => q.source_page_number ?? null),
      });
    }
    if (extraCols.hasHasDiagram) {
      colDefs.push({
        name: 'has_diagram',
        pgType: 'boolean',
        vals: toInsert.map((q) => Boolean(q.image_asset)),
      });
    }
    if (extraCols.hasDiagramCount) {
      colDefs.push({
        name: 'diagram_count',
        pgType: 'integer',
        vals: toInsert.map((q) => (q.image_asset ? 1 : 0)),
      });
    }
    if (extraCols.hasVerStatus) {
      colDefs.push({
        name: 'verification_status',
        pgType: 'text',
        vals: toInsert.map((q) =>
          (q.approval_status || (q.is_flagged ? 'pending_review' : 'approved')) === 'approved'
            ? 'verified'
            : 'pending_review'
        ),
      });
    }
    if (extraCols.hasExamCategory) {
      colDefs.push({ name: 'exam_category', pgType: 'text', vals: toInsert.map((q) => q.exam_name) });
    }
    if (extraCols.hasPracticePublished) {
      colDefs.push({
        name: 'practice_published',
        pgType: 'boolean',
        vals: toInsert.map((q) => q.practice_published ?? !q.is_flagged),
      });
    }
    if (extraCols.hasPracticePublishedAt) {
      colDefs.push({
        name: 'practice_published_at',
        pgType: 'timestamptz',
        vals: toInsert.map((q) => ((q.practice_published ?? !q.is_flagged) ? new Date().toISOString() : null)),
      });
    }
    if (extraCols.hasIsArchived) {
      colDefs.push({ name: 'is_archived', pgType: 'boolean', vals: toInsert.map(() => false) });
    }
    if (fkCols.hasCourseId) {
      colDefs.push({
        name: 'course_id',
        pgType: 'uuid',
        vals: toInsert.map((q) => {
          const key = `${q.exam_name.trim().toLowerCase()}||${q.subject_name.trim().toLowerCase()}||${q.chapter_name.trim().toLowerCase()}`;
          return resolvedByKey.get(key)?.courseId || null;
        }),
      });
    }
    if (fkCols.hasSubjectId) {
      colDefs.push({
        name: 'subject_id',
        pgType: 'uuid',
        vals: toInsert.map((q) => {
          const key = `${q.exam_name.trim().toLowerCase()}||${q.subject_name.trim().toLowerCase()}||${q.chapter_name.trim().toLowerCase()}`;
          return resolvedByKey.get(key)?.subjectId || null;
        }),
      });
    }
    if (fkCols.hasChapterId) {
      colDefs.push({
        name: 'chapter_id',
        pgType: 'uuid',
        vals: toInsert.map((q) => {
          const key = `${q.exam_name.trim().toLowerCase()}||${q.subject_name.trim().toLowerCase()}||${q.chapter_name.trim().toLowerCase()}`;
          return resolvedByKey.get(key)?.chapterId || null;
        }),
      });
    }

    const colNames = colDefs.map((c) => c.name);
    const selectExprs = colDefs.map((c, idx) => {
      const colRef = `t.c${idx}`;
      if (c.name === 'question_type' && extraCols.questionTypeUdt && /^[a-z0-9_]+$/i.test(extraCols.questionTypeUdt)) {
        return `${colRef}::${extraCols.questionTypeUdt}`;
      }
      if (c.name === 'difficulty' && extraCols.difficultyUdt && /^[a-z0-9_]+$/i.test(extraCols.difficultyUdt)) {
        return `${colRef}::${extraCols.difficultyUdt}`;
      }
      return colRef;
    });
    const unnestArgs = colDefs.map((c, idx) => `$${idx + 1}::${c.pgType}[]`).join(', ');
    const aliasCols = colDefs.map((_, idx) => `c${idx}`).join(', ');
    const params = colDefs.map((c) => c.vals);

    const insRes = await client.query(
      `INSERT INTO public.questions (${colNames.join(', ')})
       SELECT ${selectExprs.join(', ')}
       FROM unnest(${unnestArgs}) AS t(${aliasCols})
       ON CONFLICT (import_fingerprint) WHERE import_fingerprint IS NOT NULL AND source_bank_question_id IS NULL
       DO NOTHING
       RETURNING id, import_fingerprint, is_flagged`,
      params
    );

    for (const r of insRes.rows) {
      preExistingByFp.set(String(r.import_fingerprint), String(r.id));
      inserted++;
      if (r.is_flagged) flagged++;
    }
    const missed = toInsert.length - insRes.rows.length;
    if (missed > 0) duplicates += missed;
  }

  // Ensure question_id map covers all deduped questions
  const qIds = deduped
    .map((q) => preExistingByFp.get(q.import_fingerprint))
    .filter((id): id is string => Boolean(id));
  if (qIds.length === 0) {
    return { inserted, duplicates, flagged };
  }

  // Bulk insert missing options A-D
  const optQIds: string[] = [];
  const optLabels: string[] = [];
  const optTexts: string[] = [];
  const optOrders: number[] = [];

  for (const q of deduped) {
    const qid = preExistingByFp.get(q.import_fingerprint);
    if (!qid) continue;
    for (let i = 0; i < q.options.length; i++) {
      optQIds.push(qid);
      optLabels.push(q.options[i].label);
      optTexts.push(q.options[i].text);
      optOrders.push(i + 1);
    }
  }

  if (optQIds.length > 0) {
    await client.query(
      `INSERT INTO public.question_options (question_id, option_label, option_text, ${qCols.orderCol})
       SELECT t.qid, t.lbl, t.txt, t.ord
       FROM unnest($1::uuid[], $2::text[], $3::text[], $4::integer[]) AS t(qid, lbl, txt, ord)
       WHERE NOT EXISTS (
         SELECT 1 FROM public.question_options qo
         WHERE qo.question_id = t.qid AND qo.option_label = t.lbl
       )`,
      [optQIds, optLabels, optTexts, optOrders]
    );

    const optRows = await client.query(
      `SELECT id, question_id, option_label FROM public.question_options WHERE question_id = ANY($1::uuid[])`,
      [qIds]
    );
    const optMap = new Map<string, string>();
    for (const r of optRows.rows) {
      optMap.set(`${r.question_id}:${r.option_label}`, String(r.id));
    }

    const akQIds: string[] = [];
    const akOptIds: string[] = [];
    for (const q of deduped) {
      if (!q.correct_option_label) continue;
      const qid = preExistingByFp.get(q.import_fingerprint);
      if (!qid) continue;
      const oid = optMap.get(`${qid}:${q.correct_option_label}`);
      if (oid) {
        akQIds.push(qid);
        akOptIds.push(oid);
      }
    }
    if (akQIds.length > 0) {
      await client.query(
        `INSERT INTO public.answer_keys (question_id, option_id)
         SELECT t.qid, t.oid
         FROM unnest($1::uuid[], $2::uuid[]) AS t(qid, oid)
         WHERE NOT EXISTS (
           SELECT 1 FROM public.answer_keys ak WHERE ak.question_id = t.qid AND ak.option_id = t.oid
         )`,
        [akQIds, akOptIds]
      );
    }
  }

  // Bulk insert PNG diagram cards into question_assets + question_asset_blobs
  const assetQuestions: Array<{
    qid: string;
    filename: string;
    mimeType: string;
    buffer: Buffer;
    pageNumber: number;
    caption: string;
    width: number;
    height: number;
  }> = [];

  for (const q of deduped) {
    const qid = preExistingByFp.get(q.import_fingerprint);
    if (!qid || !q.image_asset) continue;
    const imgBuf = q.image_asset.buffer
      ? Buffer.from(q.image_asset.buffer)
      : q.image_asset.base64
      ? Buffer.from(q.image_asset.base64, 'base64')
      : null;
    if (!imgBuf || imgBuf.length === 0) continue;
    assetQuestions.push({
      qid,
      filename: q.image_asset.filename,
      mimeType: q.image_asset.mime_type || 'image/png',
      buffer: imgBuf,
      pageNumber: q.image_asset.page_number,
      caption: q.image_asset.caption,
      width: q.image_asset.width,
      height: q.image_asset.height,
    });
  }

  if (assetQuestions.length > 0) {
    const existingAssetsRes = await client.query(
      `SELECT id, question_id, original_filename FROM public.question_assets WHERE question_id = ANY($1::uuid[])`,
      [qIds]
    );
    const existingAssetSet = new Set(
      existingAssetsRes.rows.map((r) => `${r.question_id}:${r.original_filename}`)
    );

    const missingAssets = assetQuestions.filter((a) => !existingAssetSet.has(`${a.qid}:${a.filename}`));
    if (missingAssets.length > 0) {
      const aIns = await client.query(
        `INSERT INTO public.question_assets (
           question_id, option_id, source_pdf_id, storage_bucket, storage_path,
           original_filename, mime_type, size_bytes, asset_type,
           page_number, display_order, caption, width, height, uploaded_by_account_id
         )
         SELECT t.qid, NULL::uuid, $1::uuid, NULL::text, NULL::text,
                t.fname, t.mtype, t.sz, 'diagram',
                t.pg, 0, t.cap, t.w, t.h, $2::uuid
         FROM unnest($3::uuid[], $4::text[], $5::text[], $6::bigint[], $7::integer[], $8::text[], $9::integer[], $10::integer[])
           AS t(qid, fname, mtype, sz, pg, cap, w, h)
         RETURNING id, question_id, original_filename`,
        [
          sourcePdfId,
          accountId,
          missingAssets.map((a) => a.qid),
          missingAssets.map((a) => a.filename),
          missingAssets.map((a) => a.mimeType),
          missingAssets.map((a) => a.buffer.length),
          missingAssets.map((a) => a.pageNumber),
          missingAssets.map((a) => a.caption),
          missingAssets.map((a) => a.width),
          missingAssets.map((a) => a.height),
        ]
      );

      const bufByKey = new Map(missingAssets.map((a) => [`${a.qid}:${a.filename}`, a]));
      const blobIds: string[] = [];
      const blobBufs: Buffer[] = [];
      const blobMimes: string[] = [];
      for (const r of aIns.rows) {
        const meta = bufByKey.get(`${r.question_id}:${r.original_filename}`);
        if (meta) {
          blobIds.push(String(r.id));
          blobBufs.push(meta.buffer);
          blobMimes.push(meta.mimeType);
        }
      }

      if (blobIds.length > 0) {
        await client.query(
          `INSERT INTO public.question_asset_blobs (asset_id, content_bytea, mime_type)
           SELECT t.aid, t.bytes, t.mtype
           FROM unnest($1::uuid[], $2::bytea[], $3::text[]) AS t(aid, bytes, mtype)
           ON CONFLICT (asset_id) DO NOTHING`,
          [blobIds, blobBufs, blobMimes]
        );
      }

      await client.query(
        `UPDATE public.questions
         SET has_diagram = true, diagram_count = GREATEST(COALESCE(diagram_count, 0), 1)
         WHERE id = ANY($1::uuid[]) AND (COALESCE(has_diagram, false) = false OR COALESCE(diagram_count, 0) < 1)`,
        [missingAssets.map((a) => a.qid)]
      );
    }
  }

  return { inserted, duplicates, flagged };
}

let inProcessSyncPromise: Promise<{ imported: number; totalInDb: number; skipped: boolean }> | null = null;
let lastPcmImportError: string | null = null;

export function getPcmImportRuntimeState(): { lastError: string | null } {
  return { lastError: lastPcmImportError };
}

/**
 * Idempotently imports all 600 classified MCQs + 72 chapters + lossless PNG cards from
 * public/assets/aistudio/MHT_CET_2026_PCM_Question_Bank_2cbf6732.pdf on server startup.
 * Uses bulk SQL batches + PgBouncer-safe stale-lease claim on question_bank_sources.
 */
let pcmImportVerifiedCount = 0;

export function ensureMhtCet2026PcmBankImported(
  pool: Pool
): Promise<{ imported: number; totalInDb: number; skipped: boolean }> {
  if (pcmImportVerifiedCount >= 600) {
    return Promise.resolve({ imported: 0, totalInDb: pcmImportVerifiedCount, skipped: true });
  }
  if (!inProcessSyncPromise) {
    inProcessSyncPromise = runMhtCet2026PcmImport(pool).catch((err) => {
      lastPcmImportError = err instanceof Error ? err.message : String(err);
      inProcessSyncPromise = null;
      throw err;
    });
  }
  return inProcessSyncPromise;
}

async function runMhtCet2026PcmImport(
  pool: Pool
): Promise<{ imported: number; totalInDb: number; skipped: boolean }> {
  const absPath = path.resolve(process.cwd(), MHT_CET_2026_PCM_REL_PATH);
  if (!fs.existsSync(absPath)) {
    return { imported: 0, totalInDb: 0, skipped: true };
  }

  lastPcmImportError = null;
  await ensureExamsTestsSchema(pool);
  await ensureQuestionBankImportSchema(pool);

  const pdfBuffer = fs.readFileSync(absPath);
  const contentHash = crypto.createHash('sha256').update(pdfBuffer).digest('hex');

  // Fast-path check before parsing PDF: if already completed with all 600 questions & 600 assets, skip immediately
  const fastCheck = await pool.query(
    `SELECT s.id, s.status, s.updated_at,
            (SELECT count(*)::int FROM public.questions q WHERE q.source_pdf_id = s.id AND q.source_bank_question_id IS NULL) AS q_cnt,
            (SELECT count(DISTINCT qa.question_id)::int FROM public.question_assets qa WHERE qa.source_pdf_id = s.id) AS asset_cnt
     FROM public.question_bank_sources s
     WHERE s.content_hash = $1
     LIMIT 1`,
    [contentHash]
  );
  const existingFast = fastCheck.rows[0];
  if (
    existingFast &&
    existingFast.status === 'completed' &&
    Number(existingFast.q_cnt || 0) >= 600 &&
    Number(existingFast.asset_cnt || 0) >= 600
  ) {
    pcmImportVerifiedCount = Number(existingFast.q_cnt);
    return { imported: 0, totalInDb: pcmImportVerifiedCount, skipped: true };
  }

  // PgBouncer-safe stale-lease claim: if another live worker updated this source within last 60s, skip this turn
  if (existingFast && existingFast.status === 'processing') {
    const claimRes = await pool.query(
      `UPDATE public.question_bank_sources
       SET updated_at = now()
       WHERE id = $1
         AND (status <> 'processing' OR updated_at < now() - interval '60 seconds')
       RETURNING id`,
      [existingFast.id]
    );
    if (!claimRes.rows[0]) {
      return { imported: 0, totalInDb: Number(existingFast.q_cnt || 0), skipped: true };
    }
  }

  console.log('[EduVista PCM Bank] Parsing & bulk-importing MHT-CET 2026 PCM Question Bank (600 questions)...');
  const parsed = await parseClassifiedPcmCardPdf(pdfBuffer);
  if (parsed.questions.length === 0) {
    throw new Error('Classified PCM parser extracted 0 questions from MHT_CET_2026_PCM_Question_Bank.');
  }

  const qCols = await getQuizSchemaInfo(pool);
  const extraCols = await getExtraQuestionCols(pool);

  // Ensure question_bank_sources row exists cleanly
  const srcIns = await pool.query(
    `INSERT INTO public.question_bank_sources (
       content_hash, filename, mime_type, size_bytes, total_pages,
       exam_name, subject_name, standard, parser_format, extraction_method,
       status, total_chapters, total_detected, total_batches,
       warnings_json, started_at, updated_at
     ) VALUES ($1,$2,'application/pdf',$3,$4,'MHT-CET','PCM','11-12','classified_pcm_cards','pdfjs_deterministic','processing',$5,$6,1,$7::jsonb,now(),now())
     ON CONFLICT (content_hash) DO UPDATE
       SET status = 'processing',
           parser_format = 'classified_pcm_cards',
           total_chapters = EXCLUDED.total_chapters,
           total_detected = EXCLUDED.total_detected,
           updated_at = now()
     RETURNING id`,
    [
      contentHash,
      MHT_CET_2026_PCM_FILENAME,
      pdfBuffer.length,
      parsed.total_pages,
      parsed.chapters.length,
      parsed.questions.length,
      JSON.stringify(parsed.warnings),
    ]
  );
  const sourceId = String(srcIns.rows[0].id);

  // Insert/sync in bulk transactional chunks of 50 questions (only 12 chunks for 600 questions!)
  const CHUNK_SIZE = 50;
  let totalInserted = 0;
  let totalFlagged = 0;
  const totalChunks = Math.ceil(parsed.questions.length / CHUNK_SIZE);

  for (let i = 0; i < totalChunks; i++) {
    const slice = parsed.questions.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
    const tx = await pool.connect();
    try {
      await tx.query('BEGIN');
      const res = await insertClassifiedQuestionBatch(tx, qCols, extraCols, slice, sourceId, null);
      totalInserted += res.inserted;
      totalFlagged += res.flagged;

      const firstQ = slice[0];
      await tx.query(
        `INSERT INTO public.question_bank_import_batches (
           source_pdf_id, batch_index, chapter_number, chapter_name,
           subject_name, standard, status, payload_json,
           total_questions, inserted_count, duplicate_count, flagged_count, attempts, processed_at
         ) VALUES ($1,$2,$3,$4,$5,'11-12','completed','[]'::jsonb,$6,$7,$8,$9,1,now())
         ON CONFLICT (source_pdf_id, batch_index) DO UPDATE
         SET status = 'completed',
             inserted_count = EXCLUDED.inserted_count,
             duplicate_count = EXCLUDED.duplicate_count,
             flagged_count = EXCLUDED.flagged_count,
             processed_at = now()`,
        [
          sourceId,
          i,
          firstQ.chapter_number,
          slice.length === 1 ? firstQ.chapter_name : `${firstQ.subject_name} Batch ${i + 1}`,
          firstQ.subject_name,
          slice.length,
          res.inserted,
          res.duplicates,
          res.flagged,
        ]
      );
      await tx.query(
        `UPDATE public.question_bank_sources SET updated_at = now(), completed_batches = $1, total_batches = $2 WHERE id = $3`,
        [i + 1, totalChunks, sourceId]
      );
      await tx.query('COMMIT');
    } catch (err) {
      await tx.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      tx.release();
    }
  }

  const countsRes = await pool.query(
    `SELECT
       COUNT(*)::int AS total_cnt,
       COUNT(*) FILTER (WHERE is_flagged = true)::int AS flag_cnt,
       COUNT(*) FILTER (WHERE correct_option_label IS NULL)::int AS miss_key_cnt
     FROM public.questions
     WHERE source_pdf_id = $1 AND source_bank_question_id IS NULL`,
    [sourceId]
  );
  const totalInDb = Number(countsRes.rows[0]?.total_cnt || 0);
  const flagInDb = Number(countsRes.rows[0]?.flag_cnt || 0);
  const missInDb = Number(countsRes.rows[0]?.miss_key_cnt || 0);

  await pool.query(
    `UPDATE public.question_bank_sources
     SET status = 'completed',
         parser_format = 'classified_pcm_cards',
         total_chapters = $1,
         total_detected = $2,
         total_imported = $3,
         total_flagged = $4,
         total_batches = $5,
         completed_batches = $5,
         failed_batches = 0,
         progress_percent = 100,
         questions_with_diagrams = $3,
         questions_without_diagrams = 0,
         missing_answer_keys = $6,
         review_status = 'completed',
         completed_at = COALESCE(completed_at, now()),
         updated_at = now()
     WHERE id = $7`,
    [parsed.chapters.length, parsed.questions.length, totalInDb, flagInDb, totalChunks, missInDb, sourceId]
  );

  console.log(
    `[EduVista PCM Bank] Completed import: ${totalInDb} questions (${totalInserted} newly inserted), ${parsed.chapters.length} chapters, ${flagInDb} flagged (${totalFlagged} in run).`
  );
  return { imported: totalInserted, totalInDb, skipped: false };
}
