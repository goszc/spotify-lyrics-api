import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, parseCookies, DEFAULT_SECRETS_URLS, DEFAULT_SEARCH_HASHES } from '../src/config.js';

test('loadConfig applies sensible defaults', () => {
  const config = loadConfig({});
  assert.equal(config.port, 3000);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.corsOrigin, '*');
  assert.equal(config.trustProxy, false);
  assert.equal(config.cacheTtlMs, 600_000);
  assert.equal(config.cacheMaxEntries, 500);
  assert.equal(config.rateLimitWindowMs, 60_000);
  assert.equal(config.rateLimitMax, 120);
  assert.equal(config.upstreamTimeoutMs, 15_000);
  assert.equal(config.tokenTimeoutMs, 10_000);
  assert.equal(config.searchCacheTtlMs, 300_000);
  assert.equal(config.searchMaxLimit, 20);
  assert.deepEqual(config.searchPersistedHashes, DEFAULT_SEARCH_HASHES);
  assert.equal(config.searchPersistedHashes.length, 3);
  for (const hash of config.searchPersistedHashes) assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(config.searchHashRefreshMs, 300_000);
  assert.equal(config.searchLyricsAttempts, 3);
  assert.deepEqual(config.spDcCookies, []);
  assert.equal(config.accessToken, null);
  assert.equal(config.accessTokenExpiresAt, null);
  assert.deepEqual(config.secretsUrls, DEFAULT_SECRETS_URLS);
  assert.equal(config.version, '2.1.0');
  assert.equal(Object.isFrozen(config), true);
});

test('parseCookies splits, trims and strips sp_dc= prefixes and placeholders', () => {
  assert.deepEqual(parseCookies('AQabc, AQdef\nsp_dc=AQghi, undefined, null, your_sp_dc_cookie_here, , ""'), [
    'AQabc',
    'AQdef',
    'AQghi'
  ]);
  assert.deepEqual(parseCookies(undefined), []);
  assert.deepEqual(parseCookies('  '), []);
});

test('loadConfig parses cookies, CORS origins, expiry formats and secrets URLs', () => {
  const before = Date.now();
  const config = loadConfig({
    SP_DC: 'cookie1,cookie2',
    CORS_ORIGIN: 'https://app.example.com, https://other.example.com',
    SP_ACCESS_TOKEN: '  token-123  ',
    SP_ACCESS_TOKEN_EXPIRES_AT: '2030-01-01T00:00:00.000Z',
    SECRETS_URLS: 'https://a.test/secretDict.json, https://b.test/secretDict.json',
    CACHE_TTL_MS: '5000',
    RATE_LIMIT_MAX: '0',
    LOG_LEVEL: 'debug',
    LOG_FORMAT: 'json'
  });
  assert.deepEqual(config.spDcCookies, ['cookie1', 'cookie2']);
  assert.deepEqual(config.corsOrigin, ['https://app.example.com', 'https://other.example.com']);
  assert.equal(config.accessToken, 'token-123');
  assert.equal(config.accessTokenExpiresAt, Date.parse('2030-01-01T00:00:00.000Z'));
  assert.deepEqual(config.secretsUrls, ['https://a.test/secretDict.json', 'https://b.test/secretDict.json']);
  assert.equal(config.cacheTtlMs, 5000);
  assert.equal(config.rateLimitMax, 0);
  assert.equal(config.logLevel, 'debug');
  assert.equal(config.logFormat, 'json');

  // Unix seconds and milliseconds heuristics
  assert.equal(loadConfig({ SP_ACCESS_TOKEN_EXPIRES_AT: '1893456000' }).accessTokenExpiresAt, 1893456000 * 1000);
  assert.equal(loadConfig({ SP_ACCESS_TOKEN_EXPIRES_AT: '1893456000000' }).accessTokenExpiresAt, 1893456000000);
  assert.ok(before < Date.now() + 1);
});

test('loadConfig parses search tuning variables', () => {
  const hashA = 'a'.repeat(64);
  const hashB = 'b'.repeat(64);
  const config = loadConfig({
    SEARCH_CACHE_TTL_MS: '60000',
    SEARCH_MAX_LIMIT: '10',
    SEARCH_PERSISTED_HASHES: `${hashA}, ${hashB.toUpperCase()}, ${hashA}`,
    SEARCH_HASH_REFRESH_MS: '600000',
    SEARCH_LYRICS_ATTEMPTS: '5'
  });
  assert.equal(config.searchCacheTtlMs, 60_000);
  assert.equal(config.searchMaxLimit, 10);
  assert.deepEqual(config.searchPersistedHashes, [hashA, hashB]);
  assert.equal(config.searchHashRefreshMs, 600_000);
  assert.equal(config.searchLyricsAttempts, 5);
});

test('loadConfig handles TRUST_PROXY and Vercel detection', () => {
  assert.equal(loadConfig({ VERCEL: '1' }).trustProxy, 1);
  assert.equal(loadConfig({ VERCEL: '1', TRUST_PROXY: 'false' }).trustProxy, false);
  assert.equal(loadConfig({ TRUST_PROXY: 'true' }).trustProxy, 1);
  assert.equal(loadConfig({ TRUST_PROXY: '2' }).trustProxy, 2);
});

test('loadConfig rejects invalid values with descriptive errors', () => {
  assert.throws(() => loadConfig({ PORT: 'abc' }), /Invalid PORT/);
  assert.throws(() => loadConfig({ PORT: '70000' }), /Invalid PORT/);
  assert.throws(() => loadConfig({ CACHE_MAX_ENTRIES: '0' }), /Invalid CACHE_MAX_ENTRIES/);
  assert.throws(() => loadConfig({ LOG_LEVEL: 'verbose' }), /Invalid LOG_LEVEL/);
  assert.throws(() => loadConfig({ LOG_FORMAT: 'xml' }), /Invalid LOG_FORMAT/);
  assert.throws(() => loadConfig({ SECRETS_URLS: 'ftp://example.com/secrets.json' }), /Invalid SECRETS_URLS/);
  assert.throws(() => loadConfig({ SP_ACCESS_TOKEN_EXPIRES_AT: 'not-a-date' }), /Invalid SP_ACCESS_TOKEN_EXPIRES_AT/);
  assert.throws(() => loadConfig({ TRUST_PROXY: 'maybe' }), /Invalid TRUST_PROXY/);
  assert.throws(() => loadConfig({ SEARCH_PERSISTED_HASHES: 'not-a-hash' }), /Invalid SEARCH_PERSISTED_HASHES/);
  assert.throws(() => loadConfig({ SEARCH_MAX_LIMIT: '0' }), /Invalid SEARCH_MAX_LIMIT/);
  assert.throws(() => loadConfig({ SEARCH_LYRICS_ATTEMPTS: '11' }), /Invalid SEARCH_LYRICS_ATTEMPTS/);
});
