import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSearchService,
  normalizeText,
  tokenizeQuery,
  parseSearchPayload,
  isRelevantTrack,
  PATHFINDER_URL,
  SPOTIFY_HOME_URL
} from '../src/services/searchService.js';
import { createTtlCache } from '../src/lib/cache.js';
import {
  TRACK_ID,
  SAMPLE_SEARCH_TRACKS,
  buildSearchPayload,
  makeConfig,
  createFetchMock,
  jsonResponse,
  textResponse
} from '../test-utils/helpers.js';

const MAIN_BUNDLE = 'https://open.spotifycdn.com/cdn/build/web-player/web-player.29ed0e28.js';
const CHUNK_CSS = 'https://open.spotifycdn.com/cdn/build/web-player/xpui-routes-search.1ddad98b.js';
const CHUNK_JS = 'https://open.spotifycdn.com/cdn/build/web-player/xpui-routes-search.3b73b3ec.js';
const DISCOVERED_HASH = 'dd4baf2c2759133c5422531bda654eadd8363589991778e0496abb8b9d9a40bc';

function fakeAuth(token = 'search-token') {
  const calls = { getToken: 0, invalidations: [] };
  return {
    calls,
    async getToken() {
      calls.getToken++;
      return token;
    },
    invalidateToken(options) {
      calls.invalidations.push(options);
    }
  };
}

function discoveryHandler() {
  return (call) => {
    if (call.url === SPOTIFY_HOME_URL) {
      return textResponse(200, `<script src="${MAIN_BUNDLE}"></script>`, 'text/html');
    }
    if (call.url === MAIN_BUNDLE) {
      return textResponse(200, 'var a={4406:"xpui-routes-search",1:"x"};var b={4406:"1ddad98b",4406:"3b73b3ec"};');
    }
    if (call.url === CHUNK_CSS) return jsonResponse(404, 'not found');
    if (call.url === CHUNK_JS) {
      return textResponse(200, 'x=new P.l("searchDesktop","query","' + DISCOVERED_HASH + '",null)');
    }
    return null;
  };
}

test('normalizeText and tokenizeQuery handle accents, stop words and punctuation', () => {
  assert.equal(normalizeText('  Diário de um Detento  '), 'diario de um detento');
  assert.equal(normalizeText(null), '');
  assert.deepEqual(tokenizeQuery("Diário de um Detento Racionais MC's"), ['diario', 'detento', 'racionais', 'mc']);
  assert.deepEqual(tokenizeQuery('Evidências Chitãozinho & Xororó'), ['evidencias', 'chitaozinho', 'xororo']);
  assert.deepEqual(tokenizeQuery('a de o'), ['a', 'de', 'o']);
});

test('parseSearchPayload handles wrapper shapes and skips invalid items', () => {
  const payload = buildSearchPayload(SAMPLE_SEARCH_TRACKS);
  payload.data.searchV2.tracksV2.items.push(
    { item: { data: { id: 'short', name: 'Invalid' } } },
    { item: { data: { id: '3jhqpJK154neWpSjMRvQwa', name: 'Flat' } } }
  );
  const tracks = parseSearchPayload(payload);
  assert.equal(tracks.length, 3);
  assert.deepEqual(tracks[0], SAMPLE_SEARCH_TRACKS[0]);
  assert.equal(tracks[1].name, 'Diario de um Detento - Ao Vivo');
  assert.equal(tracks[1].durationMs, 198786);
  assert.equal(tracks[2].id, '3jhqpJK154neWpSjMRvQwa');
  assert.deepEqual(tracks[2].artists, []);
  assert.equal(tracks[2].album, null);

  assert.deepEqual(parseSearchPayload({}), []);
  assert.deepEqual(parseSearchPayload(null), []);
  assert.deepEqual(parseSearchPayload({ data: { searchV2: { tracksV2: { items: null } } } }), []);
});

