import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { Pool } from 'pg';
import { ensureOnlinePyqSchema, OFFICIAL_ONLINE_PORTALS } from './online-pyq-schema.js';
import { parseQuestionBankPdf } from './pdf-question-parser.js';
import {
  auditAndCorrectQuestionWithAI,
  extractQuestionsFromPdfWithVision,
  isAiPipelineConfigured,
} from './ai-question-pipeline.js';
import { getQuizSchemaInfo } from './quiz-schema.js';
import { getQuestionFkColumns, resolveAndEnsureChapterHierarchy } from './chapter-link.js';
import { computeStemHash, validateQuestionQuality } from './question-quality.js';
import { uploadPdfToSupabaseStorage } from './storage.js';

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    if (p[0] === 10 || p[0] === 127 || p[0] === 0) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    return low === '::1' || low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80') || low.startsWith('::ffff:127.');
  }
  return true;
}

export async function assertSafeHttpsUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Only public HTTPS URLs are permitted.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local or private hostnames are not permitted.');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Private IP addresses are not permitted.');
    return parsed;
  }
  const resolved = await dns.lookup(host, { all: true });
  if (!resolved.length || resolved.some((r) => isPrivateIp(r.address))) {
    throw new Error('Host does not resolve to a public IP address.');
  }
  return parsed;
}

export interface SafeFetchResult {
  ok: boolean;
  status: number;
  finalUrl: string;
  contentType: string;
  buffer?: Buffer;
  accessStatus: 'accessible' | 'auth_required' | 'blocked_403' | 'unavailable';
  errorMessage?: string;
}

const CAPTCHA_OR_LOGIN_RE = /(?:captcha|cloudflare|access denied|sign in required|candidate login|enter application number|please log ?in)/i;

/**
 * Fetches a public HTTPS resource safely with SSRF validation on every redirect hop.
 * Never bypasses login, CAPTCHA, or anti-bot restrictions (reports them honestly).
 */
