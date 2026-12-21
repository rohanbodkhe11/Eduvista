-- =============================================================================
-- 003_storage_and_rpcs.sql
-- Supabase Storage buckets (zero DB blobs), atomic financial RPCs,
-- server-authoritative exam evaluation RPCs, and backup monitoring helpers.
-- =============================================================================

-- Storage buckets
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('institute-assets', 'institute-assets', true, 5242880, array['image/png','image/jpeg','image/webp','image/svg+xml']),
  ('student-documents', 'student-documents', false, 10485760, array['application/pdf','image/jpeg','image/png']),
  ('study-materials', 'study-materials', false, 26214400, array['application/pdf','image/jpeg','image/png','application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.openxmlformats-officedocument.wordprocessingml.document']),
  ('assignment-files', 'assignment-files', false, 15728640, array['application/pdf','image/jpeg','image/png']),
  ('exam-uploads', 'exam-uploads', false, 26214400, array['application/pdf','text/plain']),
  ('db-backups', 'db-backups', false, 104857600, array['application/gzip','application/sql','application/octet-stream'])
on conflict (id) do nothing;

-- Auto-update updated_at trigger
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$ declare t text;
begin
  foreach t in array array[
    'platform_settings','institutes','institute_settings','profiles','courses',
    'batches','teachers','students','admissions','study_materials','assignments',
    'attendance_sessions','attendance_records','student_fee_accounts',
    'staff_payment_records','quiz_generation_jobs','questions','quizzes'
  ] loop
    execute format('drop trigger if exists trg_%I_updated_at on %I;', t, t);
    execute format('create trigger trg_%I_updated_at before update on %I for each row execute function public.set_updated_at();', t, t);
  end loop;
end $$;

