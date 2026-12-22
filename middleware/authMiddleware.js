import { getStore } from '../services/store/index.js';
import { verifyDriverToken } from '../utils/jwt.js';

export async function protect(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';

    if (!token) {
      return res.status(401).json({ message: 'Authentication token required' });
    }

    const decoded = verifyDriverToken(token);
    const driver = await getStore().findDriverById(decoded.sub);

    if (!driver || (driver.tokenVersion || 0) !== (decoded.tokenVersion || 0)) {
      return res.status(401).json({ message: 'Session expired. Please sign in again.' });
    }

    req.driver = driver;
    return next();
  } catch {
    return res.status(401).json({ message: 'Invalid or expired authentication token' });
  }
}

export async function requireAdmin(req, res, next) {
  if (!req.driver || req.driver.role !== 'admin') {
    return res.status(403).json({ message: 'Store Admin privileges required.' });
  }
  return next();
}

export async function optionalProtect(req, _res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (token) {
      const decoded = verifyDriverToken(token);
      const driver = await getStore().findDriverById(decoded.sub);
      if (driver && (driver.tokenVersion || 0) === (decoded.tokenVersion || 0)) {
        req.driver = driver;
      }
    }
  } catch {
    // Ignore invalid optional token
  }
  return next();
}
