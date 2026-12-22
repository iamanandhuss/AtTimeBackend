import { normalizeCustomerCode } from '../billParserService.js';
import { haversineDistanceKm } from '../locationParser.js';

export function getDefaultPickupLocation() {
  return {
    name: process.env.SHOP_NAME || 'SwiftDrop Main Store',
    address: process.env.SHOP_ADDRESS || 'Dispatch Hub, City Center',
    lat: Number(process.env.SHOP_LAT || 8.5568),
    lng: Number(process.env.SHOP_LNG || 76.8816),
  };
}

export function normalizeLocationPayload(location) {
  if (!location || typeof location !== 'object') {
    return {
      lat: null,
      lng: null,
      address: '',
      landmark: '',
      locationLink: '',
      hasCoords: false,
    };
  }

  const rawLat = location.lat;
  const rawLng = location.lng;
  const lat =
    rawLat !== undefined && rawLat !== null && rawLat !== '' && Number.isFinite(Number(rawLat))
      ? Number(rawLat)
      : null;
  const lng =
    rawLng !== undefined && rawLng !== null && rawLng !== '' && Number.isFinite(Number(rawLng))
      ? Number(rawLng)
      : null;

  const hasCoords = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  return {
    lat: hasCoords ? lat : null,
    lng: hasCoords ? lng : null,
    address: String(location.address || '').trim(),
    landmark: String(location.landmark || '').trim(),
    locationLink: String(location.locationLink || '').trim(),
    hasCoords,
  };
}

export function computeRouteMetrics(pickup, deliveryLat, deliveryLng) {
  if (
    deliveryLat !== undefined &&
    deliveryLat !== null &&
    deliveryLng !== undefined &&
    deliveryLng !== null &&
    Number.isFinite(Number(deliveryLat)) &&
    Number.isFinite(Number(deliveryLng))
  ) {
    const straightKm = haversineDistanceKm(pickup, {
      lat: Number(deliveryLat),
      lng: Number(deliveryLng),
    });
    const distanceKm = Math.max(0.2, Number((straightKm * 1.25).toFixed(1)));
    const etaMinutes = Math.max(4, Math.round(distanceKm * 3.5));
    return { distanceKm, etaMinutes };
  }
  return { distanceKm: 0, etaMinutes: 0 };
}

export function generatePickupCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

export function pickNextPartnerId(existingPartnerIds = []) {
  const nums = existingPartnerIds
    .map((p) => parseInt(String(p || '').replace(/\D/g, ''), 10))
    .filter((n) => Number.isFinite(n) && n >= 2048);
  const nextNum = nums.length > 0 ? Math.max(...nums) + 1 : 2048;
  return `DP-${nextNum}`;
}

export function formatAdminOrderData(payload, existingOrderNumbers = []) {
  const numericExisting = existingOrderNumbers
    .map((n) => parseInt(String(n).replace(/\D/g, ''), 10))
    .filter((n) => Number.isFinite(n) && n >= 1000 && n < 900000);
  const nextNumber = numericExisting.length > 0 ? Math.max(...numericExisting) + 1 : 1001;
  const orderNumber = String(payload.orderNumber || nextNumber);

  const defaultPickup = getDefaultPickupLocation();
  const branchName = String(payload.branchName || '').trim();
  const pickup = {
    ...defaultPickup,
    ...(branchName && !defaultPickup.name.toLowerCase().includes(branchName.toLowerCase())
      ? { name: `${defaultPickup.name} (${branchName})` }
      : {}),
    ...(payload.pickupLocation || {}),
  };

  const loc = normalizeLocationPayload(payload.deliveryLocation);
  const { distanceKm, etaMinutes } = computeRouteMetrics(pickup, loc.lat, loc.lng);
  const locationPending = payload.locationPending ?? !loc.hasCoords;

  const customerCode = normalizeCustomerCode(payload.customerCode || '');
  const items = Array.isArray(payload.items) && payload.items.length > 0
    ? payload.items.map((item) => ({
        name: String(item.name || 'Order Item').trim(),
        quantity: Math.max(1, Number(item.quantity || 1)),
        price: Number(item.price || 0),
      }))
    : [{ name: 'Bill Items (see bill slip)', quantity: 1, price: Number(payload.orderAmount || 0) }];

  const orderAmount =
    Number(payload.orderAmount || 0) ||
    items.reduce((sum, it) => sum + Number(it.price || 0), 0);

  return {
    orderNumber,
    status: 'available',
    customerCode,
    customerId: payload.customerId || null,
    customerName: String(payload.customerName || (customerCode ? `Customer ${customerCode}` : 'Walk-in Customer')).trim(),
    customerPhone: String(payload.customerPhone || '').trim(),
    billNumber: String(payload.billNumber || '').trim(),
    billDate: String(payload.billDate || '').trim(),
    billTime: String(payload.billTime || '').trim(),
    branchName,
    billSlipUrl: String(payload.billSlipUrl || '').trim(),
    locationPending: Boolean(locationPending),
    pickupLocation: pickup,
    deliveryLocation: {
      label: payload.deliveryLocation?.label || 'CUSTOMER LOCATION',
      address:
        loc.address ||
        (loc.hasCoords
          ? `Pinned Location (${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)})`
          : 'Location pending — capture at delivery'),
      landmark: loc.landmark || (loc.hasCoords ? '' : 'Ask customer or drop pin on arrival'),
      lat: loc.lat,
      lng: loc.lng,
    },
    items,
    orderAmount,
    deliveryFee: Number(payload.deliveryFee ?? 45),
    paymentMethod: payload.paymentMethod === 'Cash on Delivery' ? 'Cash on Delivery' : 'Paid Online',
    paymentStatus: payload.paymentMethod === 'Cash on Delivery' ? 'pending' : 'paid',
    pickupCode: generatePickupCode(),
    deliveryOtp: '',
    distanceKm,
    etaMinutes,
  };
}
