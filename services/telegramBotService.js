import { isConfiguredAdminTelegramId } from '../utils/telegramAuth.js';
import {
  extractCustomerCodeFromText,
  normalizeCustomerCode,
  parseBillSlip,
} from './billParserService.js';
import { parseLocationInput } from './locationParser.js';
import { emitBroadcast } from './socketService.js';
import { uploadBuffer } from './storageService.js';
import { getStore } from './store/index.js';

const TELEGRAM_API_BASE = 'https://api.telegram.org';
let pollingActive = false;
let lastUpdateId = 0;

function getBotToken() {
  return process.env.TELEGRAM_BOT_TOKEN || '';
}

function getHttpsWebAppUrl() {
  const url = String(process.env.WEBAPP_URL || '').trim().replace(/\/+$/, '');
  return url.startsWith('https://') ? url : '';
}

function resolveWebhookBaseUrl() {
  const renderExternalUrl = String(process.env.RENDER_EXTERNAL_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const webAppUrl = getHttpsWebAppUrl();
  let raw = String(process.env.TELEGRAM_WEBHOOK_URL || '').trim().replace(/\/+$/, '');
  raw = raw.replace(/\/api\/telegram\/webhook$/i, '');

  const pointsToFrontend =
    raw &&
    ((webAppUrl && raw.toLowerCase() === webAppUrl.toLowerCase()) ||
      /\.vercel\.app$/i.test(raw));

  if (pointsToFrontend) {
    console.warn(
      `[Telegram Bot] TELEGRAM_WEBHOOK_URL (${raw}) points to frontend/Vercel instead of the Express backend.` +
        (renderExternalUrl
          ? ` Using RENDER_EXTERNAL_URL (${renderExternalUrl}) instead.`
          : ' Falling back to polling.')
    );
    raw = '';
  }

  const chosen = raw || renderExternalUrl;
  return chosen.startsWith('https://') ? chosen : '';
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export async function callTelegramApi(method, payload = {}) {
  const token = getBotToken();
  if (!token) return null;

  const res = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({ ok: false }));
  if (!data.ok) {
    console.warn(`[Telegram API] ${method} failed:`, data.description || res.status);
  }
  return data;
}

async function downloadTelegramFile(fileId) {
  const token = getBotToken();
  if (!token || !fileId) return null;

  const meta = await callTelegramApi('getFile', { file_id: fileId });
  const filePath = meta?.result?.file_path;
  if (!filePath) return null;

  const res = await fetch(`${TELEGRAM_API_BASE}/file/bot${token}/${filePath}`);
  if (!res.ok) return null;
  const arrBuf = await res.arrayBuffer();
  const buffer = Buffer.from(arrBuf);
  const ext = filePath.split('.').pop()?.toLowerCase() || 'jpg';
  const mimeType =
    ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'pdf' ? 'application/pdf' : 'image/jpeg';
  return { buffer, mimeType, ext, filePath };
}

function buildMainKeyboard(isOnline, isAdmin = false) {
  const webAppUrl = getHttpsWebAppUrl();
  const rows = [];
  if (webAppUrl) {
    rows.push([{ text: '🚀 Open SwiftDrop App', web_app: { url: webAppUrl } }]);
  }
  if (isAdmin) {
    rows.push([
      { text: '➕ New Order', callback_data: 'admin_new_order' },
      { text: '👥 Customers', callback_data: 'admin_customers' },
    ]);
  }
  rows.push([
    { text: isAdmin ? '📦 All Orders' : '📦 My Orders', callback_data: 'cmd_orders' },
    { text: '💰 Earnings', callback_data: 'cmd_earnings' },
  ]);
  rows.push([
    {
      text: isOnline ? '🔴 Go Offline' : '🟢 Go Online',
      callback_data: isOnline ? 'set_offline' : 'set_online',
    },
  ]);
  return { inline_keyboard: rows };
}

function buildLocationPromptKeyboard() {
  return {
    inline_keyboard: [
      [{ text: '⏭️ Proceed Without Location', callback_data: 'admin_skip_location' }],
      [{ text: '❌ Cancel Draft', callback_data: 'admin_cancel_draft' }],
    ],
  };
}

function isUserAdmin(driver, tgId) {
  return driver?.role === 'admin' || isConfiguredAdminTelegramId(tgId);
}

async function ensureTelegramUser(tgFrom, chatId) {
  const store = getStore();
  const tgId = String(tgFrom.id);
  const shouldBeAdmin = isConfiguredAdminTelegramId(tgId);
  let driver = await store.findDriverByTelegramId(tgId);

  if (!driver) {
    const partnerId = await store.allocatePartnerId();
    const firstName = tgFrom.first_name || 'Partner';
    const fullName = [tgFrom.first_name, tgFrom.last_name].filter(Boolean).join(' ').trim() || firstName;
    driver = await store.createDriver({
      partnerId,
      name: fullName,
      firstName,
      phone: tgFrom.username ? `@${tgFrom.username}` : `TG-${tgId}`,
      phoneDigits: `tg_${tgId}`,
      email: '',
      isOnline: true,
      totalDeliveries: 0,
      role: shouldBeAdmin ? 'admin' : 'driver',
      vehicle: {
        type: 'Two-wheeler',
        number: 'Not set',
        model: 'Two-wheeler',
      },
      documents: [{ name: 'Partner KYC', number: 'Not submitted', status: 'Pending' }],
      telegramId: tgId,
      telegramUsername: tgFrom.username || '',
      telegramChatId: String(chatId),
    });
  } else {
    if (String(driver.telegramChatId || '') !== String(chatId)) {
      driver = await store.linkDriverTelegram(driver._id, {
        telegramId: tgId,
        telegramUsername: tgFrom.username || driver.telegramUsername || '',
        telegramChatId: String(chatId),
      });
    }
    if (shouldBeAdmin && driver.role !== 'admin') {
      driver = await store.setDriverRole(driver._id, 'admin');
    }
  }

  return driver;
}

function formatItemsSummary(items = []) {
  if (!Array.isArray(items) || items.length === 0) return '• See bill slip';
  return items
    .slice(0, 8)
    .map((it) => {
      const priceVal = Number(it.price || 0);
      const priceLabel = priceVal > 0 ? ` (₹${priceVal.toFixed(2)})` : '';
      return `• ${escapeHtml(it.name)} × ${it.quantity || 1}${priceLabel}`;
    })
    .join('\n');
}

function formatBillDateLabel(billData) {
  return [billData?.billDate, billData?.billTime].filter(Boolean).join(' · ');
}

export async function notifyOnlineDriversAboutOrder(order, excludeChatId = '') {
  try {
    const drivers = await getStore().listOnlineTelegramDrivers();
    const locLabel = order.locationPending
      ? 'Location pending (capture at delivery)'
      : order.deliveryLocation?.address || 'Customer address attached';

    const message = [
      `🆕 <b>New Delivery Available · #${escapeHtml(order.orderNumber)}</b>`,
      order.customerCode ? `🏷 Customer Code: <code>${escapeHtml(order.customerCode)}</code>` : null,
      `👤 Customer: ${escapeHtml(order.customerName)}${order.customerPhone ? ` (${escapeHtml(order.customerPhone)})` : ''}`,
      `💰 Bill: <b>₹${Number(order.orderAmount || 0).toFixed(0)}</b> (${escapeHtml(order.paymentMethod)})`,
      `📍 Drop: ${escapeHtml(locLabel)}`,
      `🛵 Delivery Fee: <b>+₹${Number(order.deliveryFee || 45).toFixed(0)}</b>`,
    ]
      .filter(Boolean)
      .join('\n');

    await Promise.all(
      drivers
        .filter((d) => d.telegramChatId && String(d.telegramChatId) !== String(excludeChatId))
        .map((d) =>
          callTelegramApi('sendMessage', {
            chat_id: d.telegramChatId,
            text: message,
            parse_mode: 'HTML',
            reply_markup: buildMainKeyboard(d.isOnline, d.role === 'admin'),
          })
        )
    );
  } catch (err) {
    console.warn('[Telegram Driver Broadcast Error]', err.message);
  }
}

async function finalizeAndCreateOrder({
  store,
  chatId,
  adminDriver,
  customerCode,
  billData,
  billSlipUrl,
  deliveryLocation,
  locationPending,
  fromSavedDirectory = false,
}) {
  const order = await store.createOrderFromAdmin({
    customerCode,
    customerName: billData?.customerName || '',
    customerPhone: billData?.customerPhone || '',
    billNumber: billData?.billNumber || '',
    billDate: billData?.billDate || '',
    billTime: billData?.billTime || '',
    branchName: billData?.branch || '',
    billSlipUrl: billSlipUrl || '',
    items: billData?.items || [],
    orderAmount: Number(billData?.totalAmount || 0),
    deliveryFee: 45,
    paymentMethod: billData?.paymentMethod || 'Paid Online',
    deliveryLocation,
    locationPending: Boolean(locationPending),
    createdBy: adminDriver._id,
  });

  await store.updateDriverBotState(adminDriver._id, {});
  emitBroadcast('order:new', order);

  const locStatus = fromSavedDirectory
    ? `📍 <b>Auto-loaded saved location from DB</b>\n${escapeHtml(order.deliveryLocation?.address || '')}`
    : order.locationPending
      ? '⏳ <b>Proceeding without location</b> — Delivery partner can submit GPS location at drop-off.'
      : `📍 <b>Location attached:</b> ${escapeHtml(order.deliveryLocation?.address || '')}`;

  const coordsLink =
    order.deliveryLocation?.lat != null && order.deliveryLocation?.lng != null
      ? `\n🗺 <a href="https://maps.google.com/?q=${order.deliveryLocation.lat},${order.deliveryLocation.lng}">Open Pin in Google Maps</a>`
      : '';

  const billDateLabel = formatBillDateLabel(billData);
  const text = [
    `✅ <b>Order #${escapeHtml(order.orderNumber)} Created &amp; Published!</b>`,
    order.customerCode ? `🏷 Customer ID: <code>${escapeHtml(order.customerCode)}</code>` : null,
    `👤 Customer: ${escapeHtml(order.customerName)}${order.customerPhone ? ` · ${escapeHtml(order.customerPhone)}` : ''}`,
    billDateLabel ? `📅 Bill Date: ${escapeHtml(billDateLabel)}` : null,
    billData?.branch ? `🏪 Branch: ${escapeHtml(billData.branch)}` : null,
    `💵 Total Amt: <b>₹${Number(order.orderAmount || 0).toFixed(2)}</b> (${escapeHtml(order.paymentMethod)})`,
    `\n<b>Products:</b>\n${formatItemsSummary(order.items)}`,
    `\n${locStatus}${coordsLink}`,
    `\n<i>No delivery OTP required — delivery partner completes directly at drop-off.</i>`,
  ]
    .filter(Boolean)
    .join('\n');

  await callTelegramApi('sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: buildMainKeyboard(adminDriver.isOnline, true),
  });

  await notifyOnlineDriversAboutOrder(order, chatId);
  return order;
}

