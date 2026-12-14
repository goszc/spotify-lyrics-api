import http from 'node:http';
import dotenv from 'dotenv';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/lib/logger.js';
import { createServices } from '../src/bootstrap.js';

dotenv.config({ quiet: true });

const trackId = process.argv[2] || '7wglwZzZoWUr8sOECwpu6L';
const config = loadConfig(process.env);
const logger = createLogger({ level: process.env.LIVE_LOG_LEVEL || 'warn', format: 'pretty' });
const { app, authService } = createServices({ config, logger });

const status = authService.getStatus();
if (!status.configured) {
  console.error('✖ Credenciais não configuradas. Defina SP_DC (ou SP_ACCESS_TOKEN) no .env antes de rodar o teste live.');
  process.exit(2);
}

const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

let failed = false;
const check = (condition, label, detail = '') => {
  if (condition) {
    console.log(`✔ ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed = true;
    console.error(`✖ ${label}${detail ? ` — ${detail}` : ''}`);
  }
};

try {
  console.log(`Testando track ${trackId} via ${base}\n`);

  const health = await fetch(`${base}/health`).then((response) => response.json());
  check(health.status === 'ok', '/health', `v${health.version}`);

  const readyResponse = await fetch(`${base}/ready`);
  const ready = await readyResponse.json();
  check(readyResponse.status === 200 && ready.ready === true, '/ready', `modo=${ready.auth?.authMode}`);

  const jsonResponse = await fetch(`${base}/api/lyrics?trackId=${encodeURIComponent(trackId)}`);
  const json = await jsonResponse.json();
  check(jsonResponse.status === 200 && Array.isArray(json.lines) && json.lines.length > 0, '/api/lyrics JSON', `HTTP ${jsonResponse.status}, syncType=${json.syncType}, ${json.lines?.length ?? 0} linhas`);
  if (jsonResponse.status === 200 && Array.isArray(json.lines)) {
    for (const line of json.lines.slice(0, 3)) console.log(`   ${line.words}`);
  } else {
    console.log('   resposta:', JSON.stringify(json));
  }

  const lrcResponse = await fetch(`${base}/api/lyrics/${encodeURIComponent(trackId)}?format=lrc`);
  const lrc = await lrcResponse.json();
  check(
    lrcResponse.status === 200 && Array.isArray(lrc.lines) && /^\d{2}:\d{2}\.\d{2}$/.test(lrc.lines[0]?.timeTag || ''),
    '/api/lyrics/:trackId?format=lrc',
    `HTTP ${lrcResponse.status}, primeira linha [${lrc.lines?.[0]?.timeTag}] ${lrc.lines?.[0]?.words}`
  );

  const lrcRawResponse = await fetch(`${base}/api/lyrics?trackId=${encodeURIComponent(trackId)}&format=lrc&raw=1`);
  const lrcRaw = await lrcRawResponse.text();
  check(
    lrcRawResponse.status === 200 && (lrcRawResponse.headers.get('content-type') || '').includes('text/plain') && lrcRaw.startsWith('['),
    '/api/lyrics?format=lrc&raw=1',
    `HTTP ${lrcRawResponse.status}, ${lrcRaw.split('\n').length} linhas de arquivo`
  );

  const srtRawResponse = await fetch(`${base}/api/lyrics/${encodeURIComponent(trackId)}?format=srt&raw=1`);
  const srtRaw = await srtRawResponse.text();
  check(
    srtRawResponse.status === 200 && srtRaw.startsWith('1\n') && srtRaw.includes(' --> '),
    '/api/lyrics/:trackId?format=srt&raw=1',
    `HTTP ${srtRawResponse.status}, ${srtRaw.split('\n\n').length} blocos`
  );

  const txtRawResponse = await fetch(`${base}/api/lyrics/${encodeURIComponent(trackId)}?format=txt&raw=1`);
  const txtRaw = await txtRawResponse.text();
  check(
    txtRawResponse.status === 200 && txtRaw.trim().length > 0 && json.lines?.length > 0 && txtRaw.trim().split('\n')[0] === json.lines[0].words,
    '/api/lyrics/:trackId?format=txt&raw=1',
    `HTTP ${txtRawResponse.status}, ${txtRaw.length} caracteres`
  );

  const invalidResponse = await fetch(`${base}/api/lyrics?trackId=abc`);
  const invalid = await invalidResponse.json();
  check(invalidResponse.status === 400 && invalid.code === 'INVALID_TRACK_ID', 'validação de track inválido', `HTTP ${invalidResponse.status} ${invalid.code}`);

  // Second call should be served from cache (same result, much faster)
  const cacheStart = performance.now();
  const cachedResponse = await fetch(`${base}/api/lyrics?trackId=${encodeURIComponent(trackId)}`);
  const cachedJson = await cachedResponse.json();
  const cacheMs = Math.round(performance.now() - cacheStart);
  check(cachedResponse.status === 200 && cachedJson.lines?.[0]?.words === json.lines?.[0]?.words, 'cache de resposta', `${cacheMs} ms`);
} catch (error) {
  failed = true;
  console.error('✖ Erro inesperado:', error.message);
} finally {
  server.close();
  server.closeIdleConnections?.();
  app.locals.apiLimiter?.stop();
}

console.log(failed ? '\nResultado: FALHOU' : '\nResultado: TUDO OK');
process.exit(failed ? 1 : 0);
