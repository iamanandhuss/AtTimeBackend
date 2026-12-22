import { Router } from 'express';
import {
  assignOrder,
  cancelOrder,
  createAdminOrder,
  createPartner,
  getAdminOverview,
  listAdminOrders,
  listCustomers,
  listDrivers,
  updatePartnerRole,
  upsertCustomer,
} from '../controllers/adminController.js';
import { protect, requireAdmin } from '../middleware/authMiddleware.js';

const router = Router();

router.use(protect, requireAdmin);

router.get('/overview', getAdminOverview);
router.get('/orders', listAdminOrders);
router.post('/orders', createAdminOrder);
router.patch('/orders/:id/assign', assignOrder);
router.patch('/orders/:id/cancel', cancelOrder);
router.get('/customers', listCustomers);
router.post('/customers', upsertCustomer);
router.get('/drivers', listDrivers);
router.post('/drivers', createPartner);
router.patch('/drivers/:id/role', updatePartnerRole);

export default router;
