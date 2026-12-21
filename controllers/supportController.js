import { getStore } from '../services/store/index.js';

export async function createSupportTicket(req, res, next) {
  try {
    const { category, orderNumber, subject, description } = req.body || {};
    if (!category || !subject || !description) {
      return res.status(400).json({
        message: 'Category, subject, and description are required.',
      });
    }

    const ticket = await getStore().createSupportTicket({
      driverId: req.driver?._id || null,
      category: String(category).trim(),
      orderNumber: String(orderNumber || '').trim(),
      subject: String(subject).trim(),
      description: String(description).trim(),
    });

    return res.status(201).json({
      message: 'Support ticket submitted successfully',
      ticket,
    });
  } catch (err) {
    return next(err);
  }
}

export async function getDriverTickets(req, res, next) {
  try {
    const tickets = await getStore().getDriverTickets(req.driver._id);
    return res.json({ tickets });
  } catch (err) {
    return next(err);
  }
}
