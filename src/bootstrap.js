import { createTtlCache } from './lib/cache.js';
import { createSecretsManager } from './services/secretsManager.js';
import { createAuthService } from './services/authService.js';
import { createLyricsService } from './services/lyricsService.js';
import { createApp } from './app.js';

function componentLogger(logger, component) {
  if (!logger) return null;
  return typeof logger.child === 'function' ? logger.child({ component }) : logger;
}

/** Wires all services and the Express app together. */
export function createServices({ config, logger = null, fetchImpl = fetch, now = Date.now }) {
  const secretsManager = createSecretsManager({
    urls: config.secretsUrls,
    cacheFile: config.secretsCacheFile,
    refreshMs: config.secretsRefreshMs,
    maxAgeMs: config.secretsMaxAgeMs,
    fetchImpl,
    logger: componentLogger(logger, 'secrets'),
    now
  });

  const authService = createAuthService({
    config,
    secretsManager,
    fetchImpl,
    logger: componentLogger(logger, 'auth'),
    now
  });

  const cache = createTtlCache({
    ttlMs: config.cacheTtlMs,
    maxEntries: config.cacheMaxEntries,
    now
  });

  const lyricsService = createLyricsService({
    authService,
    cache,
    fetchImpl,
    logger: componentLogger(logger, 'lyrics'),
    upstreamTimeoutMs: config.upstreamTimeoutMs,
    cacheTtlMs: config.cacheTtlMs
  });

  const app = createApp({
    config,
    logger: componentLogger(logger, 'http'),
    lyricsService,
    authService
  });
  app.locals.services = { secretsManager, authService, cache, lyricsService };

  return { app, authService, lyricsService, secretsManager, cache };
}
