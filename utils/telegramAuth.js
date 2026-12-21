import crypto from 'node:crypto';

export function verifyTelegramInitData(initData, botToken, maxAgeSeconds = 86400) {
  if (!initData || !botToken) return null;

  try {
    const params = new URLSearchParams(String(initData));
    const hash = params.get('hash');
    if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) return null;

    const authDate = Number(params.get('auth_date') || 0);
    if (!authDate || Math.floor(Date.now() / 1000) - authDate > maxAgeSeconds) {
      return null;
    }

    const pairs = [];
    for (const [key, value] of params.entries()) {
      if (key !== 'hash') {
        pairs.push(`${key}=${value}`);
      }
    }
    pairs.sort();
    const dataCheckString = pairs.join('\n');

    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
    const expectedHashHex = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    const hashBuf = Buffer.from(hash, 'hex');
    const expectedBuf = Buffer.from(expectedHashHex, 'hex');
    if (hashBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(hashBuf, expectedBuf)) {
      return null;
    }

    const rawUser = params.get('user');
    const user = rawUser ? JSON.parse(rawUser) : null;
    if (!user?.id) return null;

    return {
      user: {
        id: String(user.id),
        firstName: user.first_name || 'Partner',
        lastName: user.last_name || '',
        username: user.username || '',
        photoUrl: user.photo_url || '',
      },
      authDate,
    };
  } catch {
    return null;
  }
}

export function getConfiguredAdminTelegramIds() {
  return String(process.env.TELEGRAM_ADMIN_IDS || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

export function isConfiguredAdminTelegramId(telegramId) {
  if (!telegramId) return false;
  return getConfiguredAdminTelegramIds().includes(String(telegramId).trim());
}
