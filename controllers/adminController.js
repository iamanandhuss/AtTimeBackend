import { normalizeCustomerCode } from '../services/billParserService.js';
import { resolveIncomingLocation } from '../services/locationParser.js';
import { emitBroadcast, emitToDriver } from '../services/socketService.js';
import { getStore } from '../services/store/index.js';
import { notifyDriverTelegram, notifyOnlineDriversAboutOrder } from '../services/telegramBotService.js';
import { formatIndianPhone, normalizePhoneDigits } from '../utils/phone.js';

export async function getAdminOverview(_req, res, next) {
  try {
    const store = getStore();
    const [orders, drivers, customers] = await Promise.all([
      store.listAdminOrders({ limit: 200 }),
      store.listDrivers(),
      store.listCustomers(),
    ]);

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayTs = startOfToday.getTime();

    const stats = {
      totalOrders: orders.length,
      availableOrders: orders.filter((o) => o.status === 'available').length,
      activeOrders: orders.filter((o) =>
        ['assigned', 'accepted', 'picked_up', 'in_transit'].includes(o.status)
      ).length,
      deliveredToday: orders.filter(
        (o) => o.status === 'delivered' && new Date(o.deliveredAt || o.updatedAt || 0).getTime() >= todayTs
      ).length,
      cancelledOrders: orders.filter((o) => o.status === 'cancelled').length,
      totalDrivers: drivers.filter((d) => d.role !== 'admin').length,
      onlineDrivers: drivers.filter((d) => d.isOnline).length,
      totalCustomers: customers.length,
    };

    return res.json({
      stats,
      recentOrders: orders.slice(0, 15),
    });
  } catch (err) {
    return next(err);
  }
}

export async function listAdminOrders(req, res, next) {
  try {
    const orders = await getStore().listAdminOrders({
      status: req.query.status || '',
      search: req.query.search || '',
      limit: Number(req.query.limit || 100),
    });
    return res.json({ orders });
  } catch (err) {
    return next(err);
  }
}

export async function createAdminOrder(req, res, next) {
  try {
    const {
      customerCode = '',
      customerName = '',
      customerPhone = '',
      billNumber = '',
      billDate = '',
      billTime = '',
      branchName = '',
      billSlipUrl = '',
      items = [],
      orderAmount = 0,
      deliveryFee = 45,
      paymentMethod = 'Paid Online',
      deliveryLocation = null,
      locationPending = false,
      assignedDriverId = '',
    } = req.body || {};

    const cleanCode = normalizeCustomerCode(customerCode);
    const cleanName = String(customerName || '').trim();
    if (!cleanName && !cleanCode) {
      return res.status(400).json({ message: 'Please enter a customer name or customer code.' });
    }

    const sanitizedItems = Array.isArray(items)
      ? items
          .filter((it) => String(it?.name || '').trim())
          .map((it) => ({
            name: String(it.name).trim(),
            quantity: Math.max(1, Number(it.quantity || 1)),
            price: Math.max(0, Number(it.price || 0)),
          }))
      : [];

    const resolvedAmount = Number(orderAmount || 0);
    if (sanitizedItems.length === 0 && resolvedAmount <= 0) {
      return res.status(400).json({ message: 'Add at least one item or a positive bill amount.' });
    }

    let resolvedLoc = {};
    let isLocationPending = Boolean(locationPending);
    if (deliveryLocation && typeof deliveryLocation === 'object') {
      const hasInput =
        (deliveryLocation.lat != null && deliveryLocation.lng != null) ||
        String(deliveryLocation.rawLocation || '').trim() ||
        String(deliveryLocation.address || '').trim() ||
        String(deliveryLocation.landmark || '').trim() ||
        String(deliveryLocation.locationLink || '').trim();

      if (hasInput) {
        resolvedLoc = await resolveIncomingLocation(deliveryLocation);
        if (resolvedLoc?.lat != null && resolvedLoc?.lng != null) {
          isLocationPending = false;
        } else {
          isLocationPending = true;
        }
      } else {
        isLocationPending = true;
      }
    }

    const digits = normalizePhoneDigits(customerPhone);
    const formattedPhone = digits.length === 10 ? formatIndianPhone(digits) : String(customerPhone || '').trim();

    const order = await getStore().createOrderFromAdmin({
      customerCode: cleanCode,
      customerName: cleanName,
      customerPhone: formattedPhone,
      billNumber: String(billNumber || '').trim(),
      billDate: String(billDate || '').trim(),
      billTime: String(billTime || '').trim(),
      branchName: String(branchName || '').trim(),
      billSlipUrl: String(billSlipUrl || '').trim(),
      items: sanitizedItems,
      orderAmount: resolvedAmount,
      deliveryFee: Math.max(0, Number(deliveryFee ?? 45)),
      paymentMethod: paymentMethod === 'Cash on Delivery' ? 'Cash on Delivery' : 'Paid Online',
      deliveryLocation: resolvedLoc,
      locationPending: isLocationPending,
      assignedDriverId: assignedDriverId || '',
      createdBy: req.driver._id,
    });

    if (order.driverId) {
      emitToDriver(order.driverId, 'order:new', order);
      notifyDriverTelegram(
        order.driverId,
        `🆕 <b>Order #${order.orderNumber} Assigned to You</b>\n👤 ${order.customerName}\n💵 ₹${Number(order.orderAmount || 0).toFixed(2)} (${order.paymentMethod})`
      );
    } else {
      emitBroadcast('order:new', order);
      notifyOnlineDriversAboutOrder(order);
    }

    return res.status(201).json({
      message: `Order #${order.orderNumber} created and published`,
      order,
    });
  } catch (err) {
    return next(err);
  }
}

