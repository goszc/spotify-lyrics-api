import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { AppError } from '../src/lib/errors.js';
import { makeConfig, TRACK_ID, SAMPLE_LYRICS_RESPONSE } from '../test-utils/helpers.js';

function fakeLyricsService(impl) {
  const calls = [];
  return {
    calls,
    async getLyrics(trackId) {
      calls.push(trackId);
      if (impl) return impl(trackId);
      return SAMPLE_LYRICS_RESPONSE;
    }
  };
}

async function startApp({
  lyricsService = fakeLyricsService(),
  authStatus = { configured: true, authMode: 'sp_dc' },
  env = {}
} = {}) {
  const config = makeConfig({ RATE_LIMIT_MAX: '100', ...env });
  const app = createApp({
    config,
    logger: null,
    lyricsService,
    authService: { getStatus: () => authStatus }
  });
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    app,
    server,
    async close() {
      app.locals.apiLimiter?.stop();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

test('API: landing page, health, readiness, OpenAPI and security headers', async (t) => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const landing = await fetch(`${ctx.baseUrl}/`);
  assert.equal(landing.status, 200);
  assert.match(landing.headers.get('content-type'), /text\/html/);
  const html = await landing.text();
  assert.match(html, /Spotify Lyrics API/);
  assert.match(html, /\/api\/lyrics/);
  assert.equal(landing.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(landing.headers.get('x-frame-options'), 'DENY');
  assert.match(landing.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(landing.headers.get('x-request-id'), /^[A-Za-z0-9-]{8,64}$/);
  assert.equal(landing.headers.get('x-powered-by'), null);

  const docs = await fetch(`${ctx.baseUrl}/docs`);
  assert.equal(docs.status, 200);
  assert.match(await docs.text(), /Spotify Lyrics API/);

  const health = await fetch(`${ctx.baseUrl}/health`, { headers: { 'x-request-id': 'client-req-1234' } });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('x-request-id'), 'client-req-1234');
  const healthBody = await health.json();
  assert.equal(healthBody.status, 'ok');
  assert.equal(healthBody.version, '2.0.0');

  const ready = await fetch(`${ctx.baseUrl}/ready`);
  assert.equal(ready.status, 200);
  const readyBody = await ready.json();
  assert.equal(readyBody.ready, true);
  assert.equal(readyBody.auth.authMode, 'sp_dc');

  const spec = await fetch(`${ctx.baseUrl}/openapi.json`).then((r) => r.json());
  assert.equal(spec.openapi, '3.0.3');
  assert.ok(spec.paths['/api/lyrics']);
  assert.ok(spec.paths['/api/lyrics/{trackId}']);

  const favicon = await fetch(`${ctx.baseUrl}/favicon.ico`);
  assert.equal(favicon.status, 204);
});

test('API: /ready returns 503 when credentials are not configured', async (t) => {
  const ctx = await startApp({ authStatus: { configured: false, authMode: 'none', cookieCount: 0 } });
  t.after(() => ctx.close());

  const response = await fetch(`${ctx.baseUrl}/ready`);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.ready, false);
  assert.equal(body.status, 'not_ready');
  assert.match(body.hint, /SP_DC/);
});

test('API: validates query parameters', async (t) => {
  const lyricsService = fakeLyricsService();
  const ctx = await startApp({ lyricsService });
  t.after(() => ctx.close());

  const missing = await fetch(`${ctx.baseUrl}/api/lyrics`);
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).code, 'MISSING_PARAMETER');

  const missingPath = await fetch(`${ctx.baseUrl}/api/lyrics/`);
  assert.equal(missingPath.status, 400);
  assert.equal((await missingPath.json()).code, 'MISSING_PARAMETER');

  const invalidTrack = await fetch(`${ctx.baseUrl}/api/lyrics?trackId=abc`);
  assert.equal(invalidTrack.status, 400);
  assert.equal((await invalidTrack.json()).code, 'INVALID_TRACK_ID');

  const invalidUrl = await fetch(`${ctx.baseUrl}/api/lyrics?url=${encodeURIComponent('https://open.spotify.com/album/' + TRACK_ID)}`);
  assert.equal(invalidUrl.status, 400);
  assert.equal((await invalidUrl.json()).code, 'INVALID_TRACK_ID');

  const invalidFormat = await fetch(`${ctx.baseUrl}/api/lyrics?trackId=${TRACK_ID}&format=xml`);
  assert.equal(invalidFormat.status, 400);
  const formatBody = await invalidFormat.json();
  assert.equal(formatBody.code, 'INVALID_FORMAT');
  assert.match(formatBody.error, /xml/);

  assert.equal(lyricsService.calls.length, 0);
});

