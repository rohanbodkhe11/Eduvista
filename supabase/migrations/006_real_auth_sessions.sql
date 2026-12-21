-- =============================================================================
-- 006_real_auth_sessions.sql
-- Adds persistent server-side auth credentials (scrypt hashes only, ZERO seeded
-- passwords), hashed session tokens, and role-scoped broadcast notifications
-- in PostgreSQL so every record persists across restarts without fake data.
-- =============================================================================

create table if not exists public.app_accounts (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  full_name text not null,
  phone text,
  role app_role not null,
  status account_status not null default 'active',
  institute_ids uuid[] not null default '{}',
  teacher_id uuid references public.teachers(id) on delete set null,
  student_id uuid references public.students(id) on delete set null,
  password_salt text not null,
  password_hash text not null,
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.app_sessions (
  token_hash text primary key,
  account_id uuid not null references public.app_accounts(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.app_broadcasts (
  id uuid primary key default gen_random_uuid(),
  recipient_role text not null default 'all',
  institute_id uuid references public.institutes(id) on delete cascade,
  event_key text not null default 'announcement',
  title text not null,
  body text not null,
  read_by uuid[] not null default '{}',
  created_by uuid references public.app_accounts(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.app_accounts enable row level security;
alter table public.app_sessions enable row level security;
alter table public.app_broadcasts enable row level security;

create index if not exists idx_app_sessions_expires on public.app_sessions(expires_at);
create index if not exists idx_app_broadcasts_created on public.app_broadcasts(created_at desc);
