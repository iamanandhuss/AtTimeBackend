import { getActiveDbProvider } from '../../config/supabase.js';
import { mongoStore } from './mongoStore.js';
import { supabaseStore } from './supabaseStore.js';

export function getStore() {
  return getActiveDbProvider() === 'supabase' ? supabaseStore : mongoStore;
}