test('API: returns JSON, LRC, SRT, TXT and raw file formats', async (t) => {
  const lyricsService = fakeLyricsService();
  const ctx = await startApp({ lyricsService });
  t.after(() => ctx.close());

  // Default JSON via URL with locale prefix and query string
  const url = encodeURIComponent(`https://open.spotify.com/intl-pt/track/${TRACK_ID}?si=abc123`);
  const jsonRes = await fetch(`${ctx.baseUrl}/api/lyrics?url=${url}`);
  assert.equal(jsonRes.status, 200);
  assert.equal(jsonRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(jsonRes.headers.get('ratelimit-limit'), '100');
  assert.ok(jsonRes.headers.get('ratelimit-remaining'));
  const jsonBody = await jsonRes.json();
  assert.equal(jsonBody.syncType, 'LINE_SYNCED');
  assert.equal(jsonBody.lines.length, 2);
  assert.equal(jsonBody.lines[0].startTimeMs, '240');
  assert.equal(jsonBody.lines[0].words, 'São Paulo, dia primeiro de outubro de 1992');

  // LRC as JSON via path parameter
  const lrcRes = await fetch(`${ctx.baseUrl}/api/lyrics/${TRACK_ID}?format=lrc`);
  assert.equal(lrcRes.status, 200);
  assert.deepEqual(await lrcRes.json(), {
    syncType: 'LINE_SYNCED',
    lines: [
      { timeTag: '00:00.24', words: 'São Paulo, dia primeiro de outubro de 1992' },
      { timeTag: '00:05.66', words: 'Oito horas da manhã' }
    ]
  });

  // LRC raw text
  const lrcRaw = await fetch(`${ctx.baseUrl}/api/lyrics?trackId=${TRACK_ID}&format=lrc&raw=1`);
  assert.equal(lrcRaw.status, 200);
  assert.match(lrcRaw.headers.get('content-type'), /text\/plain/);
  assert.match(lrcRaw.headers.get('content-disposition'), new RegExp(`${TRACK_ID}\\.lrc`));
  assert.equal(
    await lrcRaw.text(),
    `[00:00.24] São Paulo, dia primeiro de outubro de 1992\n[00:05.66] Oito horas da manhã\n`
  );

  // SRT raw text
  const srtRaw = await fetch(`${ctx.baseUrl}/api/lyrics/${TRACK_ID}?format=srt&raw=true`);
  assert.equal(srtRaw.status, 200);
  assert.match(srtRaw.headers.get('content-disposition'), /\.srt/);
  assert.equal(
    await srtRaw.text(),
    '1\n00:00:00,240 --> 00:00:05,660\nSão Paulo, dia primeiro de outubro de 1992\n\n2\n00:00:05,660 --> 00:00:10,660\nOito horas da manhã\n'
  );

  // SRT as JSON (includes the last line)
  const srtJson = await fetch(`${ctx.baseUrl}/api/lyrics/${TRACK_ID}?format=srt`).then((r) => r.json());
  assert.equal(srtJson.lines.length, 2);
  assert.equal(srtJson.lines[1].index, 2);
  assert.equal(srtJson.lines[1].endTime, '00:00:10,660');

  // TXT as JSON and raw
  const txtJson = await fetch(`${ctx.baseUrl}/api/lyrics/${TRACK_ID}?format=txt`).then((r) => r.json());
  assert.deepEqual(txtJson, {
    syncType: 'LINE_SYNCED',
    lines: ['São Paulo, dia primeiro de outubro de 1992', 'Oito horas da manhã']
  });
  const txtRaw = await fetch(`${ctx.baseUrl}/api/lyrics/${TRACK_ID}?format=text&raw=1`);
  assert.equal(txtRaw.status, 200);
  assert.match(txtRaw.headers.get('content-type'), /text\/plain/);
  assert.equal(await txtRaw.text(), 'São Paulo, dia primeiro de outubro de 1992\nOito horas da manhã\n');

  // raw is ignored for JSON format
  const jsonRaw = await fetch(`${ctx.baseUrl}/api/lyrics/${TRACK_ID}?raw=1`);
  assert.match(jsonRaw.headers.get('content-type'), /application\/json/);

  // All requests resolved to the same track ID
  assert.deepEqual([...new Set(lyricsService.calls)], [TRACK_ID]);
});

test('API: maps service errors to proper status codes without leaking details', async (t) => {
  const notFound = await startApp({
    lyricsService: fakeLyricsService(() => {
      throw new AppError(404, 'LYRICS_NOT_FOUND', 'Lyrics for this track are not available on Spotify.');
    })
  });
  t.after(() => notFound.close());
  const notFoundRes = await fetch(`${notFound.baseUrl}/api/lyrics/${TRACK_ID}?format=lrc`);
  assert.equal(notFoundRes.status, 404);
  const notFoundBody = await notFoundRes.json();
  assert.equal(notFoundBody.code, 'LYRICS_NOT_FOUND');
  assert.ok(notFoundBody.requestId);

  const missingCookie = await startApp({
    lyricsService: fakeLyricsService(() => {
      throw new AppError(503, 'SP_DC_MISSING', 'SP_DC is not configured.');
    })
  });
  t.after(() => missingCookie.close());
  const missingRes = await fetch(`${missingCookie.baseUrl}/api/lyrics/${TRACK_ID}`);
  assert.equal(missingRes.status, 503);
  assert.equal((await missingRes.json()).code, 'SP_DC_MISSING');

  const crashing = await startApp({
    lyricsService: fakeLyricsService(() => {
      throw new Error('sensitive internal detail');
    })
  });
  t.after(() => crashing.close());
  const crashRes = await fetch(`${crashing.baseUrl}/api/lyrics/${TRACK_ID}`);
  assert.equal(crashRes.status, 500);
  const crashBody = await crashRes.json();
  assert.equal(crashBody.code, 'INTERNAL_ERROR');
  assert.equal(crashBody.error, 'Internal server error.');
  assert.ok(!JSON.stringify(crashBody).includes('sensitive internal detail'));

  const emptyPayload = await startApp({ lyricsService: fakeLyricsService(() => ({ lyrics: null })) });
  t.after(() => emptyPayload.close());
  const emptyRes = await fetch(`${emptyPayload.baseUrl}/api/lyrics/${TRACK_ID}`);
  assert.equal(emptyRes.status, 404);
  assert.equal((await emptyRes.json()).code, 'LYRICS_NOT_FOUND');
});

test('API: rate limiting returns 429 with standard headers', async (t) => {
  const ctx = await startApp({ env: { RATE_LIMIT_MAX: '2', RATE_LIMIT_WINDOW_MS: '60000' } });
  t.after(() => ctx.close());

  const first = await fetch(`${ctx.baseUrl}/api/lyrics/${TRACK_ID}?format=txt`);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('ratelimit-remaining'), '1');
  const second = await fetch(`${ctx.baseUrl}/api/lyrics/${TRACK_ID}?format=txt`);
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('ratelimit-remaining'), '0');

  const third = await fetch(`${ctx.baseUrl}/api/lyrics/${TRACK_ID}?format=txt`);
  assert.equal(third.status, 429);
  assert.equal(third.headers.get('retry-after'), '60');
  assert.equal(third.headers.get('ratelimit-remaining'), '0');
  const body = await third.json();
  assert.equal(body.code, 'RATE_LIMITED');

  // Non-API routes are not rate limited
  const health = await fetch(`${ctx.baseUrl}/health`);
  assert.equal(health.status, 200);
});

test('API: unknown routes, CORS preflight and malformed JSON bodies', async (t) => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const unknown = await fetch(`${ctx.baseUrl}/does-not-exist`);
  assert.equal(unknown.status, 404);
  const unknownBody = await unknown.json();
  assert.equal(unknownBody.code, 'NOT_FOUND');
  assert.ok(unknownBody.requestId);

  const preflight = await fetch(`${ctx.baseUrl}/api/lyrics`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'GET' }
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.match(preflight.headers.get('access-control-allow-methods'), /GET/);

  const badJson = await fetch(`${ctx.baseUrl}/api/lyrics`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{broken'
  });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).code, 'INVALID_JSON');
});
