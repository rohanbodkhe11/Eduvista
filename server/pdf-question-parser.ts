import crypto from 'crypto';
import { extractText } from 'unpdf';
import { looksLikeClassifiedPcmCardPdf, parseClassifiedPcmCardPdf } from './mhtcet-pcm-2026-importer.js';

export interface ParsedQuestionOption {
  label: 'A' | 'B' | 'C' | 'D';
  text: string;
}

export interface ParsedQuestionImageAsset {
  filename: string;
  mime_type: string;
  width: number;
  height: number;
  page_number: number;
  caption: string;
  buffer?: Buffer;
  base64?: string;
}

export interface ParsedBankQuestion {
  exam_name: string;
  subject_name: string;
  standard: string;
  chapter_number: number | null;
  chapter_name: string;
  original_question_number: number;
  question_code?: string;
  marks?: number;
  source_page_number?: number;
  question_text: string;
  options: ParsedQuestionOption[];
  correct_option_label: 'A' | 'B' | 'C' | 'D' | null;
  explanation: string;
  difficulty_label: 'unclassified' | 'easy' | 'medium' | 'hard';
  topic: string;
  is_flagged: boolean;
  flag_reason: string | null;
  import_fingerprint: string;
  approval_status?: 'approved' | 'pending_review';
  practice_published?: boolean;
  image_asset?: ParsedQuestionImageAsset;
}

export interface ParsedChapterSummary {
  chapter_number: number | null;
  chapter_name: string;
  subject_name: string;
  standard: string;
  question_count: number;
  answer_key_count: number;
  flagged_count: number;
  questions: ParsedBankQuestion[];
}

export interface ParsedQuestionBankPdf {
  parser_format: 'chapter_key' | 'inline_answer' | 'classified_pcm_cards' | 'unknown';
  total_pages: number;
  is_scanned: boolean;
  exam_name: string;
  subject_name: string;
  standard: string;
  chapters: ParsedChapterSummary[];
  questions: ParsedBankQuestion[];
  warnings: string[];
  raw_preview: string;
}

export function normalizeForFingerprint(value: string): string {
  return value
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]+/gu, '')
    .trim();
}

export function buildQuestionFingerprint(params: {
  exam_name: string;
  subject_name: string;
  standard: string;
  chapter_name: string;
  question_text: string;
}): string {
  const payload = [
    normalizeForFingerprint(params.exam_name),
    normalizeForFingerprint(params.subject_name),
    normalizeForFingerprint(params.standard),
    normalizeForFingerprint(params.chapter_name),
    normalizeForFingerprint(params.question_text),
  ].join('|');
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function cleanLine(line: string): string {
  // Normalize non-breaking spaces and trailing whitespace while preserving Unicode math symbols
  return line
    .replace(/\u00A0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function isIsolatedPageNumber(line: string, totalPages: number): boolean {
  if (!/^\d{1,3}$/.test(line)) return false;
  const n = Number(line);
  return n >= 1 && n <= Math.max(totalPages + 2, 200);
}

/**
 * Extracts per-line text from a PDF buffer using PDF.js (unpdf),
 * preserving mathematical symbols, Greek letters, units, and line order.
 */
async function extractPdfLines(buffer: Buffer): Promise<{ lines: string[]; totalPages: number; totalChars: number }> {
  const uint8 = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const result = await extractText(uint8, { mergePages: false });
  const pages = Array.isArray(result.text) ? result.text : [String(result.text || '')];
  const totalPages = result.totalPages || pages.length || 1;
  const lines: string[] = [];
  let totalChars = 0;

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const rawPage = String(pages[pIdx] || '');
    totalChars += rawPage.replace(/\s+/g, '').length;
    const rawLines = rawPage.split(/\r?\n/);
    for (const r of rawLines) {
      const cleaned = cleanLine(r);
      if (!cleaned) continue;
      // Drop isolated page number footers (e.g. "1", "2", ... "20")
      if (isIsolatedPageNumber(cleaned, totalPages)) continue;
      lines.push(cleaned);
    }
  }
  return { lines, totalPages, totalChars };
}

/**
 * Extracts inline options (A) ... (B) ... (C) ... (D) ... from a block of text.
 * Preserves math expressions like (a + b), (1/2), etc. by requiring uppercase (A)-(D).
 */
function parseOptionsFromBlock(block: string): { stem: string; options: ParsedQuestionOption[] } {
  const normalized = block.replace(/\s+/g, ' ').trim();
  // Match option markers (A) .. (D) cleanly, preferring sequential A -> B -> C -> D
  const markerRegex = /(?:^|\s)\(([A-D])\)\s*/g;
  const matches: Array<{ label: 'A' | 'B' | 'C' | 'D'; start: number; contentStart: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = markerRegex.exec(normalized)) !== null) {
    matches.push({
      label: m[1] as 'A' | 'B' | 'C' | 'D',
      start: m.index,
      contentStart: m.index + m[0].length,
    });
  }

  // Find the earliest A, B, C, D strictly ascending sequence
  let seq: Array<{ label: 'A' | 'B' | 'C' | 'D'; start: number; contentStart: number }> = [];
  const order: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];
  for (let i = 0; i < matches.length; i++) {
    if (matches[i].label !== 'A') continue;
    const candidate: typeof seq = [matches[i]];
    let nextIdx = 1;
    for (let j = i + 1; j < matches.length && nextIdx < 4; j++) {
      if (matches[j].label === order[nextIdx]) {
        candidate.push(matches[j]);
        nextIdx++;
      }
    }
    if (candidate.length >= seq.length) {
      seq = candidate;
      if (candidate.length === 4) break;
    }
  }

  if (seq.length === 0) {
    return { stem: normalized, options: [] };
  }

  const stem = normalized.slice(0, seq[0].start).trim();
  const options: ParsedQuestionOption[] = [];
  for (let i = 0; i < seq.length; i++) {
    const end = i + 1 < seq.length ? seq[i + 1].start : normalized.length;
    options.push({
      label: seq[i].label,
      text: normalized.slice(seq[i].contentStart, end).trim(),
    });
  }
  return { stem, options };
}