async function processRecognizedBill({ store, chatId, adminDriver, customerCode, billData, billSlipUrl }) {
  const cleanCode = normalizeCustomerCode(customerCode || billData?.customerCode || '');
  if (!cleanCode) {
    await store.updateDriverBotState(adminDriver._id, {
      step: 'awaiting_customer_code',
      billData,
      billSlipUrl: billSlipUrl || '',
    });

    const billDateLabel = formatBillDateLabel(billData);
    const text = [
      '🧾 <b>Bill Slip Recognized</b>',
      billData.customerName ? `👤 Customer: ${escapeHtml(billData.customerName)}` : null,
      billDateLabel ? `📅 Date: ${escapeHtml(billDateLabel)}` : null,
      billData.customerPhone ? `📞 Phone: ${escapeHtml(billData.customerPhone)}` : null,
      billData.branch ? `🏪 Branch: ${escapeHtml(billData.branch)}` : null,
      `💵 Total Amt: <b>₹${Number(billData.totalAmount || 0).toFixed(2)}</b> (${escapeHtml(billData.paymentMethod || 'Paid Online')})`,
      `\n<b>Products:</b>\n${formatItemsSummary(billData.items)}`,
      '\n🏷 Please send the <b>Customer ID / Code</b> (for example: <code>C101</code>) to save &amp; check saved location.',
    ]
      .filter(Boolean)
      .join('\n');

    await callTelegramApi('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: '❌ Cancel Draft', callback_data: 'admin_cancel_draft' }]],
      },
    });
    return;
  }

  const savedCustomer = await store.findCustomerByCode(cleanCode);
  if (savedCustomer && savedCustomer.savedLat != null && savedCustomer.savedLng != null) {
    await finalizeAndCreateOrder({
      store,
      chatId,
      adminDriver,
      customerCode: cleanCode,
      billData: {
        ...billData,
        customerName: billData.customerName || savedCustomer.name,
        customerPhone: billData.customerPhone || savedCustomer.phone,
      },
      billSlipUrl,
      deliveryLocation: {
        label: 'SAVED CUSTOMER ADDRESS',
        address: savedCustomer.savedAddress,
        landmark: savedCustomer.savedLandmark,
        lat: savedCustomer.savedLat,
        lng: savedCustomer.savedLng,
        locationLink: savedCustomer.locationLink,
      },
      locationPending: false,
      fromSavedDirectory: true,
    });
    return;
  }

  await store.updateDriverBotState(adminDriver._id, {
    step: 'awaiting_location',
    customerCode: cleanCode,
    billData: {
      ...billData,
      customerName: billData.customerName || savedCustomer?.name || '',
      customerPhone: billData.customerPhone || savedCustomer?.phone || '',
    },
    billSlipUrl: billSlipUrl || '',
  });

  const billDateLabel = formatBillDateLabel(billData);
  const promptText = [
    `🧾 <b>Bill Recorded for Customer <code>${escapeHtml(cleanCode)}</code></b>`,
    (billData.customerName || savedCustomer?.name)
      ? `👤 Customer: ${escapeHtml(billData.customerName || savedCustomer?.name)}`
      : null,
    billDateLabel ? `📅 Date: ${escapeHtml(billDateLabel)}` : null,
    billData.branch ? `🏪 Branch: ${escapeHtml(billData.branch)}` : null,
    `💵 Total Amt: <b>₹${Number(billData.totalAmount || 0).toFixed(2)}</b> (${escapeHtml(billData.paymentMethod || 'Paid Online')})`,
    `\n<b>Recognized Products:</b>\n${formatItemsSummary(billData.items)}`,
    '\n📍 <b>No saved GPS location in DB for this Customer ID.</b>',
    'Please share/forward the location from <b>WhatsApp, Google Maps link, Telegram 📍 pin, or type the address</b>.',
    'Or tap <b>Proceed Without Location</b> so the delivery partner captures it at the destination.',
  ]
    .filter(Boolean)
    .join('\n');

  await callTelegramApi('sendMessage', {
    chat_id: chatId,
    text: promptText,
    parse_mode: 'HTML',
    reply_markup: buildLocationPromptKeyboard(),
  });
}

