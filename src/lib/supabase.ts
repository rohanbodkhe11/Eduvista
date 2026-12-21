import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Public browser-safe configuration ONLY.
// SUPABASE_SERVICE_ROLE_KEY is NEVER referenced or exposed in frontend code.
const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
const supabasePublishableKey = (
  (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ||
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)
)?.trim();

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
    supabasePublishableKey &&
    !supabaseUrl.includes('your-project-ref') &&
    !supabasePublishableKey.includes('your-supabase-anon') &&
    !supabasePublishableKey.includes('your-supabase-publishable')
);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabasePublishableKey!, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

/**
 * Generates a short-lived signed URL for restricted Supabase Storage files.
 * Never stores binary blobs in PostgreSQL.
 */
export async function getSignedStorageUrl(bucket: string, path: string, expiresInSeconds = 300): Promise<string | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, expiresInSeconds);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}
