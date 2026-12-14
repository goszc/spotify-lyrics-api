import { AppError } from '../lib/errors.js';
import { httpGet, httpPost } from '../lib/http.js';
import { DEFAULT_SEARCH_HASHES } from '../config.js';

export const PATHFINDER_URL = 'https://api-partner.spotify.com/pathfinder/v2/query';
export const SPOTIFY_HOME_URL = 'https://open.spotify.com/';
const WEB_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';
const SEARCH_OPERATION = 'searchDesktop';
const SEARCH_CHUNK_NAME = 'xpui-routes-search';

const STOP_WORDS = new Set([
  'the', 'and', 'of', 'for', 'with', 'feat', 'ft', 'de', 'da', 'do', 'das', 'dos', 'e', 'em',
  'no', 'na', 'nos', 'nas', 'um', 'uma', 'a', 'o', 'as', 'os', 'com', 'por', 'para', 'que',
  'seu', 'sua', 'ao', 'aos', 'el', 'la', 'los', 'las', 'y'
]);

/** Accent/case-insensitive text normalization. */
export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extracts meaningful search tokens (drops punctuation, stop words and 1-char tokens). */
export function tokenizeQuery(value) {
  const normalized = normalizeText(value);
  const all = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  const meaningful = all.filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
  return meaningful.length > 0 ? meaningful : all;
}

function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Extracts normalized track candidates from a Pathfinder `searchDesktop` payload.
 * Handles the web player's wrapper shape: tracksV2.items[].item.data
 * (and older/alternative shapes with data or a flat track object).
 */
export function parseSearchPayload(payload) {
  const items = payload?.data?.searchV2?.tracksV2?.items;
  const source = Array.isArray(items) ? items : [];
  const tracks = [];

  for (const wrapper of source) {
    const data = wrapper?.item?.data || wrapper?.data || wrapper?.item || wrapper;
    if (!data || typeof data !== 'object') continue;

    const uri = typeof data.uri === 'string' && data.uri.startsWith('spotify:track:') ? data.uri.split(':')[2] : null;
    const id = typeof data.id === 'string' && /^[A-Za-z0-9]{22}$/.test(data.id) ? data.id : uri;
    if (!id || !/^[A-Za-z0-9]{22}$/.test(id)) continue;

    const name = typeof data.name === 'string' ? data.name : '';
    if (!name) continue;

    const artists = Array.isArray(data.artists?.items)
      ? data.artists.items.map((artist) => artist?.profile?.name).filter((artistName) => typeof artistName === 'string' && artistName.length > 0)
      : [];
    const album = typeof data.albumOfTrack?.name === 'string' ? data.albumOfTrack.name : null;
    const rawDuration = data.duration?.totalMilliseconds;
    const durationMs = Number.isFinite(Number(rawDuration)) ? Number(rawDuration) : null;

    tracks.push({
      id,
      name,
      artists,
      album,
      durationMs,
      url: `https://open.spotify.com/track/${id}`
    });
  }

  return tracks;
}

export function isRelevantTrack(track, tokens) {
  if (!tokens || tokens.length === 0) return true;
  const haystack = normalizeText(`${track.name} ${(track.artists || []).join(' ')} ${track.album || ''}`);
  return tokens.some((token) => haystack.includes(token));
}

