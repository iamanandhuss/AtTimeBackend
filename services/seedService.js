import Order from '../models/Order.js';
import Delivery from '../models/Delivery.js';
import Earnings from '../models/Earnings.js';
import Notification from '../models/Notification.js';
import Transaction from '../models/Transaction.js';
import { buildSeedDataset } from './seedData.js';

export async function seedDriverWorkspaceIfEmpty(driver) {
  const existingOrders = await Order.countDocuments({ driverId: driver._id });
  if (existingOrders > 0) return;

  const { orders, availableOrder, extraEarnings, daysAgo } = buildSeedDataset();

  const insertedOrders = await Order.insertMany(
    orders.map((order) => ({ ...order, driverId: driver._id }))
  );

  const availableExists = await Order.countDocuments({ status: 'available' });
  if (availableExists === 0) {
    await Order.create({ ...availableOrder, driverId: null });
  }

  const deliveries = insertedOrders
    .filter((o) => o.status !== 'cancelled')
    .map((o) => ({
      orderId: o._id,
      driverId: driver._id,
      status: o.status === 'delivered' ? 'completed' : 'assigned',
      checklistConfirmed: o.status === 'delivered',
      pickupConfirmedAt: o.status === 'delivered' ? o.pickedUpAt : null,
      otpVerified: o.status === 'delivered',
      otpVerifiedAt: o.status === 'delivered' ? o.deliveredAt : null,
      completedAt: o.status === 'delivered' ? o.deliveredAt : null,
    }));
  await Delivery.insertMany(deliveries);

  const ord1023 = insertedOrders.find((o) => o.orderNumber === '1023');
  const ord1022 = insertedOrders.find((o) => o.orderNumber === '1022');
  const ord1021 = insertedOrders.find((o) => o.orderNumber === '1021');
  const ord1019 = insertedOrders.find((o) => o.orderNumber === '1019');
  const ord1024 = insertedOrders.find((o) => o.orderNumber === '1024');

  await Earnings.insertMany([
    {
      driverId: driver._id,
      orderId: ord1023?._id,
      orderNumber: '1023',
      amount: 45,
      bonusAmount: 0,
      totalAmount: 45,
      earnedAt: ord1023?.deliveredAt || new Date(),
    },
    {
      driverId: driver._id,
      orderId: ord1022?._id,
      orderNumber: '1022',
      amount: 40,
      bonusAmount: 0,
      totalAmount: 40,
      earnedAt: ord1022?.deliveredAt || new Date(),
    },
    {
      driverId: driver._id,
      orderId: ord1021?._id,
      orderNumber: '1021',
      amount: 55,
      bonusAmount: 525,
      totalAmount: 580,
      earnedAt: daysAgo(1),
    },
    {
      driverId: driver._id,
      orderId: ord1019?._id,
      orderNumber: '1019',
      amount: 45,
      bonusAmount: 500,
      totalAmount: 545,
      earnedAt: daysAgo(2),
    },
    ...extraEarnings.map((entry) => ({
      driverId: driver._id,
      ...entry,
    })),
  ]);

  await Transaction.insertMany([
    {
      driverId: driver._id,
      title: 'Dec 18 · Weekly payout',
      type: 'payout',
      amount: 1850,
      status: 'completed',
      reference: 'UTR849201442',
    },
    {
      driverId: driver._id,
      title: 'Dec 11 · Weekly payout',
      type: 'payout',
      amount: 1390,
      status: 'completed',
      reference: 'UTR774190331',
    },
    {
      driverId: driver._id,
      orderId: ord1023?._id,
      title: 'Order #1023 · Delivery earning',
      type: 'earning',
      amount: 45,
      status: 'completed',
      reference: 'ORD-1023',
    },
    {
      driverId: driver._id,
      orderId: ord1022?._id,
      title: 'Order #1022 · Delivery earning',
      type: 'earning',
      amount: 40,
      status: 'completed',
      reference: 'ORD-1022',
    },
  ]);

  await Notification.insertMany([
    {
      driverId: driver._id,
      type: 'order',
      title: 'New order assigned',
      message: 'Order #1024 is ready for pickup',
      orderId: ord1024?._id,
      timeLabel: '10:15 AM',
      isRead: false,
    },
    {
      driverId: driver._id,
      type: 'delivery',
      title: 'Delivery completed',
      message: 'Order #1023 was delivered',
      orderId: ord1023?._id,
      timeLabel: '09:42 AM',
      isRead: false,
    },
    {
      driverId: driver._id,
      type: 'payment',
      title: 'Payout processed',
      message: 'Your weekly payout is on its way',
      timeLabel: 'Yesterday',
      isRead: true,
    },
  ]);
}