async function sendOrdersMessage(chatId, driver, isAdmin) {
  const store = getStore();
  if (isAdmin) {
    const recent = await store.listRecentOrders(12);
    const lines = ['📦 <b>Recent SwiftDrop Orders (Admin View)</b>\n'];
    if (recent.length === 0) {
      lines.push('No orders in the database yet.\nTap <b>➕ New Order</b> or send a Customer ID &amp; bill slip!');
    } else {
      recent.forEach((o) => {
        const codeTag = o.customerCode ? ` [${escapeHtml(o.customerCode)}]` : '';
        const locIcon = o.locationPending ? '⏳ No GPS' : '📍 GPS Ready';
        lines.push(
          `• <b>#${escapeHtml(o.orderNumber)}</b>${codeTag} · ${escapeHtml(o.customerName)} · ₹${Number(o.orderAmount || 0).toFixed(0)}\n  Status: <code>${escapeHtml(o.status.toUpperCase())}</code> · ${locIcon}`
        );
      });
    }
    await callTelegramApi('sendMessage', {
      chat_id: chatId,
      text: lines.join('\n'),
      parse_mode: 'HTML',
      reply_markup: buildMainKeyboard(driver.isOnline, true),
    });
    return;
  }

  const [assigned, available] = await Promise.all([
    store.getAssignedOrders(driver._id),
    store.getAvailableOrders(driver._id),
  ]);
  const active = assigned.filter((o) =>
    ['assigned', 'accepted', 'picked_up', 'in_transit'].includes(o.status)
  );

  const lines = ['📦 <b>Your SwiftDrop Orders</b>\n'];
  if (active.length === 0) {
    lines.push('No active deliveries assigned right now.');
  } else {
    active.forEach((o) => {
      lines.push(
        `• <b>#${escapeHtml(o.orderNumber)}</b> · ${escapeHtml(o.customerName)}\n  📍 ${escapeHtml(o.deliveryLocation?.address || 'Location pending')}\n  Status: <code>${escapeHtml(o.status.toUpperCase())}</code> · Fee +₹${o.deliveryFee || 45}`
      );
    });
  }

  if (available.length > 0) {
    lines.push(`\n🆕 <b>${available.length} New Request(s) Available</b>`);
    available.slice(0, 5).forEach((o) => {
      lines.push(
        `• <b>#${escapeHtml(o.orderNumber)}</b> · ${escapeHtml(o.customerName)} · ₹${Number(o.orderAmount || 0).toFixed(0)} (+₹${o.deliveryFee || 45})`
      );
    });
  }

  await callTelegramApi('sendMessage', {
    chat_id: chatId,
    text: lines.join('\n'),
    parse_mode: 'HTML',
    reply_markup: buildMainKeyboard(driver.isOnline, false),
  });
}

