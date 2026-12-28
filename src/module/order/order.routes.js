import express from 'express';
import { verifyToken } from '../../middleware/verifyToken.js';
import { verifyApprovedSeller, verifyRole } from '../../middleware/verifyRole.js';
import {
  adminGetOrders,
  adminRefundOrder,
  cancelOrder,
  getMyOrders,
  getOrderDetails,
  getSellerOrders,
  markOrderDelivered,
  markOrderShipped,
  placeOrder,
} from './order.controller.js';

const router = express.Router();

router.get('/my', verifyToken, getMyOrders);
router.get('/seller/my', verifyToken, verifyApprovedSeller, getSellerOrders);
router.get('/', verifyToken, verifyRole('admin'), adminGetOrders);

router.post('/', verifyToken, placeOrder);
router.get('/:id', verifyToken, getOrderDetails);
router.patch('/:id/ship', verifyToken, verifyApprovedSeller, markOrderShipped);
router.patch('/:id/deliver', verifyToken, markOrderDelivered);
router.patch('/:id/cancel', verifyToken, cancelOrder);
router.patch('/:id/refund', verifyToken, verifyRole('admin'), adminRefundOrder);

export default router;
