-- =============================================================================
-- 002_rls_policies.sql
-- Strict Row Level Security (RLS) enforcing:
--   - Superadmin: full platform access (audited)
--   - Class Owner: assigned institutes only (consolidated across owned institutes)
--   - Teacher: assigned batches, shared academics, NO unauthorized financials
--   - Student: own records + permitted shared resources + leaderboard view
-- =============================================================================

-- Security-definer helper functions (avoid recursive RLS evaluation)
create or replace function public.current_user_role()
returns app_role language sql stable security definer set search_path = public as $$
  select role from user_roles where user_id = auth.uid() and is_primary = true limit 1;
$$;

create or replace function public.is_superadmin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from user_roles where user_id = auth.uid() and role = 'superadmin'
  );
$$;

create or replace function public.is_owner_of(p_institute_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_superadmin() or exists (
    select 1 from institute_memberships
    where user_id = auth.uid()
      and institute_id = p_institute_id
      and role = 'owner'
      and is_active = true
  );
$$;

create or replace function public.has_institute_membership(p_institute_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_superadmin() or exists (
    select 1 from institute_memberships
    where user_id = auth.uid()
      and institute_id = p_institute_id
      and is_active = true
  );
$$;

create or replace function public.current_teacher_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from teachers where user_id = auth.uid() limit 1;
$$;

create or replace function public.current_student_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from students where user_id = auth.uid() limit 1;
$$;

create or replace function public.is_teacher_of_batch(p_batch_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from teacher_batch_assignments tba
    join teachers t on t.id = tba.teacher_id
    where t.user_id = auth.uid() and tba.batch_id = p_batch_id
  );
$$;

-- Enable RLS on ALL tables
alter table platform_settings enable row level security;
alter table file_metadata enable row level security;
alter table storage_usage_logs enable row level security;
alter table institutes enable row level security;
alter table institute_settings enable row level security;
alter table profiles enable row level security;
alter table user_roles enable row level security;
alter table institute_memberships enable row level security;
alter table audit_logs enable row level security;
alter table academic_years enable row level security;
alter table courses enable row level security;
alter table subjects enable row level security;
alter table chapters enable row level security;
alter table topics enable row level security;
alter table batches enable row level security;
alter table teachers enable row level security;
alter table teacher_assignments enable row level security;
alter table teacher_batch_assignments enable row level security;
alter table students enable row level security;
alter table guardians enable row level security;
alter table admissions enable row level security;
alter table enrollments enable row level security;
alter table student_documents enable row level security;
alter table study_materials enable row level security;
alter table material_visibility enable row level security;
alter table assignments enable row level security;
alter table assignment_submissions enable row level security;
alter table assignment_evaluations enable row level security;
alter table attendance_sessions enable row level security;
alter table attendance_records enable row level security;
alter table fee_structures enable row level security;
alter table student_fee_accounts enable row level security;
alter table fee_installments enable row level security;
alter table fee_transactions enable row level security;
alter table fee_adjustments enable row level security;
alter table receipts enable row level security;
alter table salary_structures enable row level security;
alter table staff_payment_records enable row level security;
alter table staff_payment_adjustments enable row level security;
alter table quiz_generation_jobs enable row level security;
alter table quiz_sources enable row level security;
alter table question_banks enable row level security;
alter table questions enable row level security;
alter table question_options enable row level security;
alter table quizzes enable row level security;
alter table quiz_questions enable row level security;
alter table quiz_institutes enable row level security;
alter table quiz_batches enable row level security;
alter table quiz_attempts enable row level security;
alter table quiz_answers enable row level security;
alter table quiz_results enable row level security;
alter table quiz_evaluations enable row level security;
alter table ai_usage_logs enable row level security;
alter table notification_templates enable row level security;
alter table notifications enable row level security;
alter table notification_preferences enable row level security;
alter table device_tokens enable row level security;
alter table backup_jobs enable row level security;

-- PLATFORM & INSTITUTES
create policy "institutes_read_member" on institutes for select using (public.has_institute_membership(id) or public.is_superadmin());
create policy "institutes_manage_admin" on institutes for all using (public.is_superadmin() or public.is_owner_of(id));

create policy "platform_settings_read_auth" on platform_settings for select using (auth.uid() is not null);
create policy "platform_settings_write_super" on platform_settings for all using (public.is_superadmin());

create policy "profiles_self_read" on profiles for select using (id = auth.uid() or public.is_superadmin() or public.current_user_role() in ('owner', 'teacher'));
create policy "profiles_self_update" on profiles for update using (id = auth.uid() or public.is_superadmin());

create policy "user_roles_read" on user_roles for select using (user_id = auth.uid() or public.is_superadmin());
create policy "user_roles_write_super" on user_roles for all using (public.is_superadmin());

create policy "memberships_read" on institute_memberships for select using (user_id = auth.uid() or public.is_owner_of(institute_id));
create policy "memberships_write_owner" on institute_memberships for all using (public.is_owner_of(institute_id));

-- AUDIT LOGS (Append-only for authorized staff, readable by Superadmin/Owner)
create policy "audit_read" on audit_logs for select using (public.is_superadmin() or (institute_id is not null and public.is_owner_of(institute_id)));
create policy "audit_insert_auth" on audit_logs for insert with check (auth.uid() is not null);

-- SHARED ACADEMICS (Readable by all authenticated users, writable by Superadmin/Owner)
create policy "academic_years_read" on academic_years for select using (auth.uid() is not null);
create policy "academic_years_write" on academic_years for all using (public.is_superadmin() or public.current_user_role() = 'owner');

create policy "courses_read" on courses for select using (auth.uid() is not null);
create policy "courses_write" on courses for all using (public.is_superadmin() or public.current_user_role() = 'owner');

create policy "subjects_read" on subjects for select using (auth.uid() is not null);
create policy "subjects_write" on subjects for all using (public.is_superadmin() or public.current_user_role() = 'owner');

create policy "chapters_read" on chapters for select using (auth.uid() is not null);
create policy "chapters_write" on chapters for all using (public.is_superadmin() or public.current_user_role() = 'owner');

create policy "topics_read" on topics for select using (auth.uid() is not null);
create policy "topics_write" on topics for all using (public.is_superadmin() or public.current_user_role() = 'owner');

create policy "batches_read" on batches for select using (public.has_institute_membership(institute_id));
create policy "batches_write" on batches for all using (public.is_owner_of(institute_id));

-- STUDENTS & ADMISSIONS (Strictly institute-isolated; student sees ONLY self)
create policy "students_select" on students for select using (
  public.is_owner_of(institute_id)
  or user_id = auth.uid()
  or exists (
    select 1 from enrollments e
    where e.student_id = students.id and public.is_teacher_of_batch(e.batch_id)
  )
);
create policy "students_manage_owner" on students for all using (public.is_owner_of(institute_id));

create policy "guardians_select" on guardians for select using (
  exists (
    select 1 from students s
    where s.id = guardians.student_id and (public.is_owner_of(s.institute_id) or s.user_id = auth.uid())
  )
);
create policy "guardians_manage_owner" on guardians for all using (
  exists (select 1 from students s where s.id = guardians.student_id and public.is_owner_of(s.institute_id))
);

create policy "admissions_owner" on admissions for all using (public.is_owner_of(institute_id));
create policy "enrollments_select" on enrollments for select using (
  public.is_owner_of(institute_id)
  or student_id = public.current_student_id()
  or public.is_teacher_of_batch(batch_id)
);
create policy "enrollments_manage_owner" on enrollments for all using (public.is_owner_of(institute_id));

-- TEACHERS (Shared directory, private salary strictly isolated)
create policy "teachers_select" on teachers for select using (
  public.is_superadmin()
  or user_id = auth.uid()
  or public.current_user_role() = 'owner'
  or exists (
    select 1 from teacher_assignments ta
    where ta.teacher_id = teachers.id and public.has_institute_membership(ta.institute_id)
  )
);
create policy "teachers_manage_owner" on teachers for all using (public.is_superadmin() or public.current_user_role() = 'owner');

-- ATTENDANCE (Institute-specific)
create policy "attendance_sessions_select" on attendance_sessions for select using (
  public.is_owner_of(institute_id) or public.is_teacher_of_batch(batch_id)
);
create policy "attendance_sessions_write" on attendance_sessions for all using (
  public.is_owner_of(institute_id) or public.is_teacher_of_batch(batch_id)
);
create policy "attendance_records_select" on attendance_records for select using (
  public.is_owner_of(institute_id)
  or student_id = public.current_student_id()
  or exists (
    select 1 from attendance_sessions s
    where s.id = attendance_records.session_id and public.is_teacher_of_batch(s.batch_id)
  )
);
create policy "attendance_records_write" on attendance_records for all using (
  public.is_owner_of(institute_id)
  or exists (
    select 1 from attendance_sessions s
    where s.id = attendance_records.session_id and public.is_teacher_of_batch(s.batch_id)
  )
);

-- FINANCE (Strictly Owner/Superadmin; Student sees ONLY own fees; Teachers BLOCKED)
create policy "fee_accounts_select" on student_fee_accounts for select using (
  public.is_owner_of(institute_id) or student_id = public.current_student_id()
);
create policy "fee_accounts_write" on student_fee_accounts for all using (public.is_owner_of(institute_id));

create policy "fee_transactions_select" on fee_transactions for select using (
  public.is_owner_of(institute_id) or student_id = public.current_student_id()
);
create policy "fee_transactions_insert" on fee_transactions for insert with check (public.is_owner_of(institute_id));
-- NO UPDATE OR DELETE policy on fee_transactions => immutable ledger enforced by PostgreSQL!

create policy "fee_adjustments_select" on fee_adjustments for select using (public.is_owner_of(institute_id));
create policy "fee_adjustments_insert" on fee_adjustments for insert with check (public.is_owner_of(institute_id));

create policy "receipts_select" on receipts for select using (
  public.is_owner_of(institute_id) or student_id = public.current_student_id()
);

-- STAFF PAYROLL (Owner/Superadmin or the specific Teacher viewing own record)
create policy "staff_payments_select" on staff_payment_records for select using (
  public.is_owner_of(institute_id) or teacher_id = public.current_teacher_id()
);
create policy "staff_payments_write" on staff_payment_records for all using (public.is_owner_of(institute_id));

-- LMS MATERIALS (Shared once, filtered by material_visibility)
create policy "materials_select" on study_materials for select using (
  public.is_superadmin()
  or public.current_user_role() = 'owner'
  or (
    is_published = true and exists (
      select 1 from material_visibility mv
      where mv.material_id = study_materials.id
        and public.has_institute_membership(mv.institute_id)
    )
  )
  or uploaded_by = auth.uid()
);
create policy "materials_write" on study_materials for all using (
  public.is_superadmin() or public.current_user_role() in ('owner', 'teacher')
);

-- QUESTION BANK & ANSWER KEY PROTECTION
-- Students can read quiz questions via server RPC only; direct option `is_correct` is blocked during active exams.
create policy "questions_staff" on questions for all using (
  public.is_superadmin() or public.current_user_role() in ('owner', 'teacher')
);
create policy "question_options_staff" on question_options for all using (
  public.is_superadmin() or public.current_user_role() in ('owner', 'teacher')
);

create policy "quizzes_select" on quizzes for select using (
  public.is_superadmin()
  or public.current_user_role() in ('owner', 'teacher')
  or (
    status in ('published', 'scheduled', 'closed') and exists (
      select 1 from quiz_institutes qi
      where qi.quiz_id = quizzes.id and public.has_institute_membership(qi.institute_id)
    )
  )
);
create policy "quizzes_write" on quizzes for all using (
  public.is_superadmin() or public.current_user_role() in ('owner', 'teacher')
);

create policy "quiz_attempts_select" on quiz_attempts for select using (
  public.is_owner_of(institute_id) or student_id = public.current_student_id()
);
create policy "quiz_attempts_insert" on quiz_attempts for insert with check (
  student_id = public.current_student_id()
);

create policy "quiz_answers_own" on quiz_answers for all using (
  exists (
    select 1 from quiz_attempts qa
    where qa.id = quiz_answers.attempt_id
      and qa.student_id = public.current_student_id()
      and qa.status = 'in_progress'
      and now() <= qa.server_deadline_at
  )
);

-- Students CANNOT insert/update quiz_results (evaluated strictly by server/RPC)
create policy "quiz_results_select" on quiz_results for select using (
  public.is_owner_of(institute_id)
  or student_id = public.current_student_id()
  or public.current_user_role() = 'teacher'
);

-- NOTIFICATIONS
create policy "notifications_own" on notifications for select using (recipient_id = auth.uid() or public.is_superadmin());
create policy "notifications_update_own" on notifications for update using (recipient_id = auth.uid());

-- BACKUPS & STORAGE MONITORING (Superadmin/Owner)
create policy "backup_jobs_super" on backup_jobs for all using (public.is_superadmin());
create policy "storage_usage_admin" on storage_usage_logs for select using (public.is_superadmin() or (institute_id is not null and public.is_owner_of(institute_id)));
create policy "file_metadata_select" on file_metadata for select using (
  is_public = true or uploaded_by = auth.uid() or public.is_superadmin() or (institute_id is not null and public.has_institute_membership(institute_id))
);
create policy "file_metadata_insert" on file_metadata for insert with check (auth.uid() = uploaded_by);