async function sendCustomersMessage(chatId, driver) {
  const customers = await getStore().listCustomers();
  const lines = ['👥 <b>Saved Customer Directory</b>\n'];
  if (!customers.length) {
    lines.push('No customers saved yet. Customers are saved automatically when orders are created or locations are captured.');
  } else {
    customers.slice(0, 15).forEach((c) => {
      const hasGps = c.savedLat != null && c.savedLng != null;
      lines.push(
        `• <code>${escapeHtml(c.customerCode)}</code> — ${escapeHtml(c.name || 'Unnamed')}\n  ${hasGps ? '📍 GPS Saved' : '⏳ GPS Pending'}${c.savedAddress ? ` · ${escapeHtml(c.savedAddress)}` : ''}`
      );
    });
  }
  await callTelegramApi('sendMessage', {
    chat_id: chatId,
    text: lines.join('\n'),
    parse_mode: 'HTML',
    reply_markup: buildMainKeyboard(driver.isOnline, true),
  });
}

async function sendEarningsMessage(chatId, driver, isAdmin) {
  const summary = await getStore().getEarningsSummary(driver._id, driver);
  const text = [
    '💰 <b>SwiftDrop Earnings Summary</b>\n',
    `• Today: <b>₹${Number(summary.today || 0).toFixed(2)}</b>`,
    `• This Week: <b>₹${Number(summary.week || 0).toFixed(2)}</b>`,
    `• This Month: <b>₹${Number(summary.month || 0).toFixed(2)}</b>`,
    `• Deliveries Completed: <b>${summary.deliveriesCompleted || 0}</b>`,
    `• Avg. per Delivery: <b>₹${summary.avgPerDelivery || 45}</b>`,
  ].join('\n');

  await callTelegramApi('sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    reply_markup: buildMainKeyboard(driver.isOnline, isAdmin),
  });
}

