import Earnings from '../models/Earnings.js';
import Order from '../models/Order.js';

/**
 * Pure aggregation helper shared between MongoDB and Supabase stores.
 */
export function buildEarningsSummaryFromData(allEarnings, deliveredOrdersCount, driverDoc = null) {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfWeek = new Date(now);
  startOfWeek.setDate(now.getDate() - 6);
  startOfWeek.setHours(0, 0, 0, 0);

  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  let todayTotal = 0;
  let weekTotal = 0;
  let monthTotal = 0;

  allEarnings.forEach((entry) => {
    const dt = new Date(entry.earnedAt || entry.earned_at || entry.createdAt || entry.created_at);
    const val = Number(entry.totalAmount ?? entry.total_amount ?? entry.amount ?? 0);
    if (dt >= startOfToday) todayTotal += val;
    if (dt >= startOfWeek) weekTotal += val;
    if (dt >= startOfMonth) monthTotal += val;
  });

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const weekBuckets = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    const dStart = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const dEnd = new Date(dStart.getTime() + 24 * 60 * 60 * 1000);
    const sum = allEarnings
      .filter((e) => {
        const t = new Date(e.earnedAt || e.earned_at || e.createdAt || e.created_at);
        return t >= dStart && t < dEnd;
      })
      .reduce((acc, e) => acc + Number(e.totalAmount ?? e.total_amount ?? e.amount ?? 0), 0);
    weekBuckets.push({ label: dayNames[d.getDay()], amount: sum });
  }

  const todayBuckets = [
    { label: '8AM', start: 6, end: 10 },
    { label: '10AM', start: 10, end: 13 },
    { label: '1PM', start: 13, end: 16 },
    { label: '4PM', start: 16, end: 19 },
    { label: '7PM', start: 19, end: 23 },
  ].map((slot) => {
    const sum = allEarnings
      .filter((e) => {
        const t = new Date(e.earnedAt || e.earned_at || e.createdAt || e.created_at);
        return t >= startOfToday && t.getHours() >= slot.start && t.getHours() < slot.end;
      })
      .reduce((acc, e) => acc + Number(e.totalAmount ?? e.total_amount ?? e.amount ?? 0), 0);
    return { label: slot.label, amount: sum };
  });

  const monthBuckets = [0, 1, 2, 3].map((wkIdx) => {
    const wkStart = new Date(startOfMonth.getTime() + wkIdx * 7 * 24 * 60 * 60 * 1000);
    const wkEnd = new Date(wkStart.getTime() + 7 * 24 * 60 * 60 * 1000);
    const sum = allEarnings
      .filter((e) => {
        const t = new Date(e.earnedAt || e.earned_at || e.createdAt || e.created_at);
        return t >= wkStart && t < wkEnd;
      })
      .reduce((acc, e) => acc + Number(e.totalAmount ?? e.total_amount ?? e.amount ?? 0), 0);
    return { label: `Wk ${wkIdx + 1}`, amount: sum };
  });

  const completedCount = Math.max(driverDoc?.totalDeliveries || 0, deliveredOrdersCount);
  const avgPerDelivery =
    allEarnings.length > 0
      ? Math.round(
          allEarnings.reduce((acc, e) => acc + Number(e.amount || 0), 0) / allEarnings.length
        )
      : 45;

  return {
    today: todayTotal,
    week: weekTotal,
    month: monthTotal,
    growthPercent: 12,
    deliveriesCompleted: completedCount,
    avgPerDelivery,
    incentives: [
      {
        id: 'inc-1',
        title: 'Peak Hour Streak',
        description: 'Complete 6 deliveries to unlock streak bonus',
        current: Math.min(6, completedCount),
        target: 6,
        reward: 150,
        completed: completedCount >= 6,
      },
      {
        id: 'inc-2',
        title: 'Champion Bonus',
        description: 'Complete 20 deliveries with 4.8+ rating',
        current: Math.min(20, completedCount),
        target: 20,
        reward: 400,
        completed: completedCount >= 20,
      },
    ],
    chartData: {
      today: todayBuckets,
      week: weekBuckets,
      month: monthBuckets,
    },
  };
}

export async function buildEarningsSummary(driverId, driverDoc = null) {
  const [allEarnings, deliveredOrdersCount] = await Promise.all([
    Earnings.find({ driverId }).sort({ earnedAt: -1 }).lean(),
    Order.countDocuments({ driverId, status: 'delivered' }),
  ]);
  return buildEarningsSummaryFromData(allEarnings, deliveredOrdersCount, driverDoc);
}
