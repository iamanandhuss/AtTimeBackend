import { Router } from 'express';
import { getProfile, updateProfile, updateStatus } from '../controllers/driverController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = Router();

router.use(protect);
router.get('/profile', getProfile);
router.put('/profile', updateProfile);
router.patch('/status', updateStatus);

export default router;
