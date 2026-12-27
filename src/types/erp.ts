export type AppRole = 'superadmin' | 'owner' | 'teacher' | 'student';
export type AccountStatus = 'active' | 'inactive' | 'suspended' | 'pending';
export type AttendanceStatus = 'present' | 'absent' | 'late' | 'excused';
export type PaymentMethod = 'cash' | 'upi' | 'bank_transfer' | 'cheque' | 'other';
export type SalaryModel = 'monthly_fixed' | 'per_lecture' | 'per_hour' | 'custom';
export type QuestionType = 'single_mcq' | 'multi_mcq' | 'true_false' | 'fill_blank' | 'numerical' | 'assertion_reason' | 'descriptive';
export type DifficultyLevel = 'easy' | 'medium' | 'hard' | 'mixed';
export type MaterialType = 'pdf' | 'document' | 'image' | 'video' | 'youtube' | 'external_link' | 'practice_sheet';

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  phone?: string;
  role: AppRole;
  status: AccountStatus;
  institute_ids: string[];
  teacher_id?: string | null;
  student_id?: string | null;
  last_login_at?: string;
}

export interface PlatformSettings {
  app_name: string;
  brand_tagline: string;
  primary_color: string;
  ai_provider: string;
  ai_model: string;
  ai_monthly_quota: number;
  storage_quota_bytes: number;
  bandwidth_quota_bytes: number;
  whatsapp_enabled: boolean;
  email_notifications_enabled: boolean;
}

export interface Institute {
  id: string;
  code: string;
  name: string;
  location: string;
  address: string;
  contact_phone: string;
  email: string;
  website?: string;
  academic_year: string;
  admission_prefix: string;
  receipt_prefix: string;
  is_active: boolean;
  created_at: string;
}

export interface Course {
  id: string;
  code: string;
  name: string;
  exam_target: string;
  description: string;
  default_fee: number;
  academic_year?: string | null;
  syllabus_note?: string | null;
  is_active: boolean;
}

export interface Subject {
  id: string;
  course_id: string;
  code: string;
  name: string;
  sort_order: number;
  streams?: string[];
  subject_group?: string | null;
  is_active?: boolean;
}

export interface Chapter {
  id: string;
  subject_id: string;
  chapter_number: number;
  name: string;
  class_level?: string | null;
  section_group?: string | null;
  weightage_marks?: number | null;
}

export interface Batch {
  id: string;
  institute_id: string;
  course_id: string;
  name: string;
  stream?: string | null;
  academic_year?: string | null;
  schedule_summary?: string | null;
  start_date?: string | null;
  capacity: number;
  enrolled_count?: number;
  available_seats?: number | null;
  faculty_name?: string | null;
  is_active: boolean;
}

export interface SyllabusPdf {
  id: string;
  course_id: string;
  title: string;
  academic_year?: string | null;
  original_filename: string;
  size_bytes: number;
  created_at: string;
}

export interface Teacher {
  id: string;
  user_id?: string | null;
  account_id?: string | null;
  account_status?: string;
  employee_code: string;
  full_name: string;
  email: string;
  phone: string;
  date_of_birth?: string | null;
  address?: string;
  designation?: string;
  department?: string;
  joining_date?: string | null;
  employment_type?: string;
  assigned_classes?: string[];
  qualification: string;
  specialization: string;
  experience_years: number;
  subjects: string[];
  institute_ids: string[];
  batch_ids: string[];
  employment_status: AccountStatus;
  is_hidden?: boolean;
  hidden_at?: string | null;
  can_upload_materials: boolean;
  can_create_quizzes: boolean;
  can_publish_marks: boolean;
}

export interface Guardian {
  full_name: string;
  relationship: string;
  phone: string;
  alternate_phone?: string;
}

export interface Student {
  id: string;
  user_id?: string | null;
  account_id?: string | null;
  account_status?: string;
  is_hidden?: boolean;
  hidden_at?: string | null;
  student_code?: string | null;
  institute_id: string;
  admission_number: string;
  class_standard?: string | null;
  roll_number?: string | null;
  exam_preferences?: string[];
  custom_exam_preferences?: string[];
  subject_preferences?: string[];
  previous_academic_details?: string | null;
  admission_remarks?: string | null;
  full_name: string;
  date_of_birth?: string;
  gender?: 'male' | 'female' | 'other';
  phone: string;
  email?: string;
  address?: string;
  previous_school?: string;
  previous_qualification?: string;
  previous_marks_percent?: number;
  target_exam: string;
  course_id: string;
  batch_id: string;
  academic_year: string;
  admission_date: string;
  guardian: Guardian;
  status: AccountStatus;
  created_at: string;
}

