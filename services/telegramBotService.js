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

function buildMainKeyboard(isOnline) {
  const webAppUrl = getHttpsWebAppUrl();
  const rows = [];
  if (webAppUrl) {
    rows.push([{ text: '🚀 Open SwiftDrop App', web_app: { url: webAppUrl } }]);
  }
  rows.push([
    { text: '📦 My Orders', callback_data: 'cmd_orders' },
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

async function ensureTelegramDriver(tgFrom, chatId) {
  const store = getStore();
  const tgId = String(tgFrom.id);
  let driver = await store.findDriverByTelegramId(tgId);

  if (!driver) {
    const count = await store.countDrivers();
    const firstName = tgFrom.first_name || 'Partner';
    const fullName = [tgFrom.first_name, tgFrom.last_name].filter(Boolean).join(' ').trim() || firstName;
    driver = await store.createDriver({
      partnerId: `DP-${2048 + count}`,
      name: fullName,
      firstName,
      phone: tgFrom.username ? `@${tgFrom.username}` : `TG-${tgId}`,
      phoneDigits: `tg_${tgId}`,
      email: '',
      isOnline: true,
      vehicle: {
        type: 'Two-wheeler',
        number: 'KL 01 AB 1234',
        model: 'Honda Activa 6G',
      },
      documents: [
        { name: 'Driving License', number: 'KL-01-20210045821', status: 'Verified' },
        { name: 'Vehicle RC', number: 'KL 01 AB 1234', status: 'Verified' },
        { name: 'Aadhaar KYC', number: 'XXXX XXXX 4821', status: 'Verified' },
      ],
      telegramId: tgId,
      telegramUsername: tgFrom.username || '',
      telegramChatId: String(chatId),
    });
  } else if (String(driver.telegramChatId || '') !== String(chatId)) {
    driver = await store.linkDriverTelegram(driver._id, {
      telegramId: tgId,
      telegramUsername: tgFrom.username || driver.telegramUsername || '',
      telegramChatId: String(chatId),
    });
  }

  await store.seedDriverWorkspace(driver);
  return driver;
}

async function sendOrdersMessage(chatId, driver) {
  const store = getStore();
  const [assigned, available] = await Promise.all([
    store.getAssignedOrders(driver._id),
    store.getAvailableOrders(driver._id),
  ]);

  const active = assigned.filter((o) =>
    ['assigned', 'accepted', 'picked_up', 'in_transit'].includes(o.status)
  );

  const lines = ['📦 <b>Your SwiftDrop Orders</b>\n'];
  if (active.length === 0) {
    lines.push('No active deliveries right now.');
  } else {
    active.forEach((o) => {
      lines.push(
        `• <b>#${o.orderNumber}</b> · ${o.customerName}\n  📍 ${o.deliveryLocation?.address}\n  Status: <code>${o.status.toUpperCase()}</code> · Fee +₹${o.deliveryFee || 45}`
      );
    });
  }

  if (available.length > 0) {
    lines.push(`\n🆕 <b>${available.length} New Request(s) Available</b>`);
    available.slice(0, 3).forEach((o) => {
      lines.push(`• <b>#${o.orderNumber}</b> · ${o.pickupLocation?.name} → ${o.deliveryLocation?.address} (+₹${o.deliveryFee || 45})`);
    });
  }

  if (!getHttpsWebAppUrl()) {
    lines.push('\n<i>Tip: Deploy frontend to Vercel & set WEBAPP_URL to launch the Mini App directly from here.</i>');
  }

  await callTelegramApi('sendMessage', {
    chat_id: chatId,
    text: lines.join('\n'),
    parse_mode: 'HTML',
    reply_markup: buildMainKeyboard(driver.isOnline),
  });
}

async function sendEarningsMessage(chatId, driver) {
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
    reply_markup: buildMainKeyboard(driver.isOnline),
  });
}

async function sendWelcomeMessage(chatId, driver) {
  const store = getStore();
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
    `👋 <b>Welcome back, ${driver.firstName}!</b>`,
    `Partner ID: <code>${driver.partnerId}</code>`,
    `Status: ${statusText}\n`,
    `📦 Pending deliveries: <b>${pendingCount}</b>`,
    `💰 Today's earnings: <b>₹${Number(summary.today || 0).toFixed(0)}</b>`,
    webAppUrl
      ? '\nTap <b>Open SwiftDrop App</b> below to view routes, verify OTPs, and manage deliveries.'
      : '\nUse the buttons below to check orders, toggle availability, or view earnings.',
  ].join('\n');

  await callTelegramApi('sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    reply_markup: buildMainKeyboard(driver.isOnline),
  });
}

