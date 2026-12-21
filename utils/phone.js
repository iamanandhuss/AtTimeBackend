export function normalizePhoneDigits(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits.slice(-10);
}

export function formatIndianPhone(digits10) {
  const clean = normalizePhoneDigits(digits10);
  if (clean.length !== 10) return String(digits10 || '');
  return `+91 ${clean.slice(0, 5)} ${clean.slice(5)}`;
}
