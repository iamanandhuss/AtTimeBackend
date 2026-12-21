import { Router } from 'express';
import {
  acceptOrder,
  getAssignedOrders,
  getAvailableOrders,
  getOrderById,
  rejectOrder,
} from '../controllers/orderController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = Router();

router.use(protect);
router.get('/available', getAvailableOrders);
router.get('/assigned', getAssignedOrders);
router.get('/:id', getOrderById);
router.post('/:id/accept', acceptOrder);
router.post('/:id/reject', rejectOrder);

export default router;
