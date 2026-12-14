import http from 'node:http';
import dotenv from 'dotenv';
import { loadConfig } from './config.js';
import { createLogger } from './lib/logger.js';
import { createServices } from './bootstrap.js';

dotenv.config({ quiet: true });

const config = loadConfig(process.env);
const logger = createLogger({ level: config.logLevel, format: config.logFormat });
const { app, authService } = createServices({ config, logger });

const server = http.createServer(app);

server.listen(config.port, config.host, () => {
  logger.info('Server listening', {
    url: `http://localhost:${config.port}`,
    host: config.host,
    version: config.version
  });
  const status = authService.getStatus();
  if (!status.configured) {
    logger.warn('Authentication is not configured: set SP_DC to a fresh sp_dc cookie. /ready will report 503 until then.', {
      cookieCount: status.cookieCount,
      authMode: status.authMode
    });
  }
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('Shutting down', { signal });
  const forceExit = setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10_000);
  forceExit.unref();

  server.close((error) => {
    if (error) {
      logger.error('Error while closing server', { error: error.message });
      process.exit(1);
    }
    logger.info('Server closed');
    process.exit(0);
  });
  server.closeIdleConnections?.();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', { error: reason instanceof Error ? reason.message : String(reason) });
});
process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception', { error: error.message });
  shutdown('uncaughtException');
});
