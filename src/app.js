import { mediaRouter } from './routes/media.js';
import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createLyricsRouter } from './routes/lyrics.js';
import { createSearchRouter } from './routes/search.js';
import { createErrorHandler } from './middleware/errorHandler.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import { openApiSpec } from './openapi.js';

const LANDING_HTML = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');

const STUDIO = readFileSync(new URL('./public/studio.html', import.meta.url), 'utf8');
const CSP = [
  "media-src blob:",
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

function sanitizeRequestId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return /^[A-Za-z0-9_-]{8,64}$/.test(trimmed) ? trimmed : null;
}

export function createApp({ config, logger = null, lyricsService, searchService = null, authService = null }) {
  if (!lyricsService || typeof lyricsService.getLyrics !== 'function') {
    throw new TypeError('createApp requires a lyricsService');
  }

  const app = express();
  const startedAt = Date.now();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  // Request id, security headers and access logging
  app.use((req, res, next) => {
    req.id = sanitizeRequestId(req.headers['x-request-id']) || crypto.randomUUID();
    res.setHeader('X-Request-Id', req.id);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', CSP);

    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
      logger?.info('request', {
        requestId: req.id,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs: Math.round(durationMs * 10) / 10
      });
    });
    next();
  });

  app.use(
    cors({
      origin: config.corsOrigin === '*' ? '*' : config.corsOrigin,
      methods: ['GET', 'OPTIONS'],
      maxAge: 86400
    })
  );
  app.use(express.json({ limit: '16kb' }));

  const sendLanding = (req, res) => res.type('html').send(LANDING_HTML);
  const localMedia = ['127.0.0.1', '::1', 'localhost'].includes(config.host);
  app.get('/', (req, res) => {
    if (!localMedia) return sendLanding(req,res);
    const policy = CSP.replace("script-src 'unsafe-inline'", "script-src 'self'")
      .replace("style-src 'unsafe-inline'", "style-src 'self'");
    res.set('Content-Security-Policy', policy).type('html').send(STUDIO);
  });
  for (const file of ['studio.css', 'studio.js']) {
    const body = readFileSync(new URL('./public/' + file, import.meta.url));
    app.get('/' + file, (req, res) => res.type(file).send(body));
  }
  app.get('/docs', sendLanding);
  app.get('/favicon.ico', (req, res) => res.status(204).end());

  app.get('/health', (req, res) => {
    res.status(200).json({
      status: 'ok',
      service: config.serviceName,
      version: config.version,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      timestamp: new Date().toISOString()
    });
  });

  app.get('/ready', (req, res) => {
    const auth = authService ? authService.getStatus() : { configured: true, authMode: 'custom' };
    const ready = Boolean(auth.configured);
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      ready,
      service: config.serviceName,
      version: config.version,
      auth,
      ...(ready ? {} : { hint: 'Set SP_DC to a fresh sp_dc cookie from a logged-in open.spotify.com session.' })
    });
  });

  app.get('/openapi.json', (req, res) => res.json(openApiSpec));

  let apiLimiter = null;
  if (config.rateLimitMax > 0) {
    apiLimiter = createRateLimiter({ windowMs: config.rateLimitWindowMs, max: config.rateLimitMax });
    app.locals.apiLimiter = apiLimiter;
    app.use('/api', apiLimiter);
  }

  if (localMedia) app.use('/api/media', mediaRouter());
  app.use('/api/search', createSearchRouter({ searchService, config }));
  app.use('/api/lyrics', createLyricsRouter({ lyricsService, searchService, config }));

  app.use((req, res) => {
    res.status(404).json({ error: 'Route not found.', code: 'NOT_FOUND', requestId: req.id });
  });

  app.use(createErrorHandler({ logger }));
  return app;
}