function parseAnswerKeyMap(text: string): Map<number, 'A' | 'B' | 'C' | 'D'> {
  const map = new Map<number, 'A' | 'B' | 'C' | 'D'>();
  const regex = /(\d{1,3})\s*[-:.]\s*([A-D])\b/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const num = Number(m[1]);
    if (Number.isFinite(num) && num > 0) {
      map.set(num, m[2] as 'A' | 'B' | 'C' | 'D');
    }
  }
  return map;
}

/**
 * Format A parser:
 * "1. Rotational Dynamics"
 * "Q1. <question>"
 * "(A) ... (B) ... (C) ... (D) ..."
 * "Answers: 1-C, 2-D, ..., 20-D"
 */
function parseChapterKeyFormat(
  lines: string[],
  defaults: { exam_name: string; subject_name: string; standard: string }
): { chapters: ParsedChapterSummary[]; warnings: string[] } {
  const warnings: string[] = [];
  const chapters: ParsedChapterSummary[] = [];

  interface RawChapter {
    chapter_number: number;
    chapter_name: string;
    questions: Array<{ num: number; rawLines: string[] }>;
    answerLines: string[];
  }

  let currentChapter: RawChapter | null = null;
  let currentQuestion: { num: number; rawLines: string[] } | null = null;
  let readingAnswers = false;

  const chapterHeaderRe = /^(\d{1,2})\.\s+([A-Za-z][A-Za-z0-9\s,&\-()'’\/:]+)$/;
  const qStartRe = /^Q(\d{1,3})\.\s*(.*)$/;
  const answerStartRe = /^Answers?:\s*(.*)$/i;

  for (const line of lines) {
    // Detect document header lines before Chapter 1
    if (!currentChapter && !chapterHeaderRe.test(line)) {
      continue;
    }

    // Check answer key line
    const ansMatch = line.match(answerStartRe);
    if (ansMatch && currentChapter) {
      currentQuestion = null;
      readingAnswers = true;
      if (ansMatch[1]) currentChapter.answerLines.push(ansMatch[1]);
      continue;
    }

    // Check new chapter header
    const chMatch = line.match(chapterHeaderRe);
    if (chMatch) {
      const num = Number(chMatch[1]);
      const title = chMatch[2].trim();
      // Guard against answer lines like "19. something" — chapter titles don't start with option letters or end with units
      const looksLikeChapter =
        num >= 1 &&
        num <= 40 &&
        title.length >= 3 &&
        title.length <= 90 &&
        !/[=?]/.test(title) &&
        (!currentChapter || num === currentChapter.chapter_number + 1 || readingAnswers);

      if (looksLikeChapter) {
        if (currentChapter) chaptersRawPush(currentChapter);
        currentChapter = {
          chapter_number: num,
          chapter_name: title,
          questions: [],
          answerLines: [],
        };
        currentQuestion = null;
        readingAnswers = false;
        continue;
      }
    }

    if (!currentChapter) continue;

    // Check question start
    const qMatch = line.match(qStartRe);
    if (qMatch) {
      readingAnswers = false;
      const qNum = Number(qMatch[1]);
      currentQuestion = { num: qNum, rawLines: qMatch[2] ? [qMatch[2]] : [] };
      currentChapter.questions.push(currentQuestion);
      continue;
    }

    if (readingAnswers) {
      currentChapter.answerLines.push(line);
      continue;
    }

    if (currentQuestion) {
      currentQuestion.rawLines.push(line);
    }
  }

  function chaptersRawPush(raw: RawChapter) {
    const answerText = raw.answerLines.join(' ');
    const ansMap = parseAnswerKeyMap(answerText);
    const parsedQuestions: ParsedBankQuestion[] = [];
    let flaggedCount = 0;

    for (const rq of raw.questions) {
      const block = rq.rawLines.join(' ');
      const { stem, options } = parseOptionsFromBlock(block);
      const correct = ansMap.get(rq.num) ?? null;

      const flags: string[] = [];
      if (!stem || stem.length < 5) flags.push('Incomplete question text');
      if (options.length !== 4) flags.push(`Found ${options.length} of 4 options`);
      if (options.some((o) => !o.text)) flags.push('Empty option text');
      if (!correct) flags.push('Missing answer key');

      const isFlagged = flags.length > 0;
      if (isFlagged) flaggedCount++;

      const fingerprint = buildQuestionFingerprint({
        exam_name: defaults.exam_name,
        subject_name: defaults.subject_name,
        standard: defaults.standard,
        chapter_name: raw.chapter_name,
        question_text: stem || block,
      });

      parsedQuestions.push({
        exam_name: defaults.exam_name,
        subject_name: defaults.subject_name,
        standard: defaults.standard,
        chapter_number: raw.chapter_number,
        chapter_name: raw.chapter_name,
        original_question_number: rq.num,
        question_text: stem || block,
        options,
        correct_option_label: correct,
        explanation: '', // Never invent explanations
        difficulty_label: 'unclassified',
        topic: '',
        is_flagged: isFlagged,
        flag_reason: isFlagged ? flags.join('; ') : null,
        import_fingerprint: fingerprint,
      });
    }

    if (raw.questions.length !== ansMap.size) {
      warnings.push(
        `Chapter ${raw.chapter_number} (${raw.chapter_name}): extracted ${raw.questions.length} questions and ${ansMap.size} answer keys.`
      );
    }

    chapters.push({
      chapter_number: raw.chapter_number,
      chapter_name: raw.chapter_name,
      subject_name: defaults.subject_name,
      standard: defaults.standard,
      question_count: parsedQuestions.length,
      answer_key_count: ansMap.size,
      flagged_count: flaggedCount,
      questions: parsedQuestions,
    });
  }

  if (currentChapter) chaptersRawPush(currentChapter);

  return { chapters, warnings };
}

/**
 * Format B parser:
 * "Physics: Std. 11"
 * "Units and Measurements"
 * "[Moderate] <question>"
 * "(A) ... (B) ... (C) ... (D) ..."
 * "Answer: (C) — It equals c"
 */
function parseInlineAnswerFormat(
  lines: string[],
  defaults: { exam_name: string; subject_name: string; standard: string }
): { chapters: ParsedChapterSummary[]; warnings: string[] } {
  const warnings: string[] = [];
  const chapterMap = new Map<string, ParsedChapterSummary>();

  let currentSubject = defaults.subject_name;
  let currentStandard = defaults.standard;
  let currentChapter = 'General';
  let currentChapterNum = 0;

  let activeQ: {
    difficulty: 'unclassified' | 'medium' | 'hard';
    rawLines: string[];
    subject: string;
    standard: string;
    chapter: string;
    chapterNum: number;
    numInChapter: number;
  } | null = null;
  const chapterCounter = new Map<string, number>();

  const subjectStdRe = /^(Physics|Chemistry|Mathematics|Biology)\s*:\s*Std\.?\s*(11|12)\b/i;
  const diffStartRe = /^\[(Moderate|Hard|Easy)\]\s*(.*)$/i;
  const inlineAnsRe = /^Answer:\s*\(([A-D])\)(?:\s*[—–-]\s*(.*))?$/i;

  function ensureChapter(subject: string, standard: string, chapterName: string): ParsedChapterSummary {
    const key = `${subject}|${standard}|${chapterName}`;
    let ch = chapterMap.get(key);
    if (!ch) {
      currentChapterNum++;
      ch = {
        chapter_number: currentChapterNum,
        chapter_name: chapterName,
        subject_name: subject,
        standard,
        question_count: 0,
        answer_key_count: 0,
        flagged_count: 0,
        questions: [],
      };
      chapterMap.set(key, ch);
    }
    return ch;
  }

  function flushActive(correct: 'A' | 'B' | 'C' | 'D' | null, explanation: string) {
    if (!activeQ) return;
    const block = activeQ.rawLines.join(' ');
    const { stem, options } = parseOptionsFromBlock(block);
    const flags: string[] = [];
    if (!stem || stem.length < 5) flags.push('Incomplete question text');
    if (options.length !== 4) flags.push(`Found ${options.length} of 4 options`);
    if (options.some((o) => !o.text)) flags.push('Empty option text');
    if (!correct) flags.push('Missing answer key');
    const isFlagged = flags.length > 0;

    const ch = ensureChapter(activeQ.subject, activeQ.standard, activeQ.chapter);
    const fingerprint = buildQuestionFingerprint({
      exam_name: defaults.exam_name,
      subject_name: activeQ.subject,
      standard: activeQ.standard,
      chapter_name: activeQ.chapter,
      question_text: stem || block,
    });

    ch.questions.push({
      exam_name: defaults.exam_name,
      subject_name: activeQ.subject,
      standard: activeQ.standard,
      chapter_number: ch.chapter_number,
      chapter_name: activeQ.chapter,
      original_question_number: activeQ.numInChapter,
      question_text: stem || block,
      options,
      correct_option_label: correct,
      explanation: explanation.trim(),
      difficulty_label: activeQ.difficulty,
      topic: '',
      is_flagged: isFlagged,
      flag_reason: isFlagged ? flags.join('; ') : null,
      import_fingerprint: fingerprint,
    });
    ch.question_count++;
    if (correct) ch.answer_key_count++;
    if (isFlagged) ch.flagged_count++;
    activeQ = null;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Skip document title lines at top
    if (/^MHT-CET\s+PCMB/i.test(line) || /^Std\.\s*11\s+and\s+12/i.test(line)) continue;

    const subMatch = line.match(subjectStdRe);
    if (subMatch) {
      if (activeQ) flushActive(null, '');
      currentSubject = subMatch[1][0].toUpperCase() + subMatch[1].slice(1).toLowerCase();
      currentStandard = subMatch[2];
      continue;
    }

    const ansMatch = line.match(inlineAnsRe);
    if (ansMatch && activeQ) {
      const correct = ansMatch[1].toUpperCase() as 'A' | 'B' | 'C' | 'D';
      const explLines: string[] = [];
      if (ansMatch[2]) explLines.push(ansMatch[2].trim());
      // Occasionally short explanation wraps to next line if it doesn't start a new marker
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        if (
          diffStartRe.test(next) ||
          subjectStdRe.test(next) ||
          inlineAnsRe.test(next) ||
          /^[A-Z][A-Za-z0-9\s,&\-()'’\/:]{2,70}$/.test(next)
        ) {
          break;
        }
        if (next.length <= 60 && !/\([A-D]\)/.test(next)) {
          explLines.push(next);
          i++;
        } else {
          break;
        }
      }
      flushActive(correct, explLines.join(' '));
      continue;
    }

    const diffMatch = line.match(diffStartRe);
    if (diffMatch) {
      if (activeQ) flushActive(null, '');
      const rawDiff = diffMatch[1].toLowerCase();
      const difficulty: 'medium' | 'hard' = rawDiff === 'hard' ? 'hard' : 'medium';
      const cKey = `${currentSubject}|${currentStandard}|${currentChapter}`;
      const nextNum = (chapterCounter.get(cKey) || 0) + 1;
      chapterCounter.set(cKey, nextNum);
      activeQ = {
        difficulty,
        rawLines: diffMatch[2] ? [diffMatch[2]] : [],
        subject: currentSubject,
        standard: currentStandard,
        chapter: currentChapter,
        chapterNum: currentChapterNum,
        numInChapter: nextNum,
      };
      continue;
    }

    // Chapter heading when not inside a question
    if (!activeQ) {
      const looksLikeHeading =
        line.length >= 3 &&
        line.length <= 85 &&
        !/\([A-D]\)/.test(line) &&
        !/[=?]/.test(line) &&
        /^[A-Z]/.test(line);
      if (looksLikeHeading) {
        currentChapter = line;
      }
      continue;
    }

    activeQ.rawLines.push(line);
  }

  if (activeQ) {
    warnings.push(`Last question in ${currentChapter} had no Answer: line.`);
    flushActive(null, '');
  }

  return { chapters: Array.from(chapterMap.values()), warnings };
}

export async function parseQuestionBankPdf(
  buffer: Buffer,
  defaults: {
    exam_name?: string;
    subject_name?: string;
    standard?: string;
  } = {}
): Promise<ParsedQuestionBankPdf> {
  const { lines, totalPages, totalChars } = await extractPdfLines(buffer);
  const fullText = lines.join('\n');
  const isScanned = totalChars < 80;

  // Detect document metadata if not explicitly overridden
  const detectedExam =
    defaults.exam_name ||
    (/MHT-?CET/i.test(fullText) ? 'MHT-CET' : /NEET/i.test(fullText) ? 'NEET UG' : /JEE/i.test(fullText) ? 'JEE Main' : 'MHT-CET');
  const detectedSubject =
    defaults.subject_name ||
    (/Physics/i.test(fullText) && !/Chemistry:\s*Std/i.test(fullText) ? 'Physics' : 'Physics');
  const detectedStandard =
    defaults.standard ||
    (/Std\.?\s*12\b/i.test(fullText) ? '12' : /Std\.?\s*11\b/i.test(fullText) ? '11' : '12');

  if (isScanned) {
    return {
      parser_format: 'unknown',
      total_pages: totalPages,
      is_scanned: true,
      exam_name: detectedExam,
      subject_name: detectedSubject,
      standard: detectedStandard,
      chapters: [],
      questions: [],
      warnings: ['This PDF appears to contain scanned images with very little selectable text.'],
      raw_preview: fullText.slice(0, 1000),
    };
  }

  if (looksLikeClassifiedPcmCardPdf(fullText)) {
    const classified = await parseClassifiedPcmCardPdf(buffer);
    return {
      parser_format: 'classified_pcm_cards',
      total_pages: classified.total_pages,
      is_scanned: false,
      exam_name: defaults.exam_name || classified.exam_name,
      subject_name: defaults.subject_name || classified.subject_name,
      standard: defaults.standard || classified.standard,
      chapters: classified.chapters,
      questions: classified.questions,
      warnings: classified.warnings,
      raw_preview: classified.raw_preview,
    };
  }

  const hasChapterKeys = /\bAnswers?:\s*1-[A-D]/i.test(fullText) && /\bQ1\./.test(fullText);
  const hasInlineAnswers = /^\[(Moderate|Hard|Easy)\]/m.test(fullText) && /^Answer:\s*\([A-D]\)/m.test(fullText);

  let parserFormat: 'chapter_key' | 'inline_answer' | 'classified_pcm_cards' | 'unknown' = 'unknown';
  let result: { chapters: ParsedChapterSummary[]; warnings: string[] } = { chapters: [], warnings: [] };

  if (hasChapterKeys) {
    parserFormat = 'chapter_key';
    result = parseChapterKeyFormat(lines, {
      exam_name: detectedExam,
      subject_name: detectedSubject,
      standard: detectedStandard,
    });
  } else if (hasInlineAnswers) {
    parserFormat = 'inline_answer';
    result = parseInlineAnswerFormat(lines, {
      exam_name: detectedExam,
      subject_name: defaults.subject_name || 'PCMB',
      standard: defaults.standard || '11-12',
    });
  }

  const allQuestions = result.chapters.flatMap((c) => c.questions);

  // Detect intra-PDF duplicates by fingerprint
  const seenFp = new Set<string>();
  for (const q of allQuestions) {
    if (seenFp.has(q.import_fingerprint)) {
      result.warnings.push(`Duplicate detected inside PDF: "${q.question_text.slice(0, 70)}..."`);
    } else {
      seenFp.add(q.import_fingerprint);
    }
  }

  return {
    parser_format: parserFormat,
    total_pages: totalPages,
    is_scanned: false,
    exam_name: detectedExam,
    subject_name: parserFormat === 'inline_answer' && !defaults.subject_name ? 'PCMB' : detectedSubject,
    standard: parserFormat === 'inline_answer' && !defaults.standard ? '11-12' : detectedStandard,
    chapters: result.chapters,
    questions: allQuestions,
    warnings: result.warnings,
    raw_preview: fullText.slice(0, 1200),
  };
}
