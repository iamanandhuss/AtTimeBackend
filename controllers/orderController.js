import { emitToDriver } from '../services/socketService.js';
import { getStore } from '../services/store/index.js';
import { notifyDriverTelegram } from '../services/telegramBotService.js';

export async function getAvailableOrders(req, res, next) {
  try {
    const orders = await getStore().getAvailableOrders(req.driver._id);
    return res.json({ orders });
  } catch (err) {
    return next(err);
  }
}

export async function getAssignedOrders(req, res, next) {
  try {
    const orders = await getStore().getAssignedOrders(req.driver._id, {
      status: req.query.status,
      search: req.query.search,
    });
    return res.json({ orders });
  } catch (err) {
    return next(err);
  }
}

export async function getOrderById(req, res, next) {
  try {
    const order = await getStore().getOrderByIdOrNumber(req.params.id, req.driver._id);
    return res.json({ order });
  } catch (err) {
    return next(err);
  }
}

export async function acceptOrder(req, res, next) {
  try {
    const { order, notification } = await getStore().acceptOrder(req.params.id, req.driver._id);
    emitToDriver(req.driver._id, 'order:updated', order);
    if (notification) {
      emitToDriver(req.driver._id, 'notification:new', notification);
    }
    notifyDriverTelegram(
      req.driver._id,
      `✅ <b>Order #${order.orderNumber} Accepted</b>\nPickup: ${order.pickupLocation?.name}\nDrop-off: ${order.deliveryLocation?.address}\nDelivery Fee: +₹${order.deliveryFee || 45}`
    );
    return res.json({ message: 'Order accepted', order });
  } catch (err) {
    return next(err);
  }
}

export async function rejectOrder(req, res, next) {
  try {
    const result = await getStore().rejectOrder(
      req.params.id,
      req.driver._id,
      req.body?.reason || ''
    );
    if (result.returnedToPool && result.order) {
      emitToDriver(req.driver._id, 'order:updated', result.order);
    }
    return res.json({ message: result.message });
  } catch (err) {
    return next(err);
  }
}
