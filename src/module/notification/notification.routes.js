import express from 'express';
import { verifyToken } from '../../middleware/verifyToken.js';
import {
  getMyNotifications,
  readAllNotifications,
  readNotification,
} from './notification.controller.js';

const router = express.Router();

router.get('/', verifyToken, getMyNotifications);
router.patch('/read-all', verifyToken, readAllNotifications);
router.patch('/:id/read', verifyToken, readNotification);

export default router;
