export type ExamCategory =
  | 'MHT-CET'
  | 'JEE Main'
  | 'JEE Advanced'
  | 'NEET UG'
  | 'Maharashtra HSC Board'
  | 'General Practice'
  | 'Custom Quiz';

export type QuizLanguage = 'English' | 'Marathi' | 'Hindi';

export interface GenerationBatch {
  index: number;
  count: number;
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled';
  attempts: number;
  saved_count: number;
  error?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface QuizGenerationJob {
  id: string;
  quiz_id: string | null;
  title: string;
  source_method: 'pdf' | 'text' | 'topic';
  exam_category: string;
  course_id: string | null;
  subject_id: string | null;
  chapter_id: string | null;
  topic: string;
  subtopic: string;
  target_class: string;
  language: string;
  difficulty: string;
  question_type: string;
  requested_count: number;
  generated_count: number;
  marks_per_correct: number;
  negative_marking: boolean;
  negative_marks: number;
  unanswered_marks: number;
  is_timed: boolean;
  duration_minutes: number;
  status: 'pending' | 'queued' | 'processing' | 'partial' | 'review_required' | 'completed' | 'approved' | 'failed' | 'cancelled';
  progress_percent: number;
  batch_size: number;
  total_batches: number;
  completed_batches: number;
  failed_batches: number;
  batches: GenerationBatch[];
  insufficient_content: boolean;
  warnings: string[];
  model_name: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface ExtractedDocumentMeta {
  id: string;
  filename: string;
  total_pages: number;
  is_scanned: boolean;
  ocr_used: boolean;
  size_bytes: number;
  storage_path: string | null;
  created_at: string;
}

export interface ReviewQuestion {
  id: string;
  quiz_id?: string;
  subject_id?: string;
  topic?: string;
  language?: string;
  question_type: string;
  difficulty: 'easy' | 'medium' | 'hard';
  stem: string;
  options: Array<{ id?: string; label: string; text: string; is_correct: boolean }>;
  correct_answer_text?: string;
  explanation: string;
  marks: number;
  negative_marks?: number;
  source_method?: string;
  is_ai_generated?: boolean;
  approval_status: 'draft' | 'pending_review' | 'approved' | 'rejected';
  created_at?: string;
}

export interface QuizAnalyticsOverview {
  summary: {
    total_attempts: number;
    avg_percentage: number;
    highest_percentage: number;
    lowest_percentage: number;
    attempted_quizzes: number;
  };
  institute_performance: Array<{ institute_name: string; attempts: number; avg_percentage: number }>;
  quiz_performance: Array<{
    quiz_id: string;
    title: string;
    exam_category: string;
    attempts: number;
    avg_percentage: number;
    highest_percentage: number;
    lowest_percentage: number;
  }>;
}

export interface SingleQuizAnalytics {
  quiz: { id: string; title: string; exam_category: string; total_marks: number; duration_minutes: number; topic?: string };
  summary: {
    total_attempts: number;
    started_attempts: number;
    completion_rate: number;
    avg_score: number;
    avg_percentage: number;
    highest_score: number;
    lowest_score: number;
  };
  question_accuracy: Array<{ question_id: string; stem: string; topic: string; correct: number; total: number; accuracy: number }>;
  topic_performance: Array<{ topic: string; correct: number; total: number; accuracy: number }>;
  institute_performance: Array<{ institute_name: string; attempts: number; avg_percentage: number }>;
  student_results: Array<{
    rank: number;
    student_name: string;
    admission_number: string;
    institute_name: string;
    marks_obtained: number;
    max_marks: number;
    percentage: number;
    correct_count: number;
    incorrect_count: number;
    unanswered_count: number;
    time_taken_seconds: number;
    evaluated_at: string;
  }>;
}

export const EXAM_CATEGORIES: ExamCategory[] = [
  'MHT-CET',
  'JEE Main',
  'JEE Advanced',
  'NEET UG',
  'Maharashtra HSC Board',
  'General Practice',
  'Custom Quiz',
];

export const QUIZ_LANGUAGES: QuizLanguage[] = ['English', 'Marathi', 'Hindi'];

export const COUNT_PRESETS = [5, 10, 15, 20, 30, 50];

export const QUESTION_TYPE_LABELS: Record<string, string> = {
  single_mcq: 'Single-Correct MCQ',
  multi_mcq: 'Multiple-Select MCQ',
  true_false: 'True or False',
  fill_blank: 'Fill in the Blanks',
  assertion_reason: 'Assertion & Reason',
  numerical: 'Numerical',
  descriptive: 'Descriptive (Board)',
};
