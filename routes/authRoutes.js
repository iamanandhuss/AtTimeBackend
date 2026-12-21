import { Router } from 'express';
import { logout, sendOtp, telegramLogin, verifyOtp } from '../controllers/authController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = Router();

router.post('/send-otp', sendOtp);
router.post('/verify-otp', verifyOtp);
router.post('/telegram', telegramLogin);
router.post('/logout', protect, logout);

export default router;
