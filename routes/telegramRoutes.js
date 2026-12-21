import { Router } from 'express';
import { handleTelegramUpdate } from '../services/telegramBotService.js';

const router = Router();

router.post('/webhook', (req, res) => {
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (expectedSecret) {
    const incomingSecret = req.headers['x-telegram-bot-api-secret-token'];
    if (incomingSecret !== expectedSecret) {
      return res.status(403).json({ message: 'Forbidden webhook signature' });
    }
  }

  res.sendStatus(200);
  setImmediate(() => {
    handleTelegramUpdate(req.body);
  });
  return undefined;
});

export default router;
