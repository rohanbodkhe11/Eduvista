// Supabase Edge Function: exam-submit
// Server-authoritative examination finalization calling submit_quiz_attempt RPC.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });

  const userClient = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_ANON_KEY") ?? "",
    { global: { headers: { Authorization: authHeader } } }
  );

  const { attemptId } = await req.json();
  if (!attemptId) return new Response(JSON.stringify({ error: "attemptId required" }), { status: 400 });

  const { data, error } = await userClient.rpc("submit_quiz_attempt", { p_attempt_id: attemptId });
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 400 });

  return new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
});
