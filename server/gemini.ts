import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';

export type QuizQuestionType =
  | 'single_mcq'
  | 'multi_mcq'
  | 'true_false'
  | 'fill_blank'
  | 'assertion_reason'
  | 'numerical'
  | 'descriptive';

export type QuizLanguage = 'English' | 'Marathi' | 'Hindi';

export type QuizDifficulty = 'easy' | 'medium' | 'hard' | 'mixed';

export interface GeneratedQuestionDraft {
  stem: string;
  question_type: QuizQuestionType;
  difficulty: 'easy' | 'medium' | 'hard';
  options: Array<{ label: string; text: string; is_correct: boolean }>;
  correct_answer_text?: string;
  explanation: string;
  marks: number;
  fingerprint_hash: string;
}

const DEFAULT_MODEL = 'gemini-helium';

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export function isGeminiConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

export function computeQuestionFingerprint(stem: string): string {
  const normalized = stem
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 32);
}

export function jaccardSimilarity(a: string, b: string): number {
  const tokA = new Set(a.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter((w) => w.length > 2));
  const tokB = new Set(b.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter((w) => w.length > 2));
  if (tokA.size === 0 || tokB.size === 0) return 0;
  let inter = 0;
  for (const w of tokA) if (tokB.has(w)) inter++;
  return inter / (tokA.size + tokB.size - inter);
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const firstBracket = trimmed.indexOf('[');
  if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
    const lastBrace = trimmed.lastIndexOf('}');
    if (lastBrace > firstBrace) return trimmed.slice(firstBrace, lastBrace + 1);
  }
  if (firstBracket !== -1) {
    const lastBracket = trimmed.lastIndexOf(']');
    if (lastBracket > firstBracket) return trimmed.slice(firstBracket, lastBracket + 1);
  }
  return trimmed;
}

const OptionSchema = z.object({
  label: z.string().min(1).max(4),
  text: z.string().min(1),
  is_correct: z.boolean(),
});

const ValidQuestionSchema = z.object({
  stem: z.string().min(8),
  question_type: z.enum([
    'single_mcq',
    'multi_mcq',
    'true_false',
    'fill_blank',
    'assertion_reason',
    'numerical',
    'descriptive',
  ]),
  difficulty: z.enum(['easy', 'medium', 'hard']),
  options: z.array(OptionSchema),
  correct_answer_text: z.string().optional(),
  explanation: z.string().min(5),
  marks: z.number().positive(),
});