export async function safeFetchPublicHttps(
  initialUrl: string,
  opts: { maxBytes?: number; timeoutMs?: number; acceptPdf?: boolean } = {}
): Promise<SafeFetchResult> {
  const maxBytes = opts.maxBytes ?? 20 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 25_000;
  let currentUrl = initialUrl;

  for (let hop = 0; hop < 5; hop++) {
    let parsed: URL;
    try {
      parsed = await assertSafeHttpsUrl(currentUrl);
    } catch (err) {
      return {
        ok: false,
        status: 0,
        finalUrl: currentUrl,
        contentType: '',
        accessStatus: 'unavailable',
        errorMessage: err instanceof Error ? err.message : 'Blocked unsafe URL.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let resp: Response;
    try {
      resp = await fetch(parsed.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'EduVistaAcademicImporter/1.0 (Official Public Archive Reader)',
          Accept: opts.acceptPdf ? 'application/pdf,*/*;q=0.8' : 'text/html,application/pdf,*/*;q=0.8',
        },
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        ok: false,
        status: 0,
        finalUrl: parsed.toString(),
        contentType: '',
        accessStatus: 'unavailable',
        errorMessage: isAbort ? 'Request timed out while contacting the official portal.' : (err instanceof Error ? err.message : 'Network error.'),
      };
    }

    if (resp.status >= 300 && resp.status < 400) {
      clearTimeout(timer);
      const loc = resp.headers.get('location');
      if (!loc) {
        return {
          ok: false,
          status: resp.status,
          finalUrl: parsed.toString(),
          contentType: '',
          accessStatus: 'unavailable',
          errorMessage: 'Redirect returned without destination.',
        };
      }
      currentUrl = new URL(loc, parsed).toString();
      continue;
    }

    if (resp.status === 401) {
      clearTimeout(timer);
      return {
        ok: false,
        status: 401,
        finalUrl: parsed.toString(),
        contentType: resp.headers.get('content-type') || '',
        accessStatus: 'auth_required',
        errorMessage: 'This official paper requires authorized candidate login. EduVista does not bypass authentication.',
      };
    }
    if (resp.status === 403) {
      clearTimeout(timer);
      return {
        ok: false,
        status: 403,
        finalUrl: parsed.toString(),
        contentType: resp.headers.get('content-type') || '',
        accessStatus: 'blocked_403',
        errorMessage: 'The remote portal restricts automated requests (HTTP 403). Use authorized manual upload or a direct public PDF URL.',
      };
    }
    if (!resp.ok) {
      clearTimeout(timer);
      return {
        ok: false,
        status: resp.status,
        finalUrl: parsed.toString(),
        contentType: resp.headers.get('content-type') || '',
        accessStatus: 'unavailable',
        errorMessage: `Remote server returned HTTP ${resp.status}.`,
      };
    }

    // Stream body safely with hard byte ceiling
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      if (!resp.body) {
        clearTimeout(timer);
        return {
          ok: false,
          status: resp.status,
          finalUrl: parsed.toString(),
          contentType: resp.headers.get('content-type') || '',
          accessStatus: 'unavailable',
          errorMessage: 'Remote server returned an empty body.',
        };
      }
      const reader = resp.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          clearTimeout(timer);
          return {
            ok: false,
            status: resp.status,
            finalUrl: parsed.toString(),
            contentType: resp.headers.get('content-type') || '',
            accessStatus: 'unavailable',
            errorMessage: `File exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.`,
          };
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      clearTimeout(timer);
    }

    const buffer = Buffer.concat(chunks);
    const contentType = (resp.headers.get('content-type') || '').toLowerCase();

    if (contentType.includes('text/html')) {
      const headSample = buffer.subarray(0, 6000).toString('utf8');
      if (headSample.length < 4500 && CAPTCHA_OR_LOGIN_RE.test(headSample)) {
        return {
          ok: false,
          status: resp.status,
          finalUrl: parsed.toString(),
          contentType,
          accessStatus: 'auth_required',
          errorMessage: 'This page appears to require login or CAPTCHA verification. EduVista does not bypass access protections.',
        };
      }
    }

    return {
      ok: true,
      status: resp.status,
      finalUrl: parsed.toString(),
      contentType,
      buffer,
      accessStatus: 'accessible',
    };
  }

  return {
    ok: false,
    status: 0,
    finalUrl: currentUrl,
    contentType: '',
    accessStatus: 'unavailable',
    errorMessage: 'Too many redirects.',
  };
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

function inferExamMetaFromLink(url: string, label: string, defaultExam: string) {
  const combined = `${label} ${url}`;
  const yearMatch = combined.match(/\b(200[5-9]|201\d|202\d)\b/);
  const examYear = yearMatch ? Number.parseInt(yearMatch[1], 10) : null;

  let paperLabel: string | null = null;
  if (/(?:paper[\s_-]*1|_1\.pdf\b|p1)/i.test(combined)) paperLabel = 'Paper 1';
  else if (/(?:paper[\s_-]*2|_2\.pdf\b|p2)/i.test(combined)) paperLabel = 'Paper 2';

  let examShift: string | null = null;
  const shiftMatch = combined.match(/shift[\s_-]*([12]|i{1,2})/i);
  if (shiftMatch) {
    examShift = `Shift ${shiftMatch[1].toUpperCase() === 'II' ? '2' : shiftMatch[1].toUpperCase() === 'I' ? '1' : shiftMatch[1]}`;
  }

  let docType: 'question_paper' | 'answer_key' | 'notice' | 'unknown' = 'unknown';
  if (/answer[\s_-]*key|final[\s_-]*key|_key|sol(?:ution)?/i.test(combined)) {
    docType = 'answer_key';
  } else if (/past_qps|question[\s_-]*paper|\bqp\b|paper[\s_-]*[12]|_[12]\.pdf\b|exam[\s_-]*paper|pyq/i.test(combined)) {
    docType = 'question_paper';
  } else if (/notice|circular|manual|recruitment|tender|notification|apaar|digilocker|driver|osd|legal/i.test(combined)) {
    docType = 'notice';
  } else if (defaultExam === 'JEE Advanced' && /\.pdf$/i.test(url)) {
    docType = 'question_paper';
  }

  const filename = url.split('/').pop()?.split('?')[0] || 'document.pdf';
  const cleanTitle = (label && label.length >= 3 ? label : filename).slice(0, 180);

  return { examYear, paperLabel, examShift, docType, title: cleanTitle };
}

/**
 * Scans a permitted public archive HTML page and records discovered PDF links
 * into public.online_pyq_discovered_docs (NEVER treating a link as imported!).
 */
async function upsertPortalStatus(
  pool: Pool,
  params: {
    archiveUrl: string;
    examName: string;
    authorityName: string;
    accessStatus: 'accessible' | 'auth_required' | 'blocked_403' | 'unavailable';
    message: string;
    discoveredCount: number;
  }
): Promise<void> {
  const matched = OFFICIAL_ONLINE_PORTALS.find(
    (p) => p.url.replace(/\/+$/, '').toLowerCase() === params.archiveUrl.replace(/\/+$/, '').toLowerCase()
  );
  if (!matched) return;
  await pool
    .query(
      `INSERT INTO public.online_pyq_portal_status (
         portal_key, archive_url, exam_name, authority_name, access_status,
         last_message, last_discovered_count, last_scanned_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,now(),now())
       ON CONFLICT (portal_key) DO UPDATE SET
         access_status = EXCLUDED.access_status,
         last_message = EXCLUDED.last_message,
         last_discovered_count = EXCLUDED.last_discovered_count,
         last_scanned_at = now(),
         updated_at = now()`,
      [matched.key, matched.url, matched.exam_name, matched.authority_name, params.accessStatus, params.message, params.discoveredCount]
    )
    .catch(() => {});
}

export async function scanOfficialArchivePage(
  pool: Pool,
  params: { archiveUrl: string; examName: string; authorityName: string }
): Promise<{
  ok: boolean;
  archiveUrl: string;
  accessStatus: string;
  discoveredCount: number;
  questionPapersCount: number;
  answerKeysCount: number;
  message: string;
}> {
  await ensureOnlinePyqSchema(pool);
  const fetchRes = await safeFetchPublicHttps(params.archiveUrl, { maxBytes: 2 * 1024 * 1024, timeoutMs: 15_000 });

  if (!fetchRes.ok || !fetchRes.buffer) {
    const message = fetchRes.errorMessage || 'Could not reach archive page.';
    await upsertPortalStatus(pool, {
      archiveUrl: params.archiveUrl,
      examName: params.examName,
      authorityName: params.authorityName,
      accessStatus: fetchRes.accessStatus,
      message,
      discoveredCount: 0,
    });
    return {
      ok: false,
      archiveUrl: params.archiveUrl,
      accessStatus: fetchRes.accessStatus,
      discoveredCount: 0,
      questionPapersCount: 0,
      answerKeysCount: 0,
      message,
    };
  }

  // If the pasted URL is itself a direct PDF!
  if (fetchRes.contentType.includes('application/pdf') || fetchRes.buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    const meta = inferExamMetaFromLink(fetchRes.finalUrl, fetchRes.finalUrl.split('/').pop() || 'Official Paper.pdf', params.examName);
    await pool.query(
      `INSERT INTO public.online_pyq_discovered_docs (
         exam_name, authority_name, archive_url, document_url, title, doc_type,
         exam_year, paper_label, exam_shift, access_status, import_status, reuse_status, last_scanned_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'accessible','discovered','official_archive',now())
       ON CONFLICT (document_url) DO UPDATE SET
         access_status = 'accessible',
         last_scanned_at = now(),
         updated_at = now()`,
      [
        params.examName,
        params.authorityName,
        params.archiveUrl,
        fetchRes.finalUrl,
        meta.title,
        meta.docType === 'notice' ? 'question_paper' : meta.docType,
        meta.examYear,
        meta.paperLabel,
        meta.examShift,
      ]
    );
    return {
      ok: true,
      archiveUrl: fetchRes.finalUrl,
      accessStatus: 'accessible',
      discoveredCount: 1,
      questionPapersCount: meta.docType === 'answer_key' ? 0 : 1,
      answerKeysCount: meta.docType === 'answer_key' ? 1 : 0,
      message: 'Direct public PDF detected and added to the import queue.',
    };
  }

  const html = fetchRes.buffer.toString('utf8');
  const linkRe = /<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const seen = new Set<string>();
  const discovered: Array<{
    url: string;
    title: string;
    docType: 'question_paper' | 'answer_key' | 'notice' | 'unknown';
    examYear: number | null;
    paperLabel: string | null;
    examShift: string | null;
  }> = [];

  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null) {
    const rawHref = (m[1] || '').trim();
    if (!rawHref || /^(javascript:|mailto:|tel:)/i.test(rawHref)) continue;
    let absUrl: string;
    try {
      absUrl = new URL(rawHref, fetchRes.finalUrl).toString();
    } catch {
      continue;
    }
    if (!absUrl.startsWith('https://')) continue;
    if (!/\.pdf(\?.*)?$/i.test(absUrl)) continue;
    if (seen.has(absUrl)) continue;
    seen.add(absUrl);

    const text = stripTags(m[2] || '');
    const meta = inferExamMetaFromLink(absUrl, text, params.examName);
    discovered.push({ url: absUrl, ...meta });
    if (discovered.length >= 250) break;
  }

  let qPapers = 0;
  let aKeys = 0;
  for (const item of discovered) {
    if (item.docType === 'question_paper') qPapers++;
    if (item.docType === 'answer_key') aKeys++;
    await pool.query(
      `INSERT INTO public.online_pyq_discovered_docs (
         exam_name, authority_name, archive_url, document_url, title, doc_type,
         exam_year, paper_label, exam_shift, access_status, import_status, reuse_status, last_scanned_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'accessible','discovered','official_archive',now())
       ON CONFLICT (document_url) DO UPDATE SET
         access_status = 'accessible',
         title = EXCLUDED.title,
         doc_type = EXCLUDED.doc_type,
         exam_year = COALESCE(EXCLUDED.exam_year, online_pyq_discovered_docs.exam_year),
         paper_label = COALESCE(EXCLUDED.paper_label, online_pyq_discovered_docs.paper_label),
         exam_shift = COALESCE(EXCLUDED.exam_shift, online_pyq_discovered_docs.exam_shift),
         last_scanned_at = now(),
         updated_at = now()`,
      [
        params.examName,
        params.authorityName,
        params.archiveUrl,
        item.url,
        item.title,
        item.docType,
        item.examYear,
        item.paperLabel,
        item.examShift,
      ]
    );
  }

  const message =
    discovered.length > 0
      ? `Discovered ${discovered.length} public PDF link(s) (${qPapers} question papers, ${aKeys} answer keys).`
      : 'Archive page loaded, but no direct public PDF links were found.';

  await upsertPortalStatus(pool, {
    archiveUrl: params.archiveUrl,
    examName: params.examName,
    authorityName: params.authorityName,
    accessStatus: 'accessible',
    message,
    discoveredCount: discovered.length,
  });

  return {
    ok: true,
    archiveUrl: fetchRes.finalUrl,
    accessStatus: 'accessible',
    discoveredCount: discovered.length,
    questionPapersCount: qPapers,
    answerKeysCount: aKeys,
    message,
  };
}

