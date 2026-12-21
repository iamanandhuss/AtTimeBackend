import { emitToDriver } from '../services/socketService.js';
import { getStore } from '../services/store/index.js';

export async function getProfile(req, res) {
  return res.json({ driver: req.driver });
}

export async function updateProfile(req, res, next) {
  try {
    const updated = await getStore().updateDriverProfile(req.driver._id, req.body || {});
    return res.json({ driver: updated });
  } catch (err) {
    return next(err);
  }
}

export async function updateStatus(req, res, next) {
  try {
    if (typeof req.body?.isOnline !== 'boolean') {
      return res.status(400).json({ message: 'isOnline boolean is required' });
    }

    const updated = await getStore().updateDriverStatus(req.driver._id, req.body.isOnline);
    emitToDriver(req.driver._id, 'driver:status', { isOnline: updated.isOnline });
    return res.json({ driver: updated });
  } catch (err) {
    return next(err);
  }
}