export async function handleTelegramUpdate(update) {
  if (!update) return;

  try {
    if (update.callback_query) {
      const cb = update.callback_query;
      const chatId = cb.message?.chat?.id;
      const driver = await ensureTelegramDriver(cb.from, chatId);

      if (cb.data === 'cmd_orders') {
        await callTelegramApi('answerCallbackQuery', { callback_query_id: cb.id });
        await sendOrdersMessage(chatId, driver);
        return;
      }
      if (cb.data === 'cmd_earnings') {
        await callTelegramApi('answerCallbackQuery', { callback_query_id: cb.id });
        await sendEarningsMessage(chatId, driver);
        return;
      }
      if (cb.data === 'set_online' || cb.data === 'set_offline') {
        const nextOnline = cb.data === 'set_online';
        const updated = await getStore().updateDriverStatus(driver._id, nextOnline);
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
          reply_markup: buildMainKeyboard(updated.isOnline),
        });
        return;
      }
      await callTelegramApi('answerCallbackQuery', { callback_query_id: cb.id });
      return;
    }

    const msg = update.message;
    if (!msg?.text || !msg.from) return;

    const chatId = msg.chat.id;
    const text = msg.text.trim();
    const cmd = text.split(/\s+/)[0].toLowerCase().split('@')[0];
    const driver = await ensureTelegramDriver(msg.from, chatId);

    if (cmd === '/start') {
      await sendWelcomeMessage(chatId, driver);
    } else if (cmd === '/orders') {
      await sendOrdersMessage(chatId, driver);
    } else if (cmd === '/earnings') {
      await sendEarningsMessage(chatId, driver);
    } else if (cmd === '/status') {
      await callTelegramApi('sendMessage', {
        chat_id: chatId,
        text: driver.isOnline
          ? '🟢 Current status: <b>Online · Receiving orders</b>'
          : '🔴 Current status: <b>Offline · Paused</b>',
        parse_mode: 'HTML',
        reply_markup: buildMainKeyboard(driver.isOnline),
      });
    } else if (cmd === '/help') {
      await callTelegramApi('sendMessage', {
        chat_id: chatId,
        text: [
          '🛵 <b>SwiftDrop Partner Bot (@DelivarBot)</b>\n',
          '/start — Dashboard summary & Open App',
          '/orders — View active & available deliveries',
          '/status — Check or toggle Online/Offline status',
          '/earnings — Today, week & month earnings',
          '/help — Show this help menu',
        ].join('\n'),
        parse_mode: 'HTML',
        reply_markup: buildMainKeyboard(driver.isOnline),
      });
    }
  } catch (err) {
    console.error('[Telegram Bot Update Error]', err.message);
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
      reply_markup: buildMainKeyboard(driver.isOnline),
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
    const me = await callTelegramApi('getMe');
    if (!me?.ok) return;
    console.log(`Telegram Bot connected: @${me.result.username}`);

    await callTelegramApi('setMyCommands', {
      commands: [
        { command: 'start', description: 'Open SwiftDrop dashboard & menu' },
        { command: 'orders', description: 'View assigned & available orders' },
        { command: 'status', description: 'Toggle Online / Offline availability' },
        { command: 'earnings', description: 'Check today & weekly earnings' },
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

    const webhookBase = String(process.env.TELEGRAM_WEBHOOK_URL || '').trim().replace(/\/+$/, '');
    if (webhookBase.startsWith('https://')) {
      const webhookPayload = {
        url: `${webhookBase}/api/telegram/webhook`,
        allowed_updates: ['message', 'callback_query'],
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
