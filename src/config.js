import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const SERVICE_NAME = 'spotify-lyrics-api';

export const DEFAULT_SECRETS_URLS = [
  'https://raw.githubusercontent.com/xyloflake/spot-secrets-go/refs/heads/main/secrets/secretDict.json',
  'https://cdn.jsdelivr.net/gh/xyloflake/spot-secrets-go@main/secrets/secretDict.json'
];

// Persisted-query hashes for the web player's `searchDesktop` operation.
// Tried in order; when all fail the service discovers the current hash from
// the live web player bundle automatically.
export const DEFAULT_SEARCH_HASHES = [
  'dd4baf2c2759133c5422531bda654eadd8363589991778e0496abb8b9d9a40bc',
  '21b3fe49546912ba782db5c47e9ef5a7dbd20329520ba0c7d0fcfadee671d24e',
  'eff59fa0a3d026b88b56fddbcf4bdfa16a186b8175a5c1a358c072e053c2e5b0'
];

function parseInteger(raw, fallback, { name, min = 0, max = Number.MAX_SAFE_INTEGER }) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const value = Number(String(raw).trim());
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${name}: expected an integer between ${min} and ${max}, got "${raw}"`);
  }
  return value;
}

function parseBoolean(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const value = String(raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  throw new Error(`Invalid boolean value "${raw}"`);
}

export function parseCookies(raw) {
  return String(raw || '')
    .split(/[,\n]+/)
    .map((value) => value.trim().replace(/^sp_dc=/i, '').replace(/^["']|["']$/g, '').trim())
    .filter((value) => value && !['undefined', 'null', 'your_sp_dc_cookie_here'].includes(value));
}

function parseCorsOrigin(raw) {
  const value = String(raw ?? '*').trim();
  if (!value || value === '*') return '*';
  const origins = value.split(',').map((item) => item.trim()).filter(Boolean);
  return origins.length > 0 ? origins : '*';
}

function parseSecretsUrls(raw) {
  const value = String(raw || '').trim();
  if (!value) return [...DEFAULT_SECRETS_URLS];
  const urls = value.split(',').map((item) => item.trim()).filter(Boolean);
  for (const url of urls) {
    if (!/^https?:\/\//i.test(url)) throw new Error(`Invalid SECRETS_URLS entry: "${url}"`);
  }
  return urls.length > 0 ? urls : [...DEFAULT_SECRETS_URLS];
}

function parseSearchHashes(raw) {
  const value = String(raw || '').trim();
  if (!value) return [...DEFAULT_SEARCH_HASHES];
  const hashes = value.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
  for (const hash of hashes) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error(`Invalid SEARCH_PERSISTED_HASHES entry: "${hash}"`);
  }
  return hashes.length > 0 ? [...new Set(hashes)] : [...DEFAULT_SEARCH_HASHES];
}

function parseExpiry(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const value = String(raw).trim();
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && asNumber > 0) {
    // Heuristic: values below 1e12 are Unix seconds, above are milliseconds
    return asNumber < 1e12 ? asNumber * 1000 : asNumber;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) throw new Error(`Invalid SP_ACCESS_TOKEN_EXPIRES_AT: "${raw}"`);
  return parsed;
}

function parseTrustProxy(raw, env) {
  if (raw !== undefined && String(raw).trim() !== '') {
    const value = String(raw).trim().toLowerCase();
    if (['0', 'false', 'no', 'off'].includes(value)) return false;
    if (['true', 'yes', 'on'].includes(value)) return 1;
    const hops = Number(value);
    if (Number.isInteger(hops) && hops >= 1) return hops;
    throw new Error(`Invalid TRUST_PROXY: "${raw}"`);
  }
  const isVercel = env.VERCEL === '1' || env.VERCEL === 'true';
  return isVercel ? 1 : false;
}

/**
 * Builds a frozen configuration object from environment variables.
 * Pure function so it can be unit-tested with custom env objects.
 */
export function loadConfig(env = process.env) {
  const accessToken = String(env.SP_ACCESS_TOKEN || '').trim() || null;

  const config = {
    serviceName: SERVICE_NAME,
    version: pkg.version,

    port: parseInteger(env.PORT, 3000, { name: 'PORT', min: 0, max: 65535 }),
    host: String(env.HOST || '0.0.0.0').trim() || '0.0.0.0',
    corsOrigin: parseCorsOrigin(env.CORS_ORIGIN),
    trustProxy: parseTrustProxy(env.TRUST_PROXY, env),

    logLevel: String(env.LOG_LEVEL || 'info').trim().toLowerCase(),
    logFormat: String(env.LOG_FORMAT || 'pretty').trim().toLowerCase(),

    cacheTtlMs: parseInteger(env.CACHE_TTL_MS, 10 * 60 * 1000, { name: 'CACHE_TTL_MS', min: 0 }),
    cacheMaxEntries: parseInteger(env.CACHE_MAX_ENTRIES, 500, { name: 'CACHE_MAX_ENTRIES', min: 1, max: 100_000 }),
    rateLimitWindowMs: parseInteger(env.RATE_LIMIT_WINDOW_MS, 60_000, { name: 'RATE_LIMIT_WINDOW_MS', min: 1000 }),
    rateLimitMax: parseInteger(env.RATE_LIMIT_MAX, 120, { name: 'RATE_LIMIT_MAX', min: 0, max: 1_000_000 }),

    upstreamTimeoutMs: parseInteger(env.UPSTREAM_TIMEOUT_MS, 15_000, { name: 'UPSTREAM_TIMEOUT_MS', min: 1000, max: 120_000 }),
    tokenTimeoutMs: parseInteger(env.TOKEN_TIMEOUT_MS, 10_000, { name: 'TOKEN_TIMEOUT_MS', min: 1000, max: 120_000 }),

    searchCacheTtlMs: parseInteger(env.SEARCH_CACHE_TTL_MS, 5 * 60 * 1000, { name: 'SEARCH_CACHE_TTL_MS', min: 0 }),
    searchMaxLimit: parseInteger(env.SEARCH_MAX_LIMIT, 20, { name: 'SEARCH_MAX_LIMIT', min: 1, max: 50 }),
    searchPersistedHashes: parseSearchHashes(env.SEARCH_PERSISTED_HASHES),
    searchHashRefreshMs: parseInteger(env.SEARCH_HASH_REFRESH_MS, 5 * 60 * 1000, { name: 'SEARCH_HASH_REFRESH_MS', min: 1000 }),
    searchLyricsAttempts: parseInteger(env.SEARCH_LYRICS_ATTEMPTS, 3, { name: 'SEARCH_LYRICS_ATTEMPTS', min: 1, max: 10 }),

    spDcCookies: parseCookies(env.SP_DC),
    accessToken,
    accessTokenExpiresAt: parseExpiry(env.SP_ACCESS_TOKEN_EXPIRES_AT),
    cookieCooldownMs: parseInteger(env.COOKIE_COOLDOWN_MS, 5 * 60 * 1000, { name: 'COOKIE_COOLDOWN_MS', min: 0 }),

    secretsUrls: parseSecretsUrls(env.SECRETS_URLS),
    secretsCacheFile: String(env.SECRETS_CACHE_FILE || '').trim() || path.join(os.tmpdir(), 'spotify-lyrics-api-secrets.json'),
    secretsRefreshMs: parseInteger(env.SECRETS_REFRESH_MS, 60 * 60 * 1000, { name: 'SECRETS_REFRESH_MS', min: 10_000 }),
    secretsMaxAgeMs: parseInteger(env.SECRETS_MAX_AGE_MS, 24 * 60 * 60 * 1000, { name: 'SECRETS_MAX_AGE_MS', min: 10_000 })
  };

  if (!['debug', 'info', 'warn', 'error', 'silent'].includes(config.logLevel)) {
    throw new Error(`Invalid LOG_LEVEL: "${config.logLevel}". Use debug, info, warn, error or silent.`);
  }
  if (!['pretty', 'json'].includes(config.logFormat)) {
    throw new Error(`Invalid LOG_FORMAT: "${config.logFormat}". Use pretty or json.`);
  }

  return Object.freeze(config);
}