test('isRelevantTrack matches any meaningful token in title, artists or album', () => {
  const track = SAMPLE_SEARCH_TRACKS[0];
  assert.equal(isRelevantTrack(track, ['detento']), true);
  assert.equal(isRelevantTrack(track, ['diario']), true);
  assert.equal(isRelevantTrack(track, ['racionais']), true);
  assert.equal(isRelevantTrack(track, ['sistema', 'inexistente']), false);
  assert.equal(isRelevantTrack(track, []), true);
});

test('search: calls pathfinder with the bearer token, filters irrelevant results and caches', async () => {
  const auth = fakeAuth('my-token');
  const cache = createTtlCache({ ttlMs: 60_000 });
  const payload = buildSearchPayload([
    ...SAMPLE_SEARCH_TRACKS,
    { id: '3jhqpJK154neWpSjMRvQwa', name: 'Unrelated Song', artists: ['Other'], album: 'Other', durationMs: 1000 }
  ]);
  const fetchImpl = createFetchMock(() => jsonResponse(200, payload));
  const service = createSearchService({ authService: auth, config: makeConfig({}), cache, fetchImpl, retryDelayMs: 0 });

  const result = await service.search('Diário de um Detento', { artist: "Racionais MC's", limit: 5 });
  assert.equal(result.query, 'Diário de um Detento');
  assert.equal(result.resolvedQuery, "Diário de um Detento Racionais MC's");
  assert.equal(result.tracks.length, 2);
  assert.equal(result.tracks[0].id, TRACK_ID);

  const call = fetchImpl.calls[0];
  assert.equal(call.url, PATHFINDER_URL);
  assert.equal(call.method, 'POST');
  assert.equal(call.headers.Authorization, 'Bearer my-token');
  assert.equal(call.headers['App-Platform'], 'WebPlayer');
  assert.equal(call.headers['Content-Type'], 'application/json');
  const body = JSON.parse(call.body);
  assert.equal(body.operationName, 'searchDesktop');
  assert.equal(body.variables.searchTerm, "Diário de um Detento Racionais MC's");
  assert.equal(body.variables.limit, 5);
  assert.equal(body.extensions.persistedQuery.version, 1);
  assert.match(body.extensions.persistedQuery.sha256Hash, /^[a-f0-9]{64}$/);

  // Cached: second call does not hit the network
  const second = await service.search('Diário de um Detento', { artist: "Racionais MC's", limit: 5 });
  assert.deepEqual(second, result);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(cache.stats().hits, 1);
});

test('search: clamps limit, returns empty when nothing relevant is found and does not leak unrelated tracks', async () => {
  const auth = fakeAuth();
  const fetchImpl = createFetchMock(() =>
    jsonResponse(
      200,
      buildSearchPayload([
        { id: '3jhqpJK154neWpSjMRvQwa', name: 'Completely Different', artists: ['Nobody'], album: 'Elsewhere', durationMs: 1000 }
      ])
    )
  );
  const service = createSearchService({ authService: auth, config: makeConfig({ SEARCH_MAX_LIMIT: '10' }), fetchImpl, retryDelayMs: 0 });

  const result = await service.search('zzzzzz qqqqqq', { limit: 999 });
  assert.deepEqual(result.tracks, []);
  const body = JSON.parse(fetchImpl.calls[0].body);
  assert.equal(body.variables.limit, 10);

  const clampedLow = await service.search('  Outra   Busca  ', { limit: 0 });
  assert.equal(JSON.parse(fetchImpl.calls[1].body).variables.limit, 1);
  assert.equal(clampedLow.resolvedQuery, 'Outra   Busca');
});