export interface ImportDocOptions {
  useVisionOcr?: boolean;
  generateAiSolutions?: boolean;
  maxQuestionsPerDoc?: number;
  subjectFallback?: string;
}

/**
 * Downloads ONE public official PDF directly on the server, uploads to Supabase Storage,
 * extracts text/questions via unpdf (with Gemini Vision OCR fallback for scanned PDFs),
 * validates, deduplicates, and inserts into the existing EduVista Question Bank as pending_review.
 */
export async function importSingleDiscoveredDoc(
  pool: Pool,
  docId: string,
  accountId: string | null,
  options: ImportDocOptions = {}
): Promise<{
  ok: boolean;
  extracted: number;
  verified: number;
  duplicates: number;
  flagged: number;
  error?: string;
}> {
  await ensureOnlinePyqSchema(pool);
  const docRes = await pool.query(`SELECT * FROM public.online_pyq_discovered_docs WHERE id = $1`, [docId]);
  const doc = docRes.rows[0];
  if (!doc) return { ok: false, extracted: 0, verified: 0, duplicates: 0, flagged: 0, error: 'Document not found.' };

  await pool.query(
    `UPDATE public.online_pyq_discovered_docs SET import_status = 'processing', error_message = NULL, updated_at = now() WHERE id = $1`,
    [docId]
  );

  // 1. Download PDF directly from official source URL
  const pdfFetch = await safeFetchPublicHttps(String(doc.document_url), {
    maxBytes: 20 * 1024 * 1024,
    timeoutMs: 35_000,
    acceptPdf: true,
  });

  if (!pdfFetch.ok || !pdfFetch.buffer) {
    await pool.query(
      `UPDATE public.online_pyq_discovered_docs SET access_status = $1, import_status = 'failed', error_message = $2, updated_at = now() WHERE id = $3`,
      [pdfFetch.accessStatus, pdfFetch.errorMessage || 'Download failed.', docId]
    );
    return { ok: false, extracted: 0, verified: 0, duplicates: 0, flagged: 0, error: pdfFetch.errorMessage };
  }

  const pdfBuffer = pdfFetch.buffer;
  const isPdfMagic = pdfBuffer.subarray(0, 5).toString('ascii') === '%PDF-';
  if (!isPdfMagic) {
    const err = 'Downloaded file is not a valid PDF (it may be an HTML login or error page).';
    await pool.query(
      `UPDATE public.online_pyq_discovered_docs SET import_status = 'failed', error_message = $1, updated_at = now() WHERE id = $2`,
      [err, docId]
    );
    return { ok: false, extracted: 0, verified: 0, duplicates: 0, flagged: 0, error: err };
  }

  const sha256 = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
  const safeFilename = String(doc.document_url).split('/').pop()?.split('?')[0] || 'official_paper.pdf';

  // 2. Store source document in Supabase Storage
  const storageRes = await uploadPdfToSupabaseStorage({
    contentHash: sha256,
    filename: safeFilename,
    buffer: pdfBuffer,
  });

  const maxQuestions = Math.min(Math.max(Number(options.maxQuestionsPerDoc || 200), 10), 250);
  const subjectFallback = options.subjectFallback || 'Physics';

  // 3. Deterministic digital PDF text extraction first (reusing EduVista's unpdf parser)
  let totalPages = 0;
  let method = 'online_pdf_text';
  let extractedItems: Array<{
    stem: string;
    question_type: string;
    subject_name: string;
    chapter_name: string;
    topic: string;
    difficulty: 'easy' | 'medium' | 'hard';
    original_question_number: number | null;
    page_number: number | null;
    options: Array<{ label: string; text: string }>;
    correct_label: string | null;
    explanation: string;
    has_diagram: boolean;
    is_flagged: boolean;
    flag_reason: string | null;
  }> = [];

  try {
    const parsedPdf = await parseQuestionBankPdf(pdfBuffer, {
      exam_name: String(doc.exam_name),
      subject_name: subjectFallback,
      standard: '12',
    });
    totalPages = parsedPdf.total_pages || 0;
    extractedItems = parsedPdf.questions.slice(0, maxQuestions).map((q) => ({
      stem: q.question_text,
      question_type: 'single_mcq',
      subject_name: q.subject_name || subjectFallback,
      chapter_name: q.chapter_name || 'General',
      topic: q.topic || '',
      difficulty: q.difficulty_label === 'unclassified' ? 'medium' : q.difficulty_label,
      original_question_number: q.original_question_number ?? null,
      page_number: q.source_page_number ?? null,
      options: q.options.map((o) => ({ label: o.label, text: o.text })),
      correct_label: q.correct_option_label,
      explanation: q.explanation || '',
      has_diagram: Boolean(q.image_asset),
      is_flagged: q.is_flagged,
      flag_reason: q.flag_reason,
    }));
  } catch {
    // Fall through cleanly to Vision OCR fallback if enabled
  }

  // 4. Scanned PDF or 0 digital questions -> Gemini Vision OCR directly on server
  if (extractedItems.length === 0 && options.useVisionOcr !== false && isAiPipelineConfigured() && pdfBuffer.length <= 12 * 1024 * 1024) {
    try {
      const vision = await extractQuestionsFromPdfWithVision({
        base64Data: pdfBuffer.toString('base64'),
        mimeType: 'application/pdf',
        examName: String(doc.exam_name),
        defaultSubject: subjectFallback,
      });
      method = 'online_gemini_vision_ocr';
      extractedItems = vision.questions.slice(0, maxQuestions).map((q) => ({
        stem: q.stem,
        question_type: q.question_type || 'single_mcq',
        subject_name: q.subject_name || subjectFallback,
        chapter_name: q.chapter_name || 'General',
        topic: q.topic || '',
        difficulty: q.difficulty || 'medium',
        original_question_number: q.original_question_number ?? null,
        page_number: 1,
        options: q.options.map((o) => ({ label: o.label.toUpperCase(), text: o.text })),
        correct_label: q.answer_label_if_printed ? q.answer_label_if_printed.toUpperCase() : null,
        explanation: '',
        has_diagram: Boolean(q.has_diagram),
        is_flagged: Boolean(q.needs_review || q.has_diagram || !q.answer_label_if_printed),
        flag_reason: [
          q.review_reason,
          q.has_diagram ? `Diagram detected (${q.diagram_caption || 'attach cropped PDF diagram'}).` : '',
          !q.answer_label_if_printed ? 'Answer key not printed in PDF — verify against official final key.' : '',
        ].filter(Boolean).join(' | ') || null,
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Vision OCR extraction failed.';
      await pool.query(
        `UPDATE public.online_pyq_discovered_docs SET import_status = 'failed', storage_bucket = $1, storage_path = $2, content_sha256 = $3, error_message = $4, updated_at = now() WHERE id = $5`,
        [storageRes.bucket, storageRes.path, sha256, msg, docId]
      );
      return { ok: false, extracted: 0, verified: 0, duplicates: 0, flagged: 0, error: msg };
    }
  }

  if (extractedItems.length === 0) {
    const msg = 'No structured questions could be extracted automatically (may be a scanned PDF >12 MB or a notice/answer-key file).';
    await pool.query(
      `UPDATE public.online_pyq_discovered_docs SET import_status = 'failed', storage_bucket = $1, storage_path = $2, content_sha256 = $3, total_pages = $4, error_message = $5, updated_at = now() WHERE id = $6`,
      [storageRes.bucket, storageRes.path, sha256, totalPages, msg, docId]
    );
    return { ok: false, extracted: 0, verified: 0, duplicates: 0, flagged: 0, error: msg };
  }

  // 5. Persist source record + questions transactionally (reusing existing Question Bank!)
  const qCols = await getQuizSchemaInfo(pool);
  const fkCols = await getQuestionFkColumns(pool);

  let inserted = 0;
  let verified = 0;
  let duplicates = 0;
  let flagged = 0;
  let sourcePdfId: string;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const srcIns = await client.query(
      `INSERT INTO public.question_bank_sources (
         filename, exam_name, subject_name, standard, status, total_pages, total_detected,
         extraction_method, storage_bucket, storage_path, source_authority, source_url,
         exam_year, exam_shift, paper_code, reuse_status, is_pyq, created_by_account_id
       ) VALUES ($1,$2,$3,'12','review_required',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'official_archive',true,$14)
       RETURNING id`,
      [
        safeFilename.slice(0, 200),
        String(doc.exam_name),
        subjectFallback,
        totalPages,
        extractedItems.length,
        method,
        storageRes.bucket,
        storageRes.path,
        String(doc.authority_name),
        String(doc.document_url),
        doc.exam_year ?? null,
        doc.exam_shift ?? null,
        doc.paper_label ?? null,
        accountId,
      ]
    );
    sourcePdfId = String(srcIns.rows[0].id);

    for (const item of extractedItems) {
      const fingerprint = crypto.createHash('sha256').update(computeStemHash(item.stem)).digest('hex').slice(0, 32);
      const qc = validateQuestionQuality({
        stem: item.stem,
        question_type: item.question_type,
        subject_name: item.subject_name,
        chapter_name: item.chapter_name,
        options: item.options.map((o) => ({ label: o.label, text: o.text, is_correct: item.correct_label === o.label })),
        correct_option_label: item.correct_label,
        explanation: item.explanation,
        has_diagram: item.has_diagram,
        is_ai_generated: false,
      });
      const isFlag = Boolean(item.is_flagged || qc.status === 'needs_review');
      const reason = [item.flag_reason, ...qc.issues].filter(Boolean).join(' | ').slice(0, 500) || null;

      const resolved = await resolveAndEnsureChapterHierarchy(client, {
        examName: String(doc.exam_name),
        subjectName: item.subject_name || subjectFallback,
        chapterName: item.chapter_name || 'General',
        standard: '12',
      });

      const cols = [
        qCols.textCol, 'question_type', 'difficulty', 'difficulty_label', 'explanation', 'marks',
        'source_method', 'approval_status', 'exam_name', 'exam_category', 'subject_name', 'standard',
        'chapter_name', 'topic', 'source_pdf_id', 'original_question_number', 'source_page_number',
        'correct_option_label', 'official_answer_label', 'has_diagram', 'is_flagged', 'flag_reason',
        'import_fingerprint', 'created_by_account_id', 'is_pyq', 'source_authority', 'source_url',
        'exam_year', 'exam_shift', 'paper_code', 'reuse_status', 'audit_status', 'practice_published',
      ];
      const vals: unknown[] = [
        item.stem.trim(), item.question_type, item.difficulty, item.difficulty, item.explanation || '', 1,
        method, 'pending_review', String(doc.exam_name), String(doc.exam_name), item.subject_name || subjectFallback, '12',
        item.chapter_name || 'General', item.topic || null, sourcePdfId, item.original_question_number, item.page_number,
        item.correct_label, item.correct_label, item.has_diagram, isFlag, reason,
        fingerprint, accountId, true, String(doc.authority_name), String(doc.document_url),
        doc.exam_year ?? null, doc.exam_shift ?? null, doc.paper_label ?? null, 'official_archive',
        isFlag ? 'needs_review' : 'unaudited', false,
      ];
      if (fkCols.hasCourseId) { cols.push('course_id'); vals.push(resolved.courseId); }
      if (fkCols.hasSubjectId) { cols.push('subject_id'); vals.push(resolved.subjectId); }
      if (fkCols.hasChapterId) { cols.push('chapter_id'); vals.push(resolved.chapterId); }

      const ph = vals.map((_, i) => `$${i + 1}`).join(',');
      const qIns = await client.query(
        `INSERT INTO public.questions (${cols.join(',')}) VALUES (${ph})
         ON CONFLICT (import_fingerprint) WHERE import_fingerprint IS NOT NULL AND source_bank_question_id IS NULL
         DO NOTHING RETURNING id`,
        vals
      );
      if (!qIns.rows[0]) {
        duplicates++;
        continue;
      }
      const qId = String(qIns.rows[0].id);
      inserted++;
      if (isFlag) flagged++;
      else verified++;

      for (let i = 0; i < item.options.length; i++) {
        const opt = item.options[i];
        const oIns = await client.query(
          `INSERT INTO public.question_options (question_id, option_label, option_text, "${qCols.orderCol}")
           VALUES ($1,$2,$3,$4) RETURNING id`,
          [qId, opt.label, opt.text, i + 1]
        );
        if (item.correct_label && opt.label === item.correct_label) {
          await client.query(
            `INSERT INTO public.answer_keys (question_id, option_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
            [qId, oIns.rows[0].id]
          );
        }
      }
    }

    await client.query(
      `UPDATE public.question_bank_sources SET total_imported = $1, total_duplicates = $2, total_flagged = $3 WHERE id = $4`,
      [inserted, duplicates, flagged, sourcePdfId]
    );
    await client.query(
      `UPDATE public.online_pyq_discovered_docs
       SET import_status = 'imported', storage_bucket = $1, storage_path = $2, content_sha256 = $3,
           source_pdf_id = $4, total_pages = $5, extracted_count = $6, verified_count = $7,
           duplicate_count = $8, flagged_count = $9, error_message = NULL, imported_at = now(), updated_at = now()
       WHERE id = $10`,
      [storageRes.bucket, storageRes.path, sha256, sourcePdfId, totalPages, inserted, verified, duplicates, flagged, docId]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    const msg = err instanceof Error ? err.message : 'Database save failed.';
    await pool.query(
      `UPDATE public.online_pyq_discovered_docs SET import_status = 'failed', error_message = $1, updated_at = now() WHERE id = $2`,
      [msg, docId]
    );
    return { ok: false, extracted: 0, verified: 0, duplicates: 0, flagged: 0, error: msg };
  } finally {
    client.release();
  }

  // Optional lightweight AI solution enrichment (capped to 5 per paper to avoid quota spikes)
  if (options.generateAiSolutions && isAiPipelineConfigured() && sourcePdfId) {
    const enrichRes = await pool.query(
      `SELECT id, ${qCols.textCol} AS stem, question_type, exam_name, subject_name, chapter_name, correct_option_label, has_diagram
       FROM public.questions WHERE source_pdf_id = $1 AND length(TRIM(COALESCE(explanation, ''))) < 18 LIMIT 5`,
      [sourcePdfId]
    );
    for (const row of enrichRes.rows) {
      try {
        const optsRes = await pool.query(
          `SELECT option_label AS label, option_text AS text FROM public.question_options WHERE question_id = $1 ORDER BY "${qCols.orderCol}" ASC`,
          [row.id]
        );
        const aiOut = await auditAndCorrectQuestionWithAI({
          id: String(row.id),
          stem: String(row.stem || ''),
          question_type: row.question_type,
          exam_name: row.exam_name,
          subject_name: row.subject_name,
          chapter_name: row.chapter_name,
          options: optsRes.rows.map((o) => ({ label: String(o.label), text: String(o.text) })),
          existing_answer_label: row.correct_option_label,
          has_diagram: Boolean(row.has_diagram),
        });
        await pool.query(
          `UPDATE public.questions
           SET explanation = COALESCE(NULLIF(TRIM(explanation), ''), $1),
               detailed_solution = $2,
               formula_used = $3,
               concept_tested = $4,
               diagram_explanation = $5,
               verified_answer_label = $6,
               ai_confidence = $7,
               audit_status = $8,
               audited_at = now()
           WHERE id = $9`,
          [
            aiOut.ai.short_explanation,
            aiOut.ai.detailed_solution,
            aiOut.ai.formula_used || null,
            aiOut.ai.concept_tested || null,
            aiOut.ai.diagram_explanation || null,
            aiOut.ai.ai_solved_answer,
            Math.round(aiOut.ai.confidence * 100),
            aiOut.final_status,
            row.id,
          ]
        );
      } catch {
        // Non-fatal: keep imported question as pending_review
      }
    }
  }

  return { ok: true, extracted: inserted, verified, duplicates, flagged };
}

// Active in-process worker guard (prevents duplicate concurrent execution of the same job)
const runningJobs = new Set<string>();

/**
 * Background resumable job runner. Respects pause requests between documents
 * and persists exact progress after every document so jobs survive reloads/retries.
 */
export function runOnlineImportJobInBackground(pool: Pool, jobId: string): void {
  if (runningJobs.has(jobId)) return;
  runningJobs.add(jobId);

  (async () => {
    try {
      const jobRes = await pool.query(`SELECT * FROM public.online_pyq_import_jobs WHERE id = $1`, [jobId]);
      const job = jobRes.rows[0];
      if (!job) return;

      const docIds: string[] = Array.isArray(job.doc_ids_json) ? job.doc_ids_json.map(String) : [];
      const opts = (job.options_json && typeof job.options_json === 'object' ? job.options_json : {}) as ImportDocOptions;
      let idx = Number(job.current_index || 0);
      let processed = Number(job.processed_docs || 0);
      let succeeded = Number(job.succeeded_docs || 0);
      let failed = Number(job.failed_docs || 0);
      let extractedQ = Number(job.extracted_questions || 0);
      let verifiedQ = Number(job.verified_questions || 0);
      let dupQ = Number(job.duplicate_questions || 0);
      let reviewQ = Number(job.pending_review_questions || 0);
      const errLog: Array<{ doc_id: string; title: string; error: string }> = Array.isArray(job.error_log_json)
        ? [...job.error_log_json]
        : [];

      await pool.query(
        `UPDATE public.online_pyq_import_jobs SET status = 'running', started_at = COALESCE(started_at, now()), updated_at = now() WHERE id = $1`,
        [jobId]
      );

      while (idx < docIds.length) {
        // Re-check status to honor Pause!
        const check = await pool.query(`SELECT status FROM public.online_pyq_import_jobs WHERE id = $1`, [jobId]);
        if (check.rows[0]?.status === 'paused') {
          break;
        }
        const docId = docIds[idx];
        const titleRes = await pool.query(`SELECT title FROM public.online_pyq_discovered_docs WHERE id = $1`, [docId]);
        const title = String(titleRes.rows[0]?.title || docId);

        await pool.query(
          `UPDATE public.online_pyq_import_jobs SET current_doc_title = $1, current_index = $2, updated_at = now() WHERE id = $3`,
          [title, idx, jobId]
        );

        const outcome = await importSingleDiscoveredDoc(pool, docId, job.created_by_account_id || null, opts);
        processed++;
        if (outcome.ok) {
          succeeded++;
          extractedQ += outcome.extracted;
          verifiedQ += outcome.verified;
          dupQ += outcome.duplicates;
          reviewQ += outcome.flagged;
        } else {
          failed++;
          errLog.push({ doc_id: docId, title, error: outcome.error || 'Import failed' });
        }
        idx++;

        await pool.query(
          `UPDATE public.online_pyq_import_jobs
           SET current_index = $1, processed_docs = $2, succeeded_docs = $3, failed_docs = $4,
               extracted_questions = $5, verified_questions = $6, duplicate_questions = $7,
               pending_review_questions = $8, error_log_json = $9::jsonb, updated_at = now()
           WHERE id = $10`,
          [idx, processed, succeeded, failed, extractedQ, verifiedQ, dupQ, reviewQ, JSON.stringify(errLog.slice(-50)), jobId]
        );
      }

      const postCheck = await pool.query(`SELECT status FROM public.online_pyq_import_jobs WHERE id = $1`, [jobId]);
      if (postCheck.rows[0]?.status !== 'paused') {
        const finalStatus = failed === 0 ? 'completed' : succeeded > 0 ? 'completed_with_errors' : 'failed';
        await pool.query(
          `UPDATE public.online_pyq_import_jobs
           SET status = $1, current_doc_title = NULL, completed_at = now(), updated_at = now()
           WHERE id = $2`,
          [finalStatus, jobId]
        );
      }
    } catch (err) {
      await pool
        .query(
          `UPDATE public.online_pyq_import_jobs SET status = 'failed', current_doc_title = NULL, updated_at = now() WHERE id = $1`,
          [jobId]
        )
        .catch(() => {});
      console.warn('[EduVista Online PYQ Job]', err instanceof Error ? err.message : err);
    } finally {
      runningJobs.delete(jobId);
    }
  })().catch(() => {});
}

export { OFFICIAL_ONLINE_PORTALS };
