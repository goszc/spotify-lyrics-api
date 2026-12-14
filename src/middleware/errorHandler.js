import { AppError } from '../lib/errors.js';

export function createErrorHandler({ logger = null } = {}) {
  return function errorHandler(error, req, res, next) {
    if (res.headersSent) return next(error);
    const requestId = req.id;

    if (error instanceof AppError) {
      const meta = { requestId, code: error.code, status: error.status, method: req.method, path: req.path };
      if (error.status >= 500) logger?.error(error.message, meta);
      else logger?.debug(error.message, meta);
      return res.status(error.status).json({
        error: error.expose === false ? 'Request failed.' : error.message,
        code: error.code,
        requestId,
        ...(error.details !== undefined ? { details: error.details } : {})
      });
    }

    if (error?.type === 'entity.parse.failed' || (error instanceof SyntaxError && error?.status === 400)) {
      return res.status(400).json({ error: 'Invalid JSON body.', code: 'INVALID_JSON', requestId });
    }

    if (error?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request body too large.', code: 'PAYLOAD_TOO_LARGE', requestId });
    }

    logger?.error('Unhandled error', { requestId, error: error?.message || String(error) });
    return res.status(500).json({ error: 'Internal server error.', code: 'INTERNAL_ERROR', requestId });
  };
}
