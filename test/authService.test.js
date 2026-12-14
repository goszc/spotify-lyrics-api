import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthService, TOKEN_URL, SERVER_TIME_URL } from '../src/services/authService.js';
import { AppError } from '../src/lib/errors.js';
import { makeConfig, createFakeSecretsManager, createFetchMock, jsonResponse } from '../test-utils/helpers.js';

const NOW = 1_800_000_000_000;

function validToken(overrides = {}) {
  return {
    accessToken: 'tok',
    accessTokenExpirationTimestampMs: NOW + 3_600_000,
    isAnonymous: false,
    ...overrides
  };
}

function tokenCalls(fetchImpl) {
  return fetchImpl.calls.filter((call) => call.url.startsWith(TOKEN_URL));
}

test('auth: throws SP_DC_MISSING when no credentials are configured', async () => {
  const fetchImpl = createFetchMock(() => {
    throw new Error('should not be called');
  });
  const auth = createAuthService({
    config: makeConfig({}),
    secretsManager: createFakeSecretsManager(),
    fetchImpl,
    now: () => NOW
  });

  await assert.rejects(auth.getToken(), (error) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'SP_DC_MISSING');
    assert.equal(error.status, 503);
    return true;
  });
  assert.equal(fetchImpl.calls.length, 0);
  const status = auth.getStatus();
  assert.equal(status.configured, false);
  assert.equal(status.authMode, 'none');
  assert.equal(status.cookieCount, 0);
});

test('auth: exchanges SP_DC for a token, sends current TOTP params and caches the token', async () => {
  let currentTime = NOW;
  let tokenCount = 0;
  const secrets = createFakeSecretsManager();
  const fetchImpl = createFetchMock((call) => {
    if (call.url === SERVER_TIME_URL) return jsonResponse(200, { serverTime: NOW / 1000 });
    tokenCount++;
    return jsonResponse(200, validToken({ accessToken: `tok${tokenCount}` }));
  });
  const auth = createAuthService({
    config: makeConfig({ SP_DC: 'cookieA, cookieB' }),
    secretsManager: secrets,
    fetchImpl,
    now: () => currentTime
  });

  assert.equal(await auth.getToken(), 'tok1');
  assert.equal(await auth.getToken(), 'tok1');
  assert.equal(tokenCount, 1);

  const call = tokenCalls(fetchImpl)[0];
  const params = new URL(call.url).searchParams;
  assert.equal(params.get('reason'), 'init');
  assert.equal(params.get('productType'), 'web-player');
  assert.equal(params.get('totp'), '111111');
  assert.equal(params.get('totpServer'), '222222');
  assert.equal(params.get('totpVer'), '61');
  assert.equal(call.headers.Cookie, 'sp_dc=cookieA');
  assert.equal(call.headers['App-Platform'], 'WebPlayer');

  const status = auth.getStatus();
  assert.equal(status.configured, true);
  assert.equal(status.authMode, 'sp_dc');
  assert.equal(status.cookieCount, 2);
  assert.equal(status.usableCookies, 2);
  assert.equal(status.tokenCached, true);

  // Past the expiry minus refresh skew: a new token is requested
  currentTime = NOW + 3_600_000;
  assert.equal(await auth.getToken(), 'tok2');
  assert.equal(tokenCount, 2);
});

test('auth: rejects anonymous tokens and cools down all rejected cookies', async () => {
  let currentTime = NOW;
  const secrets = createFakeSecretsManager();
  const fetchImpl = createFetchMock((call) => {
    if (call.url === SERVER_TIME_URL) return jsonResponse(200, { serverTime: NOW / 1000 });
    return jsonResponse(200, { accessToken: 'anon', isAnonymous: true, accessTokenExpirationTimestampMs: NOW + 3_600_000 });
  });
  const auth = createAuthService({
    config: makeConfig({ SP_DC: 'cookieA,cookieB' }),
    secretsManager: secrets,
    fetchImpl,
    now: () => currentTime
  });

  await assert.rejects(auth.getToken(), (error) => error.code === 'SP_DC_INVALID' && error.status === 502);
  assert.equal(tokenCalls(fetchImpl).length, 2);
  assert.deepEqual(tokenCalls(fetchImpl).map((call) => call.headers.Cookie), ['sp_dc=cookieA', 'sp_dc=cookieB']);

  const status = auth.getStatus();
  assert.equal(status.usableCookies, 0);
  assert.equal(status.configured, false);
  assert.equal(status.authMode, 'sp_dc_cooling_down');

  // Immediately retrying does not hammer Spotify while cookies are cooling down
  await assert.rejects(auth.getToken(), (error) => error.code === 'SP_DC_INVALID');
  assert.equal(tokenCalls(fetchImpl).length, 2);
});

test('auth: rotates to the next SP_DC cookie when one is rejected with 401', async () => {
  const secrets = createFakeSecretsManager();
  let attempts = 0;
  const fetchImpl = createFetchMock((call) => {
    if (call.url === SERVER_TIME_URL) return jsonResponse(200, { serverTime: NOW / 1000 });
    attempts++;
    if (attempts === 1) return jsonResponse(401, { error: { message: 'Unauthorized' } });
    return jsonResponse(200, validToken({ accessToken: 'tokB' }));
  });
  const auth = createAuthService({
    config: makeConfig({ SP_DC: 'cookieA,cookieB' }),
    secretsManager: secrets,
    fetchImpl,
    now: () => NOW
  });

  assert.equal(await auth.getToken(), 'tokB');
  const calls = tokenCalls(fetchImpl);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((call) => call.headers.Cookie), ['sp_dc=cookieA', 'sp_dc=cookieB']);
  assert.equal(auth.getStatus().usableCookies, 1);
  assert.equal(auth.getStatus().tokenCached, true);
});

