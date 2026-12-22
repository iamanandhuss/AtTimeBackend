import mongoose from 'mongoose';
import Customer from '../../models/Customer.js';
import Driver from '../../models/Driver.js';
import Order from '../../models/Order.js';
import Delivery from '../../models/Delivery.js';
import Earnings from '../../models/Earnings.js';
import Transaction from '../../models/Transaction.js';
import Notification from '../../models/Notification.js';
import SupportTicket from '../../models/SupportTicket.js';
import { normalizeCustomerCode } from '../billParserService.js';
import { buildEarningsSummary } from '../earningsService.js';
import { seedDriverWorkspaceIfEmpty } from '../seedService.js';
import {
  computeRouteMetrics,
  formatAdminOrderData,
  getDefaultPickupLocation,
  normalizeLocationPayload,
  pickNextPartnerId,
} from './orderHelpers.js';

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export const mongoStore = {
  async findDriverById(id, { includeSensitive = false } = {}) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    const query = Driver.findById(id);
    if (!includeSensitive) query.select('-otpCode -otpExpiresAt -passwordHash');
    return query.lean();
  },

  async findDriverByPhoneDigits(digits, { includeSensitive = false } = {}) {
    const query = Driver.findOne({ phoneDigits: digits });
    if (!includeSensitive) query.select('-otpCode -otpExpiresAt -passwordHash');
    return query.lean();
  },

  async findDriverByEmail(email, { includeSensitive = false } = {}) {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean) return null;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const query = Driver.findOne({ email: new RegExp(`^${escaped}$`, 'i') });
    if (!includeSensitive) query.select('-otpCode -otpExpiresAt -passwordHash');
    return query.lean();
  },

  async findDriverByTelegramId(telegramId) {
    return Driver.findOne({ telegramId: String(telegramId) })
      .select('-otpCode -otpExpiresAt -passwordHash')
      .lean();
  },

  async linkDriverTelegram(id, { telegramId, telegramUsername = '', telegramChatId = '' }) {
    return Driver.findByIdAndUpdate(
      id,
      {
        telegramId: String(telegramId),
        telegramUsername,
        telegramChatId: String(telegramChatId || telegramId),
      },
      { new: true }
    )
      .select('-otpCode -otpExpiresAt -passwordHash')
      .lean();
  },

  async countDrivers() {
    return Driver.countDocuments();
  },

  async countAdmins() {
    return Driver.countDocuments({ role: 'admin' });
  },

  async listDrivers() {
    return Driver.find({})
      .select('-otpCode -otpExpiresAt -passwordHash')
      .sort({ role: 1, createdAt: -1 })
      .lean();
  },

  async allocatePartnerId() {
    const rows = await Driver.find({}, { partnerId: 1 }).lean();
    return pickNextPartnerId(rows.map((r) => r.partnerId));
  },

  async createDriver(payload) {
    const doc = await Driver.create({
      ...payload,
      totalDeliveries: payload.totalDeliveries ?? 0,
      role: payload.role === 'admin' ? 'admin' : 'driver',
      passwordHash: payload.passwordHash || '',
      botState: payload.botState && typeof payload.botState === 'object' ? payload.botState : {},
    });
    const obj = doc.toObject();
    delete obj.otpCode;
    delete obj.otpExpiresAt;
    delete obj.passwordHash;
    return obj;
  },

  async updateAdminCredentials(id, { name, email, passwordHash, role } = {}) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    const patch = {};
    if (typeof name === 'string' && name.trim()) {
      patch.name = name.trim();
      patch.firstName = patch.name.split(/\s+/)[0];
    }
    if (typeof email === 'string' && email.trim()) {
      patch.email = email.trim().toLowerCase();
    }
    if (typeof passwordHash === 'string' && passwordHash) {
      patch.passwordHash = passwordHash;
    }
    if (role === 'admin' || role === 'driver') {
      patch.role = role;
    }
    return Driver.findByIdAndUpdate(id, patch, { new: true })
      .select('-otpCode -otpExpiresAt -passwordHash')
      .lean();
  },

  async setDriverRole(id, role) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return Driver.findByIdAndUpdate(
      id,
      { role: role === 'admin' ? 'admin' : 'driver' },
      { new: true }
    )
      .select('-otpCode -otpExpiresAt -passwordHash')
      .lean();
  },

  async updateDriverBotState(id, botState = {}) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return Driver.findByIdAndUpdate(
      id,
      { botState: botState && typeof botState === 'object' ? botState : {} },
      { new: true }
    )
      .select('-otpCode -otpExpiresAt -passwordHash')
      .lean();
  },

  async listOnlineTelegramDrivers() {
    return Driver.find({
      isOnline: true,
      telegramChatId: { $exists: true, $ne: '' },
    })
      .select('-otpCode -otpExpiresAt -passwordHash')
      .lean();
  },

  async listRecentOrders(limit = 15) {
    return Order.find({}).sort({ createdAt: -1 }).limit(limit).lean();
  },

  async listAdminOrders({ status = '', search = '', limit = 100 } = {}) {
    const query = {};
    if (status && status !== 'ALL') {
      if (status === 'ACTIVE') {
        query.status = { $in: ['assigned', 'accepted', 'picked_up', 'in_transit'] };
      } else {
        query.status = status.toLowerCase();
      }
    }
    if (search) {
      const regex = new RegExp(String(search).trim(), 'i');
      query.$or = [
        { orderNumber: regex },
        { customerName: regex },
        { customerCode: regex },
        { customerPhone: regex },
      ];
    }
    return Order.find(query).sort({ createdAt: -1 }).limit(limit).lean();
  },

  async saveDriverOtp(id, otpCode, otpExpiresAt) {
    return Driver.findByIdAndUpdate(id, { otpCode, otpExpiresAt }, { new: true }).lean();
  },

  async clearDriverOtp(id) {
    return Driver.findByIdAndUpdate(
      id,
      { otpCode: null, otpExpiresAt: null },
      { new: true }
    )
      .select('-otpCode -otpExpiresAt -passwordHash')
      .lean();
  },

  async incrementTokenVersion(id) {
    return Driver.findByIdAndUpdate(id, { $inc: { tokenVersion: 1 } });
  },

  async updateDriverProfile(id, updates) {
    const current = await Driver.findById(id);
    if (!current) throw httpError(404, 'Driver not found');

    const allowed = {};
    if (typeof updates.name === 'string' && updates.name.trim()) {
      allowed.name = updates.name.trim();
      allowed.firstName = allowed.name.split(/\s+/)[0];
    }
    if (typeof updates.email === 'string') allowed.email = updates.email.trim();
    if (typeof updates.avatarUrl === 'string') allowed.avatarUrl = updates.avatarUrl;
    if (updates.vehicle && typeof updates.vehicle === 'object') {
      allowed.vehicle = {
        ...(current.vehicle?.toObject?.() || {}),
        ...(updates.vehicle.type ? { type: String(updates.vehicle.type).trim() } : {}),
        ...(updates.vehicle.number ? { number: String(updates.vehicle.number).trim() } : {}),
        ...(updates.vehicle.model ? { model: String(updates.vehicle.model).trim() } : {}),
      };
    }
    if (updates.preferences && typeof updates.preferences === 'object') {
      allowed.preferences = {
        ...(current.preferences?.toObject?.() || {}),
        ...updates.preferences,
      };
    }

    return Driver.findByIdAndUpdate(id, allowed, { new: true, runValidators: true })
      .select('-otpCode -otpExpiresAt -passwordHash')
      .lean();
  },

  async updateDriverStatus(id, isOnline) {
    return Driver.findByIdAndUpdate(id, { isOnline }, { new: true })
      .select('-otpCode -otpExpiresAt -passwordHash')
      .lean();
  },

  async seedDriverWorkspace(driver) {
    return seedDriverWorkspaceIfEmpty(driver);
  },

  async findCustomerByCode(customerCode) {
    const cleanCode = normalizeCustomerCode(customerCode);
    if (!cleanCode) return null;
    return Customer.findOne({ customerCode: cleanCode }).lean();
  },

  async listCustomers() {
    return Customer.find({}).sort({ updatedAt: -1 }).limit(200).lean();
  },

  async upsertCustomerLocation({
    customerCode,
    name = '',
    phone = '',
    savedAddress = '',
    savedLandmark = '',
    savedLat = null,
    savedLng = null,
    locationLink = '',
    locationSavedBy = null,
  }) {
    const cleanCode = normalizeCustomerCode(customerCode);
    if (!cleanCode) return null;

    const existing = await Customer.findOne({ customerCode: cleanCode });
    const hasCoords =
      savedLat !== undefined &&
      savedLat !== null &&
      savedLng !== undefined &&
      savedLng !== null &&
      Number.isFinite(Number(savedLat)) &&
      Number.isFinite(Number(savedLng));

    if (!existing) {
      const created = await Customer.create({
        customerCode: cleanCode,
        name: String(name || '').trim(),
        phone: String(phone || '').trim(),
        savedAddress: String(savedAddress || '').trim(),
        savedLandmark: String(savedLandmark || '').trim(),
        savedLat: hasCoords ? Number(savedLat) : null,
        savedLng: hasCoords ? Number(savedLng) : null,
        locationLink: String(locationLink || '').trim(),
        locationSavedBy: mongoose.Types.ObjectId.isValid(locationSavedBy) ? locationSavedBy : null,
      });
      return created.toObject();
    }

    if (String(name || '').trim()) existing.name = String(name).trim();
    if (String(phone || '').trim()) existing.phone = String(phone).trim();
    if (hasCoords) {
      existing.savedLat = Number(savedLat);
      existing.savedLng = Number(savedLng);
    }
    if (String(savedAddress || '').trim()) existing.savedAddress = String(savedAddress).trim();
    if (String(savedLandmark || '').trim()) existing.savedLandmark = String(savedLandmark).trim();
    if (String(locationLink || '').trim()) existing.locationLink = String(locationLink).trim();
    if ((hasCoords || String(savedAddress || '').trim()) && mongoose.Types.ObjectId.isValid(locationSavedBy)) {
      existing.locationSavedBy = locationSavedBy;
    }

    await existing.save();
    return existing.toObject();
  },

  async createOrderFromAdmin(payload) {
    const recent = await Order.find({}, { orderNumber: 1 }).sort({ createdAt: -1 }).limit(200).lean();
    const existingNumbers = recent.map((r) => r.orderNumber);
    const cleanCode = normalizeCustomerCode(payload.customerCode || '');
    let customerRecord = cleanCode ? await this.findCustomerByCode(cleanCode) : null;
    const incomingLoc = normalizeLocationPayload(payload.deliveryLocation);

    let effectiveDeliveryLocation = payload.deliveryLocation || {};
    let locationPending = payload.locationPending;

    if (!incomingLoc.hasCoords && !incomingLoc.address && customerRecord) {
      if (customerRecord.savedLat != null && customerRecord.savedLng != null) {
        effectiveDeliveryLocation = {
          label: 'SAVED CUSTOMER ADDRESS',
          address:
            customerRecord.savedAddress ||
            `Saved Location (${customerRecord.savedLat.toFixed(5)}, ${customerRecord.savedLng.toFixed(5)})`,
          landmark: customerRecord.savedLandmark || 'From saved customer directory',
          lat: customerRecord.savedLat,
          lng: customerRecord.savedLng,
        };
        locationPending = false;
      } else if (customerRecord.savedAddress) {
        effectiveDeliveryLocation = {
          label: 'SAVED CUSTOMER ADDRESS',
          address: customerRecord.savedAddress,
          landmark: customerRecord.savedLandmark || '',
          lat: null,
          lng: null,
        };
        locationPending = true;
      }
    }

    if (cleanCode) {
      customerRecord = await this.upsertCustomerLocation({
        customerCode: cleanCode,
        name: payload.customerName || customerRecord?.name || '',
        phone: payload.customerPhone || customerRecord?.phone || '',
        savedAddress: incomingLoc.address || '',
        savedLandmark: incomingLoc.landmark || '',
        savedLat: incomingLoc.lat,
        savedLng: incomingLoc.lng,
        locationLink: incomingLoc.locationLink || '',
        locationSavedBy: payload.createdBy || null,
      });
    }

    const orderData = formatAdminOrderData(
      {
        ...payload,
        customerCode: cleanCode,
        customerId: customerRecord?._id || null,
        customerName: payload.customerName || customerRecord?.name || '',
        customerPhone: payload.customerPhone || customerRecord?.phone || '',
        deliveryLocation: effectiveDeliveryLocation,
        locationPending,
      },
      existingNumbers
    );

    const created = await Order.create(orderData);
    if (payload.assignedDriverId && mongoose.Types.ObjectId.isValid(payload.assignedDriverId)) {
      const { order } = await this.assignOrderToDriver(created._id.toString(), payload.assignedDriverId);
      return order;
    }
    return created.toObject();
  },

  async assignOrderToDriver(orderId, driverId) {
    if (!mongoose.Types.ObjectId.isValid(orderId)) throw httpError(400, 'Invalid order ID');
    if (!mongoose.Types.ObjectId.isValid(driverId)) throw httpError(400, 'Invalid driver ID');
    const driver = await Driver.findById(driverId).lean();
    if (!driver) throw httpError(404, 'Driver not found');

    const order = await Order.findById(orderId);
    if (!order) throw httpError(404, 'Order not found');
    if (['delivered', 'cancelled'].includes(order.status)) {
      throw httpError(400, `Cannot assign an order that is already ${order.status}`);
    }

    order.driverId = driver._id;
    if (order.status === 'available') {
      order.status = 'assigned';
      order.assignedAt = new Date();
    }
    await order.save();

    await Delivery.findOneAndUpdate(
      { orderId: order._id },
      { orderId: order._id, driverId: driver._id, status: 'assigned' },
      { upsert: true, new: true }
    );

    const notification = await Notification.create({
      driverId: driver._id,
      type: 'order',
      title: 'New order assigned by Admin',
      message: `Order #${order.orderNumber} (${order.customerName}) was assigned to you.`,
      orderId: order._id,
      timeLabel: 'Just now',
      isRead: false,
    });

    return { order: order.toObject(), notification: notification.toObject() };
  },

  async cancelOrderByAdmin(orderId, reason = 'Cancelled by Admin') {
    if (!mongoose.Types.ObjectId.isValid(orderId)) throw httpError(400, 'Invalid order ID');
    const order = await Order.findById(orderId);
    if (!order) throw httpError(404, 'Order not found');
    if (order.status === 'delivered') {
      throw httpError(400, 'Cannot cancel an order that has already been delivered');
    }
    order.status = 'cancelled';
    order.cancellationReason = String(reason || 'Cancelled by Admin').trim();
    await order.save();
    return order.toObject();
  },

  async updateOrderLocation(orderId, actorDriver, locationPayload) {
    const actorId = actorDriver?._id || actorDriver?.id || actorDriver;
    const isAdmin = actorDriver?.role === 'admin';
    const order = await this.getOrderByIdOrNumber(orderId, actorId, { isAdmin });

    const loc = normalizeLocationPayload(locationPayload);
    const pickup = order.pickupLocation || getDefaultPickupLocation();
    const finalLat = loc.hasCoords ? loc.lat : order.deliveryLocation?.lat ?? null;
    const finalLng = loc.hasCoords ? loc.lng : order.deliveryLocation?.lng ?? null;
    const hasCoordsNow = finalLat != null && finalLng != null;
    const finalAddress =
      loc.address ||
      (loc.hasCoords
        ? `Pinned Location (${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)})`
        : order.deliveryLocation?.address || '');
    const finalLandmark =
      loc.landmark ||
      (loc.hasCoords ? 'Captured at delivery destination' : order.deliveryLocation?.landmark || '');

    const { distanceKm, etaMinutes } = computeRouteMetrics(pickup, finalLat, finalLng);

    let customerId = order.customerId || null;
    if (order.customerCode && (loc.hasCoords || loc.address || loc.locationLink)) {
      const savedCustomer = await this.upsertCustomerLocation({
        customerCode: order.customerCode,
        name: order.customerName,
        phone: order.customerPhone,
        savedAddress: finalAddress,
        savedLandmark: finalLandmark,
        savedLat: finalLat,
        savedLng: finalLng,
        locationLink:
          loc.locationLink ||
          (hasCoordsNow ? `https://www.google.com/maps?q=${finalLat},${finalLng}` : ''),
        locationSavedBy: actorId,
      });
      if (savedCustomer) customerId = savedCustomer._id;
    }

    const updated = await Order.findByIdAndUpdate(
      order._id,
      {
        deliveryLocation: {
          label: order.deliveryLocation?.label || 'CUSTOMER LOCATION',
          address: finalAddress,
          landmark: finalLandmark,
          lat: finalLat,
          lng: finalLng,
        },
        locationPending: !hasCoordsNow,
        distanceKm,
        etaMinutes,
        customerId,
      },
      { new: true }
    ).lean();

    return updated;
  },

  async getAvailableOrders(driverId) {
    return Order.find({
      status: 'available',
      rejectedBy: { $ne: driverId },
    })
      .sort({ createdAt: -1 })
      .lean();
  },

  async getAssignedOrders(driverId, { status, search } = {}) {
    const query = { driverId };
    if (status) query.status = status;
    if (search) {
      const regex = new RegExp(String(search).trim(), 'i');
      query.$or = [{ orderNumber: regex }, { customerName: regex }];
    }
    return Order.find(query).sort({ assignedAt: -1, createdAt: -1 }).lean();
  },

  async getOrderByIdOrNumber(id, driverId, { isAdmin = false } = {}) {
    let order = null;
    if (mongoose.Types.ObjectId.isValid(id)) {
      order = await Order.findById(id).lean();
    } else {
      const query = { orderNumber: id };
      if (!isAdmin) {
        query.$or = [{ driverId }, { status: 'available' }];
      }
      order = await Order.findOne(query).lean();
    }
    if (!order) throw httpError(404, 'Order not found');
    if (
      !isAdmin &&
      order.status !== 'available' &&
      order.driverId &&
      order.driverId.toString() !== driverId.toString()
    ) {
      throw httpError(403, 'You are not authorized to access this order');
    }
    return order;
  },

  async acceptOrder(id, driverId) {
    if (!mongoose.Types.ObjectId.isValid(id)) throw httpError(400, 'Invalid order ID');
    const updated = await Order.findOneAndUpdate(
      { _id: id, status: 'available' },
      { status: 'assigned', driverId, assignedAt: new Date() },
      { new: true }
    ).lean();
    if (!updated) throw httpError(400, 'Order is no longer available to accept');

    await Delivery.findOneAndUpdate(
      { orderId: updated._id },
      { orderId: updated._id, driverId, status: 'assigned' },
      { upsert: true, new: true }
    );

    const notification = await Notification.create({
      driverId,
      type: 'order',
      title: 'Order accepted',
      message: `Order #${updated.orderNumber} assigned for pickup at ${updated.pickupLocation?.name}`,
      orderId: updated._id,
      timeLabel: 'Just now',
      isRead: false,
    });

    return { order: updated, notification: notification.toObject() };
  },

  async rejectOrder(id, driverId) {
    if (!mongoose.Types.ObjectId.isValid(id)) throw httpError(400, 'Invalid order ID');
    const order = await Order.findById(id);
    if (!order) throw httpError(404, 'Order not found');

    if (order.status === 'available') {
      await Order.findByIdAndUpdate(id, { $addToSet: { rejectedBy: driverId } });
      return { message: 'Order declined', returnedToPool: false };
    }

    if (
      order.driverId?.toString() === driverId.toString() &&
      ['assigned', 'accepted'].includes(order.status)
    ) {
      order.status = 'available';
      order.driverId = null;
      order.rejectedBy.push(driverId);
      await order.save();
      return { message: 'Order returned to available pool', returnedToPool: true, order: order.toObject() };
    }

    throw httpError(400, 'Cannot reject an order already in transit or delivered');
  },

  async confirmPickup(id, driverId, checklistConfirmed = true) {
    if (!mongoose.Types.ObjectId.isValid(id)) throw httpError(400, 'Invalid order ID');
    const order = await Order.findOne({ _id: id, driverId });
    if (!order) throw httpError(404, 'Assigned order not found');

    if (!['assigned', 'accepted'].includes(order.status)) {
      throw httpError(400, `Cannot confirm pickup for order in '${order.status}' state.`);
    }

    const now = new Date();
    order.status = 'picked_up';
    order.pickedUpAt = now;
    await order.save();

    await Delivery.findOneAndUpdate(
      { orderId: order._id },
      {
        orderId: order._id,
        driverId,
        status: 'picked_up',
        checklistConfirmed: Boolean(checklistConfirmed),
        pickupConfirmedAt: now,
      },
      { upsert: true, new: true }
    );

    const notification = await Notification.create({
      driverId,
      type: 'order',
      title: 'Pickup confirmed',
      message: `Order #${order.orderNumber} picked up. Navigate to ${order.deliveryLocation?.address}`,
      orderId: order._id,
      timeLabel: 'Just now',
      isRead: false,
    });

    return { order: order.toObject(), notification: notification.toObject() };
  },

  async verifyDeliveryOtp() {
    return { verified: true, skipped: true };
  },

  async completeDelivery(id, driverId, proofPhoto = '', locationPayload = null) {
    if (!mongoose.Types.ObjectId.isValid(id)) throw httpError(400, 'Invalid order ID');
    let order = await Order.findOne({ _id: id, driverId });
    if (!order) throw httpError(404, 'Assigned order not found');
    if (order.status === 'delivered') throw httpError(400, 'Order has already been completed');

    if (!['picked_up', 'in_transit'].includes(order.status)) {
      throw httpError(400, 'Order cannot be completed before pickup confirmation.');
    }

    const delivery = await Delivery.findOne({ orderId: order._id, driverId });
    if (!delivery || !delivery.pickupConfirmedAt) {
      throw httpError(400, 'Pickup confirmation is required before completing delivery.');
    }

    const loc = normalizeLocationPayload(locationPayload);
    if (loc.hasCoords || loc.address || loc.landmark || loc.locationLink) {
      await this.updateOrderLocation(order._id.toString(), { _id: driverId, id: driverId }, loc);
      order = await Order.findById(order._id);
    }

    const now = new Date();
    order.status = 'delivered';
    order.deliveredAt = now;
    order.paymentStatus = 'paid';
    await order.save();

    delivery.status = 'completed';
    delivery.proofPhotoUrl = typeof proofPhoto === 'string' ? proofPhoto : '';
    delivery.completedAt = now;
    await delivery.save();

    const driver = await Driver.findByIdAndUpdate(
      driverId,
      { $inc: { totalDeliveries: 1 } },
      { new: true }
    ).lean();

    const earningAmount = Number(order.deliveryFee || 45);
    await Earnings.create({
      driverId,
      orderId: order._id,
      orderNumber: order.orderNumber,
      amount: earningAmount,
      bonusAmount: 0,
      totalAmount: earningAmount,
      earnedAt: now,
    });

    await Transaction.create({
      driverId,
      orderId: order._id,
      title: `Order #${order.orderNumber} · Delivery earning`,
      type: 'earning',
      amount: earningAmount,
      status: 'completed',
      reference: `ORD-${order.orderNumber}`,
    });

    const notification = await Notification.create({
      driverId,
      type: 'delivery',
      title: 'Delivery completed',
      message: `Order #${order.orderNumber} was delivered (+₹${earningAmount})`,
      orderId: order._id,
      timeLabel: 'Just now',
      isRead: false,
    });

    const summary = await buildEarningsSummary(driverId, driver);

    return {
      order: order.toObject(),
      delivery: delivery.toObject(),
      earning: earningAmount,
      notification: notification.toObject(),
      summary,
    };
  },

  async getEarningsSummary(driverId, driverDoc) {
    return buildEarningsSummary(driverId, driverDoc);
  },

  async getEarningsHistory(driverId) {
    return Transaction.find({ driverId }).sort({ createdAt: -1 }).lean();
  },

  async getNotifications(driverId) {
    return Notification.find({ driverId }).sort({ createdAt: -1 }).lean();
  },

  async markNotificationRead(id, driverId) {
    if (!mongoose.Types.ObjectId.isValid(id)) throw httpError(400, 'Invalid notification ID');
    const updated = await Notification.findOneAndUpdate(
      { _id: id, driverId },
      { isRead: true },
      { new: true }
    ).lean();
    if (!updated) throw httpError(404, 'Notification not found');
    return updated;
  },

  async createSupportTicket({ driverId, category, orderNumber, subject, description }) {
    const ticket = await SupportTicket.create({
      driverId: driverId || null,
      category,
      orderNumber,
      subject,
      description,
      status: 'open',
    });
    return ticket.toObject();
  },

  async getDriverTickets(driverId) {
    return SupportTicket.find({ driverId }).sort({ createdAt: -1 }).lean();
  },
};
