import { GoogleGenAI } from '@google/genai';

export interface GeneratedQuestionDraft {
  stem: string;
  question_type: 'single_mcq' | 'multi_mcq' | 'numerical' | 'assertion_reason' | 'descriptive';
  difficulty: 'easy' | 'medium' | 'hard';
  options: Array<{ label: string; text: string; is_correct: boolean }>;
  correct_answer_text?: string;
  explanation: string;
  marks: number;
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

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function normalizeQuestion(
  q: Record<string, unknown>,
  fallbackType: GeneratedQuestionDraft['question_type'],
  fallbackMarks: number,
  fallbackDifficulty: 'easy' | 'medium' | 'hard'
): GeneratedQuestionDraft | null {
  const stem = String(q.stem ?? q.question_text ?? q.question ?? '').trim();
  if (!stem) return null;

  const validTypes = new Set(['single_mcq', 'multi_mcq', 'numerical', 'assertion_reason', 'descriptive']);
  const rawType = String(q.question_type || fallbackType);
  const questionType = (validTypes.has(rawType) ? rawType : fallbackType) as GeneratedQuestionDraft['question_type'];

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
          label: String(o.label ?? o.option_label ?? defaultLabels[idx] ?? String(idx + 1)).trim().toUpperCase().slice(0, 2),
          text,
          is_correct: Boolean(o.is_correct ?? o.isCorrect ?? false),
        };
      })
      .filter((x): x is { label: string; text: string; is_correct: boolean } => x !== null);
  }

  // Ensure single-choice questions have exactly one marked correct option
  if ((questionType === 'single_mcq' || questionType === 'assertion_reason') && options.length > 0) {
    const firstCorrectIdx = options.findIndex((o) => o.is_correct);
    options = options.map((o, idx) => ({
      ...o,
      is_correct: firstCorrectIdx === -1 ? idx === 0 : idx === firstCorrectIdx,
    }));
  }

  const parsedMarks = Number(q.marks);
  const marks = Number.isFinite(parsedMarks) && parsedMarks > 0 ? parsedMarks : fallbackMarks;

  return {
    stem,
    question_type: questionType,
    difficulty,
    options: questionType === 'numerical' || questionType === 'descriptive' ? [] : options,
    correct_answer_text: typeof q.correct_answer_text === 'string' ? q.correct_answer_text.trim() : undefined,
    explanation: String(q.explanation ?? '').trim() || 'Review the textbook concept and verify each calculation step.',
    marks,
  };
}

function formatGeminiError(err: unknown): Error {
  const msg = err instanceof Error ? err.message : 'AI quiz generation failed.';
  if (/API_KEY_INVALID|401|403|PERMISSION_DENIED/i.test(msg)) {
    return new Error('Gemini API key was rejected. Please verify GEMINI_API_KEY in Settings → Secrets or Vercel Environment Variables.');
  }
  if (/RESOURCE_EXHAUSTED|429|quota/i.test(msg)) {
    return new Error('AI generation quota is temporarily busy or exceeded. Please wait a moment and try again.');
  }
  if (/NOT_FOUND|404/i.test(msg)) {
    return new Error(`Configured AI model (${DEFAULT_MODEL}) is unavailable. Please retry or check server configuration.`);
  }
  return new Error(msg);
}

async function callWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : '';
      const retryable = /503|500|429|UNAVAILABLE|overloaded|timeout|ECONNRESET/i.test(msg);
      if (!retryable || attempt === maxRetries) break;
      await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt)));
    }
  }
  throw formatGeminiError(lastErr);
}

