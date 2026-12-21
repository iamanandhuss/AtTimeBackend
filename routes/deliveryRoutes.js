import { Router } from 'express';
import {
  completeDelivery,
  confirmPickup,
  verifyDeliveryOtp,
} from '../controllers/deliveryController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = Router();

router.use(protect);
router.patch('/:id/pickup', confirmPickup);
router.post('/:id/verify', verifyDeliveryOtp);
router.patch('/:id/complete', completeDelivery);

export default router;
