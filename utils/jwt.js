import jwt from 'jsonwebtoken';

function getSecret() {
  return process.env.JWT_SECRET || 'swiftdrop_dev_secret_key_2026_trivandrum_partner';
}

export function signDriverToken(driver) {
  return jwt.sign(
    {
      sub: driver._id.toString(),
      phone: driver.phone,
      tokenVersion: driver.tokenVersion || 0,
    },
    getSecret(),
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

export function verifyDriverToken(token) {
  return jwt.verify(token, getSecret());
}
