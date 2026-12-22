export function mapDriverRow(row, { includeSensitive = false } = {}) {
  if (!row) return null;
  const rawPrefs = row.preferences && typeof row.preferences === 'object' ? row.preferences : {};
  const { _adminPasswordHash, ...publicPreferences } = rawPrefs;

  const mapped = {
    _id: row.id,
    id: row.id,
    partnerId: row.partner_id,
    name: row.name,
    firstName: row.first_name,
    phone: row.phone,
    phoneDigits: row.phone_digits,
    email: row.email || '',
    avatarUrl: row.avatar_url || '',
    isOnline: Boolean(row.is_online),
    vehicle: {
      type: row.vehicle_type || 'Two-wheeler',
      number: row.vehicle_number || 'KL 01 AB 1234',
      model: row.vehicle_model || 'Honda Activa 6G',
    },
    documents: Array.isArray(row.documents) ? row.documents : [],
    preferences: publicPreferences,
    rating: Number(row.rating ?? 4.9),
    totalDeliveries: Number(row.total_deliveries ?? 0),
    tokenVersion: Number(row.token_version ?? 0),
    telegramId: row.telegram_id || null,
    telegramUsername: row.telegram_username || '',
    telegramChatId: row.telegram_chat_id || '',
    role: row.role || 'driver',
    botState: row.bot_state && typeof row.bot_state === 'object' ? row.bot_state : {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includeSensitive) {
    mapped.otpCode = row.otp_code;
    mapped.otpExpiresAt = row.otp_expires_at ? new Date(row.otp_expires_at) : null;
    mapped.passwordHash = _adminPasswordHash || '';
  }
  return mapped;
}

export function mapCustomerRow(row) {
  if (!row) return null;
  return {
    _id: row.id,
    id: row.id,
    customerCode: row.customer_code,
    name: row.name || '',
    phone: row.phone || '',
    savedAddress: row.saved_address || '',
    savedLandmark: row.saved_landmark || '',
    savedLat: row.saved_lat != null ? Number(row.saved_lat) : null,
    savedLng: row.saved_lng != null ? Number(row.saved_lng) : null,
    locationLink: row.location_link || '',
    locationSavedBy: row.location_saved_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapOrderRow(row, items = []) {
  if (!row) return null;
  const itemRows = Array.isArray(items) && items.length > 0 ? items : row.order_items || [];
  return {
    _id: row.id,
    id: row.id,
    orderNumber: row.order_number,
    driverId: row.driver_id || null,
    status: row.status,
    customerName: row.customer_name,
    customerPhone: row.customer_phone || '',
    customerCode: row.customer_code || '',
    customerId: row.customer_id || null,
    billNumber: row.bill_number || '',
    billDate: row.bill_date || '',
    billTime: row.bill_time || '',
    billSlipUrl: row.bill_slip_url || '',
    locationPending: Boolean(row.location_pending),
    pickupLocation: {
      name: row.pickup_name,
      address: row.pickup_address,
      lat: Number(row.pickup_lat),
      lng: Number(row.pickup_lng),
    },
    deliveryLocation: {
      label: row.delivery_label || 'HOME ADDRESS',
      address: row.delivery_address || '',
      landmark: row.delivery_landmark || '',
      lat: row.delivery_lat != null ? Number(row.delivery_lat) : null,
      lng: row.delivery_lng != null ? Number(row.delivery_lng) : null,
    },
    items: itemRows.map((item) => ({
      _id: item.id,
      name: item.name,
      quantity: Number(item.quantity || 1),
      price: Number(item.price || 0),
    })),
    orderAmount: Number(row.order_amount),
    deliveryFee: Number(row.delivery_fee ?? 45),
    paymentMethod: row.payment_method,
    paymentStatus: row.payment_status,
    pickupCode: row.pickup_code,
    deliveryOtp: row.delivery_otp || '',
    distanceKm: row.distance_km != null ? Number(row.distance_km) : 0,
    etaMinutes: row.eta_minutes != null ? Number(row.eta_minutes) : 0,
    assignedAt: row.assigned_at,
    pickedUpAt: row.picked_up_at,
    deliveredAt: row.delivered_at,
    cancellationReason: row.cancellation_reason || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapDeliveryRow(row) {
  if (!row) return null;
  return {
    _id: row.id,
    id: row.id,
    orderId: row.order_id,
    driverId: row.driver_id,
    status: row.status,
    checklistConfirmed: Boolean(row.checklist_confirmed),
    pickupConfirmedAt: row.pickup_confirmed_at,
    otpVerified: Boolean(row.otp_verified),
    otpVerifiedAt: row.otp_verified_at,
    proofPhotoUrl: row.proof_photo_url || '',
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapTransactionRow(row) {
  if (!row) return null;
  return {
    _id: row.id,
    id: row.id,
    driverId: row.driver_id,
    orderId: row.order_id,
    title: row.title,
    type: row.type,
    amount: Number(row.amount),
    status: row.status,
    reference: row.reference || '',
    createdAt: row.created_at,
  };
}

export function mapNotificationRow(row) {
  if (!row) return null;
  return {
    _id: row.id,
    id: row.id,
    driverId: row.driver_id,
    type: row.type,
    title: row.title,
    message: row.message,
    orderId: row.order_id || null,
    timeLabel: row.time_label || '',
    isRead: Boolean(row.is_read),
    createdAt: row.created_at,
  };
}

export function mapTicketRow(row) {
  if (!row) return null;
  return {
    _id: row.id,
    id: row.id,
    driverId: row.driver_id || null,
    category: row.category,
    orderNumber: row.order_number || '',
    subject: row.subject,
    description: row.description,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
