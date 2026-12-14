import { AppError } from '../lib/errors.js';
import { httpGet } from '../lib/http.js';

export const TOKEN_URL = 'https://open.spotify.com/api/token';
export const SERVER_TIME_URL = 'https://open.spotify.com/api/server-time';
const WEB_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';
const TOKEN_REFRESH_SKEW_MS = 60_000;
const DEFAULT_TOKEN_LIFETIME_MS = 30 * 60 * 1000;

export function createAuthService({ config, secretsManager, fetchImpl = fetch, logger = null, now = Date.now }) {
  const cookies = Array.isArray(config.spDcCookies) ? config.spDcCookies : [];
  const invalidUntil = new Map();
  let cookieIndex = 0;
  let cached = null; // { token, expiresAt }
  let overrideExpiresAt = config.accessToken ? (config.accessTokenExpiresAt ?? now() + DEFAULT_TOKEN_LIFETIME_MS) : 0;
  let inflight = null;

  async function fetchServerTime() {
    try {
      const response = await httpGet(SERVER_TIME_URL, {
        timeoutMs: Math.min(config.tokenTimeoutMs || 10_000, 5000),
        fetchImpl,
        headers: {
          'User-Agent': WEB_USER_AGENT,
          Origin: 'https://open.spotify.com/',
          Referer: 'https://open.spotify.com/'
        }
      });
      const seconds = Number(response.data?.serverTime);
      if (response.status === 200 && Number.isFinite(seconds) && seconds > 0) {
        return seconds * 1000;
      }
    } catch (error) {
      logger?.debug('Could not fetch Spotify server time, using local clock', { error: error.message });
    }
    return now();
  }

  async function requestToken(cookie, pair) {
    const url = new URL(TOKEN_URL);
    url.searchParams.set('reason', 'init');
    url.searchParams.set('productType', 'web-player');
    url.searchParams.set('totp', pair.totp);
    url.searchParams.set('totpServer', pair.totpServer);
    url.searchParams.set('totpVer', pair.version);

    return httpGet(url.toString(), {
      timeoutMs: config.tokenTimeoutMs || 10_000,
      fetchImpl,
      headers: {
        'User-Agent': WEB_USER_AGENT,
        Accept: 'application/json',
        'Accept-Language': 'en-US,en;q=0.9',
        'App-Platform': 'WebPlayer',
        Origin: 'https://open.spotify.com/',
        Referer: 'https://open.spotify.com/',
        Cookie: `sp_dc=${cookie}`
      }
    });
  }

  async function tryCookie(cookie) {
    let secretsRefreshed = false;

    for (let attempt = 0; attempt < 2; attempt++) {
      await secretsManager.ensureFresh();
      const serverTime = await fetchServerTime();
      const pair = await secretsManager.generatePair(serverTime);
      const response = await requestToken(cookie, pair);
      const data = response.data;

      if (response.status === 200 && data?.totpVerExpired && !secretsRefreshed) {
        logger?.warn('Spotify reported an expired TOTP secret version, refreshing', { version: pair.version });
        await secretsManager.forceRefresh();
        secretsRefreshed = true;
        continue;
      }

      if (response.status === 400 && !secretsRefreshed) {
        logger?.warn('Token endpoint returned HTTP 400, refreshing TOTP secrets and retrying', { version: pair.version });
        await secretsManager.forceRefresh();
        secretsRefreshed = true;
        continue;
      }

      if (response.status === 200 && data?.accessToken && !data.isAnonymous) {
        const rawExpiry = Number(data.accessTokenExpirationTimestampMs);
        const expiresAt = Number.isFinite(rawExpiry) && rawExpiry > now() ? rawExpiry : now() + DEFAULT_TOKEN_LIFETIME_MS;
        return { ok: true, token: data.accessToken, expiresAt };
      }

      if (response.status === 200 && data?.isAnonymous) {
        return { ok: false, kind: 'invalid_cookie', reason: 'anonymous_token' };
      }

      if (response.status === 401 || response.status === 403) {
        return { ok: false, kind: 'invalid_cookie', reason: `http_${response.status}` };
      }

      if (response.status === 400) {
        const detail = data?.error?.message ? ` (${data.error.message})` : '';
        throw new AppError(502, 'TOKEN_FAILED', `Spotify rejected the token request${detail}. The TOTP secrets or server clock may be out of sync.`);
      }

      const detail = data?.error?.message ? ` (${data.error.message})` : '';
      throw new AppError(502, 'TOKEN_FAILED', `Spotify token endpoint returned HTTP ${response.status}${detail}.`);
    }

    throw new AppError(502, 'TOKEN_FAILED', 'Spotify token request failed after refreshing TOTP secrets.');
  }

  async function acquireToken() {
    if (config.accessToken && now() < overrideExpiresAt) {
      return config.accessToken;
    }

    if (cookies.length === 0) {
      if (config.accessToken) {
        throw new AppError(502, 'ACCESS_TOKEN_EXPIRED', 'SP_ACCESS_TOKEN has expired and no SP_DC cookie is configured. Set SP_DC to a fresh sp_dc cookie.');
      }
      throw new AppError(
        503,
        'SP_DC_MISSING',
        'SP_DC is not configured. Set the SP_DC environment variable to a valid sp_dc cookie from a logged-in open.spotify.com session.'
      );
    }

    const currentTime = now();
    const candidates = [];
    for (let offset = 0; offset < cookies.length; offset++) {
      const index = (cookieIndex + offset) % cookies.length;
      const cookie = cookies[index];
      if ((invalidUntil.get(cookie) ?? 0) > currentTime) continue;
      candidates.push({ index, cookie });
    }

    if (candidates.length === 0) {
      throw new AppError(
        502,
        'SP_DC_INVALID',
        'All configured SP_DC cookies were recently rejected by Spotify. Refresh them with fresh sp_dc cookie(s) and try again.'
      );
    }

    let lastFailure = null;
    for (const candidate of candidates) {
      const result = await tryCookie(candidate.cookie);
      if (result.ok) {
        cookieIndex = candidate.index;
        invalidUntil.delete(candidate.cookie);
        cached = { token: result.token, expiresAt: result.expiresAt };
        return result.token;
      }
      invalidUntil.set(candidate.cookie, now() + (config.cookieCooldownMs ?? 5 * 60 * 1000));
      lastFailure = result;
      logger?.warn('SP_DC cookie rejected by Spotify, trying next one if available', {
        cookieIndex: candidate.index,
        cookieCount: cookies.length,
        reason: result.reason
      });
    }

    throw new AppError(
      502,
      'SP_DC_INVALID',
      'Spotify rejected all configured SP_DC cookies. The cookie is missing, expired or revoked. Log in again at open.spotify.com and update SP_DC with a fresh sp_dc cookie.',
      { cause: lastFailure?.reason ? new Error(`Last failure: ${lastFailure.reason}`) : undefined }
    );
  }

  async function getToken() {
    if (config.accessToken && now() < overrideExpiresAt) {
      return config.accessToken;
    }
    if (cached && now() < cached.expiresAt - TOKEN_REFRESH_SKEW_MS) {
      return cached.token;
    }
    if (!inflight) {
      inflight = acquireToken().finally(() => {
        inflight = null;
      });
    }
    return inflight;
  }

  function invalidateToken({ rotate = false } = {}) {
    cached = null;
    if (config.accessToken && now() < overrideExpiresAt) {
      overrideExpiresAt = 0;
    }
    if (rotate && cookies.length > 1) {
      cookieIndex = (cookieIndex + 1) % cookies.length;
    }
  }

  function getStatus() {
    const currentTime = now();
    const usableCookies = cookies.filter((cookie) => (invalidUntil.get(cookie) ?? 0) <= currentTime).length;
    const overrideActive = Boolean(config.accessToken && currentTime < overrideExpiresAt);
    const tokenActive = Boolean(cached && currentTime < cached.expiresAt - TOKEN_REFRESH_SKEW_MS);
    return {
      configured: overrideActive || usableCookies > 0,
      authMode: overrideActive ? 'access_token' : usableCookies > 0 ? 'sp_dc' : cookies.length > 0 ? 'sp_dc_cooling_down' : 'none',
      cookieCount: cookies.length,
      usableCookies,
      accessTokenOverride: overrideActive,
      tokenCached: tokenActive,
      tokenExpiresInMs: tokenActive ? Math.max(0, cached.expiresAt - currentTime) : 0,
      secrets: secretsManager.snapshot()
    };
  }

  return { getToken, invalidateToken, getStatus };
}
