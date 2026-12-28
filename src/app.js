import express from 'express';
import cors from 'cors';
import { toNodeHandler } from 'better-auth/node';
import { getDB } from './config/db.js';
import { getAuth } from './config/auth.js';
import { sendError, sendSuccess } from './utils/response.js';
import { notFoundHandler, errorHandler } from './middleware/errorHandler.js';
import authRoutes from './module/auth/auth.routes.js';

const app = express();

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

app.use(express.json({ limit: '2mb' }));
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

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