async function sendWelcomeMessage(chatId, driver, isAdmin) {
  const store = getStore();
  if (isAdmin) {
    const [customers, recent] = await Promise.all([
      store.listCustomers(),
      store.listRecentOrders(20),
    ]);
    const activeCount = recent.filter((o) => !['delivered', 'cancelled'].includes(o.status)).length;
    const text = [
      `👑 <b>SwiftDrop Admin Console</b>`,
      `Signed in as: <b>${escapeHtml(driver.name)}</b> (TG ID: <code>${escapeHtml(driver.telegramId)}</code>)\n`,
      `📦 Active orders: <b>${activeCount}</b> · 👥 Saved customers: <b>${customers.length}</b>\n`,
      '<b>Quick Order Dispatch:</b>',
      '1️⃣ Send <b>Customer ID</b> (e.g. <code>C101</code>) — or include it in the photo caption',
      '2️⃣ Send the <b>Bill Slip photo</b> (or paste bill text)',
      '3️⃣ Saved location loads automatically by Customer ID, or forward a <b>WhatsApp / Google Maps link</b>, drop a pin, or proceed without location.',
    ].join('\n');

    await callTelegramApi('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      reply_markup: buildMainKeyboard(driver.isOnline, true),
    });
    return;
  }

  const [assigned, summary] = await Promise.all([
    store.getAssignedOrders(driver._id),
    store.getEarningsSummary(driver._id, driver),
  ]);
  const pendingCount = assigned.filter((o) =>
    ['assigned', 'accepted', 'picked_up', 'in_transit'].includes(o.status)
  ).length;

  const statusText = driver.isOnline ? '🟢 Online (Receiving orders)' : '🔴 Offline (Paused)';
  const webAppUrl = getHttpsWebAppUrl();

  const text = [
    `👋 <b>Welcome back, ${escapeHtml(driver.firstName)}!</b>`,
    `Partner ID: <code>${escapeHtml(driver.partnerId)}</code>`,
    `Status: ${statusText}\n`,
    `📦 Pending deliveries: <b>${pendingCount}</b>`,
    `💰 Today's earnings: <b>₹${Number(summary.today || 0).toFixed(0)}</b>`,
    webAppUrl
      ? '\nTap <b>Open SwiftDrop App</b> below to accept orders, confirm pickup, capture customer locations, and complete deliveries.'
      : '\nUse the buttons below to check orders, toggle availability, or view earnings.',
  ].join('\n');

  await callTelegramApi('sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    reply_markup: buildMainKeyboard(driver.isOnline, false),
  });
}

async function handleCallbackQuery(cb) {
  const store = getStore();
  const chatId = cb.message?.chat?.id;
  const driver = await ensureTelegramUser(cb.from, chatId);
  const isAdmin = isUserAdmin(driver, cb.from.id);

  if (cb.data === 'cmd_orders') {
    await callTelegramApi('answerCallbackQuery', { callback_query_id: cb.id });
    await sendOrdersMessage(chatId, driver, isAdmin);
    return;
  }
  if (cb.data === 'cmd_earnings') {
    await callTelegramApi('answerCallbackQuery', { callback_query_id: cb.id });
    await sendEarningsMessage(chatId, driver, isAdmin);
    return;
  }
  if (cb.data === 'set_online' || cb.data === 'set_offline') {
    const nextOnline = cb.data === 'set_online';
    const updated = await store.updateDriverStatus(driver._id, nextOnline);
    await callTelegramApi('answerCallbackQuery', {
      callback_query_id: cb.id,
      text: nextOnline ? 'You are now Online!' : 'You are now Offline.',
    });
    await callTelegramApi('sendMessage', {
      chat_id: chatId,
      text: nextOnline
        ? '🟢 <b>You are now Online</b> and receiving delivery requests.'
        : '🔴 <b>You are now Offline.</b> New requests are paused.',
      parse_mode: 'HTML',
      reply_markup: buildMainKeyboard(updated.isOnline, isAdmin),
    });
    return;
  }

  if (isAdmin && cb.data === 'admin_new_order') {
    await store.updateDriverBotState(driver._id, { step: 'awaiting_customer_id' });
    await callTelegramApi('answerCallbackQuery', { callback_query_id: cb.id });
    await callTelegramApi('sendMessage', {
      chat_id: chatId,
      text: '➕ <b>New Delivery Order</b>\nSend the <b>Customer ID / Code</b> (e.g. <code>C101</code>), or directly send a <b>Bill Slip photo</b> with the Customer ID in its caption.',
      parse_mode: 'HTML',
    });
    return;
  }

  if (isAdmin && cb.data === 'admin_customers') {
    await callTelegramApi('answerCallbackQuery', { callback_query_id: cb.id });
    await sendCustomersMessage(chatId, driver);
    return;
  }

  if (isAdmin && cb.data === 'admin_cancel_draft') {
    await store.updateDriverBotState(driver._id, {});
    await callTelegramApi('answerCallbackQuery', { callback_query_id: cb.id, text: 'Draft cancelled.' });
    await callTelegramApi('sendMessage', {
      chat_id: chatId,
      text: '❌ Order draft cancelled. Send a Customer ID or Bill Slip anytime to start a new order.',
      reply_markup: buildMainKeyboard(driver.isOnline, true),
    });
    return;
  }

  if (isAdmin && cb.data === 'admin_skip_location') {
    const state = driver.botState || {};
    if (state.step !== 'awaiting_location' || !state.billData) {
      await callTelegramApi('answerCallbackQuery', { callback_query_id: cb.id, text: 'No pending draft.' });
      return;
    }
    await callTelegramApi('answerCallbackQuery', { callback_query_id: cb.id, text: 'Creating order without location...' });
    await finalizeAndCreateOrder({
      store,
      chatId,
      adminDriver: driver,
      customerCode: state.customerCode,
      billData: state.billData,
      billSlipUrl: state.billSlipUrl || '',
      deliveryLocation: {},
      locationPending: true,
    });
    return;
  }

  await callTelegramApi('answerCallbackQuery', { callback_query_id: cb.id });
}

