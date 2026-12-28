import express from 'express';
import { optionalAuth, verifyToken } from '../../middleware/verifyToken.js';
import { verifyRole } from '../../middleware/verifyRole.js';
import {
  adminCreateCategory,
  adminDeleteCategory,
  adminUpdateCategory,
  getCategories,
  getCategoryById,
} from './category.controller.js';

const router = express.Router();

router.get('/', optionalAuth, getCategories);
router.get('/:id', getCategoryById);

router.post('/', verifyToken, verifyRole('admin'), adminCreateCategory);
router.patch('/:id', verifyToken, verifyRole('admin'), adminUpdateCategory);
router.delete('/:id', verifyToken, verifyRole('admin'), adminDeleteCategory);

export default router;
