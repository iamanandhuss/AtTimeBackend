import { dispatchSmsOtp, generateOtpCode, isDevOtpMode } from '../services/otpService.js';
import { getStore } from '../services/store/index.js';
import { signDriverToken } from '../utils/jwt.js';
import { formatIndianPhone, normalizePhoneDigits } from '../utils/phone.js';
import { isConfiguredAdminTelegramId, verifyTelegramInitData } from '../utils/telegramAuth.js';

const DEFAULT_DOCS = [
  { name: 'Partner KYC', number: 'Not submitted', status: 'Pending' },
];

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
      const count = await store.countDrivers();
      driver = await store.createDriver({
        partnerId: `DP-${2048 + count}`,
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
    const driver = await store.findDriverByPhoneDigits(digits);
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
      const count = await store.countDrivers();
      const fullName = [tgUser.firstName, tgUser.lastName].filter(Boolean).join(' ').trim() || 'SwiftDrop Partner';
      const hasPhone = optionalDigits.length === 10;
      driver = await store.createDriver({
        partnerId: `DP-${2048 + count}`,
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