function normalizeQuestion(
  q: Record<string, unknown>,
  fallbackType: QuizQuestionType,
  fallbackMarks: number,
  fallbackDifficulty: 'easy' | 'medium' | 'hard'
): GeneratedQuestionDraft | null {
  const stem = String(q.stem ?? q.question_text ?? q.question ?? '').trim();
  if (stem.length < 8) return null;

  const validTypes = new Set<string>([
    'single_mcq',
    'multi_mcq',
    'true_false',
    'fill_blank',
    'assertion_reason',
    'numerical',
    'descriptive',
  ]);
  const rawType = String(q.question_type || fallbackType);
  const questionType = (validTypes.has(rawType) ? rawType : fallbackType) as QuizQuestionType;

  const validDiffs = new Set(['easy', 'medium', 'hard']);
  const rawDiff = String(q.difficulty || fallbackDifficulty).toLowerCase();
  const difficulty = (validDiffs.has(rawDiff) ? rawDiff : fallbackDifficulty) as 'easy' | 'medium' | 'hard';

  const defaultLabels = ['A', 'B', 'C', 'D', 'E', 'F'];
  let options: Array<{ label: string; text: string; is_correct: boolean }> = [];

  if (Array.isArray(q.options)) {
    options = q.options
      .map((item, idx) => {
        if (!item || typeof item !== 'object') return null;
        const o = item as Record<string, unknown>;
        const text = String(o.text ?? o.option_text ?? '').trim();
        if (!text) return null;
        return {
          label: String(o.label ?? o.option_label ?? defaultLabels[idx] ?? String(idx + 1))
            .trim()
            .toUpperCase()
            .slice(0, 2),
          text,
          is_correct: Boolean(o.is_correct ?? o.isCorrect ?? false),
        };
      })
      .filter((x): x is { label: string; text: string; is_correct: boolean } => x !== null);
  }

  // Enforce strict option structures per type
  if (questionType === 'true_false') {
    if (options.length !== 2) {
      const ans = String(q.correct_answer_text || '').toLowerCase();
      const isTrue = ans.includes('true') || (options[0]?.is_correct ?? true);
      options = [
        { label: 'A', text: 'True', is_correct: isTrue },
        { label: 'B', text: 'False', is_correct: !isTrue },
      ];
    } else {
      const firstCorrectIdx = options.findIndex((o) => o.is_correct);
      options = options.map((o, idx) => ({
        ...o,
        label: idx === 0 ? 'A' : 'B',
        is_correct: firstCorrectIdx === -1 ? idx === 0 : idx === firstCorrectIdx,
      }));
    }
  } else if (questionType === 'single_mcq' || questionType === 'assertion_reason') {
    if (options.length < 2) return null;
    options = options.slice(0, 4).map((o, idx) => ({ ...o, label: defaultLabels[idx] }));
    const firstCorrectIdx = options.findIndex((o) => o.is_correct);
    options = options.map((o, idx) => ({
      ...o,
      is_correct: firstCorrectIdx === -1 ? idx === 0 : idx === firstCorrectIdx,
    }));
  } else if (questionType === 'multi_mcq') {
    if (options.length < 2) return null;
    options = options.slice(0, 4).map((o, idx) => ({ ...o, label: defaultLabels[idx] }));
    if (!options.some((o) => o.is_correct)) {
      options[0].is_correct = true;
    }
  } else {
    options = [];
  }

  const correctAnswerText =
    typeof q.correct_answer_text === 'string' && q.correct_answer_text.trim()
      ? q.correct_answer_text.trim()
      : undefined;

  if ((questionType === 'fill_blank' || questionType === 'numerical') && !correctAnswerText) {
    return null;
  }

  const parsedMarks = Number(q.marks);
  const marks = Number.isFinite(parsedMarks) && parsedMarks > 0 ? parsedMarks : fallbackMarks;
  const explanation = String(q.explanation ?? '').trim() || 'Review the textbook concept and verify each calculation step.';

  const check = ValidQuestionSchema.safeParse({
    stem,
    question_type: questionType,
    difficulty,
    options,
    correct_answer_text: correctAnswerText,
    explanation,
    marks,
  });
  if (!check.success) return null;

  return {
    ...check.data,
    fingerprint_hash: computeQuestionFingerprint(check.data.stem),
  };
}

function formatGeminiError(err: unknown): Error {
  const msg = err instanceof Error ? err.message : 'AI quiz generation failed.';
  if (/API_KEY_INVALID|401|403|PERMISSION_DENIED/i.test(msg)) {
    return new Error('Gemini API key was rejected. Please verify GEMINI_API_KEY in Settings → Secrets or Vercel Environment Variables.');
  }
  if (/RESOURCE_EXHAUSTED|429|quota/i.test(msg)) {
    return new Error('AI generation quota is temporarily busy or exceeded. Please retry failed batches in a moment.');
  }
  if (/NOT_FOUND|404/i.test(msg)) {
    return new Error(`Configured AI model (${DEFAULT_MODEL}) is unavailable. Please retry or check server configuration.`);
  }
  if (/abort|timeout|ETIMEDOUT/i.test(msg)) {
    return new Error('AI batch timed out safely. Click Retry Failed Batches to complete this batch.');
  }
  return new Error(msg);
}

async function callWithTimeoutAndRetry<T>(fn: () => Promise<T>, maxRetries = 1, timeoutMs = 35000): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await Promise.race([
        fn(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('AI request timeout exceeded')), timeoutMs)
        ),
      ]);
      return result;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : '';
      const retryable = /503|500|429|UNAVAILABLE|overloaded|timeout|ECONNRESET/i.test(msg);
      if (!retryable || attempt === maxRetries) break;
      await new Promise((r) => setTimeout(r, 700 * Math.pow(2, attempt)));
    }
  }
  throw formatGeminiError(lastErr);
}

export interface BatchGenerationParams {
  sourceMethod: 'pdf' | 'text' | 'topic';
  examCategory: string;
  courseName?: string;
  subjectName: string;
  chapterName?: string;
  topic?: string;
  subtopic?: string;
  targetClass?: string;
  language?: QuizLanguage;
  customInstructions?: string;
  sourceText?: string;
  batchIndex: number;
  totalBatches: number;
  count: number;
  difficulty: QuizDifficulty;
  questionType: QuizQuestionType;
  marksPerQuestion: number;
  existingStems?: string[];
  modelName?: string;
}

