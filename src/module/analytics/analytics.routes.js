import express from 'express';
import { verifyToken } from '../../middleware/verifyToken.js';
import { verifyApprovedSeller, verifyRole } from '../../middleware/verifyRole.js';
import {
  getAdminDashboardAnalytics,
  getSellerDashboardAnalytics,
  getUserDashboardAnalytics,
} from './analytics.controller.js';

const router = express.Router();

router.get('/user', verifyToken, getUserDashboardAnalytics);
router.get('/seller', verifyToken, verifyApprovedSeller, getSellerDashboardAnalytics);
router.get('/admin', verifyToken, verifyRole('admin'), getAdminDashboardAnalytics);

export default router;
