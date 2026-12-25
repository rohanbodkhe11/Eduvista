import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { validateQuestionQuality } from './question-quality.js';

const AI_MODEL = 'gemini-helium';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export function isAiPipelineConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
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

async function callWithRetry<T>(fn: () => Promise<T>, maxRetries = 1, timeoutMs = 45000): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await Promise.race([
        fn(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('AI request timed out.')), timeoutMs)
        ),
      ]);
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : '';
      const retryable = /503|500|429|UNAVAILABLE|overloaded|timed out|ECONNRESET/i.test(msg);
      if (!retryable || attempt === maxRetries) break;
      await new Promise((r) => setTimeout(r, 900 * Math.pow(2, attempt)));
    }
  }
  const rawMsg = lastErr instanceof Error ? lastErr.message : 'AI processing failed.';
  if (/API_KEY_INVALID|401|403|PERMISSION_DENIED/i.test(rawMsg)) {
    throw new Error('Gemini API key was rejected. Check GEMINI_API_KEY in Settings > Secrets.');
  }
  if (/RESOURCE_EXHAUSTED|429|quota/i.test(rawMsg)) {
    throw new Error('AI quota temporarily busy. Please retry this batch in a moment.');
  }
  throw new Error(rawMsg);
}

export const AuditCorrectionOutputSchema = z.object({
  corrected_stem: z.string().min(4),
  corrected_options: z.array(
    z.object({
      label: z.string().min(1).max(4),
      text: z.string().min(1),
    })
  ),
  ai_solved_answer: z.string().max(120),
  answer_matches_existing: z.boolean(),
  short_explanation: z.string().min(10).max(1200),
  detailed_solution: z.string().min(10).max(5000),
  formula_used: z.string().max(600).default(''),
  concept_tested: z.string().max(300).default(''),
  diagram_explanation: z.string().max(1500).default(''),
  suggested_difficulty: z.enum(['easy', 'medium', 'hard']),
  suggested_topic: z.string().max(200).default(''),
  changes_made: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(1),
  needs_review: z.boolean(),
  review_reason: z.string().max(600).default(''),
});

export type AuditCorrectionOutput = z.infer<typeof AuditCorrectionOutputSchema>;

export interface QuestionAuditInput {
  id: string;
  stem: string;
  question_type?: string | null;
  exam_name?: string | null;
  subject_name?: string | null;
  chapter_name?: string | null;
  options: Array<{ label: string; text: string }>;
  existing_answer_label?: string | null;
  official_answer_label?: string | null;
  correct_answer_text?: string | null;
  explanation?: string | null;
  has_diagram?: boolean;
  diagram_images?: Array<{ mime_type: string; base64: string }>;
}

/**
 * Multi-stage AI Audit, OCR Correction, Independent Solve & Solution Generator.
 * Uses Gemini Interactions API (`gemini-helium`) with structured JSON and Zod validation.
 * Never alters scientific meaning or numerical values; uncertain or conflicting items
 * are always flagged `needs_review: true`.
 */
