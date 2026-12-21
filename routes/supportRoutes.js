import { Router } from 'express';
import { createSupportTicket, getDriverTickets } from '../controllers/supportController.js';
import { optionalProtect, protect } from '../middleware/authMiddleware.js';

const router = Router();

router.post('/ticket', optionalProtect, createSupportTicket);
router.get('/tickets', protect, getDriverTickets);

export default router;