async function handleAdminMessage(msg, driver, chatId) {
  const store = getStore();
  const state = driver.botState && typeof driver.botState === 'object' ? driver.botState : {};
  const text = String(msg.text || '').trim();
  const caption = String(msg.caption || '').trim();

  // 1. Admin shared a Telegram Location pin when awaiting location
  if (msg.location) {
    if (state.step !== 'awaiting_location' || !state.billData) {
      await callTelegramApi('sendMessage', {
        chat_id: chatId,
        text: '📍 Location received! Please send the Customer ID and Bill Slip first before attaching a location.',
        reply_markup: buildMainKeyboard(driver.isOnline, true),
      });
      return;
    }
    const { latitude, longitude } = msg.location;
    await finalizeAndCreateOrder({
      store,
      chatId,
      adminDriver: driver,
      customerCode: state.customerCode,
      billData: state.billData,
      billSlipUrl: state.billSlipUrl || '',
      deliveryLocation: {
        label: 'TELEGRAM PIN',
        address: `Telegram Location (${latitude.toFixed(5)}, ${longitude.toFixed(5)})`,
        landmark: 'Shared by Admin',
        lat: latitude,
        lng: longitude,
        locationLink: `https://www.google.com/maps?q=${latitude},${longitude}`,
      },
      locationPending: false,
    });
    return;
  }

  // 2. Admin uploaded a Bill Slip Photo or Image Document
  const photoList = Array.isArray(msg.photo) ? msg.photo : [];
  const docImage = msg.document?.mime_type?.startsWith('image/') ? msg.document : null;
  const targetFileId = photoList.length > 0 ? photoList[photoList.length - 1].file_id : docImage?.file_id;

  if (targetFileId) {
    await callTelegramApi('sendMessage', {
      chat_id: chatId,
      text: '🔍 Reading bill slip details (name, products, amount)...',
    });

    const downloaded = await downloadTelegramFile(targetFileId);
    let billSlipUrl = '';
    if (downloaded?.buffer) {
      try {
        billSlipUrl = await uploadBuffer({
          bucket: 'sd-bill-slips',
          pathPrefix: `bills/${state.customerCode || 'slip'}`,
          buffer: downloaded.buffer,
          mimeType: downloaded.mimeType,
          ext: downloaded.ext,
          isPublic: false,
        });
      } catch (err) {
        console.warn('[Bill Slip Upload Warning]', err.message);
      }
    }

    const billData = await parseBillSlip({
      imageBuffer: downloaded?.buffer || null,
      mimeType: downloaded?.mimeType || 'image/jpeg',
      caption,
    });

    const code = normalizeCustomerCode(
      extractCustomerCodeFromText(caption) || state.customerCode || billData.customerCode || ''
    );
    await processRecognizedBill({
      store,
      chatId,
      adminDriver: driver,
      customerCode: code,
      billData,
      billSlipUrl,
    });
    return;
  }

  if (!text) return;

  // 3. Handle Admin step-by-step text inputs
  if (state.step === 'awaiting_location' && state.billData) {
    if (/^(skip|no\s*location|none|later|proceed)$/i.test(text)) {
      await finalizeAndCreateOrder({
        store,
        chatId,
        adminDriver: driver,
        customerCode: state.customerCode,
        billData: state.billData,
        billSlipUrl: state.billSlipUrl || '',
        deliveryLocation: {},
        locationPending: true,
      });
      return;
    }

    const parsedLoc = await parseLocationInput(text);
    const hasCoords = parsedLoc?.lat != null && parsedLoc?.lng != null;
    await finalizeAndCreateOrder({
      store,
      chatId,
      adminDriver: driver,
      customerCode: state.customerCode,
      billData: state.billData,
      billSlipUrl: state.billSlipUrl || '',
      deliveryLocation: {
        label: hasCoords ? 'SHARED LOCATION' : 'CUSTOMER ADDRESS',
        address: parsedLoc?.address || text,
        landmark: hasCoords ? 'From Admin shared link' : 'From Admin text address',
        lat: parsedLoc?.lat ?? null,
        lng: parsedLoc?.lng ?? null,
        locationLink: parsedLoc?.locationLink || '',
      },
      locationPending: !hasCoords,
    });
    return;
  }

  if (state.step === 'awaiting_customer_code' && state.billData) {
    const cleanCode = normalizeCustomerCode(extractCustomerCodeFromText(text) || text);
    if (!cleanCode) {
      await callTelegramApi('sendMessage', {
        chat_id: chatId,
        text: '⚠️ Please enter a valid Customer ID / Code (e.g. <code>C101</code> or <code>1042</code>).',
        parse_mode: 'HTML',
      });
      return;
    }
    await processRecognizedBill({
      store,
      chatId,
      adminDriver: driver,
      customerCode: cleanCode,
      billData: state.billData,
      billSlipUrl: state.billSlipUrl || '',
    });
    return;
  }

  if (state.step === 'awaiting_bill' && state.customerCode) {
    const billData = await parseBillSlip({ rawText: text });
    await processRecognizedBill({
      store,
      chatId,
      adminDriver: driver,
      customerCode: state.customerCode,
      billData,
      billSlipUrl: '',
    });
    return;
  }

  // 4. Idle text message from Admin:
  // If short single-line token (like "C101" or "CUST-24") -> start draft awaiting bill
  const isSingleShortToken = !text.includes('\n') && text.length <= 24 && !/[₹]/.test(text);
  const directCode = extractCustomerCodeFromText(text);
  if (isSingleShortToken && (directCode || state.step === 'awaiting_customer_id')) {
    const code = directCode || normalizeCustomerCode(text);
    const existingCustomer = await store.findCustomerByCode(code);
    await store.updateDriverBotState(driver._id, {
      step: 'awaiting_bill',
      customerCode: code,
    });

    const locPreview =
      existingCustomer?.savedLat != null && existingCustomer?.savedLng != null
        ? `\n📍 <b>Saved Location Found:</b> ${escapeHtml(existingCustomer.savedAddress)}`
        : '\nℹ️ No saved GPS in DB yet for this customer.';

    await callTelegramApi('sendMessage', {
      chat_id: chatId,
      text: `🏷 Customer Code set to <code>${escapeHtml(code)}</code>${locPreview}\n\nNow send the <b>Bill Slip photo</b> or paste the bill details.`,
      parse_mode: 'HTML',
    });
    return;
  }

  // Multi-line or structured bill text pasted directly by Admin
  if (text.includes('\n') || /\d/.test(text)) {
    const billData = await parseBillSlip({ rawText: text });
    if (billData.totalAmount > 0 || billData.items.length > 0 || billData.customerName) {
      await processRecognizedBill({
        store,
        chatId,
        adminDriver: driver,
        customerCode: billData.customerCode || state.customerCode || '',
        billData,
        billSlipUrl: '',
      });
      return;
    }
  }

  await callTelegramApi('sendMessage', {
    chat_id: chatId,
    text: '👑 <b>Admin Ready</b>\nSend a <b>Customer ID</b> (like <code>C101</code>) and a <b>Bill Slip photo</b> (or paste bill details) to create a delivery.',
    parse_mode: 'HTML',
    reply_markup: buildMainKeyboard(driver.isOnline, true),
  });
}