export async function auditAndCorrectQuestionWithAI(input: QuestionAuditInput): Promise<{
  ai: AuditCorrectionOutput;
  deterministic: ReturnType<typeof validateQuestionQuality>;
  final_status: 'verified' | 'needs_review';
  final_reason: string;
}> {
  const ai = getGeminiClient();
  const optionsText = input.options.map((o) => `${o.label}. ${o.text}`).join('\n');
  const referenceKey = input.official_answer_label || input.existing_answer_label || input.correct_answer_text || '';

  const prompt = `You are a senior Indian competitive exam (MHT-CET, JEE Main, JEE Advanced, NEET UG) academic editor and solver.
Audit, correct OCR/spelling/notation issues ONLY (do NOT change scientific meaning, numbers, units, or intent), independently solve this question, and write a clear solution.

Exam: ${input.exam_name || 'General'}
Subject: ${input.subject_name || 'General'}
Chapter: ${input.chapter_name || 'General'}
Type: ${input.question_type || 'single_mcq'}
Has Diagram: ${input.has_diagram ? 'YES' : 'NO'}

Original Question:
${input.stem}

Options:
${optionsText || '(No MCQ options provided)'}

Existing / Official Answer Key (DO NOT blindly trust if mathematically wrong — verify independently first):
${referenceKey || 'NONE'}

Existing Explanation:
${input.explanation || 'NONE'}

RULES:
1. Fix only spelling, grammar, OCR errors, broken symbols, and option formatting. Never invent or alter numerical values.
2. Solve the question step-by-step independently for ${input.subject_name || 'this subject'}.
3. Set ai_solved_answer to the exact option label (e.g., "A", "B", "C", "D") for MCQs, or numerical/text value for numerical questions.
4. Set answer_matches_existing = true ONLY if ai_solved_answer matches the provided reference key (or false if there is no reference key or a mismatch).
5. Write short_explanation (2–3 clear lines with formula/concept + result) and detailed_solution (step-by-step derivation, substitution, calculation, units, and why the correct option is right).
6. For Biology/theoretical Chemistry, explain the scientific principle clearly. If diagram is present/referenced, include diagram_explanation.
7. If ambiguous, missing information, corrupted OCR, missing diagram, or conflicting with the reference key, set needs_review = true and state the exact review_reason. Never guess.`;

  const contentBlocks: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; mime_type: string; data: string }
  > = [];

  if (input.diagram_images && input.diagram_images.length > 0) {
    for (const img of input.diagram_images.slice(0, 2)) {
      contentBlocks.push({
        type: 'image',
        mime_type: img.mime_type,
        data: img.base64,
      });
    }
  }
  contentBlocks.push({ type: 'text', text: prompt });

  const interaction = await callWithRetry(() =>
    ai.interactions.create({
      model: AI_MODEL,
      input: contentBlocks.length === 1 ? prompt : contentBlocks,
      store: false,
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            corrected_stem: { type: 'string' },
            corrected_options: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  text: { type: 'string' },
                },
                required: ['label', 'text'],
              },
            },
            ai_solved_answer: { type: 'string' },
            answer_matches_existing: { type: 'boolean' },
            short_explanation: { type: 'string' },
            detailed_solution: { type: 'string' },
            formula_used: { type: 'string' },
            concept_tested: { type: 'string' },
            diagram_explanation: { type: 'string' },
            suggested_difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
            suggested_topic: { type: 'string' },
            changes_made: { type: 'array', items: { type: 'string' } },
            confidence: { type: 'number' },
            needs_review: { type: 'boolean' },
            review_reason: { type: 'string' },
          },
          required: [
            'corrected_stem',
            'corrected_options',
            'ai_solved_answer',
            'answer_matches_existing',
            'short_explanation',
            'detailed_solution',
            'suggested_difficulty',
            'confidence',
            'needs_review',
          ],
        },
      },
    })
  );

  const rawText = interaction.output_text?.trim() || '{}';
  const parsedJson = JSON.parse(stripJsonFences(rawText));
  const validated = AuditCorrectionOutputSchema.parse(parsedJson);

  const normRef = String(referenceKey || '').trim().toUpperCase();
  const normAi = String(validated.ai_solved_answer || '').trim().toUpperCase();
  const keyMismatch = Boolean(normRef && normAi && normRef !== normAi);

  const deterministic = validateQuestionQuality({
    stem: validated.corrected_stem,
    question_type: input.question_type || 'single_mcq',
    subject_name: input.subject_name,
    chapter_name: input.chapter_name,
    options: validated.corrected_options.map((o) => ({
      label: o.label.toUpperCase(),
      text: o.text,
      is_correct: normRef ? normRef === o.label.toUpperCase() : normAi === o.label.toUpperCase(),
    })),
    correct_option_label: normRef || normAi,
    correct_answer_text: input.correct_answer_text,
    explanation: validated.short_explanation,
    has_diagram: Boolean(input.has_diagram || (input.diagram_images && input.diagram_images.length > 0)),
    is_ai_generated: false,
    manually_verified: false,
  });

  const reviewReasons: string[] = [];
  if (validated.needs_review && validated.review_reason) reviewReasons.push(validated.review_reason);
  if (keyMismatch) reviewReasons.push(`AI answer (${normAi}) conflicts with existing/official key (${normRef}).`);
  if (!normRef) reviewReasons.push('Official answer key not attached — AI solution requires admin verification.');
  if (validated.confidence < 0.78) reviewReasons.push(`Low AI confidence (${Math.round(validated.confidence * 100)}%).`);
  if (!deterministic.ok) reviewReasons.push(...deterministic.issues);

  // Strict rule: AI confidence alone is NEVER proof without an official key match & clean deterministic check
  const finalStatus: 'verified' | 'needs_review' =
    reviewReasons.length === 0 && !validated.needs_review && Boolean(normRef) ? 'verified' : 'needs_review';

  return {
    ai: {
      ...validated,
      answer_matches_existing: Boolean(normRef && !keyMismatch),
      needs_review: finalStatus === 'needs_review',
      review_reason: reviewReasons.join(' '),
    },
    deterministic,
    final_status: finalStatus,
    final_reason: reviewReasons.join(' '),
  };
}