export interface BatchGenerationResult {
  model: string;
  questions: GeneratedQuestionDraft[];
  insufficientContent: boolean;
  insufficientReason?: string;
  promptTokens?: number;
  completionTokens?: number;
}

const EXAM_GUIDANCE: Record<string, string> = {
  'MHT-CET': 'Match Maharashtra MHT-CET pattern: crisp conceptual + fast calculation questions aligned to Maharashtra State Board HSC syllabus.',
  'JEE Main': 'Match JEE Main pattern: multi-concept numerical & conceptual rigor aligned to NCERT Physics/Chemistry/Mathematics.',
  'JEE Advanced': 'Match JEE Advanced pattern: deep analytical reasoning, careful edge cases, rigorous derivations.',
  'NEET UG': 'Match NEET UG pattern: NCERT-accurate Biology/Physics/Chemistry questions with precise terminology and clinical/diagrammatic concepts.',
  'Maharashtra HSC Board': 'Match Maharashtra State Board Class 11–12 HSC examination standards with clear textbook definitions, units, and standard notation.',
  'General Practice': 'Create well-balanced conceptual and applied practice questions suitable for coaching students.',
  'Custom Quiz': 'Follow the teacher-specified topic, class level, and custom instructions accurately.',
};

export async function generateQuizBatch(params: BatchGenerationParams): Promise<BatchGenerationResult> {
  const ai = getClient();
  const model = params.modelName || DEFAULT_MODEL;
  const clampedCount = Math.min(10, Math.max(1, Math.round(params.count || 5)));
  const fallbackDiff: 'easy' | 'medium' | 'hard' = params.difficulty === 'mixed' ? 'medium' : params.difficulty;
  const language = params.language || 'English';

  const typeInstructions: Record<QuizQuestionType, string> = {
    single_mcq: 'Each question must have EXACTLY 4 options labeled A, B, C, D and EXACTLY ONE option with is_correct: true.',
    multi_mcq: 'Each question must have EXACTLY 4 options labeled A, B, C, D and 2 or 3 options with is_correct: true.',
    true_false: 'Each question must be a factual True/False statement with EXACTLY 2 options: A ("True") and B ("False"), with EXACTLY ONE is_correct: true.',
    fill_blank: 'Include a clear blank "______" in the stem. Return options: [] and provide the exact short answer in correct_answer_text.',
    assertion_reason: 'Format stem with "Assertion (A): ... Reason (R): ...". Provide 4 standard A/R options labeled A, B, C, D with EXACTLY ONE is_correct: true.',
    numerical: 'Return options: [] and place the exact numerical answer with SI units in correct_answer_text.',
    descriptive: 'Return options: [] and place a concise model structured answer outline in correct_answer_text.',
  };

  const examGuide = EXAM_GUIDANCE[params.examCategory] || EXAM_GUIDANCE['General Practice'];

  const languageRule =
    language === 'English'
      ? 'Write all questions, options, and explanations in clear academic English.'
      : `Write all question stems, options, and explanations in natural academic ${language} (Devanagari script), while keeping standard mathematical symbols, formulas, chemical equations, SI units, and technical acronyms clear and accurate.`;

  const systemInstruction = `You are a senior Indian competitive exam question-paper setter for EduVista Coaching ERP + LMS.
${examGuide}
${typeInstructions[params.questionType]}
${languageRule}
Quality rules:
1. Preserve formulas, units, symbols, superscripts/subscripts, and mathematical notation accurately (use clean Unicode like x², H₂O, Ω, θ, Δ, √, ∫ or simple readable math notation).
2. Ensure every option is plausible, distinct, and free of "All of the above" unless strictly necessary.
3. Verify the answer key mathematically/factually before outputting.
4. Provide a clear, concise explanation for EVERY question.
5. NEVER fabricate references or claim questions came from a PDF when they did not.
6. If supplied study text/PDF content is genuinely insufficient to produce the requested number of accurate questions, set "insufficient_content": true, explain briefly in "insufficient_reason", and return only the accurate questions actually supported by the material.
7. NEVER repeat or paraphrase any question listed under "Already generated questions".
Return ONLY valid JSON matching the requested schema.`;

  // Pick a focused slice of sourceText for large documents so every batch stays fast & covers distinct concepts
  let effectiveSourceSlice = '';
  if ((params.sourceMethod === 'text' || params.sourceMethod === 'pdf') && params.sourceText) {
    const clean = params.sourceText.trim();
    const maxWindow = 12000;
    if (clean.length <= maxWindow) {
      effectiveSourceSlice = clean;
    } else {
      const chunkSpan = Math.ceil(clean.length / Math.max(1, params.totalBatches));
      const start = Math.max(0, Math.min(clean.length - maxWindow, params.batchIndex * chunkSpan));
      effectiveSourceSlice = clean.slice(start, start + maxWindow);
    }
  }

  const avoidStems = (params.existingStems || []).slice(-35);

  const promptText = [
    `Batch ${params.batchIndex + 1} of ${params.totalBatches}: Generate exactly ${clampedCount} unique ${params.questionType.replace('_', ' ')} question(s).`,
    `Examination Category: ${params.examCategory}`,
    params.courseName ? `Course: ${params.courseName}` : null,
    params.targetClass ? `Target Class: ${params.targetClass}` : null,
    `Subject: ${params.subjectName || 'General Science'}`,
    params.chapterName ? `Chapter: ${params.chapterName}` : null,
    params.topic ? `Topic: ${params.topic}` : null,
    params.subtopic ? `Subtopic: ${params.subtopic}` : null,
    `Difficulty: ${params.difficulty}${params.difficulty === 'mixed' ? ' (balanced easy, medium, and hard)' : ''}`,
    `Marks per question: ${params.marksPerQuestion}`,
    `Language: ${language}`,
    params.customInstructions ? `Teacher Instructions: ${params.customInstructions}` : null,
    effectiveSourceSlice
      ? `\nStrictly base questions ONLY on the following supplied ${params.sourceMethod === 'pdf' ? 'PDF extracted' : 'study'} content (focus on parts not covered yet in earlier batches):\n"""\n${effectiveSourceSlice}\n"""`
      : '\nGenerate accurate, syllabus-verified questions from standard academic concepts for this topic.',
    avoidStems.length > 0
      ? `\nAlready generated questions (DO NOT repeat or closely paraphrase these):\n${avoidStems.map((s, idx) => `${idx + 1}. ${s.slice(0, 140)}`).join('\n')}`
      : null,
  ]
    .filter(Boolean)
    .join('\n');

  const interaction = await callWithTimeoutAndRetry(() =>
    ai.interactions.create({
      model,
      system_instruction: systemInstruction,
      input: promptText,
      generation_config: {
        thinking_level: 'low',
      },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            insufficient_content: { type: 'boolean' },
            insufficient_reason: { type: 'string' },
            questions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  stem: { type: 'string' },
                  question_type: {
                    type: 'string',
                    enum: [
                      'single_mcq',
                      'multi_mcq',
                      'true_false',
                      'fill_blank',
                      'assertion_reason',
                      'numerical',
                      'descriptive',
                    ],
                  },
                  difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
                  options: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        label: { type: 'string' },
                        text: { type: 'string' },
                        is_correct: { type: 'boolean' },
                      },
                      required: ['label', 'text', 'is_correct'],
                    },
                  },
                  correct_answer_text: { type: 'string' },
                  explanation: { type: 'string' },
                  marks: { type: 'number' },
                },
                required: ['stem', 'question_type', 'difficulty', 'options', 'explanation', 'marks'],
              },
            },
          },
          required: ['insufficient_content', 'questions'],
        },
      },
    })
  );

  const rawText = stripJsonFences(interaction.output_text ?? '');
  if (!rawText) {
    throw new Error('AI returned an empty batch response. Please retry this batch.');
  }

  let parsed: Record<string, unknown>;
  try {
    const rawJson = JSON.parse(rawText);
    parsed = Array.isArray(rawJson)
      ? { insufficient_content: false, questions: rawJson }
      : (rawJson as Record<string, unknown>);
  } catch {
    throw new Error('AI returned malformed JSON for this batch. Please retry.');
  }

  const list = Array.isArray(parsed.questions) ? parsed.questions : [];
  const insufficientContent = Boolean(parsed.insufficient_content);
  const insufficientReason =
    typeof parsed.insufficient_reason === 'string' && parsed.insufficient_reason.trim()
      ? parsed.insufficient_reason.trim()
      : undefined;

  const seenHashes = new Set<string>();
  const acceptedStems: string[] = [...(params.existingStems || [])];
  const normalized: GeneratedQuestionDraft[] = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const q = normalizeQuestion(
      item as Record<string, unknown>,
      params.questionType,
      params.marksPerQuestion,
      fallbackDiff
    );
    if (!q) continue;
    if (seenHashes.has(q.fingerprint_hash)) continue;
    // Near-duplicate check against existing & same-batch stems
    const isNearDup = acceptedStems.some((s) => jaccardSimilarity(s, q.stem) >= 0.82);
    if (isNearDup) continue;
    seenHashes.add(q.fingerprint_hash);
    acceptedStems.push(q.stem);
    normalized.push(q);
  }

  if (normalized.length === 0 && !insufficientContent) {
    throw new Error('Batch did not produce valid unique questions. Please retry this batch.');
  }

  return {
    model,
    questions: normalized,
    insufficientContent,
    insufficientReason,
  };
}

