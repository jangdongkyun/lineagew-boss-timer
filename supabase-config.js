// Supabase fallback client. This file is loaded only by supabase.html.
// The publishable key is designed for browser use; access is constrained by RLS.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const SUPABASE_URL = "https://jswekbrsjkylrwhgvvre.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_s4gO0UlJvICe6eQSzFA9MQ_RWxo02po";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    storageKey: "botam-supabase-auth-v1"
  },
  realtime: {
    params: { eventsPerSecond: 5 }
  }
});

window.botamSupabase = Object.freeze({
  client: supabase,
  projectId: "jswekbrsjkylrwhgvvre",
  backend: "supabase-fallback"
});
window.botamSupabaseReady = Promise.resolve(window.botamSupabase);
