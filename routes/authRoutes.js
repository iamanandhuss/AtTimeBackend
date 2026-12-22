import { Router } from 'express';
import {
  adminLogin,
  adminRegister,
  adminSendOtp,
  adminVerifyOtp,
  getAdminAuthStatus,
  logout,
  sendOtp,
  telegramLogin,
  verifyOtp,
} from '../controllers/authController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = Router();

router.post('/send-otp', sendOtp);
router.post('/verify-otp', verifyOtp);
router.post('/telegram', telegramLogin);
router.post('/logout', protect, logout);

router.get('/admin/status', getAdminAuthStatus);
router.post('/admin/register', adminRegister);
router.post('/admin/login', adminLogin);
router.post('/admin/send-otp', adminSendOtp);
router.post('/admin/verify-otp', adminVerifyOtp);

export default router;
