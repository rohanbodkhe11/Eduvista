-- 009_study_material_blobs.sql
-- Idempotent persistent fallback storage table for Study Materials (PDFs & images)
-- when SUPABASE_SERVICE_ROLE_KEY / Supabase Storage is not configured yet.
-- file_metadata stays strictly metadata-only (no blobs).

create table if not exists study_material_blobs (
  file_id uuid primary key references file_metadata(id) on delete cascade,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  content bytea not null,
  created_at timestamptz not null default now()
);

alter table study_material_blobs enable row level security;

-- Lock down direct anon/authenticated client access; files are served strictly
-- through the authenticated /api/materials/:id/file backend route after institute checks.
drop policy if exists "deny_direct_study_material_blobs" on study_material_blobs;
create policy "deny_direct_study_material_blobs"
  on study_material_blobs
  for all
  to anon, authenticated
  using (false)
  with check (false);