export const OcrPageExtractionSchema = z.object({
  questions: z.array(
    z.object({
      original_question_number: z.number().int().positive().nullable().optional(),
      stem: z.string().min(6),
      question_type: z
        .enum(['single_mcq', 'multi_mcq', 'numerical', 'assertion_reason', 'true_false', 'fill_blank'])
        .default('single_mcq'),
      subject_name: z.string().default('Physics'),
      chapter_name: z.string().default('General'),
      topic: z.string().default(''),
      difficulty: z.enum(['easy', 'medium', 'hard']).default('medium'),
      options: z
        .array(
          z.object({
            label: z.string().min(1).max(4),
            text: z.string().min(1),
          })
        )
        .default([]),
      answer_label_if_printed: z.string().nullable().optional(),
      has_diagram: z.boolean().default(false),
      diagram_caption: z.string().default(''),
      ocr_confidence: z.number().min(0).max(1).default(0.7),
      needs_review: z.boolean().default(true),
      review_reason: z.string().default(''),
    })
  ),
  page_notes: z.string().default(''),
});

export type OcrPageExtraction = z.infer<typeof OcrPageExtractionSchema>;

/**
 * Vision-based OCR extractor for scanned PDFs / page images using Gemini (`gemini-helium`).
 * Preserves formulas, equations, original numbering, and marks diagram-based questions cleanly.
 */
export async function extractQuestionsFromPdfWithVision(params: {
  base64Data: string;
  mimeType: string;
  examName: string;
  defaultSubject: string;
  pageNumber?: number | null;
}): Promise<OcrPageExtraction> {
  const ai = getGeminiClient();
  const prompt = `Extract every REAL examination question visible in this document/page for ${params.examName} (default subject: ${params.defaultSubject}${params.pageNumber ? `, page ${params.pageNumber}` : ''}).
RULES:
- Extract questions verbatim, fixing only obvious scan noise. Preserve all mathematical expressions, units, and chemical equations clearly in readable Unicode/LaTeX-free plain math (or standard ^ / _ notation).
- Do NOT invent missing questions, options, or answers.
- If a question has a circuit, ray diagram, graph, geometry figure, table, chemical structure, or biology diagram, set has_diagram = true and describe the diagram labels in diagram_caption so the admin can attach the exact cropped image from this PDF page.
- Set answer_label_if_printed ONLY if the answer key is actually printed on this page; otherwise null.
- Report honest ocr_confidence (0.0 to 1.0). Flag incomplete/blurry items with needs_review = true and explain why.`;

  const docBlock =
    params.mimeType === 'application/pdf'
      ? { type: 'document' as const, mime_type: 'application/pdf', data: params.base64Data }
      : { type: 'image' as const, mime_type: params.mimeType, data: params.base64Data };

  const interaction = await callWithRetry(
    () =>
      ai.interactions.create({
        model: AI_MODEL,
        input: [docBlock, { type: 'text', text: prompt }],
        store: false,
        generation_config: { thinking_level: 'low' },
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
                    original_question_number: { type: ['integer', 'null'] },
                    stem: { type: 'string' },
                    question_type: {
                      type: 'string',
                      enum: ['single_mcq', 'multi_mcq', 'numerical', 'assertion_reason', 'true_false', 'fill_blank'],
                    },
                    subject_name: { type: 'string' },
                    chapter_name: { type: 'string' },
                    topic: { type: 'string' },
                    difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
                    options: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          label: { type: 'string' },
                          text: { type: 'string' },
                        },
                        required: ['label', 'text'],
                      },
                    },
                    answer_label_if_printed: { type: ['string', 'null'] },
                    has_diagram: { type: 'boolean' },
                    diagram_caption: { type: 'string' },
                    ocr_confidence: { type: 'number' },
                    needs_review: { type: 'boolean' },
                    review_reason: { type: 'string' },
                  },
                  required: ['stem', 'options', 'has_diagram', 'ocr_confidence', 'needs_review'],
                },
              },
              page_notes: { type: 'string' },
            },
            required: ['questions'],
          },
        },
      }),
    1,
    60000
  );

  const rawText = interaction.output_text?.trim() || '{"questions":[]}';
  const parsed = JSON.parse(stripJsonFences(rawText));
  return OcrPageExtractionSchema.parse(parsed);
}
