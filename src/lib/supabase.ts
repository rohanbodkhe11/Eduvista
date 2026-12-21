import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Public browser-safe configuration ONLY.
// SUPABASE_SERVICE_ROLE_KEY is NEVER referenced or exposed in frontend code.
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
    supabaseAnonKey &&
    !supabaseUrl.includes('your-project-ref') &&
    !supabaseAnonKey.includes('your-supabase-anon')
);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabaseAnonKey!, {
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
