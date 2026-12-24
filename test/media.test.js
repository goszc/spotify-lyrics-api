import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { mediaRouter, publicIPv4, videoId } from '../src/routes/media.js';

test('media: somente vídeos identificáveis', () => {
  assert.equal(videoId('https://youtu.be/aqz-KE-bpKQ?t=4'), 'aqz-KE-bpKQ');
  assert.equal(videoId('https://www.youtube.com/watch?v=aqz-KE-bpKQ&list=abcd'), 'aqz-KE-bpKQ');
  assert.equal(videoId('https://youtube.com.example.org/watch?v=aqz-KE-bpKQ'), null);
  assert.equal(videoId('https://youtu.be/abc'), null);
});
test('media: endereços de rede restritos', () => {
  for (const ip of [
    '127.0.0.1',
    '10.1.1.1',
    '169.254.169.254',
    '192.168.0.1',
    '172.17.1.1',
    '100.64.0.2',
    '0.0.0.0',
    '224.0.0.1'
  ]) {
    assert.equal(publicIPv4(ip), false);
  }
  assert.equal(publicIPv4('8.8.8.8'), true);
});
test('media: valida origem, taxa, endereço e fonte antes de baixar', async (t) => {
  const app = express();
  app.use(express.json(), mediaRouter());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const post = (path, body, headers = {}) =>
    fetch('http://127.0.0.1:' + server.address().port + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body)
    });
  assert.equal((await post('/mp3', {}, { Origin: 'https://example.org' })).status, 403);
  assert.equal((await post('/mp3?kbps=1000', {})).status, 400);
  assert.equal((await post('/mp3', { url: 'https://127.0.0.1/private' })).status, 400);
  assert.equal((await post('/mp3', { url: 'file:///test.mp3' })).status, 400);
  assert.equal((await post('/search', { q: '' })).status, 400);
  assert.equal((await post('/mp3', { id: '---' })).status, 400);
});

test('media: os conversores recebem somente variáveis de execução', async () => {
  const { mediaEnvironment } = await import('../src/routes/media.js');
  assert.deepEqual(
    mediaEnvironment({ Path: 'bin', TEMP: 'tmp', PRIVATE_VALUE: 'ignored', API_KEY: 'ignored' }),
    { Path: 'bin', TEMP: 'tmp' }
  );
});
