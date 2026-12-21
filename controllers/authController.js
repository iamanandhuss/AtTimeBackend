import { dispatchSmsOtp, generateOtpCode, isDevOtpMode } from '../services/otpService.js';
import { getStore } from '../services/store/index.js';
import { signDriverToken } from '../utils/jwt.js';
import { formatIndianPhone, normalizePhoneDigits } from '../utils/phone.js';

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
        name: 'Rahul Menon',
        firstName: 'Rahul',
        phone: formattedPhone,
        phoneDigits: digits,
        email: 'rahul.menon@swiftdrop.in',
        isOnline: true,
        vehicle: {
          type: 'Two-wheeler',
          number: 'KL 01 AB 1234',
          model: 'Honda Activa 6G',
        },
        documents: [
          { name: 'Driving License', number: 'KL-01-20210045821', status: 'Verified' },
          { name: 'Vehicle RC', number: 'KL 01 AB 1234', status: 'Verified' },
          { name: 'Aadhaar KYC', number: 'XXXX XXXX 4821', status: 'Verified' },
        ],
      });
    }

    await store.seedDriverWorkspace(driver);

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

    const safeDriver = await store.clearDriverOtp(driver._id);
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

export async function logout(req, res, next) {
  try {
    await getStore().incrementTokenVersion(req.driver._id);
    return res.json({ message: 'Signed out successfully' });
  } catch (err) {
    return next(err);
  }
}
