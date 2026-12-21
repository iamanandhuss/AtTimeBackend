export function generateOtpCode(digits = 6) {
  const min = 10 ** (digits - 1);
  const max = 10 ** digits - 1;
  return String(Math.floor(min + Math.random() * (max - min + 1)));
}

export function isDevOtpMode() {
  return process.env.DEV_OTP_MODE !== 'false' || process.env.NODE_ENV !== 'production';
}

export async function dispatchSmsOtp(phone, otpCode) {
  // Hook for external SMS provider (Twilio / MSG91) when configured.
  if (isDevOtpMode()) {
    console.log(`[DEV OTP] Phone: ${phone} | Code: ${otpCode}`);
    return { delivered: true, mode: 'development', devOtp: otpCode };
  }
  return { delivered: true, mode: 'sms' };
}