export async function extractScannedPdfWithGemini(
  fileBase64: string,
  maxPagesHint = 10,
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp' = 'application/pdf'
): Promise<string> {
  const ai = getClient();
  const isImage = mimeType.startsWith('image/');
  const interaction = await callWithTimeoutAndRetry(
    () =>
      ai.interactions.create({
        model: DEFAULT_MODEL,
        system_instruction:
          'You are a fast, exact academic OCR engine specialized in exam papers and quizzes. Preserve every question number, MCQ option (A, B, C, D), answer key, mathematical formula, chemical symbol, SI unit, and Marathi/Hindi/English wording verbatim. Mark PDF pages with [Page N]. Never summarize or skip questions.',
        input: [
          isImage
            ? {
                type: 'image',
                mime_type: mimeType,
                data: fileBase64,
              }
            : {
                type: 'document',
                mime_type: 'application/pdf',
                data: fileBase64,
              },
          {
            type: 'text',
            text: isImage
              ? 'Transcribe all quiz questions, options (A–D), answer keys, and study notes from this image cleanly.'
              : `Transcribe all quiz questions, options (A–D), answer keys, formulas, and readable text from this PDF (first ${maxPagesHint} pages).`,
          },
        ],
        generation_config: { thinking_level: 'low' },
        store: false,
      }),
    1,
    35000
  );
  return (interaction.output_text ?? '').trim();
}