export const DEFAULT_MATERIAL_CATEGORIES = [
  'Notes',
  'MCQs',
  'Question Papers',
  'Videos',
  'Other Materials',
] as const;

export type DefaultMaterialCategory = (typeof DEFAULT_MATERIAL_CATEGORIES)[number];

export interface StudyMaterial {
  id: string;
  course_id: string;
  course_code?: string;
  course_name?: string;
  subject_id: string;
  subject_name?: string;
  chapter_id?: string | null;
  chapter_name?: string | null;
  title: string;
  description: string;
  material_type: MaterialType;
  folder_category?: string;
  exam_type?: string;
  class_standard?: string | null;
  batch_ids?: string[];
  custom_folder_id?: string | null;
  file_id?: string | null;
  original_filename?: string | null;
  mime_type?: string | null;
  has_file?: boolean;
  storage_path?: string | null;
  storage_bucket?: string | null;
  size_bytes: number;
  external_url?: string | null;
  tags: string[];
  allow_download: boolean;
  is_published: boolean;
  institute_ids: string[];
  uploaded_by: string;
  created_at: string;
}

export interface StudyMaterialFolder {
  id: string;
  name: string;
  parent_folder_id?: string | null;
  exam_type?: string | null;
  course_id?: string | null;
  subject_id?: string | null;
  chapter_id?: string | null;
  category: string;
  institute_ids: string[];
  batch_ids: string[];
  class_standard?: string | null;
  file_count?: number;
  created_at: string;
}

export interface StudyMaterialLibraryResponse {
  items: StudyMaterial[];
  folders: StudyMaterialFolder[];
  default_categories: string[];
  counts: {
    total: number;
    by_exam: Record<string, number>;
    by_subject: Record<string, number>;
    by_chapter: Record<string, number>;
    by_category: Record<string, number>;
    scoped_category?: Record<string, number>;
    by_custom_folder: Record<string, number>;
  };
}

export interface Assignment {
  id: string;
  institute_id?: string | null;
  course_id: string;
  subject_id: string;
  batch_id?: string | null;
  title: string;
  description: string;
  max_marks: number;
  due_at: string;
  is_published: boolean;
  created_by: string;
  created_at: string;
}

export interface AssignmentSubmission {
  id: string;
  assignment_id: string;
  student_id: string;
  institute_id: string;
  text_response: string;
  status: 'submitted' | 'late' | 'evaluated';
  marks_obtained?: number;
  feedback?: string;
  submitted_at: string;
}

export interface AttendanceSession {
  id: string;
  institute_id: string;
  course_id: string;
  batch_id: string;
  subject_id?: string | null;
  session_date: string;
  slot_label: string;
  marked_by: string;
  records: { student_id: string; status: AttendanceStatus; remarks?: string }[];
  created_at: string;
}

export interface FeeAccount {
  id: string;
  student_id: string;
  institute_id: string;
  academic_year: string;
  total_fee: number;
  discount_amount: number;
  scholarship_amount: number;
  net_payable: number;
  total_paid: number;
  balance_due: number;
  next_due_date?: string;
}

export interface FeeTransaction {
  id: string;
  idempotency_key: string;
  fee_account_id: string;
  institute_id: string;
  student_id: string;
  amount: number;
  payment_method: PaymentMethod;
  payment_date: string;
  reference_number?: string;
  notes?: string;
  receipt_number: string;
  recorded_by: string;
  created_at: string;
}

export interface StaffPaymentRecord {
  id: string;
  teacher_id: string;
  institute_id: string;
  period_label: string;
  model: SalaryModel;
  units_count: number;
  base_amount: number;
  advance_amount: number;
  deduction_amount: number;
  bonus_amount: number;
  net_payable: number;
  amount_paid: number;
  payment_method?: PaymentMethod;
  payment_date?: string;
  reference_number?: string;
  status: 'pending' | 'partial' | 'paid';
  created_at: string;
}

export interface QuestionOption {
  id: string;
  label: string;
  text: string;
  is_correct: boolean;
}

export interface QuestionItem {
  id: string;
  course_id: string;
  subject_id: string;
  chapter_id?: string | null;
  question_type: QuestionType;
  difficulty: DifficultyLevel;
  stem: string;
  options: QuestionOption[];
  correct_answer_text?: string;
  explanation: string;
  marks: number;
  negative_marks: number;
  source_method: 'manual' | 'ai_pdf' | 'ai_text' | 'ai_topic' | 'imported';
  approval_status: 'draft' | 'pending_review' | 'approved' | 'rejected';
  created_by: string;
  created_at: string;
}

