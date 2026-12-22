import { dispatchSmsOtp, generateOtpCode, isDevOtpMode } from '../services/otpService.js';
import { getStore } from '../services/store/index.js';
import { signDriverToken } from '../utils/jwt.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import { formatIndianPhone, normalizePhoneDigits } from '../utils/phone.js';
import { isConfiguredAdminTelegramId, verifyTelegramInitData } from '../utils/telegramAuth.js';

const DEFAULT_DOCS = [
  { name: 'Partner KYC', number: 'Not submitted', status: 'Pending' },
];

function sanitizeDriver(driver) {
  if (!driver) return null;
  const { otpCode: _o, otpExpiresAt: _e, passwordHash: _p, ...rest } = driver;
  if (rest.preferences && typeof rest.preferences === 'object') {
    const { _adminPasswordHash: _h, ...publicPrefs } = rest.preferences;
    rest.preferences = publicPrefs;
  }
  return rest;
}

function getExpectedAdminAccessKey() {
  const configured = String(process.env.ADMIN_ACCESS_KEY || '').trim();
  if (configured) return configured;
  if (isDevOtpMode() || process.env.NODE_ENV !== 'production') {
    return 'SWIFTDROP-ADMIN';
  }
  return '';
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

export async function sendOtp(req, res, next) {
  try {
    const digits = normalizePhoneDigits(req.body?.phone);
    if (digits.length !== 10) {
      return res.status(400).json({ message: 'Please enter a valid 10-digit mobile number.' });
    }

    const store = getStore();
    const formattedPhone = formatIndianPhone(digits);
    let driver = await store.findDriverByPhoneDigits(digits);

    if (!driver) {
      const partnerId = await store.allocatePartnerId();
      driver = await store.createDriver({
        partnerId,
        name: `Partner ${digits.slice(-4)}`,
        firstName: 'Partner',
        phone: formattedPhone,
        phoneDigits: digits,
        email: '',
        isOnline: true,
        totalDeliveries: 0,
        vehicle: {
          type: 'Two-wheeler',
          number: 'Not set',
          model: 'Two-wheeler',
        },
        documents: DEFAULT_DOCS,
      });
    }

    const otpCode = generateOtpCode(6);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
    await store.saveDriverOtp(driver._id, otpCode, expiresAt);

    const smsResult = await dispatchSmsOtp(formattedPhone, otpCode);

    return res.json({
      message: 'Verification code sent successfully',
      phone: formattedPhone,
      ...(isDevOtpMode() ? { devOtp: smsResult.devOtp || otpCode } : {}),
    });
  } catch (err) {
    return next(err);
  }
}

export async function verifyOtp(req, res, next) {
  try {
    const digits = normalizePhoneDigits(req.body?.phone);
    const otp = String(req.body?.otp || '').replace(/\D/g, '');

    if (digits.length !== 10 || otp.length !== 6) {
      return res.status(400).json({ message: 'Valid phone number and 6-digit OTP are required.' });
    }

    const store = getStore();
    const driver = await store.findDriverByPhoneDigits(digits, { includeSensitive: true });
    if (!driver || !driver.otpCode) {
      return res.status(400).json({ message: 'Please request a new verification code first.' });
    }

    if (driver.otpExpiresAt && new Date(driver.otpExpiresAt).getTime() < Date.now()) {
      return res.status(400).json({ message: 'Verification code expired. Please resend OTP.' });
    }

    if (driver.otpCode !== otp) {
      return res.status(400).json({ message: 'Invalid verification code. Please check and retry.' });
    }

    let safeDriver = await store.clearDriverOtp(driver._id);

    // If verified inside Telegram Mini App, link Telegram ID & chat ID for bot alerts
    if (req.body?.initData && process.env.TELEGRAM_BOT_TOKEN) {
      const verifiedTg = verifyTelegramInitData(req.body.initData, process.env.TELEGRAM_BOT_TOKEN);
      if (verifiedTg?.user) {
        const existingTgOwner = await store.findDriverByTelegramId(verifiedTg.user.id);
        if (!existingTgOwner || existingTgOwner._id === safeDriver._id) {
          safeDriver = await store.linkDriverTelegram(safeDriver._id, {
            telegramId: verifiedTg.user.id,
            telegramUsername: verifiedTg.user.username,
            telegramChatId: verifiedTg.user.id,
          });
        }
        if (isConfiguredAdminTelegramId(verifiedTg.user.id) && safeDriver.role !== 'admin') {
          safeDriver = await store.setDriverRole(safeDriver._id, 'admin');
        }
      }
    }

    const token = signDriverToken(safeDriver);

    return res.json({
      message: 'Signed in successfully',
      token,
      driver: safeDriver,
    });
  } catch (err) {
    return next(err);
  }
}

export async function telegramLogin(req, res, next) {
  try {
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (!botToken) {
      return res.status(503).json({ message: 'Telegram bot authentication is not configured.' });
    }

    const verified = verifyTelegramInitData(req.body?.initData, botToken);
    if (!verified?.user) {
      return res.status(401).json({ message: 'Invalid or expired Telegram WebApp signature.' });
    }

    const tgUser = verified.user;
    const isAdmin = isConfiguredAdminTelegramId(tgUser.id);
    const store = getStore();
    let driver = await store.findDriverByTelegramId(tgUser.id);

    const optionalDigits = normalizePhoneDigits(req.body?.phone);
    if (!driver && optionalDigits.length === 10) {
      const byPhone = await store.findDriverByPhoneDigits(optionalDigits);
      if (byPhone && !byPhone.telegramId) {
        driver = await store.linkDriverTelegram(byPhone._id, {
          telegramId: tgUser.id,
          telegramUsername: tgUser.username,
          telegramChatId: tgUser.id,
        });
      }
    }

    if (!driver) {
      const partnerId = await store.allocatePartnerId();
      const fullName = [tgUser.firstName, tgUser.lastName].filter(Boolean).join(' ').trim() || 'SwiftDrop Partner';
      const hasPhone = optionalDigits.length === 10;
      driver = await store.createDriver({
        partnerId,
        name: fullName,
        firstName: tgUser.firstName || fullName.split(' ')[0],
        phone: hasPhone
          ? formatIndianPhone(optionalDigits)
          : tgUser.username
            ? `@${tgUser.username}`
            : `TG-${tgUser.id}`,
        phoneDigits: hasPhone ? optionalDigits : `tg_${tgUser.id}`,
        email: '',
        avatarUrl: tgUser.photoUrl || '',
        isOnline: true,
        totalDeliveries: 0,
        role: isAdmin ? 'admin' : 'driver',
        vehicle: {
          type: 'Two-wheeler',
          number: 'Not set',
          model: 'Two-wheeler',
        },
        documents: DEFAULT_DOCS,
        telegramId: tgUser.id,
        telegramUsername: tgUser.username || '',
        telegramChatId: tgUser.id,
      });
    } else if (
      driver.telegramUsername !== (tgUser.username || '') ||
      !driver.telegramChatId
    ) {
      driver = await store.linkDriverTelegram(driver._id, {
        telegramId: tgUser.id,
        telegramUsername: tgUser.username || '',
        telegramChatId: driver.telegramChatId || tgUser.id,
      });
    }

    if (isAdmin && driver.role !== 'admin') {
      driver = await store.setDriverRole(driver._id, 'admin');
    }

    const token = signDriverToken(driver);

    return res.json({
      message: 'Signed in via Telegram successfully',
      token,
      driver,
    });
  } catch (err) {
    return next(err);
  }
}

export async function logout(req, res, next) {
  try {
    await getStore().incrementTokenVersion(req.driver._id);
    return res.json({ message: 'Signed out successfully' });
  } catch (err) {
    return next(err);
  }
}

export async function getAdminAuthStatus(_req, res, next) {
  try {
    const adminCount = await getStore().countAdmins();
    const customKey = String(process.env.ADMIN_ACCESS_KEY || '').trim();
    return res.json({
      hasAdmin: adminCount > 0,
      requiresAccessKey: adminCount > 0 || Boolean(customKey),
      devAccessKeyHint: !customKey && isDevOtpMode() ? 'SWIFTDROP-ADMIN' : null,
    });
  } catch (err) {
    return next(err);
  }
}

export async function adminRegister(req, res, next) {
  try {
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const digits = normalizePhoneDigits(req.body?.phone);
    const password = String(req.body?.password || '');
    const accessKey = String(req.body?.accessKey || '').trim();

    if (name.length < 2) {
      return res.status(400).json({ message: 'Full name must be at least 2 characters.' });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ message: 'Please enter a valid email address.' });
    }
    if (digits.length !== 10) {
      return res.status(400).json({ message: 'Please enter a valid 10-digit mobile number.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters.' });
    }

    const store = getStore();
    const adminCount = await store.countAdmins();
    const expectedKey = getExpectedAdminAccessKey();
    const hasCustomKey = Boolean(String(process.env.ADMIN_ACCESS_KEY || '').trim());

    if (adminCount > 0 || hasCustomKey) {
      if (!expectedKey || accessKey !== expectedKey) {
        return res.status(403).json({ message: 'Invalid Store Admin access code.' });
      }
    }

    const [byPhone, byEmail] = await Promise.all([
      store.findDriverByPhoneDigits(digits),
      store.findDriverByEmail(email),
    ]);

    if (byPhone && byEmail && String(byPhone._id) !== String(byEmail._id)) {
      return res.status(409).json({
        message: 'Email and mobile number are already linked to two separate accounts.',
      });
    }

    const passwordHash = hashPassword(password);
    const existing = byPhone || byEmail;
    let adminUser;

    if (existing) {
      adminUser = await store.updateAdminCredentials(existing._id, {
        name,
        email,
        passwordHash,
        role: 'admin',
      });
    } else {
      const partnerId = await store.allocatePartnerId();
      adminUser = await store.createDriver({
        partnerId,
        name,
        firstName: name.split(/\s+/)[0],
        phone: formatIndianPhone(digits),
        phoneDigits: digits,
        email,
        isOnline: false,
        totalDeliveries: 0,
        role: 'admin',
        passwordHash,
        vehicle: {
          type: 'Store Console',
          number: 'ADMIN',
          model: 'Dispatch Desk',
        },
        documents: [{ name: 'Store Admin KYC', number: partnerId, status: 'Verified' }],
      });
    }

    const safeAdmin = sanitizeDriver(adminUser);
    const token = signDriverToken(safeAdmin);

    return res.status(201).json({
      message: 'Store Admin account created successfully',
      token,
      driver: safeAdmin,
    });
  } catch (err) {
    return next(err);
  }
}

