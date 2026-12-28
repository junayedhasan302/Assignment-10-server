import 'dotenv/config';
import app from './src/app.js';
import { connectDB, closeDB } from './src/config/db.js';
import { ensureIndexes } from './src/config/indexes.js';
import { initAuth } from './src/config/auth.js';

const PORT = Number(process.env.PORT) || 5000;

async function startServer() {
  try {
    const db = await connectDB();
    if (db) {
      await ensureIndexes(db);
      initAuth();
    }

    const server = app.listen(PORT, () => {
      console.log(`[Server] Assignment-10 backend listening on http://localhost:${PORT}`);
    });

    const shutdown = async (signal) => {
      console.log(`[Server] Received ${signal}. Shutting down gracefully...`);
      server.close(async () => {
        await closeDB();
        process.exit(0);
      });
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (error) {
    console.error('[Server] Failed to start:', error);
    process.exit(1);
  }
}

startServer();
