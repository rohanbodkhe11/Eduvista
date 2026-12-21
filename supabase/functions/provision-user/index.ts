// Supabase Edge Function: provision-user
// Securely provisions Owner / Teacher / Student Auth accounts without exposing service role key.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });

  const admin = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
  );

  const { data: { user } } = await admin.auth.getUser(authHeader.replace("Bearer ", ""));
  if (!user) return new Response(JSON.stringify({ error: "Invalid token" }), { status: 401 });

  const { data: callerRole } = await admin.from("user_roles").select("role").eq("user_id", user.id).single();
  if (!callerRole || !["superadmin", "owner"].includes(callerRole.role)) {
    return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
  }

  const { email, fullName, phone, targetRole, instituteIds } = await req.json();
  if (targetRole === "superadmin" && callerRole.role !== "superadmin") {
    return new Response(JSON.stringify({ error: "Only superadmin can provision superadmins" }), { status: 403 });
  }

  // Invite by email — NEVER store or return plaintext passwords
  const { data: invited, error } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { full_name: fullName },
  });
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 400 });

  await admin.from("profiles").insert({ id: invited.user.id, email, full_name: fullName, phone, status: "active" });
  await admin.from("user_roles").insert({ user_id: invited.user.id, role: targetRole, assigned_by: user.id });

  for (const instId of instituteIds ?? []) {
    await admin.from("institute_memberships").insert({ user_id: invited.user.id, institute_id: instId, role: targetRole });
  }

  await admin.from("audit_logs").insert({
    actor_id: user.id,
    actor_role: callerRole.role,
    action: "USER_PROVISIONED",
    entity_type: "profiles",
    entity_id: invited.user.id,
    metadata: { target_role: targetRole, institute_count: (instituteIds ?? []).length },
  });

  return new Response(JSON.stringify({ userId: invited.user.id, email, status: "invited" }), {
    headers: { "Content-Type": "application/json" },
  });
});
