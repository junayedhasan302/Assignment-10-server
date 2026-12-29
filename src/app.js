import express from 'express';
import cors from 'cors';
import { toNodeHandler } from 'better-auth/node';
import { getDB } from './config/db.js';
import { getAuth } from './config/auth.js';
import { ensureAppInitialized } from './config/bootstrap.js';
import { sendError, sendSuccess } from './utils/response.js';
import { notFoundHandler, errorHandler } from './middleware/errorHandler.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import authRoutes from './module/auth/auth.routes.js';
import userRoutes from './module/user/user.routes.js';
import sellerApplicationRoutes from './module/sellerApplication/sellerApplication.routes.js';
import categoryRoutes from './module/category/category.routes.js';
import listingRoutes from './module/listing/listing.routes.js';
import orderRoutes from './module/order/order.routes.js';
import paymentRoutes from './module/payment/payment.routes.js';
import { handleStripeWebhook } from './module/payment/payment.controller.js';
import reviewRoutes from './module/review/review.routes.js';
import analyticsRoutes from './module/analytics/analytics.routes.js';
import aiRoutes from './module/ai/ai.routes.js';
import notificationRoutes from './module/notification/notification.routes.js';

const app = express();
app.disable('x-powered-by');
if (process.env.NODE_ENV === 'production') {
  const trustProxy = Number.parseInt(process.env.TRUST_PROXY || '1', 10);
  app.set('trust proxy', Number.isNaN(trustProxy) ? 1 : trustProxy);
}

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

const globalLimiter = createRateLimiter({
  name: 'global',
  windowMs: 60_000,
  max: 300,
  message: 'Too many requests. Please slow down and try again shortly.',
});
const authLimiter = createRateLimiter({
  name: 'auth',
  windowMs: 15 * 60_000,
  max: 60,
  message: 'Too many authentication attempts. Please try again later.',
  skip: (req) => req.method === 'GET',
});
const aiLimiter = createRateLimiter({
  name: 'ai',
  windowMs: 60_000,
  max: 20,
  message: 'Too many AI assistant requests. Please wait a moment and try again.',
});
const paymentLimiter = createRateLimiter({
  name: 'payment',
  windowMs: 60_000,
  max: 20,
  message: 'Too many payment requests. Please wait a moment and try again.',
});

app.use('/api', globalLimiter);

// Lazy idempotent serverless bootstrap (ensures DB, indexes, and Better Auth are ready on cold starts)
app.use('/api', async (_req, _res, next) => {
  if ((getDB() && getAuth()) || !process.env.MONGODB_URI) {
    return next();
  }
  try {
    await ensureAppInitialized();
    return next();
  } catch (error) {
    return next(error);
  }
});

// Custom auth endpoints (must run before Better Auth wildcard handler)
app.use('/api/auth', authLimiter, authRoutes);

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

// Stripe webhook MUST receive raw JSON body for HMAC signature verification (before express.json)
app.post('/api/payments/webhook', express.raw({ type: 'application/json', limit: '1mb' }), handleStripeWebhook);

// Larger body limit only for base64 avatar upload endpoint; tighter global limit elsewhere
app.use('/api/users/profile/avatar', express.json({ limit: '4mb' }));
app.use(express.json({ limit: '512kb' }));
app.use(express.urlencoded({ extended: true, limit: '256kb' }));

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
app.use('/api/payments', paymentLimiter, paymentRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/ai', aiLimiter, aiRoutes);
app.use('/api/notifications', notificationRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
