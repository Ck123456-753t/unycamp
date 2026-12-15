import { createApp, logger } from './app.js';
import { env } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './database/connect.js';

const app = createApp();
const server = app.listen(env.PORT, env.HOST, () => logger.info({ host: env.HOST, port: env.PORT }, 'HRMS API listening'));
let shuttingDown = false;

async function connectWithRetry() {
  if (shuttingDown) return;
  try {
    await connectDatabase();
    logger.info('MongoDB connection established; API is ready');
  } catch (error) {
    logger.error({ err: error }, 'MongoDB unavailable; API remains live but not ready');
    if (!shuttingDown) {
      const retry = setTimeout(connectWithRetry, 5000);
      retry.unref();
    }
  }
}
void connectWithRetry();

async function shutdown(signal) {
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');
  server.close(async (error) => {
    if (error) { logger.error(error, 'Graceful shutdown failed'); process.exitCode = 1; }
    await disconnectDatabase();
  });
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));