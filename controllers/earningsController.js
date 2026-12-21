import { getStore } from '../services/store/index.js';

export async function getEarningsSummary(req, res, next) {
  try {
    const summary = await getStore().getEarningsSummary(req.driver._id, req.driver);
    return res.json({ summary });
  } catch (err) {
    return next(err);
  }
}

export async function getEarningsHistory(req, res, next) {
  try {
    const transactions = await getStore().getEarningsHistory(req.driver._id);
    return res.json({ transactions });
  } catch (err) {
    return next(err);
  }
}
