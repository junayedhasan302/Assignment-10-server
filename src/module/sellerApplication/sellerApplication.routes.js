import express from 'express';
import { verifyToken } from '../../middleware/verifyToken.js';
import { verifyRole } from '../../middleware/verifyRole.js';
import {
  adminListSellerApplications,
  adminReviewSellerApplication,
  applyAsSeller,
  getMySellerApplications,
} from './sellerApplication.controller.js';

const router = express.Router();

router.post('/', verifyToken, applyAsSeller);
router.get('/my', verifyToken, getMySellerApplications);

router.get('/', verifyToken, verifyRole('admin'), adminListSellerApplications);
router.patch('/:id/review', verifyToken, verifyRole('admin'), adminReviewSellerApplication);

export default router;
