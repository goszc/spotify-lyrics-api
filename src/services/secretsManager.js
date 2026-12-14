import fs from 'node:fs/promises';
import path from 'node:path';
import * as OTPAuth from 'otpauth';
import { AppError } from '../lib/errors.js';
import { httpGet } from '../lib/http.js';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';

/** Standard RFC 4648 base32 encoding (no padding), as used by TOTP secrets. */
export function base32Encode(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

/** Finds the highest numeric version key (so "10" > "9"). */
export function findNewestVersion(versions) {
  const parsed = Object.keys(versions)
    .map((key) => ({ key, numeric: Number(key) }))
    .filter((item) => Number.isFinite(item.numeric));
  if (parsed.length === 0) throw new Error('No TOTP secret versions found');
  parsed.sort((a, b) => b.numeric - a.numeric);
  return parsed[0].key;
}

/**
 * Decodes the Spotify secret dictionary format:
 *   { "61": [cipherByte, ...], ... }
 * The cipher bytes XOR with ((index % 33) + 9), are joined as decimal strings
 * and their UTF-8 bytes become the raw TOTP secret (base32 encoded for otpauth).
 */
export function decodeSecretDict(secretDict) {
  const version = findNewestVersion(secretDict);
  const cipher = secretDict[version];
  if (!Array.isArray(cipher) || cipher.length === 0) {
    throw new Error(`Invalid TOTP secret entry for version ${version}`);
  }
  const decoded = cipher.map((value, index) => Number(value) ^ ((index % 33) + 9));
  if (decoded.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new Error(`Invalid TOTP cipher bytes for version ${version}`);
  }
  const secretBytes = Buffer.from(decoded.join(''), 'utf8');
  return {
    version: String(version),
    base32: base32Encode(secretBytes),
    secretHex: secretBytes.toString('hex')
  };
}

/**
 * Accepts any of the upstream formats:
 *  - secretDict.json:       { "61": [44, 55, ...] }
 *  - secretBase32.json:     { "version": 61, "secret": "GM3T..." }
 *  - secrets.json:          [{ "version": 61, "secret": ",7/*F..." }]
 */
export function parseSecretsPayload(payload) {
  if (payload === null || payload === undefined) {
    throw new Error('Empty TOTP secrets payload');
  }
  if (Array.isArray(payload)) {
    if (payload.length === 0) throw new Error('Empty TOTP secrets array');
    const latest = payload.reduce((best, item) => (Number(item?.version) > Number(best?.version) ? item : best));
    if (!latest || latest.version === undefined) throw new Error('TOTP secrets array has no versioned entries');
    if (typeof latest.secret === 'string') {
      const bytes = Array.from(Buffer.from(latest.secret, 'utf8'));
      return decodeSecretDict({ [latest.version]: bytes });
    }
    if (Array.isArray(latest.secret)) {
      return decodeSecretDict({ [latest.version]: latest.secret });
    }
    throw new Error('Unsupported TOTP secrets array entry');
  }
  if (typeof payload === 'object') {
    if (payload.version !== undefined && typeof payload.secret === 'string') {
      const candidate = payload.secret.toUpperCase().replace(/=+$/, '');
      if (/^[A-Z2-7]+$/.test(candidate)) {
        return { version: String(payload.version), base32: candidate };
      }
      const bytes = Array.from(Buffer.from(payload.secret, 'utf8'));
      return decodeSecretDict({ [payload.version]: bytes });
    }
    return decodeSecretDict(payload);
  }
  throw new Error('Unsupported TOTP secrets payload');
}

export function createSecretsManager({
  urls = [],
  cacheFile = null,
  refreshMs = 60 * 60 * 1000,
  maxAgeMs = 24 * 60 * 60 * 1000,
  fetchImpl = fetch,
  logger = null,
  now = Date.now
} = {}) {
  let current = null; // { version, totp, base32, fetchedAt }
  let cacheLoaded = false;
  let inflight = null;

  function applySecret(secretInfo, fetchedAt) {
    const totp = new OTPAuth.TOTP({
      period: 30,
      digits: 6,
      algorithm: 'SHA1',
      secret: OTPAuth.Secret.fromBase32(secretInfo.base32)
    });
    current = {
      version: String(secretInfo.version),
      base32: secretInfo.base32,
      totp,
      fetchedAt
    };
    return current;
  }

  async function loadFromCache() {
    if (!cacheFile) return null;
    try {
      const raw = await fs.readFile(cacheFile, 'utf8');
      const data = JSON.parse(raw);
      if (!data || !data.base32 || !data.fetchedAt) return null;
      if (now() - Number(data.fetchedAt) > maxAgeMs) return null;
      return { version: String(data.version), base32: data.base32, fetchedAt: Number(data.fetchedAt) };
    } catch {
      return null;
    }
  }

  async function saveToCache() {
    if (!cacheFile || !current) return;
    try {
      await fs.mkdir(path.dirname(cacheFile), { recursive: true });
      const payload = { version: current.version, base32: current.base32, fetchedAt: current.fetchedAt };
      await fs.writeFile(cacheFile, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
      await fs.chmod(cacheFile, 0o600).catch(() => {});
    } catch (error) {
      logger?.warn('Could not write TOTP secrets cache file', { error: error.message });
    }
  }

  async function fetchFresh() {
    const failures = [];
    for (const url of urls) {
      try {
        const response = await httpGet(url, {
          timeoutMs: 10_000,
          fetchImpl,
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }
        });
        if (response.status !== 200 || response.data === null) {
          throw new Error(`HTTP ${response.status}`);
        }
        const info = parseSecretsPayload(response.data);
        applySecret(info, now());
        await saveToCache();
        logger?.info('TOTP secrets refreshed', { version: current.version, source: url });
        return current;
      } catch (error) {
        failures.push(`${url}: ${error.message}`);
      }
    }
    throw new Error(`Failed to fetch TOTP secrets (${failures.join('; ')})`);
  }

  async function ensureFresh({ force = false } = {}) {
    if (inflight) return inflight;
    inflight = (async () => {
      if (!cacheLoaded) {
        cacheLoaded = true;
        const cached = await loadFromCache();
        if (cached) {
          applySecret(cached, cached.fetchedAt);
          logger?.info('Loaded TOTP secrets from cache', { version: current.version });
        }
      }

      const needsRefresh = !current || force || now() - current.fetchedAt >= refreshMs;
      if (needsRefresh) {
        try {
          await fetchFresh();
        } catch (error) {
          if (!current) {
            throw new AppError(503, 'TOTP_UNAVAILABLE', 'Could not load Spotify TOTP secrets and no cached copy is available. Try again shortly.', { cause: error });
          }
          logger?.warn('Could not refresh TOTP secrets, keeping current version', { version: current.version, error: error.message });
        }
      }
      return current;
    })();
    try {
      return await inflight;
    } finally {
      inflight = null;
    }
  }

  async function generatePair(serverTimeMs, localTimeMs = now()) {
    const state = await ensureFresh();
    return {
      version: state.version,
      totp: state.totp.generate({ timestamp: localTimeMs }),
      totpServer: state.totp.generate({ timestamp: serverTimeMs })
    };
  }

  async function forceRefresh() {
    return ensureFresh({ force: true });
  }

  function snapshot() {
    return current ? { version: current.version, fetchedAt: current.fetchedAt } : null;
  }

  return { ensureFresh, forceRefresh, generatePair, snapshot };
}