test('auth: refreshes TOTP secrets and retries when Spotify reports totpVerExpired', async () => {
  const secrets = createFakeSecretsManager({ version: '61' });
  const versions = [];
  let attempts = 0;
  const fetchImpl = createFetchMock((call) => {
    if (call.url === SERVER_TIME_URL) return jsonResponse(200, { serverTime: NOW / 1000 });
    attempts++;
    versions.push(new URL(call.url).searchParams.get('totpVer'));
    if (attempts === 1) return jsonResponse(200, { totpVerExpired: '61' });
    return jsonResponse(200, validToken());
  });
  const auth = createAuthService({
    config: makeConfig({ SP_DC: 'cookieA' }),
    secretsManager: secrets,
    fetchImpl,
    now: () => NOW
  });

  assert.equal(await auth.getToken(), 'tok');
  assert.deepEqual(versions, ['61', '62']);
  assert.equal(secrets.state.forceCalls, 1);
});

test('auth: refreshes TOTP secrets once on HTTP 400 and succeeds on retry', async () => {
  const secrets = createFakeSecretsManager({ version: '61' });
  const versions = [];
  let attempts = 0;
  const fetchImpl = createFetchMock((call) => {
    if (call.url === SERVER_TIME_URL) return jsonResponse(200, { serverTime: NOW / 1000 });
    attempts++;
    versions.push(new URL(call.url).searchParams.get('totpVer'));
    if (attempts === 1) return jsonResponse(400, { error: { message: 'Unauthorized request' } });
    return jsonResponse(200, validToken());
  });
  const auth = createAuthService({
    config: makeConfig({ SP_DC: 'cookieA' }),
    secretsManager: secrets,
    fetchImpl,
    now: () => NOW
  });

  assert.equal(await auth.getToken(), 'tok');
  assert.deepEqual(versions, ['61', '62']);
  assert.equal(secrets.state.forceCalls, 1);
});

test('auth: throws TOKEN_FAILED when HTTP 400 persists after refreshing secrets', async () => {
  const secrets = createFakeSecretsManager({ version: '61' });
  const fetchImpl = createFetchMock((call) => {
    if (call.url === SERVER_TIME_URL) return jsonResponse(200, { serverTime: NOW / 1000 });
    return jsonResponse(400, { error: { message: 'Unauthorized request' } });
  });
  const auth = createAuthService({
    config: makeConfig({ SP_DC: 'cookieA' }),
    secretsManager: secrets,
    fetchImpl,
    now: () => NOW
  });

  await assert.rejects(auth.getToken(), (error) => {
    assert.equal(error.code, 'TOKEN_FAILED');
    assert.equal(error.status, 502);
    assert.match(error.message, /Unauthorized request/);
    return true;
  });
  assert.equal(tokenCalls(fetchImpl).length, 2);
  assert.equal(secrets.state.forceCalls, 1);
});

test('auth: supports an ephemeral SP_ACCESS_TOKEN override until invalidated', async () => {
  const currentTime = NOW;
  const fetchImpl = createFetchMock(() => {
    throw new Error('network should not be called');
  });
  const auth = createAuthService({
    config: makeConfig({
      SP_ACCESS_TOKEN: 'override-token',
      SP_ACCESS_TOKEN_EXPIRES_AT: String(NOW + 600_000)
    }),
    secretsManager: createFakeSecretsManager(),
    fetchImpl,
    now: () => currentTime
  });

  assert.equal(await auth.getToken(), 'override-token');
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(auth.getStatus().authMode, 'access_token');
  assert.equal(auth.getStatus().configured, true);

  auth.invalidateToken();
  await assert.rejects(auth.getToken(), (error) => error.code === 'ACCESS_TOKEN_EXPIRED' && error.status === 502);
  assert.equal(auth.getStatus().configured, false);
});

test('auth: coalesces concurrent token requests (single-flight)', async () => {
  const secrets = createFakeSecretsManager();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let tokenRequests = 0;
  const fetchImpl = createFetchMock((call) => {
    if (call.url === SERVER_TIME_URL) return jsonResponse(200, { serverTime: NOW / 1000 });
    tokenRequests++;
    return gate.then(() => jsonResponse(200, validToken({ accessToken: 'shared-token' })));
  });
  const auth = createAuthService({
    config: makeConfig({ SP_DC: 'cookieA' }),
    secretsManager: secrets,
    fetchImpl,
    now: () => NOW
  });

  const first = auth.getToken();
  const second = auth.getToken();
  await new Promise((resolve) => setImmediate(resolve));
  release();
  assert.deepEqual(await Promise.all([first, second]), ['shared-token', 'shared-token']);
  assert.equal(tokenRequests, 1);
});

test('auth: falls back to the local clock when server-time is unavailable', async () => {
  const secrets = createFakeSecretsManager();
  const fetchImpl = createFetchMock((call) => {
    if (call.url === SERVER_TIME_URL) return jsonResponse(503, 'down');
    return jsonResponse(200, validToken());
  });
  const auth = createAuthService({
    config: makeConfig({ SP_DC: 'cookieA' }),
    secretsManager: secrets,
    fetchImpl,
    now: () => NOW
  });

  assert.equal(await auth.getToken(), 'tok');
  assert.equal(secrets.state.generateCalls.length, 1);
  assert.equal(secrets.state.generateCalls[0].serverTimeMs, NOW);
});
