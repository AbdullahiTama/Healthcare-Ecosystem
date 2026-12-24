import { createClient } from '@supabase/supabase-js'

// A database client that acts AS THE SIGNED-IN USER (their own token on a publishable key), so the database's own permission
// checks decide what they may do. Used before a handler does anything with the service-role client.
export function userClientFor(token, env = process.env) {
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL
  const key = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY
  if (!url || !key) throw new Error('SUPABASE_ANON_KEY (or VITE_SUPABASE_ANON_KEY) must be set')
  return createClient(url, key, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } })
}
