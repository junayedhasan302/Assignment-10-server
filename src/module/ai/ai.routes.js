import express from 'express';
import { askShoppingAssistant } from './ai.controller.js';

const router = express.Router();

router.post('/assistant', askShoppingAssistant);

export default router;
