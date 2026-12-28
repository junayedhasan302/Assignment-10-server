import express from 'express';
import { optionalAuth, verifyToken } from '../../middleware/verifyToken.js';
import { verifyApprovedSeller, verifyRole } from '../../middleware/verifyRole.js';
import {
  adminGetAllListings,
  adminModerateListing,
  createSellerListing,
  getListingDetails,
  getPublicListings,
  getSellerListings,
  removeListing,
  updateSellerListing,
} from './listing.controller.js';

const router = express.Router();

// Seller & Admin specific routes (must precede /:id)
router.get('/seller/my', verifyToken, verifyApprovedSeller, getSellerListings);
router.get('/admin/all', verifyToken, verifyRole('admin'), adminGetAllListings);

// Public routes
router.get('/', getPublicListings);
router.get('/:id', optionalAuth, getListingDetails);

// Protected mutations
router.post('/', verifyToken, verifyApprovedSeller, createSellerListing);
router.patch('/:id', verifyToken, verifyApprovedSeller, updateSellerListing);
router.delete('/:id', verifyToken, removeListing);
router.patch('/:id/moderate', verifyToken, verifyRole('admin'), adminModerateListing);

export default router;