export interface ExamSecuritySettings {
  strict_mode: boolean;
  require_fullscreen: boolean;
  max_tab_warnings: number;
  auto_submit_on_max_warnings: boolean;
  allow_mobile_auto_submit?: boolean;
  disable_copy_paste: boolean;
  disable_context_menu: boolean;
  enable_watermark: boolean;
  enable_activity_monitoring: boolean;
}

export const DEFAULT_STRICT_EXAM_SECURITY: ExamSecuritySettings = {
  strict_mode: true,
  require_fullscreen: true,
  max_tab_warnings: 3,
  auto_submit_on_max_warnings: true,
  allow_mobile_auto_submit: false,
  disable_copy_paste: true,
  disable_context_menu: true,
  enable_watermark: true,
  enable_activity_monitoring: true,
};

export interface Quiz {
  id: string;
  title: string;
  instructions: string;
  exam_category?: string;
  course_id: string;
  course_name?: string;
  subject_id: string;
  subject_name?: string;
  target_class?: string;
  topic?: string;
  language?: string;
  difficulty: DifficultyLevel;
  mode?: 'assessment' | 'practice';
  is_timed?: boolean;
  duration_minutes: number;
  total_questions: number;
  approved_questions?: number;
  attempt_count?: number;
  avg_percentage?: number;
  marks_per_question: number;
  marks_per_correct?: number;
  negative_marking: boolean;
  negative_marks_per_wrong: number;
  unanswered_marks?: number;
  max_marks: number;
  max_attempts?: number;
  attempts_used?: number;
  has_in_progress?: boolean;
  randomize_questions?: boolean;
  randomize_options?: boolean;
  show_answers_after_submit?: boolean;
  show_explanations_after_submit?: boolean;
  results_release_mode?: 'immediately' | 'after_end_time' | 'manual';
  strict_mode?: boolean;
  security?: ExamSecuritySettings;
  starts_at?: string | null;
  ends_at?: string | null;
  allow_multiple_attempts: boolean;
  show_leaderboard: boolean;
  anonymize_leaderboard: boolean;
  status: 'draft' | 'scheduled' | 'published' | 'closed' | 'completed';
  institute_ids: string[];
  question_ids: string[];
  generation_job_id?: string | null;
  created_by: string;
  created_at: string;
}

export interface QuizResult {
  id: string;
  attempt_id: string;
  quiz_id: string;
  student_id: string;
  student_name: string;
  institute_id: string;
  institute_name: string;
  marks_obtained: number;
  max_marks: number;
  percentage: number;
  correct_count: number;
  incorrect_count: number;
  unanswered_count: number;
  time_taken_seconds: number;
  evaluated_at: string;
}

export interface NotificationItem {
  id: string;
  recipient_role?: AppRole | 'all';
  recipient_id?: string | null;
  institute_id?: string | null;
  event_key: string;
  title: string;
  body: string;
  is_read: boolean;
  created_at: string;
}

export interface AuditLog {
  id: string;
  actor_id?: string | null;
  actor_name: string;
  actor_role: AppRole | 'system';
  institute_id?: string | null;
  action: string;
  entity_type: string;
  entity_id?: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface BackupJob {
  id: string;
  backup_type: 'scheduled_export' | 'manual_snapshot' | 'schema_dump';
  storage_path: string;
  size_bytes: number;
  checksum_sha256: string;
  row_counts: Record<string, number>;
  status: 'running' | 'completed' | 'verified' | 'failed';
  created_at: string;
}

export interface DashboardSummary {
  total_institutes: number;
  total_owners: number;
  total_teachers: number;
  total_students: number;
  active_users: number;
  total_courses: number;
  active_exams: number;
  new_admissions: number;
  today_present: number;
  today_absent: number;
  today_late: number;
  attendance_rate: number;
  total_fee_collection: number;
  pending_fees: number;
  total_payroll_paid: number;
  storage_used_bytes: number;
  storage_quota_bytes: number;
  bandwidth_30d_bytes: number;
  bandwidth_quota_bytes: number;
  institute_breakdown: Array<{
    institute_id: string;
    name: string;
    location: string;
    students: number;
    fee_collected: number;
    fee_pending: number;
    attendance_rate: number;
  }>;
  course_distribution: Array<{ name: string; value: number }>;
  monthly_collection: Array<{ month: string; collected: number; pending: number }>;
  attendance_trend: Array<{ date: string; rate: number; present: number; absent: number }>;
}

export interface SystemModeInfo {
  mode: 'supabase' | 'unconfigured';
  supabase_configured: boolean;
  pg_configured?: boolean;
  pg_table_count?: number;
  pg_pool_mode?: string;
  pg_error?: string;
  needs_bootstrap: boolean;
  ai_configured: boolean;
  app_name: string;
  brand_tagline: string;
  institutes_count: number;
}