export async function generateQuizQuestions(params: {
  sourceMethod: 'pdf' | 'text' | 'topic';
  courseName: string;
  subjectName: string;
  chapterName?: string;
  topic?: string;
  sourceText?: string;
  pdfBase64?: string;
  count: number;
  difficulty: 'easy' | 'medium' | 'hard' | 'mixed';
  questionType: 'single_mcq' | 'multi_mcq' | 'numerical' | 'assertion_reason' | 'descriptive';
  marksPerQuestion: number;
  modelName?: string;
}): Promise<{ questions: GeneratedQuestionDraft[]; model: string }> {
  const ai = getClient();
  const model = params.modelName || DEFAULT_MODEL;
  const clampedCount = Math.min(30, Math.max(1, Math.round(params.count || 5)));
  const fallbackDiff: 'easy' | 'medium' | 'hard' = params.difficulty === 'mixed' ? 'medium' : params.difficulty;

  const typeInstructions: Record<typeof params.questionType, string> = {
    single_mcq: 'Each question must have EXACTLY 4 options labeled A, B, C, D and EXACTLY ONE option with is_correct: true.',
    multi_mcq: 'Each question must have EXACTLY 4 options labeled A, B, C, D and 2 or 3 options with is_correct: true.',
    assertion_reason: 'Format the stem with "Assertion (A): ... Reason (R): ...". Provide 4 standard A/R options (A: Both true & R explains A; B: Both true & R does not explain A; C: A true, R false; D: A false, R true) with EXACTLY ONE is_correct: true.',
    numerical: 'Return an empty options array [] and place the exact numeric answer with units in correct_answer_text.',
    descriptive: 'Return an empty options array [] and place the model structured HSC/Board answer outline in correct_answer_text.',
  };

  const systemInstruction = `You are a senior Indian competitive exam question-paper setter specializing in MHT-CET (PCMB), Maharashtra HSC Class 11-12 Board, NEET UG, and JEE Main/Advanced.
Produce strictly accurate, syllabus-aligned, mathematically verified questions with unambiguous wording and realistic distractors.
${typeInstructions[params.questionType]}
Include a clear, concise step-by-step explanation for every question.
Return ONLY a valid JSON array matching the requested schema, with no markdown code fences or commentary.`;

  const promptText = [
    `Generate exactly ${clampedCount} ${params.questionType.replace('_', ' ')} question(s).`,
    `Course / Target Exam: ${params.courseName || 'MHT-CET / NEET / JEE'}`,
    `Subject: ${params.subjectName || 'Science'}`,
    params.chapterName ? `Chapter: ${params.chapterName}` : null,
    params.topic ? `Topic focus: ${params.topic}` : null,
    `Difficulty: ${params.difficulty}${params.difficulty === 'mixed' ? ' (mix of easy, medium, and hard)' : ''}`,
    `Marks per question: ${params.marksPerQuestion}`,
    params.sourceMethod === 'text' && params.sourceText
      ? `\nStrictly base all questions on the following study notes:\n"""\n${params.sourceText.slice(0, 24000)}\n"""`
      : null,
    params.sourceMethod === 'pdf' && params.sourceText
      ? `\nBase all questions on the attached PDF document and extracted text:\n"""\n${params.sourceText.slice(0, 18000)}\n"""`
      : null,
  ]
    .filter(Boolean)
    .join('\n');

  const inputPayload =
    params.pdfBase64 && params.sourceMethod === 'pdf'
      ? [
          {
            type: 'document' as const,
            mime_type: 'application/pdf',
            data: params.pdfBase64,
          },
          {
            type: 'text' as const,
            text: promptText,
          },
        ]
      : promptText;

  const interaction = await callWithRetry(() =>
    ai.interactions.create({
      model,
      system_instruction: systemInstruction,
      input: inputPayload,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              stem: { type: 'string' },
              question_type: {
                type: 'string',
                enum: ['single_mcq', 'multi_mcq', 'numerical', 'assertion_reason', 'descriptive'],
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
    })
  );

  const rawText = stripJsonFences(interaction.output_text ?? '');
  if (!rawText) {
    throw new Error('AI returned an empty response. Please refine your topic or notes and try again.');
  }

  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(rawText);
  } catch {
    throw new Error('AI returned malformed JSON. Please retry with fewer questions or clearer notes.');
  }

  const list: unknown[] = Array.isArray(rawParsed)
    ? rawParsed
    : rawParsed && typeof rawParsed === 'object' && Array.isArray((rawParsed as { questions?: unknown[] }).questions)
    ? (rawParsed as { questions: unknown[] }).questions
    : [];

  const normalized = list
    .map((item) =>
      item && typeof item === 'object'
        ? normalizeQuestion(item as Record<string, unknown>, params.questionType, params.marksPerQuestion, fallbackDiff)
        : null
    )
    .filter((q): q is GeneratedQuestionDraft => q !== null);

  if (normalized.length === 0) {
    throw new Error('Could not extract valid questions from the AI response. Please try again with a clearer prompt.');
  }

  return { model, questions: normalized };
}
