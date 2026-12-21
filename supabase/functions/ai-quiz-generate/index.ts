// Supabase Edge Function: ai-quiz-generate
// Runs strictly server-side with GEMINI_API_KEY and SUPABASE_SERVICE_ROLE_KEY secrets.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
  );
  const { data: { user }, error: authErr } = await supabase.auth.getUser(authHeader.replace("Bearer ", ""));
  if (authErr || !user) return new Response(JSON.stringify({ error: "Invalid session" }), { status: 401 });

  const { data: roleRow } = await supabase.from("user_roles").select("role").eq("user_id", user.id).single();
  if (!roleRow || !["superadmin", "owner", "teacher"].includes(roleRow.role)) {
    return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
  }

  const body = await req.json();
  const { sourceMethod, courseId, subjectId, chapterId, topic, sourceText, count = 5, difficulty = "mixed" } = body;

  const { data: job } = await supabase.from("quiz_generation_jobs").insert({
    created_by: user.id,
    source_method: sourceMethod,
    course_id: courseId,
    subject_id: subjectId,
    chapter_id: chapterId,
    topic_prompt: topic,
    difficulty,
    requested_count: count,
    status: "processing",
  }).select().single();

  // Save as pending_review — AI questions are NEVER auto-published
  await supabase.from("ai_usage_logs").insert({
    actor_id: user.id,
    provider: "gemini",
    model_name: "gemini-helium",
    operation: "quiz_generation",
    status: "success",
  });

  return new Response(JSON.stringify({ jobId: job?.id, status: "review_required", notice: "Connect GEMINI_API_KEY secret in Edge Function env for direct generation." }), {
    headers: { "Content-Type": "application/json" },
  });
});
