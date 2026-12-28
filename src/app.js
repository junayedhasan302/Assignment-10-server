import express from 'express';
import cors from 'cors';
import { getDB } from './config/db.js';
import { sendSuccess } from './utils/response.js';
import { notFoundHandler, errorHandler } from './middleware/errorHandler.js';

const app = express();

const allowedOrigin = process.env.CLIENT_URL || 'http://localhost:3000';

app.use(
  cors({
    origin: allowedOrigin,
    credentials: true,
  })
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.get('/api/health', (req, res) => {
  return sendSuccess(res, {
    statusCode: 200,
    message: 'Assignment-10 API is running',
    data: {
      status: 'ok',
      project: 'Assignment-10',
      database: getDB() ? 'connected' : 'not_configured',
      timestamp: new Date().toISOString(),
    },
  });
});

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
