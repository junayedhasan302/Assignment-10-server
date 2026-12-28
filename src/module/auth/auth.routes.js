import express from 'express';
import { verifyToken } from '../../middleware/verifyToken.js';
import { getCurrentUser, registerSeller } from './auth.controller.js';

const router = express.Router();

router.post('/register-seller', express.json(), registerSeller);
router.get('/me', verifyToken, getCurrentUser);

export default router;
