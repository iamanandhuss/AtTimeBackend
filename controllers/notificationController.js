import { getStore } from '../services/store/index.js';

export async function getNotifications(req, res, next) {
  try {
    const notifications = await getStore().getNotifications(req.driver._id);
    return res.json({ notifications });
  } catch (err) {
    return next(err);
  }
}

export async function markNotificationRead(req, res, next) {
  try {
    const notification = await getStore().markNotificationRead(req.params.id, req.driver._id);
    return res.json({ notification });
  } catch (err) {
    return next(err);
  }
}
