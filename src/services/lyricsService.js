import { AppError } from '../lib/errors.js';
import { httpGet } from '../lib/http.js';

const LYRICS_BASE_URL = 'https://spclient.wg.spotify.com/color-lyrics/v2/track';
const LYRICS_USER_AGENT = 'Spotify/9.0.34.593 iOS/18.4 (iPhone15,3)';
const RETRYABLE_CODES = new Set(['LYRICS_UPSTREAM_ERROR', 'UPSTREAM_UNREACHABLE', 'UPSTREAM_TIMEOUT']);

export function createLyricsService({
  authService,
  cache = null,
  fetchImpl = fetch,
  logger = null,
  upstreamTimeoutMs = 15_000,
  cacheTtlMs = 10 * 60 * 1000
} = {}) {
  if (!authService || typeof authService.getToken !== 'function') {
    throw new TypeError('createLyricsService requires an authService');
  }
  const inflight = new Map();

  async function fetchOnce(trackId, allowAuthRetry = true) {
    const token = await authService.getToken();
    const url = `${LYRICS_BASE_URL}/${encodeURIComponent(trackId)}?format=json&market=from_token`;
    const response = await httpGet(url, {
      timeoutMs: upstreamTimeoutMs,
      fetchImpl,
      headers: {
        Accept: 'application/json',
        'Accept-Language': 'en',
        'User-Agent': LYRICS_USER_AGENT,
        Authorization: `Bearer ${token}`,
        'app-platform': 'WebPlayer'
      }
    });

    if (response.status === 200) {
      const data = response.data;
      if (!data || !data.lyrics || !Array.isArray(data.lyrics.lines)) {
        throw new AppError(502, 'INVALID_UPSTREAM_RESPONSE', 'Spotify returned an unexpected lyrics payload.');
      }
      return data;
    }

    if (response.status === 404) {
      throw new AppError(404, 'LYRICS_NOT_FOUND', 'Lyrics for this track are not available on Spotify.');
    }

    if (response.status === 400 || response.status === 401 || response.status === 403) {
      authService.invalidateToken({ rotate: true });
      if (allowAuthRetry) {
        return fetchOnce(trackId, false);
      }
      if (response.status === 400) {
        throw new AppError(
          502,
          'LYRICS_REQUEST_REJECTED',
          'Spotify rejected the lyrics request (HTTP 400). The access token probably has no logged-in session; check SP_DC.'
        );
      }
      throw new AppError(
        502,
        'TOKEN_REJECTED',
        `Spotify rejected the access token while fetching lyrics (HTTP ${response.status}). Check SP_DC.`
      );
    }

    if (response.status === 429 || response.status >= 500) {
      throw new AppError(502, 'LYRICS_UPSTREAM_ERROR', `Spotify lyrics service returned HTTP ${response.status}.`);
    }

    throw new AppError(502, 'LYRICS_UPSTREAM_ERROR', `Spotify lyrics service returned an unexpected HTTP ${response.status}.`);
  }

  async function loadLyrics(trackId) {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const data = await fetchOnce(trackId);
        if (cache) cache.set(trackId, data, cacheTtlMs);
        return data;
      } catch (error) {
        lastError = error;
        const retryable = error instanceof AppError && RETRYABLE_CODES.has(error.code);
        if (!retryable || attempt === 1) throw error;
        logger?.warn('Retrying lyrics fetch after transient error', { trackId, code: error.code });
      }
    }
    throw lastError;
  }

  async function getLyrics(trackId) {
    if (cache) {
      const hit = cache.get(trackId);
      if (hit !== undefined) {
        logger?.debug('Lyrics cache hit', { trackId });
        return hit;
      }
    }

    if (inflight.has(trackId)) {
      return inflight.get(trackId);
    }

    const promise = loadLyrics(trackId).finally(() => {
      inflight.delete(trackId);
    });
    inflight.set(trackId, promise);
    return promise;
  }

  return { getLyrics };
}