export async function adminLogin(req, res, next) {
  try {
    const identifier = String(req.body?.identifier || req.body?.email || req.body?.phone || '').trim();
    const password = String(req.body?.password || '');

    if (!identifier || !password) {
      return res.status(400).json({ message: 'Email or mobile number and password are required.' });
    }

    const store = getStore();
    let user = null;
    if (identifier.includes('@')) {
      user = await store.findDriverByEmail(identifier, { includeSensitive: true });
    } else {
      const digits = normalizePhoneDigits(identifier);
      if (digits.length !== 10) {
        return res.status(400).json({ message: 'Enter a valid email address or 10-digit mobile number.' });
      }
      user = await store.findDriverByPhoneDigits(digits, { includeSensitive: true });
    }

    if (!user) {
      return res.status(401).json({ message: 'Invalid admin credentials.' });
    }
    if (user.role !== 'admin') {
      return res.status(403).json({
        message: 'This account does not have Store Admin privileges. Use Driver Sign In or register as Admin.',
      });
    }
    if (!user.passwordHash) {
      return res.status(400).json({
        message: 'No password set on this Admin account yet. Sign in with Admin Mobile OTP or set a password via Admin Registration.',
      });
    }
    if (!verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ message: 'Invalid email/mobile or password.' });
    }

    const safeAdmin = sanitizeDriver(user);
    const token = signDriverToken(safeAdmin);
    return res.json({
      message: 'Admin signed in successfully',
      token,
      driver: safeAdmin,
    });
  } catch (err) {
    return next(err);
  }
}

