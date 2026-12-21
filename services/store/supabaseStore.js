import { getSupabaseClient } from '../../config/supabase.js';
import { buildEarningsSummaryFromData } from '../earningsService.js';
import { buildSeedDataset } from '../seedData.js';
import { uploadDriverImage } from '../storageService.js';
import {
  mapDeliveryRow,
  mapDriverRow,
  mapNotificationRow,
  mapOrderRow,
  mapTicketRow,
  mapTransactionRow,
} from './mappers.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function throwIfError(error, statusCode = 500) {
  if (!error) return;
  const code = error.code === 'P0001' ? 400 : statusCode;
  throw httpError(code, error.message || 'Database error');
}

function toOrderInsertRow(order, driverId = null) {
  return {
    order_number: order.orderNumber,
    driver_id: driverId,
    status: order.status,
    customer_name: order.customerName,
    customer_phone: order.customerPhone,
    pickup_name: order.pickupLocation.name,
    pickup_address: order.pickupLocation.address,
    pickup_lat: order.pickupLocation.lat,
    pickup_lng: order.pickupLocation.lng,
    delivery_label: order.deliveryLocation.label || 'HOME ADDRESS',
    delivery_address: order.deliveryLocation.address,
    delivery_landmark: order.deliveryLocation.landmark || '',
    delivery_lat: order.deliveryLocation.lat,
    delivery_lng: order.deliveryLocation.lng,
    order_amount: order.orderAmount,
    delivery_fee: order.deliveryFee ?? 45,
    payment_method: order.paymentMethod || 'Paid Online',
    payment_status: order.paymentStatus || 'paid',
    pickup_code: order.pickupCode,
    delivery_otp: order.deliveryOtp,
    distance_km: order.distanceKm ?? 3.2,
    eta_minutes: order.etaMinutes ?? 12,
    assigned_at: order.assignedAt ? new Date(order.assignedAt).toISOString() : null,
    picked_up_at: order.pickedUpAt ? new Date(order.pickedUpAt).toISOString() : null,
    delivered_at: order.deliveredAt ? new Date(order.deliveredAt).toISOString() : null,
    cancellation_reason: order.cancellationReason || '',
  };
}

async function fetchOrderItemsMap(supabase, orderIds) {
  if (!orderIds.length) return new Map();
  const { data, error } = await supabase
    .from('sd_order_items')
    .select('*')
    .in('order_id', orderIds);
  throwIfError(error);
  const map = new Map();
  (data || []).forEach((item) => {
    const list = map.get(item.order_id) || [];
    list.push(item);
    map.set(item.order_id, list);
  });
  return map;
}

