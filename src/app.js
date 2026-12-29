import express from 'express';
import cors from 'cors';
import { toNodeHandler } from 'better-auth/node';
import { getDB } from './config/db.js';
import { getAuth } from './config/auth.js';
import { sendError, sendSuccess } from './utils/response.js';
import { notFoundHandler, errorHandler } from './middleware/errorHandler.js';
import authRoutes from './module/auth/auth.routes.js';
import userRoutes from './module/user/user.routes.js';
import sellerApplicationRoutes from './module/sellerApplication/sellerApplication.routes.js';
import categoryRoutes from './module/category/category.routes.js';
import listingRoutes from './module/listing/listing.routes.js';
import orderRoutes from './module/order/order.routes.js';
import paymentRoutes from './module/payment/payment.routes.js';
import reviewRoutes from './module/review/review.routes.js';
import analyticsRoutes from './module/analytics/analytics.routes.js';
import aiRoutes from './module/ai/ai.routes.js';
import notificationRoutes from './module/notification/notification.routes.js';

const app = express();
app.disable('x-powered-by');

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  next();
});

const allowedOrigin = process.env.CLIENT_URL || 'http://localhost:3000';

app.use(
  cors({
    origin: allowedOrigin,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

// Custom auth endpoints (must run before Better Auth wildcard handler)
app.use('/api/auth', authRoutes);

// Mount Better Auth handler BEFORE express.json()
app.all('/api/auth/*splat', (req, res) => {
  const auth = getAuth();
  if (!auth) {
    return sendError(res, {
      statusCode: 503,
      message: 'Authentication service is unavailable because the database is not connected.',
    });
  }
  return toNodeHandler(auth)(req, res);
});

app.use(express.json({ limit: '4mb' }));
app.use(express.urlencoded({ extended: true }));

app.get('/api/health', async (req, res) => {
  const db = getDB();
  let dbStatus = 'not_configured';

  if (db) {
    try {
      await db.command({ ping: 1 });
      dbStatus = 'connected';
    } catch {
      dbStatus = 'disconnected';
    }
  }

  return sendSuccess(res, {
    statusCode: 200,
    message: 'Assignment-10 API is running',
    data: {
      status: 'ok',
      project: 'Assignment-10',
      database: dbStatus,
      auth: getAuth() ? 'configured' : 'not_configured',
      timestamp: new Date().toISOString(),
    },
  });
});

app.use('/api/users', userRoutes);
app.use('/api/seller-applications', sellerApplicationRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/listings', listingRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/notifications', notificationRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
