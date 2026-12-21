-- =============================================================================
-- seed.sql (DEVELOPMENT / INITIAL CONFIGURATION SEED ONLY)
-- Configures the initial 3 coaching institutes, academic year, courses,
-- subjects, chapters, bilingual notification templates, and default exam preset.
-- =============================================================================

insert into platform_settings (app_name, brand_tagline, ai_provider, ai_model)
values ('Coaching ERP + LMS', 'Centralized Multi-Institute Academic Platform', 'gemini', 'gemini-helium')
on conflict do nothing;

insert into academic_years (label, start_date, end_date, is_current)
values ('2026-27', '2026-06-01', '2027-05-31', true)
on conflict (label) do nothing;

-- Initial 3 institutes (stored dynamically in DB — never hardcoded in UI)
insert into institutes (code, name, location, address, contact_phone, email, admission_prefix, receipt_prefix)
values
  ('ECC-GB', 'Excellence Coaching Classes', 'Galle Borgaon', 'Main Road, Galle Borgaon, Chhatrapati Sambhajinagar', '+91 98000 00001', 'excellence@coachingerp.edu', 'ECC', 'ECC-R'),
  ('SCC-DG', 'Saraswati Coaching Classes', 'Devgaon', 'College Road, Devgaon, Chhatrapati Sambhajinagar', '+91 98000 00002', 'saraswati@coachingerp.edu', 'SCC', 'SCC-R'),
  ('DSP-KH', 'DSP Coaching Classes', 'Khultabad', 'Station Road, Khultabad, Chhatrapati Sambhajinagar', '+91 98000 00003', 'dsp@coachingerp.edu', 'DSP', 'DSP-R')
on conflict (code) do nothing;

insert into institute_settings (institute_id)
select id from institutes
on conflict (institute_id) do nothing;

-- Shared Courses
insert into courses (code, name, exam_target, description, default_fee)
values
  ('MHT-CET', 'MHT-CET Integrated (PCM/PCB)', 'MHT-CET', 'Complete engineering & pharmacy entrance preparation with board alignment.', 32000),
  ('NEET', 'NEET-UG Medical Foundation', 'NEET', 'Comprehensive Physics, Chemistry & Biology program for NEET-UG aspirants.', 45000),
  ('JEE-MAIN', 'JEE Main Engineering', 'JEE Main', 'Problem-solving intensive track for Physics, Chemistry & Mathematics.', 48000),
  ('HSC-12', 'Maharashtra HSC Class 12', 'HSC Board', 'State board curriculum mastery with practicals and descriptive writing.', 24000)
on conflict (code) do nothing;

-- Shared Subjects
insert into subjects (course_id, code, name, sort_order)
select c.id, s.code, s.name, s.ord
from courses c
join (values
  ('MHT-CET','PHY','Physics',1),('MHT-CET','CHE','Chemistry',2),('MHT-CET','MAT','Mathematics',3),('MHT-CET','BIO','Biology',4),
  ('NEET','PHY','Physics',1),('NEET','CHE','Chemistry',2),('NEET','BIO','Biology',3),
  ('JEE-MAIN','PHY','Physics',1),('JEE-MAIN','CHE','Chemistry',2),('JEE-MAIN','MAT','Mathematics',3),
  ('HSC-12','PHY','Physics',1),('HSC-12','CHE','Chemistry',2),('HSC-12','MAT','Mathematics',3),('HSC-12','BIO','Biology',4)
) as s(ccode, code, name, ord) on s.ccode = c.code
on conflict (course_id, code) do nothing;

-- Bilingual Notification Templates (English + Marathi)
insert into notification_templates (event_key, language, title_template, body_template)
values
  ('student_absence', 'en', 'Attendance Alert — {{student_name}}', 'Dear Parent, {{student_name}} was marked absent at {{institute_name}} on {{date}}. Please contact the office for updates.'),
  ('student_absence', 'mr', 'हजेरी सूचना — {{student_name}}', 'प्रिय पालक, {{student_name}} दि. {{date}} रोजी {{institute_name}} येथे अनुपस्थित होता/होती. कृपया अधिक माहितीसाठी कार्यालयाशी संपर्क साधा.'),
  ('fee_due', 'en', 'Fee Reminder — {{student_name}}', 'Reminder: An installment of ₹{{amount}} for {{student_name}} at {{institute_name}} is due on {{due_date}}.'),
  ('fee_due', 'mr', 'फी स्मरणपत्र — {{student_name}}', 'स्मरणपत्र: {{institute_name}} मधील {{student_name}} यांचा ₹{{amount}} चा हप्ता दि. {{due_date}} रोजी देय आहे.'),
  ('exam_published', 'en', 'New Examination Published — {{exam_title}}', '{{exam_title}} ({{duration}} mins, {{marks}} marks) is now scheduled. Please attempt before {{ends_at}}.'),
  ('exam_published', 'mr', 'नवीन परीक्षा जाहीर — {{exam_title}}', '{{exam_title}} ({{duration}} मिनिटे, {{marks}} गुण) जाहीर झाली आहे. कृपया {{ends_at}} पूर्वी परीक्षा द्या.')
on conflict (event_key, language) do nothing;

-- Default MHT-CET Physics 30Q / 30min Exam Template
insert into quizzes (
  title, instructions, course_id, subject_id, difficulty,
  duration_minutes, total_questions, marks_per_question,
  negative_marking, negative_marks_per_wrong, max_marks, status
)
select
  'MHT-CET Physics Standard Template (30Q · 30 Min)',
  '30 single-correct MCQs. 1 mark per correct answer. No negative marking. Server-timed.',
  c.id, s.id, 'mixed', 30, 30, 1.00, false, 0.00, 30.00, 'draft'
from courses c
join subjects s on s.course_id = c.id and s.code = 'PHY'
where c.code = 'MHT-CET'
on conflict do nothing;
