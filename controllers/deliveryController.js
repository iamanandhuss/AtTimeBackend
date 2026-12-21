import { emitToDriver } from '../services/socketService.js';
import { getStore } from '../services/store/index.js';

export async function confirmPickup(req, res, next) {
  try {
    const { order, notification } = await getStore().confirmPickup(
      req.params.id,
      req.driver._id,
      req.body?.checklistConfirmed ?? true
    );
    emitToDriver(req.driver._id, 'order:updated', order);
    if (notification) {
      emitToDriver(req.driver._id, 'notification:new', notification);
    }
    return res.json({ message: 'Pickup confirmed', order });
  } catch (err) {
    return next(err);
  }
}

export async function verifyDeliveryOtp(req, res, next) {
  try {
    const otp = String(req.body?.otp || '').replace(/\D/g, '');
    if (otp.length !== 4) {
      return res.status(400).json({ message: '4-digit delivery OTP is required' });
    }
    const result = await getStore().verifyDeliveryOtp(req.params.id, req.driver._id, otp);
    return res.json({ message: 'Delivery OTP verified', verified: result.verified });
  } catch (err) {
    return next(err);
  }
}

export async function completeDelivery(req, res, next) {
  try {
    const { order, delivery, earning, notification, summary } = await getStore().completeDelivery(
      req.params.id,
      req.driver._id,
      req.body?.proofPhoto || ''
    );

    emitToDriver(req.driver._id, 'order:updated', order);
    if (notification) emitToDriver(req.driver._id, 'notification:new', notification);
    if (summary) emitToDriver(req.driver._id, 'earnings:updated', summary);

    return res.json({
      message: 'Delivery completed successfully',
      order,
      delivery,
      earning,
    });
  } catch (err) {
    return next(err);
  }
}