export const supabaseStore = {
  async findDriverById(id, { includeSensitive = false } = {}) {
    if (!UUID_REGEX.test(String(id || ''))) return null;
    const supabase = getSupabaseClient();
    const { data, error } = await supabase.from('sd_drivers').select('*').eq('id', id).maybeSingle();
    throwIfError(error);
    return mapDriverRow(data, { includeSensitive });
  },

  async findDriverByPhoneDigits(digits) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_drivers')
      .select('*')
      .eq('phone_digits', digits)
      .maybeSingle();
    throwIfError(error);
    return mapDriverRow(data, { includeSensitive: true });
  },

  async findDriverByTelegramId(telegramId) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_drivers')
      .select('*')
      .eq('telegram_id', String(telegramId))
      .maybeSingle();
    throwIfError(error);
    return mapDriverRow(data);
  },

  async linkDriverTelegram(id, { telegramId, telegramUsername = '', telegramChatId = '' }) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_drivers')
      .update({
        telegram_id: String(telegramId),
        telegram_username: telegramUsername || '',
        telegram_chat_id: String(telegramChatId || telegramId),
      })
      .eq('id', id)
      .select('*')
      .single();
    throwIfError(error);
    return mapDriverRow(data);
  },

  async countDrivers() {
    const supabase = getSupabaseClient();
    const { count, error } = await supabase
      .from('sd_drivers')
      .select('*', { count: 'exact', head: true });
    throwIfError(error);
    return count || 0;
  },

  async createDriver(payload) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_drivers')
      .insert({
        partner_id: payload.partnerId,
        name: payload.name,
        first_name: payload.firstName,
        phone: payload.phone,
        phone_digits: payload.phoneDigits,
        email: payload.email || '',
        avatar_url: payload.avatarUrl || '',
        is_online: payload.isOnline ?? true,
        vehicle_type: payload.vehicle?.type || 'Two-wheeler',
        vehicle_number: payload.vehicle?.number || 'KL 01 AB 1234',
        vehicle_model: payload.vehicle?.model || 'Honda Activa 6G',
        documents: payload.documents || [],
        ...(payload.telegramId ? { telegram_id: String(payload.telegramId) } : {}),
        ...(payload.telegramUsername ? { telegram_username: payload.telegramUsername } : {}),
        ...(payload.telegramChatId ? { telegram_chat_id: String(payload.telegramChatId) } : {}),
      })
      .select('*')
      .single();
    throwIfError(error);
    return mapDriverRow(data);
  },

  async saveDriverOtp(id, otpCode, otpExpiresAt) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_drivers')
      .update({
        otp_code: otpCode,
        otp_expires_at: new Date(otpExpiresAt).toISOString(),
      })
      .eq('id', id)
      .select('*')
      .single();
    throwIfError(error);
    return mapDriverRow(data, { includeSensitive: true });
  },

  async clearDriverOtp(id) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_drivers')
      .update({ otp_code: null, otp_expires_at: null })
      .eq('id', id)
      .select('*')
      .single();
    throwIfError(error);
    return mapDriverRow(data);
  },

  async incrementTokenVersion(id) {
    const supabase = getSupabaseClient();
    const current = await this.findDriverById(id);
    if (!current) return;
    const { error } = await supabase
      .from('sd_drivers')
      .update({ token_version: (current.tokenVersion || 0) + 1 })
      .eq('id', id);
    throwIfError(error);
  },

  async updateDriverProfile(id, updates) {
    const supabase = getSupabaseClient();
    const current = await this.findDriverById(id);
    if (!current) throw httpError(404, 'Driver not found');

    const patch = {};
    if (typeof updates.name === 'string' && updates.name.trim()) {
      patch.name = updates.name.trim();
      patch.first_name = patch.name.split(/\s+/)[0];
    }
    if (typeof updates.email === 'string') patch.email = updates.email.trim();
    if (typeof updates.avatarUrl === 'string') {
      patch.avatar_url = updates.avatarUrl.startsWith('data:image/')
        ? await uploadDriverImage({
            bucket: 'sd-driver-avatars',
            pathPrefix: `drivers/${id}/avatar`,
            dataUri: updates.avatarUrl,
            isPublic: true,
          })
        : updates.avatarUrl;
    }
    if (updates.vehicle && typeof updates.vehicle === 'object') {
      if (updates.vehicle.type) patch.vehicle_type = String(updates.vehicle.type).trim();
      if (updates.vehicle.number) patch.vehicle_number = String(updates.vehicle.number).trim();
      if (updates.vehicle.model) patch.vehicle_model = String(updates.vehicle.model).trim();
    }
    if (updates.preferences && typeof updates.preferences === 'object') {
      patch.preferences = { ...(current.preferences || {}), ...updates.preferences };
    }

    const { data, error } = await supabase
      .from('sd_drivers')
      .update(patch)
      .eq('id', id)
      .select('*')
      .single();
    throwIfError(error);
    return mapDriverRow(data);
  },

  async updateDriverStatus(id, isOnline) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_drivers')
      .update({ is_online: Boolean(isOnline) })
      .eq('id', id)
      .select('*')
      .single();
    throwIfError(error);
    return mapDriverRow(data);
  },

  async seedDriverWorkspace(driver) {
    const supabase = getSupabaseClient();
    const driverId = driver._id || driver.id;
    const { count, error: cntErr } = await supabase
      .from('sd_orders')
      .select('*', { count: 'exact', head: true })
      .eq('driver_id', driverId);
    throwIfError(cntErr);
    if ((count || 0) > 0) return;

    const { orders, availableOrder, extraEarnings, daysAgo } = buildSeedDataset();

    const { data: insertedOrders, error: ordErr } = await supabase
      .from('sd_orders')
      .insert(orders.map((o) => toOrderInsertRow(o, driverId)))
      .select('*');
    throwIfError(ordErr);

    const itemsRows = [];
    (insertedOrders || []).forEach((row) => {
      const template = orders.find((o) => o.orderNumber === row.order_number);
      (template?.items || []).forEach((item) => {
        itemsRows.push({
          order_id: row.id,
          name: item.name,
          quantity: item.quantity,
          price: item.price,
        });
      });
    });
    if (itemsRows.length) {
      const { error: itemErr } = await supabase.from('sd_order_items').insert(itemsRows);
      throwIfError(itemErr);
    }

    const { count: availCount, error: availCntErr } = await supabase
      .from('sd_orders')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'available');
    throwIfError(availCntErr);

    if ((availCount || 0) === 0) {
      const { data: availRow, error: availErr } = await supabase
        .from('sd_orders')
        .insert(toOrderInsertRow(availableOrder, null))
        .select('*')
        .single();
      throwIfError(availErr);
      if (availRow && availableOrder.items?.length) {
        await supabase.from('sd_order_items').insert(
          availableOrder.items.map((item) => ({
            order_id: availRow.id,
            name: item.name,
            quantity: item.quantity,
            price: item.price,
          }))
        );
      }
    }

    const deliveries = (insertedOrders || [])
      .filter((o) => o.status !== 'cancelled')
      .map((o) => ({
        order_id: o.id,
        driver_id: driverId,
        status: o.status === 'delivered' ? 'completed' : 'assigned',
        checklist_confirmed: o.status === 'delivered',
        pickup_confirmed_at: o.status === 'delivered' ? o.picked_up_at : null,
        otp_verified: o.status === 'delivered',
        otp_verified_at: o.status === 'delivered' ? o.delivered_at : null,
        completed_at: o.status === 'delivered' ? o.delivered_at : null,
      }));
    if (deliveries.length) {
      const { error: delErr } = await supabase.from('sd_deliveries').insert(deliveries);
      throwIfError(delErr);
    }

    const byNum = new Map((insertedOrders || []).map((o) => [o.order_number, o]));
    const ord1023 = byNum.get('1023');
    const ord1022 = byNum.get('1022');
    const ord1021 = byNum.get('1021');
    const ord1019 = byNum.get('1019');
    const ord1024 = byNum.get('1024');

    await supabase.from('sd_earnings').insert([
      {
        driver_id: driverId,
        order_id: ord1023?.id || null,
        order_number: '1023',
        amount: 45,
        bonus_amount: 0,
        total_amount: 45,
        earned_at: ord1023?.delivered_at || new Date().toISOString(),
      },
      {
        driver_id: driverId,
        order_id: ord1022?.id || null,
        order_number: '1022',
        amount: 40,
        bonus_amount: 0,
        total_amount: 40,
        earned_at: ord1022?.delivered_at || new Date().toISOString(),
      },
      {
        driver_id: driverId,
        order_id: ord1021?.id || null,
        order_number: '1021',
        amount: 55,
        bonus_amount: 525,
        total_amount: 580,
        earned_at: daysAgo(1).toISOString(),
      },
      {
        driver_id: driverId,
        order_id: ord1019?.id || null,
        order_number: '1019',
        amount: 45,
        bonus_amount: 500,
        total_amount: 545,
        earned_at: daysAgo(2).toISOString(),
      },
      ...extraEarnings.map((e) => ({
        driver_id: driverId,
        order_number: e.orderNumber,
        amount: e.amount,
        bonus_amount: e.bonusAmount,
        total_amount: e.totalAmount,
        earned_at: e.earnedAt.toISOString(),
      })),
    ]);

    await supabase.from('sd_transactions').insert([
      {
        driver_id: driverId,
        title: 'Dec 18 · Weekly payout',
        type: 'payout',
        amount: 1850,
        status: 'completed',
        reference: 'UTR849201442',
      },
      {
        driver_id: driverId,
        title: 'Dec 11 · Weekly payout',
        type: 'payout',
        amount: 1390,
        status: 'completed',
        reference: 'UTR774190331',
      },
      {
        driver_id: driverId,
        order_id: ord1023?.id || null,
        title: 'Order #1023 · Delivery earning',
        type: 'earning',
        amount: 45,
        status: 'completed',
        reference: 'ORD-1023',
      },
      {
        driver_id: driverId,
        order_id: ord1022?.id || null,
        title: 'Order #1022 · Delivery earning',
        type: 'earning',
        amount: 40,
        status: 'completed',
        reference: 'ORD-1022',
      },
    ]);

    await supabase.from('sd_notifications').insert([
      {
        driver_id: driverId,
        type: 'order',
        title: 'New order assigned',
        message: 'Order #1024 is ready for pickup',
        order_id: ord1024?.id || null,
        time_label: '10:15 AM',
        is_read: false,
      },
      {
        driver_id: driverId,
        type: 'delivery',
        title: 'Delivery completed',
        message: 'Order #1023 was delivered',
        order_id: ord1023?.id || null,
        time_label: '09:42 AM',
        is_read: false,
      },
      {
        driver_id: driverId,
        type: 'payment',
        title: 'Payout processed',
        message: 'Your weekly payout is on its way',
        time_label: 'Yesterday',
        is_read: true,
      },
    ]);
  },

  async getAvailableOrders(driverId) {
    const supabase = getSupabaseClient();
    const [{ data: rejections, error: rejErr }, { data: orders, error: ordErr }] = await Promise.all([
      supabase.from('sd_order_rejections').select('order_id').eq('driver_id', driverId),
      supabase.from('sd_orders').select('*').eq('status', 'available').order('created_at', { ascending: false }),
    ]);
    throwIfError(rejErr);
    throwIfError(ordErr);

    const rejectedSet = new Set((rejections || []).map((r) => r.order_id));
    const filtered = (orders || []).filter((o) => !rejectedSet.has(o.id));
    const itemsMap = await fetchOrderItemsMap(
      supabase,
      filtered.map((o) => o.id)
    );
    return filtered.map((row) => mapOrderRow(row, itemsMap.get(row.id) || []));
  },

  async getAssignedOrders(driverId, { status, search } = {}) {
    const supabase = getSupabaseClient();
    let query = supabase
      .from('sd_orders')
      .select('*')
      .eq('driver_id', driverId)
      .order('assigned_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false });

    if (status) query = query.eq('status', status);
    if (search) {
      const clean = String(search).trim();
      query = query.or(`order_number.ilike.%${clean}%,customer_name.ilike.%${clean}%`);
    }

    const { data: orders, error } = await query;
    throwIfError(error);
    const itemsMap = await fetchOrderItemsMap(
      supabase,
      (orders || []).map((o) => o.id)
    );
    return (orders || []).map((row) => mapOrderRow(row, itemsMap.get(row.id) || []));
  },

  async getOrderByIdOrNumber(id, driverId) {
    const supabase = getSupabaseClient();
    let orderRow = null;

    if (UUID_REGEX.test(String(id || ''))) {
      const { data, error } = await supabase.from('sd_orders').select('*').eq('id', id).maybeSingle();
      throwIfError(error);
      orderRow = data;
    } else {
      const { data, error } = await supabase
        .from('sd_orders')
        .select('*')
        .eq('order_number', String(id))
        .or(`driver_id.eq.${driverId},status.eq.available`)
        .limit(1)
        .maybeSingle();
      throwIfError(error);
      orderRow = data;
    }

    if (!orderRow) throw httpError(404, 'Order not found');
    if (orderRow.status !== 'available' && orderRow.driver_id && orderRow.driver_id !== driverId) {
      throw httpError(403, 'You are not authorized to access this order');
    }

    const itemsMap = await fetchOrderItemsMap(supabase, [orderRow.id]);
    return mapOrderRow(orderRow, itemsMap.get(orderRow.id) || []);
  },

  async acceptOrder(id, driverId) {
    if (!UUID_REGEX.test(String(id || ''))) throw httpError(400, 'Invalid order ID');
    const supabase = getSupabaseClient();
    const { data, error } = await supabase.rpc('sd_accept_order_tx', {
      p_order_id: id,
      p_driver_id: driverId,
    });
    throwIfError(error, 400);

    const itemsMap = await fetchOrderItemsMap(supabase, [data.order.id]);
    return {
      order: mapOrderRow(data.order, itemsMap.get(data.order.id) || []),
      notification: mapNotificationRow(data.notification),
    };
  },

  async rejectOrder(id, driverId, reason = '') {
    if (!UUID_REGEX.test(String(id || ''))) throw httpError(400, 'Invalid order ID');
    const supabase = getSupabaseClient();
    const { data: orderRow, error } = await supabase
      .from('sd_orders')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    throwIfError(error);
    if (!orderRow) throw httpError(404, 'Order not found');

    if (orderRow.status === 'available') {
      const { error: rejErr } = await supabase
        .from('sd_order_rejections')
        .upsert({ order_id: id, driver_id: driverId, reason }, { onConflict: 'order_id,driver_id' });
      throwIfError(rejErr);
      return { message: 'Order declined', returnedToPool: false };
    }

    if (orderRow.driver_id === driverId && ['assigned', 'accepted'].includes(orderRow.status)) {
      const { data: updated, error: updErr } = await supabase
        .from('sd_orders')
        .update({ status: 'available', driver_id: null })
        .eq('id', id)
        .select('*')
        .single();
      throwIfError(updErr);
      await supabase
        .from('sd_order_rejections')
        .upsert({ order_id: id, driver_id: driverId, reason }, { onConflict: 'order_id,driver_id' });

      const itemsMap = await fetchOrderItemsMap(supabase, [id]);
      return {
        message: 'Order returned to available pool',
        returnedToPool: true,
        order: mapOrderRow(updated, itemsMap.get(id) || []),
      };
    }

    throw httpError(400, 'Cannot reject an order already in transit or delivered');
  },

  async confirmPickup(id, driverId, checklistConfirmed = true) {
    if (!UUID_REGEX.test(String(id || ''))) throw httpError(400, 'Invalid order ID');
    const supabase = getSupabaseClient();

    const { data: orderRow, error: ordErr } = await supabase
      .from('sd_orders')
      .select('*')
      .eq('id', id)
      .eq('driver_id', driverId)
      .maybeSingle();
    throwIfError(ordErr);
    if (!orderRow) throw httpError(404, 'Assigned order not found');

    if (!['assigned', 'accepted'].includes(orderRow.status)) {
      throw httpError(400, `Cannot confirm pickup for order in '${orderRow.status}' state.`);
    }

    const nowIso = new Date().toISOString();
    const { data: updatedOrder, error: updErr } = await supabase
      .from('sd_orders')
      .update({ status: 'picked_up', picked_up_at: nowIso })
      .eq('id', id)
      .select('*')
      .single();
    throwIfError(updErr);

    const { error: delErr } = await supabase.from('sd_deliveries').upsert(
      {
        order_id: id,
        driver_id: driverId,
        status: 'picked_up',
        checklist_confirmed: Boolean(checklistConfirmed),
        pickup_confirmed_at: nowIso,
      },
      { onConflict: 'order_id' }
    );
    throwIfError(delErr);

    const { data: notifRow, error: notifErr } = await supabase
      .from('sd_notifications')
      .insert({
        driver_id: driverId,
        type: 'order',
        title: 'Pickup confirmed',
        message: `Order #${updatedOrder.order_number} picked up. Navigate to ${updatedOrder.delivery_address}`,
        order_id: id,
        time_label: 'Just now',
        is_read: false,
      })
      .select('*')
      .single();
    throwIfError(notifErr);

    const itemsMap = await fetchOrderItemsMap(supabase, [id]);
    return {
      order: mapOrderRow(updatedOrder, itemsMap.get(id) || []),
      notification: mapNotificationRow(notifRow),
    };
  },

  async verifyDeliveryOtp(id, driverId, otp) {
    if (!UUID_REGEX.test(String(id || ''))) throw httpError(400, 'Invalid order ID');
    const supabase = getSupabaseClient();

    const { data: orderRow, error: ordErr } = await supabase
      .from('sd_orders')
      .select('*')
      .eq('id', id)
      .eq('driver_id', driverId)
      .maybeSingle();
    throwIfError(ordErr);
    if (!orderRow) throw httpError(404, 'Assigned order not found');

    if (!['picked_up', 'in_transit'].includes(orderRow.status)) {
      throw httpError(400, 'Order pickup must be confirmed before verifying delivery OTP.');
    }

    const { data: deliveryRow, error: delErr } = await supabase
      .from('sd_deliveries')
      .select('*')
      .eq('order_id', id)
      .eq('driver_id', driverId)
      .maybeSingle();
    throwIfError(delErr);

    if (!deliveryRow || !deliveryRow.pickup_confirmed_at) {
      throw httpError(400, 'Pickup confirmation record missing. Please confirm pickup first.');
    }

    if (orderRow.delivery_otp !== otp) {
      throw httpError(400, 'Invalid delivery OTP. Please ask the customer to verify the 4-digit code.');
    }

    const { error: updErr } = await supabase
      .from('sd_deliveries')
      .update({
        otp_verified: true,
        otp_verified_at: new Date().toISOString(),
        status: 'verified',
      })
      .eq('id', deliveryRow.id);
    throwIfError(updErr);

    return { verified: true };
  },

  async completeDelivery(id, driverId, proofPhoto = '') {
    if (!UUID_REGEX.test(String(id || ''))) throw httpError(400, 'Invalid order ID');
    const supabase = getSupabaseClient();

    const proofUrl = proofPhoto?.startsWith('data:image/')
      ? await uploadDriverImage({
          bucket: 'sd-delivery-proofs',
          pathPrefix: `orders/${id}/proof`,
          dataUri: proofPhoto,
          isPublic: false,
        })
      : String(proofPhoto || '');

    const { data, error } = await supabase.rpc('sd_complete_delivery_tx', {
      p_order_id: id,
      p_driver_id: driverId,
      p_proof_photo_url: proofUrl,
    });
    throwIfError(error, 400);

    const itemsMap = await fetchOrderItemsMap(supabase, [data.order.id]);
    const mappedDriver = mapDriverRow(data.driver);
    const summary = await this.getEarningsSummary(driverId, mappedDriver);

    return {
      order: mapOrderRow(data.order, itemsMap.get(data.order.id) || []),
      delivery: mapDeliveryRow(data.delivery),
      earning: Number(data.earning ?? data.order.delivery_fee ?? 45),
      notification: mapNotificationRow(data.notification),
      summary,
    };
  },

  async getEarningsSummary(driverId, driverDoc = null) {
    const supabase = getSupabaseClient();
    const [{ data: earningsRows, error: earnErr }, { count: deliveredCount, error: ordErr }] =
      await Promise.all([
        supabase.from('sd_earnings').select('*').eq('driver_id', driverId).order('earned_at', { ascending: false }),
        supabase
          .from('sd_orders')
          .select('*', { count: 'exact', head: true })
          .eq('driver_id', driverId)
          .eq('status', 'delivered'),
      ]);
    throwIfError(earnErr);
    throwIfError(ordErr);
    return buildEarningsSummaryFromData(earningsRows || [], deliveredCount || 0, driverDoc);
  },

  async getEarningsHistory(driverId) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_transactions')
      .select('*')
      .eq('driver_id', driverId)
      .order('created_at', { ascending: false });
    throwIfError(error);
    return (data || []).map(mapTransactionRow);
  },

  async getNotifications(driverId) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_notifications')
      .select('*')
      .eq('driver_id', driverId)
      .order('created_at', { ascending: false });
    throwIfError(error);
    return (data || []).map(mapNotificationRow);
  },

  async markNotificationRead(id, driverId) {
    if (!UUID_REGEX.test(String(id || ''))) throw httpError(400, 'Invalid notification ID');
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_notifications')
      .update({ is_read: true })
      .eq('id', id)
      .eq('driver_id', driverId)
      .select('*')
      .maybeSingle();
    throwIfError(error);
    if (!data) throw httpError(404, 'Notification not found');
    return mapNotificationRow(data);
  },

  async createSupportTicket({ driverId, category, orderNumber, subject, description }) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_support_tickets')
      .insert({
        driver_id: driverId || null,
        category,
        order_number: orderNumber || '',
        subject,
        description,
        status: 'open',
      })
      .select('*')
      .single();
    throwIfError(error);
    return mapTicketRow(data);
  },

  async getDriverTickets(driverId) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_support_tickets')
      .select('*')
      .eq('driver_id', driverId)
      .order('created_at', { ascending: false });
    throwIfError(error);
    return (data || []).map(mapTicketRow);
  },
};
