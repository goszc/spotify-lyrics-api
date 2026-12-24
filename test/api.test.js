import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { AppError } from '../src/lib/errors.js';
import {
  makeConfig,
  TRACK_ID,
  SEARCH_TRACK_ID,
  SAMPLE_LYRICS_RESPONSE,
  SAMPLE_SEARCH_TRACKS
} from '../test-utils/helpers.js';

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

function fakeSearchService(impl) {
  const calls = [];
  return {
    calls,
    async search(query, options = {}) {
      calls.push({ query, ...options });
      if (impl) return impl(query, options);
      return { query, resolvedQuery: query, tracks: SAMPLE_SEARCH_TRACKS };
    }
  };
}

async function startApp({
  lyricsService = fakeLyricsService(),
  searchService = fakeSearchService(),
  authStatus = { configured: true, authMode: 'sp_dc' },
  env = {}
} = {}) {
  const config = makeConfig({ RATE_LIMIT_MAX: '100', ...env });
  const app = createApp({
    config,
    logger: null,
    lyricsService,
    searchService,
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
  assert.match(html, /\/api\/search/);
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
  assert.equal(healthBody.version, '2.1.0');

  const ready = await fetch(`${ctx.baseUrl}/ready`);
  assert.equal(ready.status, 200);
  const readyBody = await ready.json();
  assert.equal(readyBody.ready, true);
  assert.equal(readyBody.auth.authMode, 'sp_dc');

  const spec = await fetch(`${ctx.baseUrl}/openapi.json`).then((r) => r.json());
  assert.equal(spec.openapi, '3.0.3');
  assert.equal(spec.info.version, '2.1.0');
  assert.ok(spec.paths['/api/lyrics']);
  assert.ok(spec.paths['/api/lyrics/{trackId}']);
  assert.ok(spec.paths['/api/search']);
  const lyricsParams = spec.paths['/api/lyrics'].get.parameters.map((p) => p.name);
  assert.ok(lyricsParams.includes('q'));
  assert.ok(lyricsParams.includes('artist'));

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

test('API: validates lyrics query parameters', async (t) => {
  const lyricsService = fakeLyricsService();
  const searchService = fakeSearchService();
  const ctx = await startApp({ lyricsService, searchService });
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

  const blankQ = await fetch(`${ctx.baseUrl}/api/lyrics?q=%20%20`);
  assert.equal(blankQ.status, 400);
  assert.equal((await blankQ.json()).code, 'INVALID_QUERY');

  const longQ = await fetch(`${ctx.baseUrl}/api/lyrics?q=${'a'.repeat(201)}`);
  assert.equal(longQ.status, 400);
  assert.equal((await longQ.json()).code, 'INVALID_QUERY');

  const repeatedQ = await fetch(`${ctx.baseUrl}/api/lyrics?q=one&q=two`);
  assert.equal(repeatedQ.status, 400);
  assert.equal((await repeatedQ.json()).code, 'INVALID_QUERY');

  assert.equal(lyricsService.calls.length, 0);
  assert.equal(searchService.calls.length, 0);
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
  assert.equal(jsonRes.headers.get('x-spotify-track-id'), TRACK_ID);
  const jsonBody = await jsonRes.json();
  assert.equal(jsonBody.syncType, 'LINE_SYNCED');
  assert.equal(jsonBody.lines.length, 2);
  assert.equal(jsonBody.lines[0].startTimeMs, '240');
  assert.equal(jsonBody.lines[0].words, 'São Paulo, dia primeiro de outubro de 1992');
  assert.equal(jsonBody.track, undefined);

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

test('API: /api/search validates parameters and returns candidate tracks', async (t) => {
  const searchService = fakeSearchService();
  const ctx = await startApp({ searchService });
  t.after(() => ctx.close());

  const missing = await fetch(`${ctx.baseUrl}/api/search`);
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).code, 'MISSING_PARAMETER');

  const blank = await fetch(`${ctx.baseUrl}/api/search?q=%20%20`);
  assert.equal(blank.status, 400);
  assert.equal((await blank.json()).code, 'INVALID_QUERY');

  const longQ = await fetch(`${ctx.baseUrl}/api/search?q=${'a'.repeat(201)}`);
  assert.equal(longQ.status, 400);
  assert.equal((await longQ.json()).code, 'INVALID_QUERY');

  const longArtist = await fetch(`${ctx.baseUrl}/api/search?q=teste&artist=${'a'.repeat(101)}`);
  assert.equal(longArtist.status, 400);
  assert.equal((await longArtist.json()).code, 'INVALID_QUERY');

  for (const badLimit of ['abc', '0', '21', '2.5', '-1']) {
    const response = await fetch(`${ctx.baseUrl}/api/search?q=teste&limit=${badLimit}`);
    assert.equal(response.status, 400, `limit=${badLimit}`);
    assert.equal((await response.json()).code, 'INVALID_LIMIT', `limit=${badLimit}`);
  }

  const ok = await fetch(`${ctx.baseUrl}/api/search?q=${encodeURIComponent('Diário de um Detento')}&artist=${encodeURIComponent("Racionais MC's")}&limit=3`);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.query, 'Diário de um Detento');
  assert.equal(body.resolvedQuery, 'Diário de um Detento');
  assert.deepEqual(body.tracks, SAMPLE_SEARCH_TRACKS);
  assert.deepEqual(searchService.calls[0], { query: 'Diário de um Detento', limit: 3, artist: "Racionais MC's" });

  // Default limit and no artist
  await fetch(`${ctx.baseUrl}/api/search?q=Middle%20School`);
  assert.deepEqual(searchService.calls[1], { query: 'Middle School', limit: 5, artist: '' });
});

test('API: /api/search returns 200 with an empty list when nothing relevant is found', async (t) => {
  const searchService = fakeSearchService((query) => ({ query, resolvedQuery: query, tracks: [] }));
  const ctx = await startApp({ searchService });
  t.after(() => ctx.close());

  const response = await fetch(`${ctx.baseUrl}/api/search?q=zzzzzzqqqqqq`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.tracks, []);
});

test('API: /api/lyrics?q= searches by song name and returns the matched track metadata', async (t) => {
  const matchedTrack = {
    id: SEARCH_TRACK_ID,
    name: 'Middle School',
    artists: ['Free Party'],
    album: 'Mirrors In A Dark Room',
    durationMs: 148000,
    url: `https://open.spotify.com/track/${SEARCH_TRACK_ID}`
  };
  const searchService = fakeSearchService(() => ({
    query: 'Middle School',
    resolvedQuery: 'Middle School Free Party',
    tracks: [matchedTrack]
  }));
  const middleSchoolLyrics = {
    lyrics: {
      syncType: 'LINE_SYNCED',
      lines: [
        { startTimeMs: '6140', words: 'Yeah', syllables: [] },
        { startTimeMs: '12540', words: 'Ever since middle school', syllables: [] }
      ]
    }
  };
  const lyricsService = fakeLyricsService((trackId) =>
    trackId === SEARCH_TRACK_ID ? middleSchoolLyrics : SAMPLE_LYRICS_RESPONSE
  );
  const ctx = await startApp({ lyricsService, searchService });
  t.after(() => ctx.close());

  const response = await fetch(`${ctx.baseUrl}/api/lyrics?q=Middle%20School&artist=Free%20Party&format=lrc`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-spotify-track-id'), SEARCH_TRACK_ID);
  const body = await response.json();
  assert.equal(body.syncType, 'LINE_SYNCED');
  assert.deepEqual(body.track, matchedTrack);
  assert.deepEqual(body.lines, [
    { timeTag: '00:06.14', words: 'Yeah' },
    { timeTag: '00:12.54', words: 'Ever since middle school' }
  ]);
  assert.equal(searchService.calls.length, 1);
  assert.deepEqual(searchService.calls[0], { query: 'Middle School', artist: 'Free Party', limit: 5 });

  // Raw file formats keep the track id in the response header
  const rawResponse = await fetch(`${ctx.baseUrl}/api/lyrics?q=Middle%20School&format=txt&raw=1`);
  assert.equal(rawResponse.status, 200);
  assert.equal(rawResponse.headers.get('x-spotify-track-id'), SEARCH_TRACK_ID);
  assert.match(rawResponse.headers.get('content-type'), /text\/plain/);
  assert.equal(await rawResponse.text(), 'Yeah\nEver since middle school\n');

  // Direct references take precedence over q
  const direct = await fetch(`${ctx.baseUrl}/api/lyrics?trackId=${TRACK_ID}&q=Middle%20School`);
  assert.equal(direct.status, 200);
  assert.equal(direct.headers.get('x-spotify-track-id'), TRACK_ID);
  assert.equal((await direct.json()).track, undefined);
  assert.equal(searchService.calls.length, 2);
  assert.deepEqual(lyricsService.calls, [SEARCH_TRACK_ID, SEARCH_TRACK_ID, TRACK_ID]);
});

test('API: /api/lyrics?q= falls back to the next candidate when the top result has no lyrics', async (t) => {
  const first = {
    id: 'AAAAAAAAAAAAAAAAAAAAAA',
    name: 'Middle School',
    artists: ['Free Party'],
    album: null,
    durationMs: 1000,
    url: 'https://open.spotify.com/track/AAAAAAAAAAAAAAAAAAAAAA'
  };
  const second = {
    id: SEARCH_TRACK_ID,
    name: 'Middle School',
    artists: ['Free Party'],
    album: 'Mirrors In A Dark Room',
    durationMs: 2000,
    url: `https://open.spotify.com/track/${SEARCH_TRACK_ID}`
  };
  const searchService = fakeSearchService(() => ({ query: 'Middle School', resolvedQuery: 'Middle School', tracks: [first, second] }));
  const attempted = [];
  const lyricsService = fakeLyricsService((trackId) => {
    attempted.push(trackId);
    if (trackId === first.id) {
      throw new AppError(404, 'LYRICS_NOT_FOUND', 'Lyrics for this track are not available on Spotify.');
    }
    return SAMPLE_LYRICS_RESPONSE;
  });
  const ctx = await startApp({ lyricsService, searchService });
  t.after(() => ctx.close());

  const response = await fetch(`${ctx.baseUrl}/api/lyrics?q=Middle%20School`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-spotify-track-id'), SEARCH_TRACK_ID);
  const body = await response.json();
  assert.deepEqual(body.track, second);
  assert.deepEqual(attempted, [first.id, SEARCH_TRACK_ID]);
});

test('API: /api/lyrics?q= returns TRACK_NOT_FOUND / LYRICS_NOT_FOUND with clear errors', async (t) => {
  const emptySearch = await startApp({
    searchService: fakeSearchService((query) => ({ query, resolvedQuery: query, tracks: [] }))
  });
  t.after(() => emptySearch.close());
  const noTrack = await fetch(`${emptySearch.baseUrl}/api/lyrics?q=${encodeURIComponent('música que não existe')}`);
  assert.equal(noTrack.status, 404);
  const noTrackBody = await noTrack.json();
  assert.equal(noTrackBody.code, 'TRACK_NOT_FOUND');
  assert.match(noTrackBody.error, /música que não existe/);

  const failingTracks = [1, 2, 3, 4].map((n) => ({
    id: String(n).repeat(22).slice(0, 22),
    name: 'Sem Letra',
    artists: ['Artista'],
    album: null,
    durationMs: 1000,
    url: `https://open.spotify.com/track/${String(n).repeat(22).slice(0, 22)}`
  }));
  const noLyrics = await startApp({
    searchService: fakeSearchService((query) => ({ query, resolvedQuery: query, tracks: failingTracks })),
    lyricsService: fakeLyricsService(() => {
      throw new AppError(404, 'LYRICS_NOT_FOUND', 'Lyrics for this track are not available on Spotify.');
    })
  });
  t.after(() => noLyrics.close());
  const noLyricsRes = await fetch(`${noLyrics.baseUrl}/api/lyrics?q=Sem%20Letra`);
  assert.equal(noLyricsRes.status, 404);
  const noLyricsBody = await noLyricsRes.json();
  assert.equal(noLyricsBody.code, 'LYRICS_NOT_FOUND');
  assert.equal(noLyricsBody.details.tried.length, 3);
  assert.equal(noLyricsBody.details.tried[0].id, failingTracks[0].id);
});

test('API: search upstream failures are mapped to 502', async (t) => {
  const ctx = await startApp({
    searchService: fakeSearchService(() => {
      throw new AppError(502, 'SEARCH_UPSTREAM_ERROR', 'Spotify search is temporarily unavailable.');
    })
  });
  t.after(() => ctx.close());

  const searchRes = await fetch(`${ctx.baseUrl}/api/search?q=teste`);
  assert.equal(searchRes.status, 502);
  assert.equal((await searchRes.json()).code, 'SEARCH_UPSTREAM_ERROR');

  const lyricsRes = await fetch(`${ctx.baseUrl}/api/lyrics?q=teste`);
  assert.equal(lyricsRes.status, 502);
  assert.equal((await lyricsRes.json()).code, 'SEARCH_UPSTREAM_ERROR');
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

test('Faixa: a interface e os conversores ficam restritos ao servidor local', async t => {
  const local=await startApp({env:{HOST:'127.0.0.1'}});
  const shared=await startApp({env:{HOST:'0.0.0.0'}});
  t.after(()=>local.close());
  t.after(()=>shared.close());
  const page=await fetch(local.baseUrl+'/');
  assert.match(await page.text(),/studio\.js/);
  assert.doesNotMatch(page.headers.get('content-security-policy'),/unsafe-inline/);
  for (const path of ['/studio.css','/studio.js']) {
    assert.equal((await fetch(local.baseUrl+path)).status,200);
  }
  const post={method:'POST',headers:{'content-type':'application/json'},body:'{}'};
  assert.equal((await fetch(local.baseUrl+'/api/media/search',post)).status,400);
  assert.equal((await fetch(shared.baseUrl+'/api/media/search',post)).status,404);
  assert.doesNotMatch(await (await fetch(shared.baseUrl+'/')).text(),/studio\.js/);
});