export function createSearchService({
  authService,
  config,
  cache = null,
  fetchImpl = fetch,
  logger = null,
  now = Date.now,
  retryDelayMs = 200
} = {}) {
  if (!authService || typeof authService.getToken !== 'function') {
    throw new TypeError('createSearchService requires an authService');
  }

  const staticHashes = Array.isArray(config.searchPersistedHashes) && config.searchPersistedHashes.length > 0
    ? config.searchPersistedHashes
    : DEFAULT_SEARCH_HASHES;
  const maxLimit = config.searchMaxLimit || 20;
  const hashRefreshMs = config.searchHashRefreshMs ?? 5 * 60 * 1000;
  const cacheTtlMs = config.searchCacheTtlMs ?? 5 * 60 * 1000;
  const timeoutMs = config.upstreamTimeoutMs || 15_000;

  let discoveredHash = null;
  let lastDiscoveryAttemptAt = 0;
  let discoveryInflight = null;
  const inflight = new Map();

  function webHeaders(token) {
    const headers = {
      'User-Agent': WEB_USER_AGENT,
      Accept: 'application/json',
      'App-Platform': 'WebPlayer',
      Origin: 'https://open.spotify.com',
      Referer: 'https://open.spotify.com/'
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  function hashCandidates() {
    return [...new Set([discoveredHash, ...staticHashes].filter(Boolean))];
  }

  /**
   * Reads the live web player bundle to find the current persisted-query hash
   * for `searchDesktop`. Used when every known hash is rejected by Spotify.
   */
  async function discoverHash() {
    if (discoveryInflight) return discoveryInflight;
    discoveryInflight = (async () => {
      lastDiscoveryAttemptAt = now();
      try {
        const home = await httpGet(SPOTIFY_HOME_URL, {
          timeoutMs: Math.min(timeoutMs, 10_000),
          fetchImpl,
          headers: { 'User-Agent': WEB_USER_AGENT, Accept: 'text/html' }
        });
        const mainUrl = String(home.text || '').match(/https:\/\/open\.spotifycdn\.com\/cdn\/build\/web-player\/web-player\.[0-9a-f]+\.js/)?.[0];
        if (!mainUrl) throw new Error('web-player bundle URL not found in homepage');

        const bundle = await httpGet(mainUrl, {
          timeoutMs: Math.min(timeoutMs, 15_000),
          fetchImpl,
          headers: { 'User-Agent': WEB_USER_AGENT, Referer: SPOTIFY_HOME_URL }
        });
        if (bundle.status !== 200) throw new Error(`web-player bundle returned HTTP ${bundle.status}`);

        const bundleJs = String(bundle.text || '');
        const chunkId = bundleJs.match(new RegExp(`(\\d+)\\s*:\\s*"${SEARCH_CHUNK_NAME}"`))?.[1];
        if (!chunkId) throw new Error('search chunk id not found in web-player bundle');

        const chunkHashes = [...bundleJs.matchAll(new RegExp(`(?:^|[,{])${chunkId}:"([0-9a-f]{8})"`, 'g'))]
          .map((match) => match[1])
          .slice(0, 4);
        for (const chunkHash of [...new Set(chunkHashes)]) {
          const chunkUrl = `https://open.spotifycdn.com/cdn/build/web-player/${SEARCH_CHUNK_NAME}.${chunkHash}.js`;
          const chunk = await httpGet(chunkUrl, {
            timeoutMs: Math.min(timeoutMs, 15_000),
            fetchImpl,
            headers: { 'User-Agent': WEB_USER_AGENT, Referer: SPOTIFY_HOME_URL }
          });
          if (chunk.status !== 200) continue;
          const hash = String(chunk.text || '').match(/"searchDesktop","query","([a-f0-9]{64})"/)?.[1];
          if (hash) {
            discoveredHash = hash;
            logger?.info('Discovered current Spotify search hash', { hash });
            return discoveredHash;
          }
        }
        throw new Error('searchDesktop hash not found in search chunk');
      } catch (error) {
        logger?.warn('Could not discover Spotify search hash', { error: error.message });
        return null;
      } finally {
        discoveryInflight = null;
      }
    })();
    return discoveryInflight;
  }

  async function requestSearch(term, limit, hash, token) {
    const variables = {
      searchTerm: term,
      offset: 0,
      limit,
      numberOfTopResults: 5,
      includeAudiobooks: false,
      includeArtistHasConcertsField: false,
      includePreReleases: true,
      includeAlbumPreReleases: false,
      includeAuthors: false,
      includeEpisodeContentRatingsV2: true,
      isPrefix: null,
      sectionFilters: ['GENERIC']
    };
    const body = JSON.stringify({
      operationName: SEARCH_OPERATION,
      variables,
      extensions: { persistedQuery: { version: 1, sha256Hash: hash } }
    });
    return httpPost(PATHFINDER_URL, {
      timeoutMs,
      fetchImpl,
      body,
      headers: { ...webHeaders(token), 'Content-Type': 'application/json' }
    });
  }

  async function searchCore(term, limit) {
    let token = await authService.getToken();
    let authRetried = false;
    let transientRetried = false;
    let discoveryTried = false;
    const tried = new Set();
    const queue = hashCandidates();
    const attemptedHashes = [];

    while (queue.length > 0 || !discoveryTried) {
      if (queue.length === 0) {
        discoveryTried = true;
        const cooldownActive = lastDiscoveryAttemptAt > 0 && now() - lastDiscoveryAttemptAt < hashRefreshMs;
        if (!cooldownActive) {
          const freshHash = await discoverHash();
          if (freshHash && !tried.has(freshHash)) {
            queue.push(freshHash);
            continue;
          }
        }
        break;
      }

      const hash = queue.shift();
      if (tried.has(hash)) continue;
      tried.add(hash);
      attemptedHashes.push(hash.slice(0, 8));

      let response;
      try {
        response = await requestSearch(term, limit, hash, token);
      } catch (error) {
        if (!transientRetried) {
          transientRetried = true;
          tried.delete(hash);
          queue.unshift(hash);
          if (retryDelayMs > 0) await delay(retryDelayMs);
          continue;
        }
        throw new AppError(502, 'SEARCH_UPSTREAM_ERROR', `Spotify search request failed: ${error.message}`, { cause: error });
      }

      if (response.status === 200) {
        const data = response.data;
        if (data?.data?.searchV2) return parseSearchPayload(data);
        const gqlMessage = Array.isArray(data?.errors) ? String(data.errors[0]?.message || '') : '';
        if (gqlMessage === '' || /persisted|hash|query|not found/i.test(gqlMessage)) {
          logger?.debug('Search hash rejected by GraphQL response', { hash: hash.slice(0, 8), gqlMessage });
          continue;
        }
        throw new AppError(502, 'SEARCH_UPSTREAM_ERROR', `Spotify search returned an error: ${gqlMessage}`);
      }

      if (response.status === 412) {
        logger?.debug('Search hash outdated (HTTP 412)', { hash: hash.slice(0, 8) });
        continue;
      }

      if (response.status === 401 || response.status === 403) {
        if (!authRetried) {
          authRetried = true;
          authService.invalidateToken({ rotate: true });
          token = await authService.getToken();
          tried.delete(hash);
          queue.unshift(hash);
          continue;
        }
        throw new AppError(502, 'SEARCH_AUTH_FAILED', 'Spotify rejected the access token while searching. Check SP_DC.');
      }

      if (response.status === 429 || response.status >= 500) {
        if (!transientRetried) {
          transientRetried = true;
          tried.delete(hash);
          queue.unshift(hash);
          if (retryDelayMs > 0) await delay(retryDelayMs);
          continue;
        }
        throw new AppError(502, 'SEARCH_UPSTREAM_ERROR', `Spotify search service returned HTTP ${response.status}.`);
      }

      if (response.status === 400) {
        const message = Array.isArray(response.data?.errors) ? String(response.data.errors[0]?.message || '') : '';
        if (message === '' || /persisted|hash|query/i.test(message)) continue;
        throw new AppError(502, 'SEARCH_UPSTREAM_ERROR', `Spotify rejected the search request (HTTP 400: ${message}).`);
      }

      throw new AppError(502, 'SEARCH_UPSTREAM_ERROR', `Spotify search service returned an unexpected HTTP ${response.status}.`);
    }

    logger?.warn('Spotify search failed for all known hashes', { attemptedHashes });
    throw new AppError(502, 'SEARCH_UPSTREAM_ERROR', 'Spotify search is temporarily unavailable: the persisted-query hash is outdated and could not be refreshed.');
  }

  /**
   * Searches Spotify tracks by free text (and optional artist name).
   * Returns { query, resolvedQuery, tracks } with relevance-filtered tracks.
   */
  async function search(query, { limit = 5, artist = '' } = {}) {
    const cleanQuery = String(query ?? '').trim();
    const cleanArtist = String(artist ?? '').trim();
    const parsedLimit = Number.parseInt(limit, 10);
    const safeLimit = Math.min(Math.max(Number.isFinite(parsedLimit) ? parsedLimit : 5, 1), maxLimit);
    const term = [cleanQuery, cleanArtist].filter(Boolean).join(' ');
    const cacheKey = `${normalizeText(term)}|${safeLimit}`;

    if (cache) {
      const hit = cache.get(cacheKey);
      if (hit !== undefined) {
        logger?.debug('Search cache hit', { query: cleanQuery, artist: cleanArtist });
        return hit;
      }
    }
    if (inflight.has(cacheKey)) return inflight.get(cacheKey);

    const promise = (async () => {
      const startedAt = now();
      const rawTracks = await searchCore(term, safeLimit);
      const tokens = tokenizeQuery(term);
      const tracks = rawTracks.filter((track) => isRelevantTrack(track, tokens));
      const result = { query: cleanQuery, resolvedQuery: term, tracks };
      if (cache) cache.set(cacheKey, result, cacheTtlMs);
      logger?.debug('Search completed', { query: cleanQuery, artist: cleanArtist, results: tracks.length, durationMs: now() - startedAt });
      return result;
    })().finally(() => {
      inflight.delete(cacheKey);
    });

    inflight.set(cacheKey, promise);
    return promise;
  }

  function getState() {
    return {
      hashes: hashCandidates(),
      discoveredHash,
      lastDiscoveryAttemptAt: lastDiscoveryAttemptAt || null
    };
  }

  return { search, getState };
}
