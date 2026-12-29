import 'dotenv/config';
import app from './src/app.js';
import { closeDB } from './src/config/db.js';
import { ensureAppInitialized } from './src/config/bootstrap.js';

const PORT = Number(process.env.PORT) || 5000;

async function startServer() {
  try {
    await ensureAppInitialized();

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

// Vercel invokes the default-exported Express app directly as a serverless function.
if (!process.env.VERCEL) {
  startServer();
}

export default app;
