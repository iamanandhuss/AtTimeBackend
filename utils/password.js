import crypto from 'node:crypto';

export function hashPassword(password) {
  const raw = String(password || '');
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(raw, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  const raw = String(password || '');
  const hashStr = String(storedHash || '');
  const [salt, keyHex] = hashStr.split(':');
  if (!salt || !keyHex) return false;

  try {
    const expected = Buffer.from(keyHex, 'hex');
    const derived = crypto.scryptSync(raw, salt, 64);
    if (expected.length !== derived.length) return false;
    return crypto.timingSafeEqual(expected, derived);
  } catch {
    return false;
  }
}
