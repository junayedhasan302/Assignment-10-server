import express from 'express';
import { verifyToken } from '../../middleware/verifyToken.js';
import { verifyRole } from '../../middleware/verifyRole.js';
import {
  adminGetTransactions,
  createCheckoutSession,
  verifyCheckoutSession,
} from './payment.controller.js';

const router = express.Router();

router.post('/create-checkout-session', verifyToken, createCheckoutSession);
router.post('/checkout-verify', verifyToken, verifyCheckoutSession);
router.get('/', verifyToken, verifyRole('admin'), adminGetTransactions);

export default router;
