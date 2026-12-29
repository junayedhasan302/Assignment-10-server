import express from 'express';
import { verifyToken } from '../../middleware/verifyToken.js';
import { verifyRole } from '../../middleware/verifyRole.js';
import {
  adminGetSellerStats,
  adminGetUsers,
  adminPromoteSeller,
  adminSuspendSeller,
  adminToggleBan,
  adminToggleVerifyUser,
  getMyProfile,
  getMyWishlist,
  getPublicSellerProfile,
  toggleWishlistItem,
  updateMyProfile,
  uploadMyAvatar,
} from './user.controller.js';

const router = express.Router();

router.get('/profile', verifyToken, getMyProfile);
router.patch('/profile', verifyToken, updateMyProfile);
router.post('/profile/avatar', verifyToken, uploadMyAvatar);
router.get('/wishlist', verifyToken, getMyWishlist);
router.post('/wishlist/:listingId', verifyToken, toggleWishlistItem);
router.get('/sellers/stats', verifyToken, verifyRole('admin'), adminGetSellerStats);
router.get('/:id/public', getPublicSellerProfile);

// Admin user management routes
router.get('/', verifyToken, verifyRole('admin'), adminGetUsers);
router.patch('/:id/ban', verifyToken, verifyRole('admin'), adminToggleBan);
router.patch('/:id/verify', verifyToken, verifyRole('admin'), adminToggleVerifyUser);
router.patch('/:id/promote-seller', verifyToken, verifyRole('admin'), adminPromoteSeller);
router.patch('/:id/suspend-seller', verifyToken, verifyRole('admin'), adminSuspendSeller);

export default router;