export async function handleTelegramUpdate(update) {
  if (!update) return;

  try {
    if (update.callback_query) {
      await handleCallbackQuery(update.callback_query);
      return;
    }

    const msg = update.message;
    if (!msg || !msg.from) return;

    const chatId = msg.chat.id;
    const text = String(msg.text || '').trim();
    const driver = await ensureTelegramUser(msg.from, chatId);
    const isAdmin = isUserAdmin(driver, msg.from.id);
    const store = getStore();

    if (text.startsWith('/')) {
      const cmd = text.split(/\s+/)[0].toLowerCase().split('@')[0];

      if (cmd === '/start') {
        await store.updateDriverBotState(driver._id, {});
        await sendWelcomeMessage(chatId, driver, isAdmin);
        return;
      }
      if (cmd === '/myid') {
        await callTelegramApi('sendMessage', {
          chat_id: chatId,
          text: [
            `🆔 <b>Your Telegram Account</b>`,
            `• Name: <b>${escapeHtml(driver.name)}</b>`,
            `• Telegram ID: <code>${escapeHtml(driver.telegramId)}</code>`,
            `• Role: <b>${isAdmin ? 'ADMIN' : 'DELIVERY PARTNER'}</b>`,
            `• Partner ID: <code>${escapeHtml(driver.partnerId)}</code>`,
          ].join('\n'),
          parse_mode: 'HTML',
        });
        return;
      }
      if (cmd === '/orders') {
        await sendOrdersMessage(chatId, driver, isAdmin);
        return;
      }
      if (cmd === '/earnings') {
        await sendEarningsMessage(chatId, driver, isAdmin);
        return;
      }
      if (cmd === '/status') {
        await callTelegramApi('sendMessage', {
          chat_id: chatId,
          text: driver.isOnline
            ? '🟢 Current status: <b>Online · Receiving orders</b>'
            : '🔴 Current status: <b>Offline · Paused</b>',
          parse_mode: 'HTML',
          reply_markup: buildMainKeyboard(driver.isOnline, isAdmin),
        });
        return;
      }
      if (cmd === '/customers' && isAdmin) {
        await sendCustomersMessage(chatId, driver);
        return;
      }
      if (cmd === '/neworder' && isAdmin) {
        await store.updateDriverBotState(driver._id, { step: 'awaiting_customer_id' });
        await callTelegramApi('sendMessage', {
          chat_id: chatId,
          text: '➕ Send the <b>Customer ID / Code</b> (e.g. <code>C101</code>), or upload a <b>Bill Slip photo</b>.',
          parse_mode: 'HTML',
        });
        return;
      }
      if (cmd === '/cancel') {
        await store.updateDriverBotState(driver._id, {});
        await callTelegramApi('sendMessage', {
          chat_id: chatId,
          text: '🔄 Cleared active draft.',
          reply_markup: buildMainKeyboard(driver.isOnline, isAdmin),
        });
        return;
      }
      if (cmd === '/help') {
        const lines = [
          '🛵 <b>SwiftDrop Bot (@DelivarBot)</b>\n',
          '/start — Home &amp; Open Mini App',
          '/orders — View deliveries',
          '/status — Toggle Online / Offline',
          '/earnings — Check earnings',
          '/myid — Show your Telegram ID &amp; role',
        ];
        if (isAdmin) {
          lines.push('/neworder — Start Customer ID + Bill Slip entry');
          lines.push('/customers — View saved customer locations');
          lines.push('/cancel — Cancel current draft');
        }
        await callTelegramApi('sendMessage', {
          chat_id: chatId,
          text: lines.join('\n'),
          parse_mode: 'HTML',
          reply_markup: buildMainKeyboard(driver.isOnline, isAdmin),
        });
        return;
      }
    }

    if (isAdmin) {
      await handleAdminMessage(msg, driver, chatId);
      return;
    }

    if (text || msg.photo || msg.document || msg.location) {
      await callTelegramApi('sendMessage', {
        chat_id: chatId,
        text: msg.photo || msg.document
          ? '🛵 Only Admin accounts can upload bill slips here. Use /orders, /earnings, /status, or /myid.'
          : '🛵 Use the buttons below or type /orders, /earnings, /status, or /myid.',
        reply_markup: buildMainKeyboard(driver.isOnline, false),
      });
    }
  } catch (err) {
    console.error('[Telegram Bot Update Error]', err);
    if (update.callback_query?.id) {
      await callTelegramApi('answerCallbackQuery', {
        callback_query_id: update.callback_query.id,
        text: 'Action failed. Please try again.',
      }).catch(() => {});
    }
    const errChatId = update.message?.chat?.id || update.callback_query?.message?.chat?.id;
    if (errChatId) {
      await callTelegramApi('sendMessage', {
        chat_id: errChatId,
        text: '⚠️ Something went wrong while processing that request. Please try again or type /cancel.',
      }).catch(() => {});
    }
  }
}

