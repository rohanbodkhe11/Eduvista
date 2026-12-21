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
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');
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
  const clampedCount = Math.min(30, Math.max(1, params.count));

  const systemInstruction = `You are a senior Indian competitive exam question-paper setter (MHT-CET, NEET, JEE Main, Maharashtra HSC Class 12).
Produce accurate, unambiguous, syllabus-aligned questions. Every MCQ must have exactly 4 options labeled A, B, C, D with clear distractors.
For single_mcq and assertion_reason, mark EXACTLY ONE option as is_correct: true.
Provide a concise, rigorous explanation for each answer. Return ONLY valid JSON matching the requested schema.`;

  const promptText = [
    `Generate ${clampedCount} ${params.questionType.replace('_', ' ')} questions.`,
    `Course/Exam: ${params.courseName}`,
    `Subject: ${params.subjectName}`,
    params.chapterName ? `Chapter: ${params.chapterName}` : null,
    params.topic ? `Topic focus: ${params.topic}` : null,
    `Difficulty: ${params.difficulty}`,
    `Marks per question: ${params.marksPerQuestion}`,
    params.sourceMethod === 'text' && params.sourceText
      ? `\nStrictly base the questions on this supplied study text:\n"""\n${params.sourceText.slice(0, 24000)}\n"""`
      : null,
    params.sourceMethod === 'pdf' && params.sourceText
      ? `\nBase the questions on the attached PDF and extracted text:\n"""\n${params.sourceText.slice(0, 18000)}\n"""`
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

  const interaction = await ai.interactions.create({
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
  });

  const raw = interaction.output_text?.trim() ?? '[]';
  const parsed = JSON.parse(raw) as GeneratedQuestionDraft[];
  return {
    model,
    questions: parsed.map((q) => ({
      ...q,
      marks: q.marks || params.marksPerQuestion,
      options: Array.isArray(q.options) ? q.options : [],
    })),
  };
}
