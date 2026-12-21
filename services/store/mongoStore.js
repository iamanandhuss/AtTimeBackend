import mongoose from 'mongoose';
import Driver from '../../models/Driver.js';
import Order from '../../models/Order.js';
import Delivery from '../../models/Delivery.js';
import Earnings from '../../models/Earnings.js';
import Transaction from '../../models/Transaction.js';
import Notification from '../../models/Notification.js';
import SupportTicket from '../../models/SupportTicket.js';
import { buildEarningsSummary } from '../earningsService.js';
import { seedDriverWorkspaceIfEmpty } from '../seedService.js';

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export const mongoStore = {
  async findDriverById(id, { includeSensitive = false } = {}) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    const query = Driver.findById(id);
    if (!includeSensitive) query.select('-otpCode -otpExpiresAt');
    return query.lean();
  },

  async findDriverByPhoneDigits(digits) {
    return Driver.findOne({ phoneDigits: digits }).lean();
  },

  async findDriverByTelegramId(telegramId) {
    return Driver.findOne({ telegramId: String(telegramId) }).select('-otpCode -otpExpiresAt').lean();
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
      .select('-otpCode -otpExpiresAt')
      .lean();
  },

  async countDrivers() {
    return Driver.countDocuments();
  },

  async createDriver(payload) {
    const doc = await Driver.create(payload);
    return doc.toObject();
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
      .select('-otpCode -otpExpiresAt')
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
      .select('-otpCode -otpExpiresAt')
      .lean();
  },

  async updateDriverStatus(id, isOnline) {
    return Driver.findByIdAndUpdate(id, { isOnline }, { new: true })
      .select('-otpCode -otpExpiresAt')
      .lean();
  },

  async seedDriverWorkspace(driver) {
    return seedDriverWorkspaceIfEmpty(driver);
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

  async getOrderByIdOrNumber(id, driverId) {
    let order = null;
    if (mongoose.Types.ObjectId.isValid(id)) {
      order = await Order.findById(id).lean();
    } else {
      order = await Order.findOne({
        orderNumber: id,
        $or: [{ driverId }, { status: 'available' }],
      }).lean();
    }
    if (!order) throw httpError(404, 'Order not found');
    if (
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

  async verifyDeliveryOtp(id, driverId, otp) {
    if (!mongoose.Types.ObjectId.isValid(id)) throw httpError(400, 'Invalid order ID');
    const order = await Order.findOne({ _id: id, driverId });
    if (!order) throw httpError(404, 'Assigned order not found');

    if (!['picked_up', 'in_transit'].includes(order.status)) {
      throw httpError(400, 'Order pickup must be confirmed before verifying delivery OTP.');
    }

    const delivery = await Delivery.findOne({ orderId: order._id, driverId });
    if (!delivery || !delivery.pickupConfirmedAt) {
      throw httpError(400, 'Pickup confirmation record missing. Please confirm pickup first.');
    }

    if (order.deliveryOtp !== otp) {
      throw httpError(400, 'Invalid delivery OTP. Please ask the customer to verify the 4-digit code.');
    }

    delivery.otpVerified = true;
    delivery.otpVerifiedAt = new Date();
    delivery.status = 'verified';
    await delivery.save();

    return { verified: true };
  },

  async completeDelivery(id, driverId, proofPhoto = '') {
    if (!mongoose.Types.ObjectId.isValid(id)) throw httpError(400, 'Invalid order ID');
    const order = await Order.findOne({ _id: id, driverId });
    if (!order) throw httpError(404, 'Assigned order not found');
    if (order.status === 'delivered') throw httpError(400, 'Order has already been completed');

    if (!['picked_up', 'in_transit'].includes(order.status)) {
      throw httpError(400, 'Order cannot be completed before pickup confirmation.');
    }

    const delivery = await Delivery.findOne({ orderId: order._id, driverId });
    if (!delivery || !delivery.pickupConfirmedAt || !delivery.otpVerified) {
      throw httpError(
        400,
        'Pickup confirmation and customer OTP verification are required before completing delivery.'
      );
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