export async function assignOrder(req, res, next) {
  try {
    const driverId = String(req.body?.driverId || '').trim();
    if (!driverId) {
      return res.status(400).json({ message: 'Please select a delivery partner.' });
    }
    const { order, notification } = await getStore().assignOrderToDriver(req.params.id, driverId);
    emitToDriver(driverId, 'order:new', order);
    if (notification) emitToDriver(driverId, 'notification:new', notification);
    notifyDriverTelegram(
      driverId,
      `🆕 <b>Order #${order.orderNumber} Assigned to You</b>\n👤 ${order.customerName}\n📍 ${order.deliveryLocation?.address || 'Location pending'}\n🛵 Fee: +₹${order.deliveryFee || 45}`
    );
    return res.json({ message: `Order #${order.orderNumber} assigned`, order });
  } catch (err) {
    return next(err);
  }
}

export async function cancelOrder(req, res, next) {
  try {
    const order = await getStore().cancelOrderByAdmin(
      req.params.id,
      req.body?.reason || 'Cancelled by Store Admin'
    );
    if (order.driverId) {
      emitToDriver(order.driverId, 'order:updated', order);
    }
    emitBroadcast('order:updated', order);
    return res.json({ message: `Order #${order.orderNumber} cancelled`, order });
  } catch (err) {
    return next(err);
  }
}

export async function listCustomers(_req, res, next) {
  try {
    const customers = await getStore().listCustomers();
    return res.json({ customers });
  } catch (err) {
    return next(err);
  }
}

export async function upsertCustomer(req, res, next) {
  try {
    const cleanCode = normalizeCustomerCode(req.body?.customerCode);
    if (!cleanCode) {
      return res.status(400).json({ message: 'Customer code is required (e.g. C101).' });
    }

    const digits = normalizePhoneDigits(req.body?.phone);
    const formattedPhone =
      digits.length === 10 ? formatIndianPhone(digits) : String(req.body?.phone || '').trim();

    const resolved = await resolveIncomingLocation({
      rawLocation: req.body?.rawLocation || '',
      locationLink: req.body?.locationLink || '',
      address: req.body?.address || '',
      landmark: req.body?.landmark || '',
      lat: req.body?.lat ?? null,
      lng: req.body?.lng ?? null,
    });

    const customer = await getStore().upsertCustomerLocation({
      customerCode: cleanCode,
      name: String(req.body?.name || '').trim(),
      phone: formattedPhone,
      savedAddress: resolved.address || String(req.body?.address || '').trim(),
      savedLandmark: resolved.landmark || String(req.body?.landmark || '').trim(),
      savedLat: resolved.lat ?? null,
      savedLng: resolved.lng ?? null,
      locationLink: resolved.locationLink || String(req.body?.locationLink || '').trim(),
      locationSavedBy: req.driver._id,
    });

    return res.json({
      message: `Customer ${cleanCode} saved successfully`,
      customer,
    });
  } catch (err) {
    return next(err);
  }
}

export async function listDrivers(_req, res, next) {
  try {
    const drivers = await getStore().listDrivers();
    return res.json({ drivers });
  } catch (err) {
    return next(err);
  }
}

export async function createPartner(req, res, next) {
  try {
    const name = String(req.body?.name || '').trim();
    const digits = normalizePhoneDigits(req.body?.phone);
    const email = String(req.body?.email || '').trim().toLowerCase();
    const role = req.body?.role === 'admin' ? 'admin' : 'driver';

    if (name.length < 2) {
      return res.status(400).json({ message: 'Partner name must be at least 2 characters.' });
    }
    if (digits.length !== 10) {
      return res.status(400).json({ message: 'Valid 10-digit mobile number is required.' });
    }

    const store = getStore();
    const existing = await store.findDriverByPhoneDigits(digits);
    if (existing) {
      return res.status(409).json({ message: 'A partner with this mobile number already exists.' });
    }

    const partnerId = await store.allocatePartnerId();
    const vehicleType = String(req.body?.vehicleType || 'Two-wheeler').trim();
    const vehicleNumber = String(req.body?.vehicleNumber || 'KL 01 AB 1234').trim().toUpperCase();
    const vehicleModel = String(req.body?.vehicleModel || 'Honda Activa 6G').trim();

    const driver = await store.createDriver({
      partnerId,
      name,
      firstName: name.split(/\s+/)[0],
      phone: formatIndianPhone(digits),
      phoneDigits: digits,
      email,
      isOnline: true,
      totalDeliveries: 0,
      role,
      vehicle: {
        type: vehicleType,
        number: vehicleNumber,
        model: vehicleModel,
      },
      documents: [{ name: 'Partner KYC', number: 'Pending verification', status: 'Pending' }],
    });

    return res.status(201).json({
      message: `${role === 'admin' ? 'Admin' : 'Delivery partner'} ${driver.name} added`,
      driver,
    });
  } catch (err) {
    return next(err);
  }
}

export async function updatePartnerRole(req, res, next) {
  try {
    const nextRole = req.body?.role === 'admin' ? 'admin' : 'driver';
    if (String(req.params.id) === String(req.driver._id) && nextRole !== 'admin') {
      return res.status(400).json({ message: 'You cannot remove Admin access from your own active session.' });
    }
    const updated = await getStore().setDriverRole(req.params.id, nextRole);
    if (!updated) {
      return res.status(404).json({ message: 'Partner not found.' });
    }
    return res.json({
      message: `${updated.name} updated to ${nextRole}`,
      driver: updated,
    });
  } catch (err) {
    return next(err);
  }
}
