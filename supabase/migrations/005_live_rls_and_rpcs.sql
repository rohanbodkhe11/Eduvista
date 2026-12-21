-- =============================================================================
-- 005_live_rls_and_rpcs.sql
-- Enables Row Level Security on ALL 58 tables and adds helper functions +
-- atomic fee payment / exam evaluation RPCs compatible with the existing
-- answer_keys / question_options / questions / quizzes / subjects schema.
-- =============================================================================

create or replace function public.current_user_role()
returns app_role language sql stable security definer set search_path = public as $$
  select role from user_roles where user_id = auth.uid() and is_primary = true limit 1;
$$;

create or replace function public.is_superadmin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_roles where user_id = auth.uid() and role = 'superadmin');
$$;

create or replace function public.is_owner_of(p_institute_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_superadmin() or exists (
    select 1 from institute_memberships
    where user_id = auth.uid() and institute_id = p_institute_id and role = 'owner' and is_active = true
  );
$$;

create or replace function public.has_institute_membership(p_institute_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_superadmin() or exists (
    select 1 from institute_memberships
    where user_id = auth.uid() and institute_id = p_institute_id and is_active = true
  );
$$;

create or replace function public.current_student_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from students where user_id = auth.uid() limit 1;
$$;

create or replace function public.current_teacher_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from teachers where user_id = auth.uid() limit 1;
$$;

-- Enable RLS on all 58 public tables
do $$ declare tbl record;
begin
  for tbl in
    select tablename from pg_tables where schemaname = 'public'
  loop
    execute format('alter table public.%I enable row level security;', tbl.tablename);
  end loop;
end $$;

-- Core idempotent RLS policies
drop policy if exists "institutes_read" on institutes;
create policy "institutes_read" on institutes for select using (public.has_institute_membership(id) or public.is_superadmin());
drop policy if exists "institutes_write" on institutes;
create policy "institutes_write" on institutes for all using (public.is_superadmin() or public.is_owner_of(id));

drop policy if exists "courses_read" on courses;
create policy "courses_read" on courses for select using (auth.uid() is not null);
drop policy if exists "courses_write" on courses;
create policy "courses_write" on courses for all using (public.is_superadmin() or public.current_user_role() = 'owner');

drop policy if exists "subjects_read" on subjects;
create policy "subjects_read" on subjects for select using (auth.uid() is not null);
drop policy if exists "subjects_write" on subjects;
create policy "subjects_write" on subjects for all using (public.is_superadmin() or public.current_user_role() = 'owner');

drop policy if exists "students_select" on students;
create policy "students_select" on students for select using (
  public.is_owner_of(institute_id) or user_id = auth.uid()
);
drop policy if exists "students_write" on students;
create policy "students_write" on students for all using (public.is_owner_of(institute_id));

drop policy if exists "fee_accounts_select" on student_fee_accounts;
create policy "fee_accounts_select" on student_fee_accounts for select using (
  public.is_owner_of(institute_id) or student_id = public.current_student_id()
);
drop policy if exists "fee_transactions_select" on fee_transactions;
create policy "fee_transactions_select" on fee_transactions for select using (
  public.is_owner_of(institute_id) or student_id = public.current_student_id()
);
drop policy if exists "fee_transactions_insert" on fee_transactions;
create policy "fee_transactions_insert" on fee_transactions for insert with check (public.is_owner_of(institute_id));

-- Strictly lock answer_keys from students (only staff/server RPC can access)
drop policy if exists "answer_keys_staff_only" on answer_keys;
create policy "answer_keys_staff_only" on answer_keys for all using (
  public.is_superadmin() or public.current_user_role() in ('owner', 'teacher')
);

drop policy if exists "profiles_self" on profiles;
create policy "profiles_self" on profiles for select using (id = auth.uid() or public.is_superadmin() or public.current_user_role() in ('owner', 'teacher'));

drop policy if exists "user_roles_read" on user_roles;
create policy "user_roles_read" on user_roles for select using (user_id = auth.uid() or public.is_superadmin());

drop policy if exists "audit_read" on audit_logs;
create policy "audit_read" on audit_logs for select using (public.is_superadmin() or (institute_id is not null and public.is_owner_of(institute_id)));
drop policy if exists "audit_insert" on audit_logs;
create policy "audit_insert" on audit_logs for insert with check (auth.uid() is not null);

drop policy if exists "notifications_own" on notifications;
create policy "notifications_own" on notifications for select using (recipient_id = auth.uid() or public.is_superadmin());
drop policy if exists "notifications_update_own" on notifications;
create policy "notifications_update_own" on notifications for update using (recipient_id = auth.uid());

drop policy if exists "backup_jobs_super" on backup_jobs;
create policy "backup_jobs_super" on backup_jobs for all using (public.is_superadmin());

-- Atomic Idempotent Fee Payment RPC
create or replace function public.record_fee_payment(
  p_idempotency_key text,
  p_fee_account_id uuid,
  p_amount numeric,
  p_payment_method payment_method,
  p_reference_number text default null,
  p_notes text default null,
  p_payment_date date default current_date
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_account student_fee_accounts%rowtype;
  v_existing fee_transactions%rowtype;
  v_tx fee_transactions%rowtype;
  v_inst institutes%rowtype;
  v_receipt_no text;
  v_receipt_id uuid;
begin
  if p_amount <= 0 then
    raise exception 'Payment amount must be greater than zero';
  end if;
  select * into v_existing from fee_transactions where idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('duplicate', true, 'transaction_id', v_existing.id, 'amount', v_existing.amount);
  end if;
  select * into v_account from student_fee_accounts where id = p_fee_account_id for update;
  if not found then
    raise exception 'Fee account not found';
  end if;
  if not public.is_owner_of(v_account.institute_id) then
    raise exception 'Unauthorized';
  end if;
  if p_amount > v_account.balance_due then
    raise exception 'Amount exceeds balance due of %', v_account.balance_due;
  end if;
  select * into v_inst from institutes where id = v_account.institute_id;
  insert into fee_transactions (
    idempotency_key, fee_account_id, institute_id, student_id,
    amount, payment_method, payment_date, reference_number, notes, recorded_by
  ) values (
    p_idempotency_key, v_account.id, v_account.institute_id, v_account.student_id,
    p_amount, p_payment_method, p_payment_date, p_reference_number, p_notes, auth.uid()
  ) returning * into v_tx;
  update student_fee_accounts set total_paid = total_paid + p_amount where id = v_account.id;
  v_receipt_no := v_inst.receipt_prefix || '-' || to_char(now(), 'YYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  insert into receipts (receipt_number, transaction_id, institute_id, student_id, amount)
  values (v_receipt_no, v_tx.id, v_account.institute_id, v_account.student_id, p_amount)
  returning id into v_receipt_id;
  return jsonb_build_object('duplicate', false, 'transaction_id', v_tx.id, 'receipt_id', v_receipt_id, 'receipt_number', v_receipt_no);
end;
$$;

-- Server-Authoritative Quiz Submission RPC (uses existing answer_keys table!)
create or replace function public.submit_quiz_attempt(p_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_attempt quiz_attempts%rowtype;
  v_quiz quizzes%rowtype;
  v_correct integer := 0;
  v_incorrect integer := 0;
  v_unanswered integer := 0;
  v_marks numeric(7,2) := 0;
  v_time_taken integer;
  v_rec record;
  v_correct_ids uuid[];
begin
  select * into v_attempt from quiz_attempts where id = p_attempt_id for update;
  if not found then raise exception 'Attempt not found'; end if;
  if v_attempt.status in ('submitted', 'evaluated') then raise exception 'Already submitted'; end if;
  select * into v_quiz from quizzes where id = v_attempt.quiz_id;
  v_time_taken := least(coalesce(v_quiz.duration_minutes, 30) * 60, greatest(1, extract(epoch from (now() - v_attempt.started_at))::integer));
  for v_rec in
    select q.id, coalesce(q.marks, 1) as q_marks, qa.selected_option_ids
    from questions q
    left join quiz_answers qa on qa.attempt_id = p_attempt_id and qa.question_id = q.id
    where q.quiz_id = v_quiz.id
  loop
    if v_rec.selected_option_ids is null or array_length(v_rec.selected_option_ids, 1) is null then
      v_unanswered := v_unanswered + 1;
    else
      select array_agg(option_id order by option_id) into v_correct_ids
      from answer_keys where question_id = v_rec.id;
      if (select array_agg(x order by x) from unnest(v_rec.selected_option_ids) x) = v_correct_ids then
        v_correct := v_correct + 1;
        v_marks := v_marks + v_rec.q_marks;
      else
        v_incorrect := v_incorrect + 1;
        if coalesce(v_quiz.negative_marking, false) then
          v_marks := v_marks - coalesce(v_quiz.negative_marks_per_wrong, 0);
        end if;
      end if;
    end if;
  end loop;
  v_marks := greatest(0, v_marks);
  update quiz_attempts set status = 'evaluated', submitted_at = now(), auto_submitted = (now() > server_deadline_at), time_taken_seconds = v_time_taken where id = p_attempt_id;
  insert into quiz_results (attempt_id, quiz_id, student_id, institute_id, marks_obtained, max_marks, percentage, correct_count, incorrect_count, unanswered_count, time_taken_seconds)
  values (p_attempt_id, v_quiz.id, v_attempt.student_id, v_attempt.institute_id, v_marks, coalesce(v_quiz.total_marks, 30), round((v_marks / nullif(coalesce(v_quiz.total_marks, 30), 0)) * 100, 2), v_correct, v_incorrect, v_unanswered, v_time_taken)
  on conflict (attempt_id) do nothing;
  return jsonb_build_object('marks_obtained', v_marks, 'correct', v_correct, 'incorrect', v_incorrect, 'unanswered', v_unanswered, 'time_taken_seconds', v_time_taken);
end;
$$;

-- Updated_at trigger helper
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
