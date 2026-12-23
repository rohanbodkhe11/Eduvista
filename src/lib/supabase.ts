import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseStorageKey } from './tabSession';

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

// Tab-scoped sessionStorage adapter so different browser tabs maintain completely independent sessions.
const tabSessionStorage = {
  getItem: (key: string): string | null => {
    if (typeof window === 'undefined') return null;
    try {
      return window.sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key: string, value: string): void => {
    if (typeof window === 'undefined') return;
    try {
      window.sessionStorage.setItem(key, value);
    } catch {
      // ignore quota/privacy mode errors
    }
  },
  removeItem: (key: string): void => {
    if (typeof window === 'undefined') return;
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // ignore
    }
  },
};

let clientInstance: SupabaseClient | null = null;
let clientStorageKey: string | null = null;

/**
 * Returns a Supabase client bound strictly to THIS browser tab's unique sessionStorage key.
 * Lazily rebuilt only if the tab identity changes (e.g., after duplicated-tab detection).
 */
export function getTabSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured) return null;
  const desiredKey = getSupabaseStorageKey();
  if (clientInstance && clientStorageKey === desiredKey) {
    return clientInstance;
  }
  clientStorageKey = desiredKey;
  clientInstance = createClient(supabaseUrl!, supabasePublishableKey!, {
    auth: {
      storage: tabSessionStorage,
      storageKey: desiredKey,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl:
        typeof window !== 'undefined' &&
        (window.location.hash.includes('access_token=') || window.location.search.includes('code=')),
    },
  });
  return clientInstance;
}

export const supabase: SupabaseClient | null = getTabSupabaseClient();

/**
 * Generates a short-lived signed URL for restricted Supabase Storage files.
 * Never stores binary blobs in PostgreSQL.
 */
export async function getSignedStorageUrl(bucket: string, path: string, expiresInSeconds = 300): Promise<string | null> {
  const client = getTabSupabaseClient();
  if (!client) return null;
  const { data, error } = await client.storage.from(bucket).createSignedUrl(path, expiresInSeconds);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}