test('search: falls back to the next persisted hash on HTTP 412 and GraphQL errors', async () => {
  const auth = fakeAuth();
  let attempt = 0;
  const fetchImpl = createFetchMock(() => {
    attempt++;
    if (attempt === 1) return jsonResponse(412, '');
    if (attempt === 2) {
      return jsonResponse(200, { errors: [{ message: 'PersistedQueryNotFound' }], data: null });
    }
    return jsonResponse(200, buildSearchPayload(SAMPLE_SEARCH_TRACKS));
  });
  const config = makeConfig({ SEARCH_PERSISTED_HASHES: `${'a'.repeat(64)},${'b'.repeat(64)},${'c'.repeat(64)}` });
  const service = createSearchService({ authService: auth, config, fetchImpl, retryDelayMs: 0 });

  const result = await service.search('Diário de um Detento');
  assert.equal(result.tracks[0].id, TRACK_ID);
  assert.equal(fetchImpl.calls.length, 3);
  assert.deepEqual(
    fetchImpl.calls.map((call) => JSON.parse(call.body).extensions.persistedQuery.sha256Hash),
    ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)]
  );
});

test('search: discovers the current hash from the web player bundle when all known hashes fail', async () => {
  const auth = fakeAuth();
  let currentHash = null;
  const fetchImpl = createFetchMock((call, index) => {
    if (call.url === PATHFINDER_URL) {
      const hash = JSON.parse(call.body).extensions.persistedQuery.sha256Hash;
      if (hash === DISCOVERED_HASH) {
        currentHash = hash;
        return jsonResponse(200, buildSearchPayload(SAMPLE_SEARCH_TRACKS));
      }
      return jsonResponse(412, '');
    }
    return discoveryHandler()(call, index);
  });
  // Only a stale static hash is known; the current one must come from discovery
  const config = makeConfig({ SEARCH_PERSISTED_HASHES: 'a'.repeat(64) });
  const service = createSearchService({ authService: auth, config, fetchImpl, retryDelayMs: 0 });

  const result = await service.search('Diário de um Detento');
  assert.equal(result.tracks[0].id, TRACK_ID);
  assert.equal(currentHash, DISCOVERED_HASH);
  const state = service.getState();
  assert.equal(state.discoveredHash, DISCOVERED_HASH);
  assert.equal(state.hashes[0], DISCOVERED_HASH);

  const urls = fetchImpl.calls.map((call) => call.url);
  assert.deepEqual(urls.slice(0, 5), [PATHFINDER_URL, SPOTIFY_HOME_URL, MAIN_BUNDLE, CHUNK_CSS, CHUNK_JS]);
  assert.equal(urls[5], PATHFINDER_URL);
  const lastBody = JSON.parse(fetchImpl.calls[5].body);
  assert.equal(lastBody.extensions.persistedQuery.sha256Hash, DISCOVERED_HASH);

  // Next search uses the discovered hash first and skips discovery
  const callsBefore = fetchImpl.calls.length;
  await service.search('Outra busca');
  assert.equal(fetchImpl.calls[callsBefore].url, PATHFINDER_URL);
  assert.equal(JSON.parse(fetchImpl.calls[callsBefore].body).extensions.persistedQuery.sha256Hash, DISCOVERED_HASH);
});

test('search: invalidates token and retries once on HTTP 401/403', async () => {
  const auth = fakeAuth();
  let attempt = 0;
  const fetchImpl = createFetchMock(() => {
    attempt++;
    if (attempt === 1) return jsonResponse(401, '');
    return jsonResponse(200, buildSearchPayload(SAMPLE_SEARCH_TRACKS));
  });
  const service = createSearchService({ authService: auth, config: makeConfig({}), fetchImpl, retryDelayMs: 0 });

  const result = await service.search('Diário de um Detento');
  assert.equal(result.tracks.length, 2);
  assert.deepEqual(auth.calls.invalidations, [{ rotate: true }]);
  assert.equal(auth.calls.getToken, 2);

  const alwaysUnauthorized = createFetchMock(() => jsonResponse(403, ''));
  const failing = createSearchService({ authService: auth, config: makeConfig({}), fetchImpl: alwaysUnauthorized, retryDelayMs: 0 });
  await assert.rejects(failing.search('Diário de um Detento'), (error) => error.code === 'SEARCH_AUTH_FAILED' && error.status === 502);
  assert.equal(alwaysUnauthorized.calls.length, 2);
});

