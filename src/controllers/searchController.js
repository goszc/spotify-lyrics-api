import { AppError } from '../lib/errors.js';

/**
 * Validates the shared `q` + `artist` query parameters.
 * Returns { q, artist } or throws an AppError with a stable code.
 */
export function parseQueryText(qRaw, artistRaw) {
  if (qRaw === undefined) {
    throw new AppError(400, 'MISSING_PARAMETER', 'Missing "q" query parameter.');
  }
  if (typeof qRaw !== 'string') {
    throw new AppError(400, 'INVALID_QUERY', 'Query "q" must be a single string.');
  }
  const q = qRaw.trim();
  if (!q) {
    throw new AppError(400, 'INVALID_QUERY', 'Query "q" must not be empty.');
  }
  if (q.length > 200) {
    throw new AppError(400, 'INVALID_QUERY', 'Query "q" is too long (max 200 characters).');
  }

  let artist = '';
  if (artistRaw !== undefined) {
    if (typeof artistRaw !== 'string') {
      throw new AppError(400, 'INVALID_QUERY', 'Parameter "artist" must be a single string.');
    }
    artist = artistRaw.trim();
    if (artist.length > 100) {
      throw new AppError(400, 'INVALID_QUERY', 'Parameter "artist" is too long (max 100 characters).');
    }
  }

  return { q, artist };
}

export function parseLimit(rawLimit, maxLimit) {
  if (rawLimit === undefined || rawLimit === '') return 5;
  if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit.trim())) {
    throw new AppError(400, 'INVALID_LIMIT', `Parameter "limit" must be an integer between 1 and ${maxLimit}.`);
  }
  const limit = Number.parseInt(rawLimit.trim(), 10);
  if (limit < 1 || limit > maxLimit) {
    throw new AppError(400, 'INVALID_LIMIT', `Parameter "limit" must be an integer between 1 and ${maxLimit}.`);
  }
  return limit;
}

export function createSearchController({ searchService, config }) {
  const maxLimit = config?.searchMaxLimit || 20;
  return {
    async search(req, res, next) {
      try {
        if (!searchService) {
          throw new AppError(503, 'SEARCH_UNAVAILABLE', 'Search is not available on this server.');
        }
        const { q, artist } = parseQueryText(req.query.q, req.query.artist);
        const limit = parseLimit(req.query.limit, maxLimit);
        const result = await searchService.search(q, { limit, artist });
        return res.status(200).json(result);
      } catch (error) {
        return next(error);
      }
    }
  };
}
