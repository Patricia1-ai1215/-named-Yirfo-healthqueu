import { createApp } from './app.js';
import { connectDb, disconnectDb } from './config/db.js';
import { env } from './config/env.js';
import { logger } from './shared/logger.js';

async function bootstrap(): Promise<void> {
  await connectDb(env.MONGODB_URI);

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info(`[api] listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
  });

  // Graceful shutdown: stop accepting, finish in-flight responses, close DB.
  async function shutdown(signal: string): Promise<void> {
    logger.info(`[api] ${signal} received — shutting down`);
    server.close();
    await disconnectDb();
    process.exit(0);
  }

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((error) => {
  logger.fatal({ err: error }, '[api] failed to start');
  process.exit(1);
});