test('search: retries transient 5xx/network errors once, then fails with SEARCH_UPSTREAM_ERROR', async () => {
  const auth = fakeAuth();
  const cache = createTtlCache({ ttlMs: 60_000 });
  let attempt = 0;
  const flaky = createFetchMock(() => {
    attempt++;
    if (attempt === 1) return jsonResponse(503, 'unavailable');
    return jsonResponse(200, buildSearchPayload(SAMPLE_SEARCH_TRACKS));
  });
  const service = createSearchService({ authService: auth, config: makeConfig({}), cache, fetchImpl: flaky, retryDelayMs: 0 });
  const result = await service.search('Diário de um Detento');
  assert.equal(result.tracks[0].id, TRACK_ID);
  assert.equal(flaky.calls.length, 2);

  const down = createFetchMock(() => jsonResponse(500, 'down'));
  const failing = createSearchService({ authService: auth, config: makeConfig({}), fetchImpl: down, retryDelayMs: 0 });
  await assert.rejects(failing.search('Diário de um Detento'), (error) => error.code === 'SEARCH_UPSTREAM_ERROR' && error.status === 502);
  assert.equal(down.calls.length, 2);

  const network = createFetchMock(() => {
    throw new TypeError('fetch failed');
  });
  const failingNetwork = createSearchService({ authService: auth, config: makeConfig({}), fetchImpl: network, retryDelayMs: 0 });
  await assert.rejects(failingNetwork.search('Diário de um Detento'), (error) => error.code === 'SEARCH_UPSTREAM_ERROR');
  assert.equal(network.calls.length, 2);
});

test('search: fails cleanly when hashes are outdated and discovery cannot find a new one, respecting discovery cooldown', async () => {
  const auth = fakeAuth();
  let currentTime = 1_000_000;
  const fetchImpl = createFetchMock((call, index) => {
    if (call.url === PATHFINDER_URL) return jsonResponse(412, '');
    if (call.url === SPOTIFY_HOME_URL) return textResponse(500, 'down', 'text/html');
    return discoveryHandler()(call, index);
  });
  const config = makeConfig({ SEARCH_PERSISTED_HASHES: 'a'.repeat(64), SEARCH_HASH_REFRESH_MS: '300000' });
  const service = createSearchService({ authService: auth, config, fetchImpl, now: () => currentTime, retryDelayMs: 0 });

  await assert.rejects(service.search('Diário de um Detento'), (error) => error.code === 'SEARCH_UPSTREAM_ERROR');
  const callsAfterFirst = fetchImpl.calls.length;
  assert.equal(callsAfterFirst, 2); // one pathfinder + one discovery attempt

  // Within the cooldown: no new discovery request
  currentTime += 1000;
  await assert.rejects(service.search('Outra busca'), (error) => error.code === 'SEARCH_UPSTREAM_ERROR');
  assert.equal(fetchImpl.calls.length, callsAfterFirst + 1);

  // After the cooldown: discovery is attempted again
  currentTime += 400_000;
  await assert.rejects(service.search('Terceira busca'), (error) => error.code === 'SEARCH_UPSTREAM_ERROR');
  assert.equal(fetchImpl.calls.length, callsAfterFirst + 3);
});

test('search: coalesces concurrent identical searches (single-flight)', async () => {
  const auth = fakeAuth();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const fetchImpl = createFetchMock(() => gate.then(() => jsonResponse(200, buildSearchPayload(SAMPLE_SEARCH_TRACKS))));
  const service = createSearchService({ authService: auth, config: makeConfig({}), fetchImpl, retryDelayMs: 0 });

  const first = service.search('Diário de um Detento');
  const second = service.search('Diário de um Detento');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetchImpl.calls.length, 1);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a, b);
  assert.equal(fetchImpl.calls.length, 1);
});
