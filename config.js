// ─────────────────────────────────────────────────────────────────────────────
// Public client configuration for cloud backup/sync (Supabase).
//
// These two values are PUBLIC by design: they identify your project, and every row/file
// is protected by Row Level Security (see supabase/setup.sql).
//   ✔ OK here:  Project URL, and the "anon" (legacy) or "publishable" API key
//   ✘ NEVER:    the "service_role" / "secret" key, database password, or any admin credential
//
// Leave the placeholders as they are and the app still works fully on-device (no cloud backup).
// Find both values in Supabase → Project Settings → API (or "API Keys").
// ─────────────────────────────────────────────────────────────────────────────
window.HG_CONFIG = {
  SUPABASE_URL: 'https://ugijemebixircufsnfvk.supabase.co/rest/v1/',
  SUPABASE_ANON_KEY: 'sb_publishable_Mxqxqd63r9es9iLYvt2VBw_Ad2XrGog',
};