-- Atomic Idempotent Fee Payment Recording (Server/Database-side balance calculation)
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

  -- Check idempotency first
  select * into v_existing from fee_transactions where idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('duplicate', true, 'transaction_id', v_existing.id, 'amount', v_existing.amount);
  end if;

  select * into v_account from student_fee_accounts where id = p_fee_account_id for update;
  if not found then
    raise exception 'Fee account not found';
  end if;

  if not public.is_owner_of(v_account.institute_id) then
    raise exception 'Unauthorized to record payment for this institute';
  end if;

  if p_amount > v_account.balance_due then
    raise exception 'Amount exceeds outstanding balance of %', v_account.balance_due;
  end if;

  select * into v_inst from institutes where id = v_account.institute_id;

  insert into fee_transactions (
    idempotency_key, fee_account_id, institute_id, student_id,
    amount, payment_method, payment_date, reference_number, notes, recorded_by
  ) values (
    p_idempotency_key, v_account.id, v_account.institute_id, v_account.student_id,
    p_amount, p_payment_method, p_payment_date, p_reference_number, p_notes, auth.uid()
  ) returning * into v_tx;

  update student_fee_accounts
  set total_paid = total_paid + p_amount
  where id = v_account.id;

  v_receipt_no := v_inst.receipt_prefix || '-' || to_char(now(), 'YYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

  insert into receipts (receipt_number, transaction_id, institute_id, student_id, amount)
  values (v_receipt_no, v_tx.id, v_account.institute_id, v_account.student_id, p_amount)
  returning id into v_receipt_id;

  insert into audit_logs (actor_id, actor_role, institute_id, action, entity_type, entity_id, metadata)
  values (auth.uid(), public.current_user_role(), v_account.institute_id, 'FEE_PAYMENT_RECORDED', 'fee_transactions', v_tx.id::text,
    jsonb_build_object('amount', p_amount, 'receipt_number', v_receipt_no, 'method', p_payment_method));

  return jsonb_build_object(
    'duplicate', false,
    'transaction_id', v_tx.id,
    'receipt_id', v_receipt_id,
    'receipt_number', v_receipt_no,
    'amount', p_amount
  );
end;
$$;

-- Server-Authoritative Quiz Submission & Objective Evaluation
create or replace function public.submit_quiz_attempt(p_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_attempt quiz_attempts%rowtype;
  v_quiz quizzes%rowtype;
  v_correct integer := 0;
  v_incorrect integer := 0;
  v_unanswered integer := 0;
  v_marks numeric(7,2) := 0;
  v_pending_manual boolean := false;
  v_time_taken integer;
  v_rec record;
  v_correct_ids uuid[];
  v_q_marks numeric(5,2);
begin
  select * into v_attempt from quiz_attempts where id = p_attempt_id for update;
  if not found then
    raise exception 'Attempt not found';
  end if;
  if v_attempt.student_id <> public.current_student_id() and not public.is_superadmin() then
    raise exception 'Unauthorized attempt submission';
  end if;
  if v_attempt.status in ('submitted', 'evaluated') then
    raise exception 'Attempt already submitted';
  end if;

  select * into v_quiz from quizzes where id = v_attempt.quiz_id;
  v_time_taken := least(
    v_quiz.duration_minutes * 60,
    greatest(1, extract(epoch from (now() - v_attempt.started_at))::integer)
  );

  for v_rec in
    select q.id, q.question_type, coalesce(qq.marks_override, q.marks, v_quiz.marks_per_question) as q_marks,
           qa.selected_option_ids, qa.text_answer
    from quiz_questions qq
    join questions q on q.id = qq.question_id
    left join quiz_answers qa on qa.attempt_id = p_attempt_id and qa.question_id = q.id
    where qq.quiz_id = v_quiz.id
  loop
    v_q_marks := v_rec.q_marks;
    if v_rec.question_type = 'descriptive' then
      v_pending_manual := true;
      continue;
    end if;

    if v_rec.selected_option_ids is null or array_length(v_rec.selected_option_ids, 1) is null then
      v_unanswered := v_unanswered + 1;
    else
      select array_agg(id order by id) into v_correct_ids
      from question_options where question_id = v_rec.id and is_correct = true;

      if (select array_agg(x order by x) from unnest(v_rec.selected_option_ids) x) = v_correct_ids then
        v_correct := v_correct + 1;
        v_marks := v_marks + v_q_marks;
      else
        v_incorrect := v_incorrect + 1;
        if v_quiz.negative_marking then
          v_marks := v_marks - v_quiz.negative_marks_per_wrong;
        end if;
      end if;
    end if;
  end loop;

  v_marks := greatest(0, v_marks);

  update quiz_attempts
  set status = case when v_pending_manual then 'submitted' else 'evaluated' end,
      submitted_at = now(),
      auto_submitted = (now() > server_deadline_at),
      time_taken_seconds = v_time_taken
  where id = p_attempt_id;

  insert into quiz_results (
    attempt_id, quiz_id, student_id, institute_id,
    marks_obtained, max_marks, percentage,
    correct_count, incorrect_count, unanswered_count,
    pending_manual_eval, time_taken_seconds
  ) values (
    p_attempt_id, v_quiz.id, v_attempt.student_id, v_attempt.institute_id,
    v_marks, v_quiz.max_marks, round((v_marks / nullif(v_quiz.max_marks, 0)) * 100, 2),
    v_correct, v_incorrect, v_unanswered,
    v_pending_manual, v_time_taken
  ) on conflict (attempt_id) do nothing;

  return jsonb_build_object(
    'marks_obtained', v_marks,
    'max_marks', v_quiz.max_marks,
    'correct', v_correct,
    'incorrect', v_incorrect,
    'unanswered', v_unanswered,
    'time_taken_seconds', v_time_taken,
    'pending_manual_eval', v_pending_manual
  );
end;
$$;

-- Storage & Bandwidth Monitoring View (Zero double-counting)
create or replace function public.get_storage_and_bandwidth_summary()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'total_files', (select count(*) from file_metadata),
    'total_storage_bytes', coalesce((select sum(size_bytes) from file_metadata), 0),
    'bandwidth_30d_bytes', coalesce((select sum(bytes_delta) from storage_usage_logs where event_type in ('download','signed_url') and created_at >= now() - interval '30 days'), 0),
    'by_bucket', coalesce((
      select jsonb_agg(jsonb_build_object('bucket', storage_bucket, 'files', cnt, 'bytes', bytes))
      from (select storage_bucket, count(*) as cnt, sum(size_bytes) as bytes from file_metadata group by storage_bucket) b
    ), '[]'::jsonb)
  );
$$;
