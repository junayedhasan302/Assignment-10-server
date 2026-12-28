import express from 'express';
import { verifyToken } from '../../middleware/verifyToken.js';
import { verifyRole } from '../../middleware/verifyRole.js';
import {
  adminDeleteReview,
  adminGetAllReviews,
  getListingReviews,
  getMyReviews,
  getSellerReviews,
  submitReview,
} from './review.controller.js';

const router = express.Router();

router.get('/listing/:listingId', getListingReviews);
router.get('/seller/:sellerId', getSellerReviews);
router.get('/my', verifyToken, getMyReviews);
router.post('/', verifyToken, submitReview);

router.get('/', verifyToken, verifyRole('admin'), adminGetAllReviews);
router.delete('/:id', verifyToken, verifyRole('admin'), adminDeleteReview);

export default router;
