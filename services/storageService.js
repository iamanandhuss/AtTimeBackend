import { getActiveDbProvider, getSupabaseClient } from '../config/supabase.js';

function parseDataUri(dataUri) {
  const match = String(dataUri || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;
  const mimeType = match[1];
  const ext = mimeType.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
  const buffer = Buffer.from(match[2], 'base64');
  return { mimeType, ext, buffer };
}

export async function uploadDriverImage({ bucket, pathPrefix, dataUri, isPublic = false }) {
  if (!dataUri || !String(dataUri).startsWith('data:image/')) {
    return String(dataUri || '');
  }

  if (getActiveDbProvider() !== 'supabase') {
    return dataUri;
  }

  const parsed = parseDataUri(dataUri);
  if (!parsed) return '';

  const supabase = getSupabaseClient();
  const filePath = `${pathPrefix}-${Date.now()}.${parsed.ext}`;

  const { error } = await supabase.storage.from(bucket).upload(filePath, parsed.buffer, {
    contentType: parsed.mimeType,
    upsert: true,
  });

  if (error) {
    throw new Error(`Storage upload failed (${bucket}): ${error.message}`);
  }

  if (isPublic) {
    const { data } = supabase.storage.from(bucket).getPublicUrl(filePath);
    return data?.publicUrl || filePath;
  }

  const { data, error: signErr } = await supabase.storage
    .from(bucket)
    .createSignedUrl(filePath, 60 * 60 * 24 * 7);

  if (signErr) {
    return filePath;
  }
  return data?.signedUrl || filePath;
}
