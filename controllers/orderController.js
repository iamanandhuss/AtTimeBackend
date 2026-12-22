import { parseBillSlip } from '../services/billParserService.js';
import { parseLocationInput, resolveIncomingLocation } from '../services/locationParser.js';
import { emitBroadcast, emitToDriver } from '../services/socketService.js';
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
    const order = await getStore().getOrderByIdOrNumber(req.params.id, req.driver._id, {
      isAdmin: req.driver?.role === 'admin',
    });
    return res.json({ order });
  } catch (err) {
    return next(err);
  }
}

export async function getCustomerByCode(req, res, next) {
  try {
    const customer = await getStore().findCustomerByCode(req.params.code);
    if (!customer) {
      return res.status(404).json({ message: 'Customer code not found' });
    }
    return res.json({ customer });
  } catch (err) {
    return next(err);
  }
}

export async function saveOrderLocation(req, res, next) {
  try {
    const resolved = await resolveIncomingLocation(req.body);
    if (!resolved || (resolved.lat == null && !resolved.address && !resolved.locationLink)) {
      return res.status(400).json({
        message: 'Please provide GPS coordinates, a WhatsApp/Google Maps location link, or an address.',
      });
    }

    const order = await getStore().updateOrderLocation(req.params.id, req.driver, resolved);
    if (order.driverId) {
      emitToDriver(order.driverId, 'order:updated', order);
    }
    if (order.status === 'available') {
      emitBroadcast('order:updated', order);
    }
    return res.json({
      message: 'Customer location saved for this order and future orders.',
      order,
    });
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

export async function parseBillPreview(req, res, next) {
  try {
    const { imageBase64 = '', mimeType = 'image/jpeg', rawText = '', caption = '' } = req.body || {};
    let imageBuffer = null;
    let resolvedMime = mimeType;

    if (imageBase64) {
      const dataUrlMatch = String(imageBase64).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (dataUrlMatch) {
        resolvedMime = dataUrlMatch[1];
        imageBuffer = Buffer.from(dataUrlMatch[2], 'base64');
      } else {
        imageBuffer = Buffer.from(String(imageBase64), 'base64');
      }
    }

    if (!imageBuffer && !String(rawText || '').trim()) {
      return res.status(400).json({ message: 'Please provide imageBase64 or rawText to parse.' });
    }

    const billData = await parseBillSlip({
      imageBuffer,
      mimeType: resolvedMime,
      rawText,
      caption,
    });

    return res.json({ billData });
  } catch (err) {
    return next(err);
  }
}

export async function resolveLocationPreview(req, res, next) {
  try {
    const rawLocation = String(req.body?.rawLocation || '').trim();
    if (!rawLocation) {
      return res.status(400).json({ message: 'Please provide a map link or coordinates to resolve.' });
    }
    const resolved = await parseLocationInput(rawLocation);
    return res.json({ resolved });
  } catch (err) {
    return next(err);
  }
}