export async function notifyDriverTelegram(driverId, text) {
  if (!getBotToken() || !driverId) return;
  try {
    const driver = await getStore().findDriverById(driverId);
    if (!driver?.telegramChatId) return;
    await callTelegramApi('sendMessage', {
      chat_id: driver.telegramChatId,
      text,
      parse_mode: 'HTML',
      reply_markup: buildMainKeyboard(driver.isOnline, driver.role === 'admin'),
    });
  } catch (err) {
    console.warn('[Telegram Notify Error]', err.message);
  }
}

async function pollLoop() {
  while (pollingActive) {
    try {
      const token = getBotToken();
      if (!token) break;
      const res = await fetch(
        `${TELEGRAM_API_BASE}/bot${token}/getUpdates?offset=${lastUpdateId + 1}&timeout=25`
      );
      const data = await res.json().catch(() => ({ ok: false }));
      if (data.ok && Array.isArray(data.result)) {
        for (const upd of data.result) {
          lastUpdateId = Math.max(lastUpdateId, upd.update_id);
          await handleTelegramUpdate(upd);
        }
      } else if (data.error_code === 409) {
        console.warn('[Telegram Bot] Conflict 409 detected (another poller/webhook active). Stopping local poller.');
        pollingActive = false;
        break;
      }
    } catch {
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

export async function initTelegramBot() {
  const token = getBotToken();
  if (!token) {
    console.log('Telegram Bot: TELEGRAM_BOT_TOKEN not set (disabled)');
    return;
  }

  try {
    let me = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        me = await callTelegramApi('getMe');
        if (me?.ok) break;
      } catch (err) {
        if (attempt === 3) throw err;
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
    if (!me?.ok) return;
    console.log(`Telegram Bot connected: @${me.result.username}`);

    await callTelegramApi('setMyCommands', {
      commands: [
        { command: 'start', description: 'Open SwiftDrop dashboard & menu' },
        { command: 'neworder', description: 'Admin: Create order from Customer ID & Bill' },
        { command: 'orders', description: 'View assigned & available orders' },
        { command: 'customers', description: 'Admin: View saved customer locations' },
        { command: 'status', description: 'Toggle Online / Offline availability' },
        { command: 'earnings', description: 'Check today & weekly earnings' },
        { command: 'myid', description: 'Show your Telegram ID and role' },
        { command: 'cancel', description: 'Cancel current order draft' },
        { command: 'help', description: 'Show SwiftDrop bot commands' },
      ],
    });

    const webAppUrl = getHttpsWebAppUrl();
    if (webAppUrl) {
      await callTelegramApi('setChatMenuButton', {
        menu_button: {
          type: 'web_app',
          text: 'Open SwiftDrop',
          web_app: { url: webAppUrl },
        },
      });
      console.log(`Telegram Menu Button configured -> ${webAppUrl}`);
    }

    const webhookBase = resolveWebhookBaseUrl();
    if (webhookBase) {
      const webhookPayload = {
        url: `${webhookBase}/api/telegram/webhook`,
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: false,
      };
      if (process.env.TELEGRAM_WEBHOOK_SECRET) {
        webhookPayload.secret_token = process.env.TELEGRAM_WEBHOOK_SECRET;
      }
      await callTelegramApi('setWebhook', webhookPayload);
      console.log(`Telegram Webhook registered -> ${webhookPayload.url}`);
    } else if (process.env.TELEGRAM_BOT_POLLING !== 'false') {
      await callTelegramApi('deleteWebhook', { drop_pending_updates: false });
      pollingActive = true;
      pollLoop();
      console.log('Telegram Bot polling active for @' + me.result.username);
    }
  } catch (err) {
    console.warn('[Telegram Bot Init Error]', err.message);
  }
}

export function stopTelegramBot() {
  pollingActive = false;
}
