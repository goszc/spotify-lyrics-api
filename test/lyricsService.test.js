import test from 'node:test';
import assert from 'node:assert/strict';
import { createLyricsService } from '../src/services/lyricsService.js';
import { createTtlCache } from '../src/lib/cache.js';
import { AppError } from '../src/lib/errors.js';
import { TRACK_ID, SAMPLE_LYRICS_RESPONSE, createFetchMock, jsonResponse } from '../test-utils/helpers.js';

function fakeAuth(token = 'tok') {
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

const LYRICS_URL_PREFIX = 'https://spclient.wg.spotify.com/color-lyrics/v2/track/';

test('lyrics: fetches lyrics with bearer token, caches the result and sends correct headers', async () => {
  const auth = fakeAuth('my-token');
  const cache = createTtlCache({ ttlMs: 60_000 });
  const fetchImpl = createFetchMock(() => jsonResponse(200, SAMPLE_LYRICS_RESPONSE));
  const service = createLyricsService({ authService: auth, cache, fetchImpl });

  const first = await service.getLyrics(TRACK_ID);
  assert.deepEqual(first, SAMPLE_LYRICS_RESPONSE);
  const second = await service.getLyrics(TRACK_ID);
  assert.equal(second, first);
  assert.equal(fetchImpl.calls.length, 1);

  const call = fetchImpl.calls[0];
  assert.equal(call.url, `${LYRICS_URL_PREFIX}${TRACK_ID}?format=json&market=from_token`);
  assert.equal(call.headers.Authorization, 'Bearer my-token');
  assert.equal(call.headers['app-platform'], 'WebPlayer');
  assert.equal(call.headers.Accept, 'application/json');
  assert.equal(auth.calls.getToken, 1);
  assert.equal(cache.stats().hits, 1);
});

test('lyrics: coalesces concurrent requests for the same track', async () => {
  const auth = fakeAuth();
  const cache = createTtlCache({ ttlMs: 60_000 });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const fetchImpl = createFetchMock(() => gate.then(() => jsonResponse(200, SAMPLE_LYRICS_RESPONSE)));
  const service = createLyricsService({ authService: auth, cache, fetchImpl });

  const first = service.getLyrics(TRACK_ID);
  const second = service.getLyrics(TRACK_ID);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetchImpl.calls.length, 1);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a, b);
  assert.equal(fetchImpl.calls.length, 1);
});

test('lyrics: maps HTTP 404 to LYRICS_NOT_FOUND without retrying or caching', async () => {
  const auth = fakeAuth();
  const cache = createTtlCache({ ttlMs: 60_000 });
  const fetchImpl = createFetchMock(() => jsonResponse(404, ''));
  const service = createLyricsService({ authService: auth, cache, fetchImpl });

  await assert.rejects(service.getLyrics(TRACK_ID), (error) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'LYRICS_NOT_FOUND');
    assert.equal(error.status, 404);
    return true;
  });
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(cache.stats().size, 0);
  assert.equal(auth.calls.invalidations.length, 0);
});

test('lyrics: invalidates token, rotates cookie and retries once on HTTP 401', async () => {
  const auth = fakeAuth();
  const cache = createTtlCache({ ttlMs: 60_000 });
  let attempt = 0;
  const fetchImpl = createFetchMock(() => {
    attempt++;
    if (attempt === 1) return jsonResponse(401, 'unauthorized');
    return jsonResponse(200, SAMPLE_LYRICS_RESPONSE);
  });
  const service = createLyricsService({ authService: auth, cache, fetchImpl });

  const result = await service.getLyrics(TRACK_ID);
  assert.deepEqual(result, SAMPLE_LYRICS_RESPONSE);
  assert.deepEqual(auth.calls.invalidations, [{ rotate: true }]);
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(auth.calls.getToken, 2);
});

test('lyrics: maps a persistent HTTP 400 to LYRICS_REQUEST_REJECTED', async () => {
  const auth = fakeAuth();
  const fetchImpl = createFetchMock(() => jsonResponse(400, ''));
  const service = createLyricsService({ authService: auth, cache: null, fetchImpl });

  await assert.rejects(service.getLyrics(TRACK_ID), (error) => {
    assert.equal(error.code, 'LYRICS_REQUEST_REJECTED');
    assert.equal(error.status, 502);
    return true;
  });
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(auth.calls.invalidations.length, 2);
});

test('lyrics: maps a persistent HTTP 403 to TOKEN_REJECTED', async () => {
  const auth = fakeAuth();
  const fetchImpl = createFetchMock(() => jsonResponse(403, ''));
  const service = createLyricsService({ authService: auth, cache: null, fetchImpl });

  await assert.rejects(service.getLyrics(TRACK_ID), (error) => error.code === 'TOKEN_REJECTED' && error.status === 502);
  assert.equal(fetchImpl.calls.length, 2);
});

test('lyrics: retries once on transient 5xx/network errors', async () => {
  const auth = fakeAuth();
  const cache = createTtlCache({ ttlMs: 60_000 });
  let attempt = 0;
  const fetchImpl = createFetchMock(() => {
    attempt++;
    if (attempt === 1) return jsonResponse(503, 'unavailable');
    return jsonResponse(200, SAMPLE_LYRICS_RESPONSE);
  });
  const service = createLyricsService({ authService: auth, cache, fetchImpl });

  const result = await service.getLyrics(TRACK_ID);
  assert.deepEqual(result, SAMPLE_LYRICS_RESPONSE);
  assert.equal(fetchImpl.calls.length, 2);

  // Persistent 5xx fails after two attempts
  const failingFetch = createFetchMock(() => jsonResponse(500, 'boom'));
  const failingService = createLyricsService({ authService: auth, cache: null, fetchImpl: failingFetch });
  await assert.rejects(failingService.getLyrics(TRACK_ID), (error) => error.code === 'LYRICS_UPSTREAM_ERROR' && error.status === 502);
  assert.equal(failingFetch.calls.length, 2);

  // Network errors are wrapped and retried
  const networkFetch = createFetchMock(() => {
    throw new TypeError('fetch failed');
  });
  const networkService = createLyricsService({ authService: auth, cache: null, fetchImpl: networkFetch });
  await assert.rejects(networkService.getLyrics(TRACK_ID), (error) => error.code === 'UPSTREAM_UNREACHABLE' && error.status === 502);
  assert.equal(networkFetch.calls.length, 2);
});

test('lyrics: rejects unexpected upstream payloads', async () => {
  const auth = fakeAuth();
  const fetchImpl = createFetchMock(() => jsonResponse(200, { unexpected: true }));
  const service = createLyricsService({ authService: auth, cache: null, fetchImpl });

  await assert.rejects(service.getLyrics(TRACK_ID), (error) => error.code === 'INVALID_UPSTREAM_RESPONSE' && error.status === 502);
  assert.equal(fetchImpl.calls.length, 1);
});

test('lyrics: does not cache failures', async () => {
  const auth = fakeAuth();
  const cache = createTtlCache({ ttlMs: 60_000 });
  let attempt = 0;
  const fetchImpl = createFetchMock(() => {
    attempt++;
    if (attempt === 1) return jsonResponse(404, '');
    return jsonResponse(200, SAMPLE_LYRICS_RESPONSE);
  });
  const service = createLyricsService({ authService: auth, cache, fetchImpl });

  await assert.rejects(service.getLyrics(TRACK_ID), (error) => error.code === 'LYRICS_NOT_FOUND');
  const result = await service.getLyrics(TRACK_ID);
  assert.deepEqual(result, SAMPLE_LYRICS_RESPONSE);
  assert.equal(cache.stats().size, 1);
});
