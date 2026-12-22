import { getSupabaseClient } from '../../config/supabase.js';
import { normalizeCustomerCode } from '../billParserService.js';
import { buildEarningsSummaryFromData } from '../earningsService.js';
import { uploadDriverImage } from '../storageService.js';
import {
  computeRouteMetrics,
  formatAdminOrderData,
  getDefaultPickupLocation,
  normalizeLocationPayload,
  pickNextPartnerId,
} from './orderHelpers.js';
import {
  mapCustomerRow,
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
    status: order.status || 'available',
    customer_name: order.customerName,
    customer_phone: order.customerPhone || '',
    customer_code: order.customerCode || '',
    customer_id: order.customerId || null,
    bill_slip_url: order.billSlipUrl || '',
    location_pending: Boolean(order.locationPending),
    pickup_name: order.pickupLocation.name,
    pickup_address: order.pickupLocation.address,
    pickup_lat: order.pickupLocation.lat,
    pickup_lng: order.pickupLocation.lng,
    delivery_label: order.deliveryLocation?.label || 'CUSTOMER LOCATION',
    delivery_address: order.deliveryLocation?.address || '',
    delivery_landmark: order.deliveryLocation?.landmark || '',
    delivery_lat: order.deliveryLocation?.lat ?? null,
    delivery_lng: order.deliveryLocation?.lng ?? null,
    order_amount: order.orderAmount,
    delivery_fee: order.deliveryFee ?? 45,
    payment_method: order.paymentMethod || 'Paid Online',
    payment_status: order.paymentStatus || 'paid',
    pickup_code: order.pickupCode,
    delivery_otp: order.deliveryOtp || '',
    distance_km: order.distanceKm ?? 0,
    eta_minutes: order.etaMinutes ?? 0,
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

  async findDriverByPhoneDigits(digits, { includeSensitive = true } = {}) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_drivers')
      .select('*')
      .eq('phone_digits', digits)
      .maybeSingle();
    throwIfError(error);
    return mapDriverRow(data, { includeSensitive });
  },

  async findDriverByEmail(email, { includeSensitive = false } = {}) {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean) return null;
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_drivers')
      .select('*')
      .ilike('email', clean)
      .limit(1)
      .maybeSingle();
    throwIfError(error);
    return mapDriverRow(data, { includeSensitive });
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

  async countAdmins() {
    const supabase = getSupabaseClient();
    const { count, error } = await supabase
      .from('sd_drivers')
      .select('*', { count: 'exact', head: true })
      .eq('role', 'admin');
    throwIfError(error);
    return count || 0;
  },

  async listDrivers() {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_drivers')
      .select('*')
      .order('role', { ascending: true })
      .order('created_at', { ascending: false });
    throwIfError(error);
    return (data || []).map((row) => mapDriverRow(row));
  },

  async allocatePartnerId() {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase.from('sd_drivers').select('partner_id');
    throwIfError(error);
    return pickNextPartnerId((data || []).map((r) => r.partner_id));
  },

  async createDriver(payload) {
    const supabase = getSupabaseClient();
    const basePrefs =
      payload.preferences && typeof payload.preferences === 'object' ? { ...payload.preferences } : {};
    if (payload.passwordHash) {
      basePrefs._adminPasswordHash = payload.passwordHash;
    }

    const insertRow = {
      partner_id: payload.partnerId,
      name: payload.name,
      first_name: payload.firstName,
      phone: payload.phone,
      phone_digits: payload.phoneDigits,
      email: payload.email || '',
      avatar_url: payload.avatarUrl || '',
      is_online: payload.isOnline ?? true,
      total_deliveries: payload.totalDeliveries ?? 0,
      vehicle_type: payload.vehicle?.type || 'Two-wheeler',
      vehicle_number: payload.vehicle?.number || 'KL 01 AB 1234',
      vehicle_model: payload.vehicle?.model || 'Honda Activa 6G',
      documents: payload.documents || [],
      role: payload.role === 'admin' ? 'admin' : 'driver',
      bot_state: payload.botState && typeof payload.botState === 'object' ? payload.botState : {},
      ...(payload.telegramId ? { telegram_id: String(payload.telegramId) } : {}),
      ...(payload.telegramUsername ? { telegram_username: payload.telegramUsername } : {}),
      ...(payload.telegramChatId ? { telegram_chat_id: String(payload.telegramChatId) } : {}),
    };
    if (Object.keys(basePrefs).length > 0) {
      insertRow.preferences = basePrefs;
    }

    const { data, error } = await supabase
      .from('sd_drivers')
      .insert(insertRow)
      .select('*')
      .single();
    throwIfError(error);
    return mapDriverRow(data);
  },

  async updateAdminCredentials(id, { name, email, passwordHash, role } = {}) {
    if (!UUID_REGEX.test(String(id || ''))) return null;
    const supabase = getSupabaseClient();
    const { data: rawRow, error: fetchErr } = await supabase
      .from('sd_drivers')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    throwIfError(fetchErr);
    if (!rawRow) return null;

    const patch = {};
    if (typeof name === 'string' && name.trim()) {
      patch.name = name.trim();
      patch.first_name = patch.name.split(/\s+/)[0];
    }
    if (typeof email === 'string' && email.trim()) {
      patch.email = email.trim().toLowerCase();
    }
    if (role === 'admin' || role === 'driver') {
      patch.role = role;
    }
    if (typeof passwordHash === 'string' && passwordHash) {
      const existingPrefs =
        rawRow.preferences && typeof rawRow.preferences === 'object' ? rawRow.preferences : {};
      patch.preferences = { ...existingPrefs, _adminPasswordHash: passwordHash };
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

  async setDriverRole(id, role) {
    if (!UUID_REGEX.test(String(id || ''))) return null;
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_drivers')
      .update({ role: role === 'admin' ? 'admin' : 'driver' })
      .eq('id', id)
      .select('*')
      .single();
    throwIfError(error);
    return mapDriverRow(data);
  },

  async updateDriverBotState(id, botState = {}) {
    if (!UUID_REGEX.test(String(id || ''))) return null;
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_drivers')
      .update({ bot_state: botState && typeof botState === 'object' ? botState : {} })
      .eq('id', id)
      .select('*')
      .single();
    throwIfError(error);
    return mapDriverRow(data);
  },

  async listOnlineTelegramDrivers() {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_drivers')
      .select('*')
      .neq('telegram_chat_id', '')
      .eq('is_online', true);
    throwIfError(error);
    return (data || []).map((row) => mapDriverRow(row));
  },

  async listRecentOrders(limit = 15) {
    const supabase = getSupabaseClient();
    const { data: orders, error } = await supabase
      .from('sd_orders')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);
    throwIfError(error);
    const itemsMap = await fetchOrderItemsMap(
      supabase,
      (orders || []).map((o) => o.id)
    );
    return (orders || []).map((row) => mapOrderRow(row, itemsMap.get(row.id) || []));
  },

  async listAdminOrders({ status = '', search = '', limit = 100 } = {}) {
    const supabase = getSupabaseClient();
    let query = supabase
      .from('sd_orders')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (status && status !== 'ALL') {
      if (status === 'ACTIVE') {
        query = query.in('status', ['assigned', 'accepted', 'picked_up', 'in_transit']);
      } else {
        query = query.eq('status', status.toLowerCase());
      }
    }
    if (search) {
      const clean = String(search).trim();
      query = query.or(
        `order_number.ilike.%${clean}%,customer_name.ilike.%${clean}%,customer_code.ilike.%${clean}%,customer_phone.ilike.%${clean}%`
      );
    }

    const { data: orders, error } = await query;
    throwIfError(error);
    const itemsMap = await fetchOrderItemsMap(
      supabase,
      (orders || []).map((o) => o.id)
    );
    return (orders || []).map((row) => mapOrderRow(row, itemsMap.get(row.id) || []));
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
    const rawPrefs = current.preferences || {};
    if (updates.preferences && typeof updates.preferences === 'object') {
      const { _adminPasswordHash: _ignore, ...safeIncomingPrefs } = updates.preferences;
      const { data: rawDriverRow } = await supabase
        .from('sd_drivers')
        .select('preferences')
        .eq('id', id)
        .maybeSingle();
      const existingHash = rawDriverRow?.preferences?._adminPasswordHash;
      patch.preferences = {
        ...rawPrefs,
        ...safeIncomingPrefs,
        ...(existingHash ? { _adminPasswordHash: existingHash } : {}),
      };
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

  async seedDriverWorkspace() {
    return null;
  },

  async findCustomerByCode(customerCode) {
    const cleanCode = normalizeCustomerCode(customerCode);
    if (!cleanCode) return null;
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_customers')
      .select('*')
      .eq('customer_code', cleanCode)
      .maybeSingle();
    throwIfError(error);
    return mapCustomerRow(data);
  },

  async listCustomers() {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('sd_customers')
      .select('*')
      .order('updated_at', { ascending: false })
      .limit(200);
    throwIfError(error);
    return (data || []).map(mapCustomerRow);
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

    const supabase = getSupabaseClient();
    const existing = await this.findCustomerByCode(cleanCode);
    const hasCoords =
      savedLat !== undefined &&
      savedLat !== null &&
      savedLng !== undefined &&
      savedLng !== null &&
      Number.isFinite(Number(savedLat)) &&
      Number.isFinite(Number(savedLng));

    if (!existing) {
      const { data, error } = await supabase
        .from('sd_customers')
        .insert({
          customer_code: cleanCode,
          name: String(name || '').trim(),
          phone: String(phone || '').trim(),
          saved_address: String(savedAddress || '').trim(),
          saved_landmark: String(savedLandmark || '').trim(),
          saved_lat: hasCoords ? Number(savedLat) : null,
          saved_lng: hasCoords ? Number(savedLng) : null,
          location_link: String(locationLink || '').trim(),
          location_saved_by: UUID_REGEX.test(String(locationSavedBy || '')) ? locationSavedBy : null,
        })
        .select('*')
        .single();
      throwIfError(error);
      return mapCustomerRow(data);
    }

    const patch = {};
    if (String(name || '').trim()) patch.name = String(name).trim();
    if (String(phone || '').trim()) patch.phone = String(phone).trim();
    if (hasCoords) {
      patch.saved_lat = Number(savedLat);
      patch.saved_lng = Number(savedLng);
    }
    if (String(savedAddress || '').trim()) patch.saved_address = String(savedAddress).trim();
    if (String(savedLandmark || '').trim()) patch.saved_landmark = String(savedLandmark).trim();
    if (String(locationLink || '').trim()) patch.location_link = String(locationLink).trim();
    if ((hasCoords || String(savedAddress || '').trim()) && UUID_REGEX.test(String(locationSavedBy || ''))) {
      patch.location_saved_by = locationSavedBy;
    }

    if (Object.keys(patch).length === 0) return existing;

    const { data, error } = await supabase
      .from('sd_customers')
      .update(patch)
      .eq('id', existing.id)
      .select('*')
      .single();
    throwIfError(error);
    return mapCustomerRow(data);
  },

  async createOrderFromAdmin(payload) {
    const supabase = getSupabaseClient();
    const { data: numRows, error: numErr } = await supabase
      .from('sd_orders')
      .select('order_number')
      .order('created_at', { ascending: false })
      .limit(200);
    throwIfError(numErr);

    const existingNumbers = (numRows || []).map((r) => r.order_number);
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
        customerId: customerRecord?.id || null,
        customerName: payload.customerName || customerRecord?.name || '',
        customerPhone: payload.customerPhone || customerRecord?.phone || '',
        deliveryLocation: effectiveDeliveryLocation,
        locationPending,
      },
      existingNumbers
    );

    const { data: insertedOrder, error: insErr } = await supabase
      .from('sd_orders')
      .insert(toOrderInsertRow(orderData, null))
      .select('*')
      .single();
    throwIfError(insErr);

    let insertedItems = [];
    if (orderData.items.length > 0) {
      const { data: itemRows, error: itemErr } = await supabase
        .from('sd_order_items')
        .insert(
          orderData.items.map((item) => ({
            order_id: insertedOrder.id,
            name: item.name,
            quantity: item.quantity,
            price: item.price,
          }))
        )
        .select('*');
      throwIfError(itemErr);
      insertedItems = itemRows || [];
    }

    let mapped = mapOrderRow(insertedOrder, insertedItems);
    if (payload.assignedDriverId && UUID_REGEX.test(String(payload.assignedDriverId))) {
      const assigned = await this.assignOrderToDriver(mapped.id, payload.assignedDriverId);
      mapped = assigned.order;
    }
    return mapped;
  },

  async assignOrderToDriver(orderId, driverId) {
    if (!UUID_REGEX.test(String(orderId || ''))) throw httpError(400, 'Invalid order ID');
    if (!UUID_REGEX.test(String(driverId || ''))) throw httpError(400, 'Invalid driver ID');
    const supabase = getSupabaseClient();
    const driver = await this.findDriverById(driverId);
    if (!driver) throw httpError(404, 'Driver not found');

    const { data: existing, error: findErr } = await supabase
      .from('sd_orders')
      .select('*')
      .eq('id', orderId)
      .maybeSingle();
    throwIfError(findErr);
    if (!existing) throw httpError(404, 'Order not found');
    if (['delivered', 'cancelled'].includes(existing.status)) {
      throw httpError(400, `Cannot assign an order that is already ${existing.status}`);
    }

    const patch = {
      driver_id: driverId,
      ...(existing.status === 'available'
        ? { status: 'assigned', assigned_at: new Date().toISOString() }
        : {}),
    };
    const { data: updatedOrder, error: updErr } = await supabase
      .from('sd_orders')
      .update(patch)
      .eq('id', orderId)
      .select('*')
      .single();
    throwIfError(updErr);

    const { error: delErr } = await supabase.from('sd_deliveries').upsert(
      { order_id: orderId, driver_id: driverId, status: 'assigned' },
      { onConflict: 'order_id' }
    );
    throwIfError(delErr);

    const { data: notifRow, error: notifErr } = await supabase
      .from('sd_notifications')
      .insert({
        driver_id: driverId,
        type: 'order',
        title: 'New order assigned by Admin',
        message: `Order #${updatedOrder.order_number} (${updatedOrder.customer_name}) was assigned to you.`,
        order_id: orderId,
        time_label: 'Just now',
        is_read: false,
      })
      .select('*')
      .single();
    throwIfError(notifErr);

    const itemsMap = await fetchOrderItemsMap(supabase, [orderId]);
    return {
      order: mapOrderRow(updatedOrder, itemsMap.get(orderId) || []),
      notification: mapNotificationRow(notifRow),
    };
  },

  async cancelOrderByAdmin(orderId, reason = 'Cancelled by Admin') {
    if (!UUID_REGEX.test(String(orderId || ''))) throw httpError(400, 'Invalid order ID');
    const supabase = getSupabaseClient();
    const { data: existing, error: findErr } = await supabase
      .from('sd_orders')
      .select('*')
      .eq('id', orderId)
      .maybeSingle();
    throwIfError(findErr);
    if (!existing) throw httpError(404, 'Order not found');
    if (existing.status === 'delivered') {
      throw httpError(400, 'Cannot cancel an order that has already been delivered');
    }

    const { data: updated, error: updErr } = await supabase
      .from('sd_orders')
      .update({
        status: 'cancelled',
        cancellation_reason: String(reason || 'Cancelled by Admin').trim(),
      })
      .eq('id', orderId)
      .select('*')
      .single();
    throwIfError(updErr);

    const itemsMap = await fetchOrderItemsMap(supabase, [orderId]);
    return mapOrderRow(updated, itemsMap.get(orderId) || []);
  },

  async updateOrderLocation(orderId, actorDriver, locationPayload) {
    const supabase = getSupabaseClient();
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
      if (savedCustomer) customerId = savedCustomer.id;
    }

    const { data: updated, error } = await supabase
      .from('sd_orders')
      .update({
        delivery_address: finalAddress,
        delivery_landmark: finalLandmark,
        delivery_lat: finalLat,
        delivery_lng: finalLng,
        location_pending: !hasCoordsNow,
        distance_km: distanceKm,
        eta_minutes: etaMinutes,
        customer_id: customerId,
      })
      .eq('id', order.id)
      .select('*')
      .single();
    throwIfError(error);

    const itemsMap = await fetchOrderItemsMap(supabase, [updated.id]);
    return mapOrderRow(updated, itemsMap.get(updated.id) || []);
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

  async getOrderByIdOrNumber(id, driverId, { isAdmin = false } = {}) {
    const supabase = getSupabaseClient();
    let orderRow = null;

    if (UUID_REGEX.test(String(id || ''))) {
      const { data, error } = await supabase.from('sd_orders').select('*').eq('id', id).maybeSingle();
      throwIfError(error);
      orderRow = data;
    } else {
      let q = supabase.from('sd_orders').select('*').eq('order_number', String(id));
      if (!isAdmin) {
        q = q.or(`driver_id.eq.${driverId},status.eq.available`);
      }
      const { data, error } = await q.limit(1).maybeSingle();
      throwIfError(error);
      orderRow = data;
    }

    if (!orderRow) throw httpError(404, 'Order not found');
    if (
      !isAdmin &&
      orderRow.status !== 'available' &&
      orderRow.driver_id &&
      orderRow.driver_id !== driverId
    ) {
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

  async verifyDeliveryOtp() {
    return { verified: true, skipped: true };
  },

  async completeDelivery(id, driverId, proofPhoto = '', locationPayload = null) {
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

    const loc = normalizeLocationPayload(locationPayload);
    if (!loc.hasCoords && (loc.address || loc.landmark || loc.locationLink)) {
      await this.updateOrderLocation(id, { _id: driverId, id: driverId }, loc);
    }

    const rpcLocation = loc.hasCoords
      ? {
          lat: loc.lat,
          lng: loc.lng,
          address: loc.address,
          landmark: loc.landmark,
          locationLink: loc.locationLink,
        }
      : null;

    const { data, error } = await supabase.rpc('sd_complete_delivery_v2_tx', {
      p_order_id: id,
      p_driver_id: driverId,
      p_proof_photo_url: proofUrl,
      p_location: rpcLocation,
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