export async function adminSendOtp(req, res, next) {
  try {
    const digits = normalizePhoneDigits(req.body?.phone);
    if (digits.length !== 10) {
      return res.status(400).json({ message: 'Please enter a valid 10-digit mobile number.' });
    }

    const store = getStore();
    const user = await store.findDriverByPhoneDigits(digits);
    if (!user) {
      return res.status(404).json({
        message: 'No Admin account found for this mobile number. Please register as Admin first.',
      });
    }
    if (user.role !== 'admin') {
      return res.status(403).json({
        message: 'This number belongs to a Delivery Partner, not a Store Admin.',
      });
    }

    const otpCode = generateOtpCode(6);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
    await store.saveDriverOtp(user._id, otpCode, expiresAt);

    const formattedPhone = formatIndianPhone(digits);
    const smsResult = await dispatchSmsOtp(formattedPhone, otpCode);

    return res.json({
      message: 'Admin verification code sent',
      phone: formattedPhone,
      ...(isDevOtpMode() ? { devOtp: smsResult.devOtp || otpCode } : {}),
    });
  } catch (err) {
    return next(err);
  }
}

export async function adminVerifyOtp(req, res, next) {
  try {
    const digits = normalizePhoneDigits(req.body?.phone);
    const otp = String(req.body?.otp || '').replace(/\D/g, '');
    if (digits.length !== 10 || otp.length !== 6) {
      return res.status(400).json({ message: 'Valid phone number and 6-digit OTP are required.' });
    }

    const store = getStore();
    const user = await store.findDriverByPhoneDigits(digits, { includeSensitive: true });
    if (!user || user.role !== 'admin') {
      return res.status(403).json({ message: 'Store Admin account not found for this mobile number.' });
    }
    if (!user.otpCode) {
      return res.status(400).json({ message: 'Please request a new verification code first.' });
    }
    if (user.otpExpiresAt && new Date(user.otpExpiresAt).getTime() < Date.now()) {
      return res.status(400).json({ message: 'Verification code expired. Please resend OTP.' });
    }
    if (user.otpCode !== otp) {
      return res.status(400).json({ message: 'Invalid verification code. Please check and retry.' });
    }

    const safeAdmin = sanitizeDriver(await store.clearDriverOtp(user._id));
    const token = signDriverToken(safeAdmin);
    return res.json({
      message: 'Admin signed in successfully',
      token,
      driver: safeAdmin,
    });
  } catch (err) {
    return next(err);
  }
}
