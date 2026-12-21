import { createClient } from '@supabase/supabase-js';

let supabaseAdmin = null;

export function isSupabaseConfigured() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

export function getActiveDbProvider() {
  const explicit = String(process.env.DB_PROVIDER || '').trim().toLowerCase();
  if (explicit === 'supabase') return 'supabase';
  if (explicit === 'mongodb') return 'mongodb';
  return isSupabaseConfigured() ? 'supabase' : 'mongodb';
}

export function getSupabaseClient() {
  if (supabaseAdmin) return supabaseAdmin;
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error(
      'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in server/.env when using Supabase.'
    );
  }
  supabaseAdmin = createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return supabaseAdmin;
}
