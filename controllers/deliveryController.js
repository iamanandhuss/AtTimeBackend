import { resolveIncomingLocation } from '../services/locationParser.js';
import { emitToDriver } from '../services/socketService.js';
import { getStore } from '../services/store/index.js';
import { notifyDriverTelegram } from '../services/telegramBotService.js';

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
    notifyDriverTelegram(
      req.driver._id,
      `📦 <b>Pickup Confirmed · Order #${order.orderNumber}</b>\nHead to: ${order.deliveryLocation?.address || 'Customer destination'}\nCustomer: ${order.customerName}${order.customerPhone ? ` (${order.customerPhone})` : ''}`
    );
    return res.json({ message: 'Pickup confirmed', order });
  } catch (err) {
    return next(err);
  }
}

export async function verifyDeliveryOtp(_req, res) {
  return res.json({
    message: 'Customer delivery OTP is no longer required',
    verified: true,
    skipped: true,
  });
}

export async function completeDelivery(req, res, next) {
  try {
    const resolvedLocation = req.body?.deliveryLocation
      ? await resolveIncomingLocation(req.body.deliveryLocation)
      : null;

    const { order, delivery, earning, notification, summary } = await getStore().completeDelivery(
      req.params.id,
      req.driver._id,
      req.body?.proofPhoto || '',
      resolvedLocation
    );

    emitToDriver(req.driver._id, 'order:updated', order);
    if (notification) emitToDriver(req.driver._id, 'notification:new', notification);
    if (summary) emitToDriver(req.driver._id, 'earnings:updated', summary);

    notifyDriverTelegram(
      req.driver._id,
      `🎉 <b>Order #${order.orderNumber} Delivered!</b>\nEarned: <b>+₹${Number(earning || 45).toFixed(2)}</b>${order.customerCode ? `\nCustomer Code: <code>${order.customerCode}</code>` : ''}\nToday's Total: ₹${Number(summary?.today || earning || 45).toFixed(2)}`
    );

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