export interface DirectExtractionResult {
  model: string;
  questions: GeneratedQuestionDraft[];
  sourceTextDetected: string;
}

/**
 * Extracts real quiz/MCQ questions directly from an uploaded PDF, image, or pasted text
 * in a single fast Gemini call — ideal for question papers, worksheets, and screenshots.
 */
export async function extractQuizQuestionsDirectlyWithGemini(params: {
  sourceText?: string;
  fileBase64?: string;
  mimeType?: 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp';
  language?: QuizLanguage;
  defaultMarks?: number;
  maxQuestions?: number;
}): Promise<DirectExtractionResult> {
  const ai = getClient();
  const model = DEFAULT_MODEL;
  const fallbackMarks = Number.isFinite(params.defaultMarks) && (params.defaultMarks || 0) > 0 ? Number(params.defaultMarks) : 1;
  const maxQ = Math.min(60, Math.max(1, params.maxQuestions || 40));

  const systemInstruction = `You are a precision exam-paper parser for EduVista Coaching ERP + LMS.
Your job is to EXTRACT the ACTUAL quiz/exam questions from the supplied document, image, or text accurately and quickly.
Rules:
1. Extract every clear question verbatim (fix only obvious OCR spacing typos). Preserve formulas, units, superscripts/subscripts (x², H₂O, Ω, θ, Δ, √, ∫), and original language (English/Marathi/Hindi).
2. For MCQs, extract options A, B, C, D exactly as written.
3. If an answer key or ticked/highlighted/bold answer is shown, mark that exact option is_correct: true (or fill correct_answer_text for numerical/fill_blank/descriptive).
4. If the document does NOT mark the answer key, solve the question carefully and mark the mathematically/factually correct option is_correct: true.
5. Write a concise, accurate 1–2 sentence explanation for each question.
6. Set question_type correctly: single_mcq, multi_mcq, true_false, fill_blank, assertion_reason, numerical, or descriptive.
7. Extract up to ${maxQ} unique questions. Do NOT invent unrelated filler questions beyond what is in the uploaded content.
8. If the content contains notes rather than ready-made questions, return the most important factual quiz questions directly derived from it.
Return ONLY valid JSON matching the schema.`;

  const inputParts: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; mime_type: string; data: string }
    | { type: 'document'; mime_type: string; data: string }
  > = [];

  if (params.fileBase64 && params.mimeType) {
    if (params.mimeType.startsWith('image/')) {
      inputParts.push({ type: 'image', mime_type: params.mimeType, data: params.fileBase64 });
    } else {
      inputParts.push({ type: 'document', mime_type: 'application/pdf', data: params.fileBase64 });
    }
  }

  const trimmedText = (params.sourceText || '').trim().slice(0, 28000);
  inputParts.push({
    type: 'text',
    text: [
      `Extract all quiz questions directly (up to ${maxQ} questions). Default marks per question: ${fallbackMarks}.`,
      params.language ? `Preferred language if solving/explaining: ${params.language}.` : null,
      trimmedText ? `\nExtracted/pasted content:\n"""\n${trimmedText}\n"""` : null,
    ]
      .filter(Boolean)
      .join('\n'),
  });

  const interaction = await callWithTimeoutAndRetry(
    () =>
      ai.interactions.create({
        model,
        system_instruction: systemInstruction,
        input: inputParts,
        generation_config: { thinking_level: 'low' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              questions: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    stem: { type: 'string' },
                    question_type: {
                      type: 'string',
                      enum: [
                        'single_mcq',
                        'multi_mcq',
                        'true_false',
                        'fill_blank',
                        'assertion_reason',
                        'numerical',
                        'descriptive',
                      ],
                    },
                    difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
                    options: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          label: { type: 'string' },
                          text: { type: 'string' },
                          is_correct: { type: 'boolean' },
                        },
                        required: ['label', 'text', 'is_correct'],
                      },
                    },
                    correct_answer_text: { type: 'string' },
                    explanation: { type: 'string' },
                    marks: { type: 'number' },
                  },
                  required: ['stem', 'question_type', 'difficulty', 'options', 'explanation', 'marks'],
                },
              },
            },
            required: ['questions'],
          },
        },
      }),
    1,
    45000
  );

  const rawText = stripJsonFences(interaction.output_text ?? '');
  if (!rawText) {
    throw new Error('Could not extract questions from this file. Please try a clearer image or PDF.');
  }
  let parsed: Record<string, unknown>;
  try {
    const rawJson = JSON.parse(rawText);
    parsed = Array.isArray(rawJson) ? { questions: rawJson } : (rawJson as Record<string, unknown>);
  } catch {
    throw new Error('AI returned an unreadable format while extracting questions. Please retry.');
  }

  const list = Array.isArray(parsed.questions) ? parsed.questions : [];
  const seen = new Set<string>();
  const acceptedStems: string[] = [];
  const out: GeneratedQuestionDraft[] = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const q = normalizeQuestion(item as Record<string, unknown>, 'single_mcq', fallbackMarks, 'medium');
    if (!q) continue;
    if (seen.has(q.fingerprint_hash)) continue;
    if (acceptedStems.some((s) => jaccardSimilarity(s, q.stem) >= 0.85)) continue;
    seen.add(q.fingerprint_hash);
    acceptedStems.push(q.stem);
    out.push(q);
  }

  if (out.length === 0) {
    throw new Error('No clear quiz questions were found in this file. Try a clearer scan or use Generate New Questions.');
  }

  return {
    model,
    questions: out,
    sourceTextDetected: trimmedText,
  };
}

// Legacy helper kept for backward compatibility
export async function generateQuizQuestions(params: {
  sourceMethod: 'pdf' | 'text' | 'topic';
  courseName: string;
  subjectName: string;
  chapterName?: string;
  topic?: string;
  sourceText?: string;
  pdfBase64?: string;
  count: number;
  difficulty: QuizDifficulty;
  questionType: QuizQuestionType;
  marksPerQuestion: number;
  modelName?: string;
}): Promise<{ questions: GeneratedQuestionDraft[]; model: string }> {
  const res = await generateQuizBatch({
    sourceMethod: params.sourceMethod,
    examCategory: 'MHT-CET',
    courseName: params.courseName,
    subjectName: params.subjectName,
    chapterName: params.chapterName,
    topic: params.topic,
    sourceText: params.sourceText,
    batchIndex: 0,
    totalBatches: 1,
    count: Math.min(10, params.count),
    difficulty: params.difficulty,
    questionType: params.questionType,
    marksPerQuestion: params.marksPerQuestion,
    modelName: params.modelName,
  });
  return { model: res.model, questions: res.questions };
}
