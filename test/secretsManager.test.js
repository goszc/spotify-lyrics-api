import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  base32Encode,
  findNewestVersion,
  decodeSecretDict,
  parseSecretsPayload,
  createSecretsManager
} from '../src/services/secretsManager.js';
import { SECRET_DICT_V61, SECRET_BASE32_V61, createFetchMock, jsonResponse } from '../test-utils/helpers.js';

const SECRETS_URL = 'https://example.test/secretDict.json';

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sla-secrets-test-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('decodeSecretDict derives the same base32 secret as upstream', () => {
  const info = decodeSecretDict(SECRET_DICT_V61);
  assert.equal(info.version, '61');
  assert.equal(info.base32, SECRET_BASE32_V61);
  assert.equal(base32Encode(Buffer.from(info.secretHex, 'hex')), SECRET_BASE32_V61);
});

test('findNewestVersion compares versions numerically', () => {
  assert.equal(findNewestVersion({ 9: [], 10: [], 2: [] }), '10');
  assert.equal(findNewestVersion({ 61: [], 100: [] }), '100');
  assert.throws(() => findNewestVersion({}), /No TOTP secret versions/);
});

test('parseSecretsPayload supports all upstream formats', () => {
  const fromDict = parseSecretsPayload(SECRET_DICT_V61);
  assert.equal(fromDict.version, '61');
  assert.equal(fromDict.base32, SECRET_BASE32_V61);

  const fromBase32 = parseSecretsPayload({ version: 61, secret: SECRET_BASE32_V61 });
  assert.deepEqual(fromBase32, { version: '61', base32: SECRET_BASE32_V61 });

  const cipherString = String.fromCharCode(...SECRET_DICT_V61[61]);
  const fromArray = parseSecretsPayload([{ version: 60, secret: 'ignored' }, { version: 61, secret: cipherString }]);
  assert.equal(fromArray.version, '61');
  assert.equal(fromArray.base32, SECRET_BASE32_V61);

  assert.throws(() => parseSecretsPayload(null), /Empty TOTP secrets payload/);
  assert.throws(() => parseSecretsPayload([]), /Empty TOTP secrets array/);
  assert.throws(() => parseSecretsPayload({ 61: [] }), /Invalid TOTP secret entry/);
});

test('secrets manager fetches secrets, caches them on disk and reuses a fresh cache', async () => {
  await withTempDir(async (dir) => {
    const cacheFile = path.join(dir, 'secrets.json');
    const fetchImpl = createFetchMock((call) => {
      assert.equal(call.url, SECRETS_URL);
      return jsonResponse(200, SECRET_DICT_V61);
    });

    const manager = createSecretsManager({ urls: [SECRETS_URL], cacheFile, fetchImpl });
    const pair = await manager.generatePair(1_700_000_000_000, 1_700_000_000_000);
    assert.equal(pair.version, '61');
    assert.match(pair.totp, /^\d{6}$/);
    assert.equal(pair.totp, pair.totpServer);
    assert.equal(fetchImpl.calls.length, 1);
    assert.deepEqual(manager.snapshot().version, '61');

    const cached = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
    assert.equal(cached.version, '61');
    assert.equal(cached.base32, SECRET_BASE32_V61);

    // A second pair in the same 30s window is identical, a later window differs
    const sameWindow = await manager.generatePair(1_700_000_005_000, 1_700_000_005_000);
    assert.equal(sameWindow.totp, pair.totp);
    const laterWindow = await manager.generatePair(1_700_000_035_000, 1_700_000_035_000);
    assert.notEqual(laterWindow.totp, pair.totp);

    // A new manager with a fresh cache file must not hit the network
    const offlineFetch = createFetchMock(() => {
      throw new Error('network should not be called');
    });
    const offlineManager = createSecretsManager({ urls: [SECRETS_URL], cacheFile, fetchImpl: offlineFetch });
    const offlinePair = await offlineManager.generatePair(1_700_000_000_000, 1_700_000_000_000);
    assert.equal(offlinePair.version, '61');
    assert.equal(offlinePair.totp, pair.totp);
    assert.equal(offlineFetch.calls.length, 0);
  });
});

test('secrets manager refreshes cache when forced or stale', async () => {
  await withTempDir(async (dir) => {
    const cacheFile = path.join(dir, 'secrets.json');
    let currentTime = 1_000_000;
    const newerDict = {
      60: SECRET_DICT_V61[61],
      62: SECRET_DICT_V61[61].map((value) => value ^ 1)
    };
    let call = 0;
    const fetchImpl = createFetchMock(() => {
      call++;
      return jsonResponse(200, call === 1 ? SECRET_DICT_V61 : newerDict);
    });
    const manager = createSecretsManager({
      urls: [SECRETS_URL],
      cacheFile,
      fetchImpl,
      now: () => currentTime,
      refreshMs: 1000
    });

    assert.equal((await manager.ensureFresh()).version, '61');
    await manager.forceRefresh();
    assert.equal(manager.snapshot().version, '62');
    assert.equal(fetchImpl.calls.length, 2);

    // Fresh within refreshMs: no extra fetch
    currentTime += 500;
    await manager.ensureFresh();
    assert.equal(fetchImpl.calls.length, 2);

    // Stale after refreshMs: refetches
    currentTime += 1000;
    await manager.ensureFresh();
    assert.equal(fetchImpl.calls.length, 3);
  });
});

test('secrets manager falls back to the next URL and keeps cached copy when all sources fail', async () => {
  await withTempDir(async (dir) => {
    const cacheFile = path.join(dir, 'secrets.json');
    const broken = 'https://broken.test/secretDict.json';
    const working = 'https://working.test/secretDict.json';
    let currentTime = 5_000_000;

    const fetchImpl = createFetchMock((call) => {
      if (call.url === broken) return jsonResponse(503, 'unavailable');
      if (call.url === working) return jsonResponse(200, SECRET_DICT_V61);
      throw new Error(`unexpected URL ${call.url}`);
    });
    const manager = createSecretsManager({ urls: [broken, working], cacheFile, fetchImpl, now: () => currentTime });
    const state = await manager.ensureFresh();
    assert.equal(state.version, '61');
    assert.equal(fetchImpl.calls.length, 2);

    // All sources down on forced refresh: keeps the current secret instead of crashing
    const failingFetch = createFetchMock(() => jsonResponse(500, 'down'));
    const manager2 = createSecretsManager({ urls: [broken], cacheFile, fetchImpl: failingFetch, now: () => currentTime });
    const refreshed = await manager2.forceRefresh();
    assert.equal(refreshed.version, '61');
  });
});

test('secrets manager throws TOTP_UNAVAILABLE when nothing works and there is no cache', async () => {
  await withTempDir(async (dir) => {
    const fetchImpl = createFetchMock(() => jsonResponse(500, 'down'));
    const manager = createSecretsManager({
      urls: ['https://broken.test/secretDict.json'],
      cacheFile: path.join(dir, 'missing.json'),
      fetchImpl
    });
    await assert.rejects(manager.ensureFresh(), (error) => error.code === 'TOTP_UNAVAILABLE' && error.status === 503);
  });
});
