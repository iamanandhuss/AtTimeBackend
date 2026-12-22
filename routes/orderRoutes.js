import { Router } from 'express';
import {
  acceptOrder,
  getAssignedOrders,
  getAvailableOrders,
  getCustomerByCode,
  getOrderById,
  parseBillPreview,
  rejectOrder,
  saveOrderLocation,
} from '../controllers/orderController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = Router();

router.use(protect);
router.post('/parse-bill', parseBillPreview);
router.get('/available', getAvailableOrders);
router.get('/assigned', getAssignedOrders);
router.get('/customers/:code', getCustomerByCode);
router.get('/:id', getOrderById);
router.patch('/:id/location', saveOrderLocation);
router.post('/:id/accept', acceptOrder);
router.post('/:id/reject', rejectOrder);

export default router;
