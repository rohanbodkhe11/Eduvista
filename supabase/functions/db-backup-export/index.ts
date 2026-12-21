// Supabase Edge Function: db-backup-export
// Triggered by scheduled cron / Superadmin for JSON table snapshots & audit logging.
// For full binary pg_dump + PITR-compatible backups, run .github/workflows/supabase-backup.yml.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const BACKUP_TABLES = [
  "institutes", "courses", "subjects", "chapters", "batches",
  "teachers", "students", "guardians", "admissions", "enrollments",
  "attendance_sessions", "attendance_records", "student_fee_accounts",
  "fee_transactions", "receipts", "staff_payment_records", "questions", "quizzes", "quiz_results"
];

Deno.serve(async (req) => {
  const admin = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
  );

  const counts: Record<string, number> = {};
  const payload: Record<string, unknown[]> = {};

  for (const table of BACKUP_TABLES) {
    const { data, count } = await admin.from(table).select("*", { count: "exact" }).limit(10000);
    payload[table] = data ?? [];
    counts[table] = count ?? (data?.length ?? 0);
  }

  const serialized = JSON.stringify({ exported_at: new Date().toISOString(), counts, data: payload });
  const bytes = new TextEncoder().encode(serialized);
  const path = `snapshots/backup_${new Date().toISOString().replace(/[:.]/g, "-")}.json`;

  await admin.storage.from("db-backups").upload(path, bytes, { contentType: "application/json" });
  await admin.from("backup_jobs").insert({
    backup_type: "scheduled_export",
    storage_path: path,
    size_bytes: bytes.byteLength,
    row_counts: counts,
    status: "completed",
    notes: "Edge Function JSON snapshot export",
  });

  return new Response(JSON.stringify({ path, size_bytes: bytes.byteLength, counts }), {
    headers: { "Content-Type": "application/json" },
  });
});
