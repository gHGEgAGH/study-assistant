import { createClient, SupabaseClient } from '@supabase/supabase-js';

let client: SupabaseClient | null = null;
let clientKey = '';

export function getBrowserSupabase(url: string, anonKey: string): SupabaseClient | null {
  if (!url || !anonKey) return null;
  const key = `${url}::${anonKey}`;
  if (!client || clientKey !== key) {
    client = createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
    clientKey = key;
  }
  return client;
}
