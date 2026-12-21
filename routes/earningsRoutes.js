import { Router } from 'express';
import { getEarningsHistory, getEarningsSummary } from '../controllers/earningsController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = Router();

router.use(protect);
router.get('/summary', getEarningsSummary);
router.get('/history', getEarningsHistory);

export default router;
