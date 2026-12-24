import express from 'express';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile, stat } from 'node:fs/promises';
import { existsSync, createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { parseTrackRef } from '../utils/trackId.js';

const run = promisify(execFile);
const allowed = new Set([
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'TEMP',
  'TMP',
  'TMPDIR',
  'USERPROFILE',
  'HOME',
  'APPDATA',
  'LOCALAPPDATA',
  'LANG',
  'LC_ALL',
  'COMSPEC'
]);
export function mediaEnvironment(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => allowed.has(key.toUpperCase())));
}
const home = fileURLToPath(new URL('../../', import.meta.url));
const localTool = resolve(home, '../.venv-media/Scripts/yt-dlp.exe');
const yt = process.env.YTDLP_PATH || (existsSync(localTool) ? localTool : 'yt-dlp');
const ff = process.env.FFMPEG_PATH || 'ffmpeg';
const max = 100 * 1024 * 1024;
const validId = /^[\w-]{11}$/;
const yargs = [
  '--ignore-config',
  '--no-playlist',
  '--no-warnings',
  '--encoding',
  'utf-8',
  '--retries',
  '1',
  '--socket-timeout',
  '12',
  '--js-runtimes',
  'node:' + process.execPath
];
const fail = (status, message) => Object.assign(new Error(message), { publicStatus: status });

export function videoId(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return null;
    const id =
      u.hostname === 'youtu.be'
        ? u.pathname.slice(1)
        : /^(www\.|music\.|m\.)?youtube\.com$/.test(u.hostname)
          ? u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|embed)\/([^/]+)/)?.[1]
          : null;
    return id && validId.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function publicIPv4(ip) {
  const [a, b, c] = ip.split('.').map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && [0, 168].includes(b)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && [18, 19, 51].includes(b)) ||
    (a === 203 && b === 0 && c === 113)
  );
}

async function direct(raw, dest, signal, depth = 0) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw fail(400, 'Link inválido.');
  }
  if (
    depth > 4 ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    url.hostname.includes(':')
  )
    throw fail(400, 'Use um endereço HTTPS público de áudio.');
  const { address } = await lookup(url.hostname, { family: 4 });
  if (!publicIPv4(address)) throw fail(400, 'Endereço de rede restrito.');
  const response = await new Promise((ok, bad) => {
    get(url, { signal, agent: false, family: 4, lookup: (_h, _o, cb) => cb(null, address, 4) }, ok).on(
      'error',
      bad
    );
  });
  if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
    response.destroy();
    return direct(new URL(response.headers.location, url).href, dest, signal, depth + 1);
  }
  if (
    response.statusCode !== 200 ||
    !/^(audio\/|video\/|application\/octet-stream)/i.test(response.headers['content-type'] || '')
  ) {
    response.destroy();
    throw fail(422, 'O endereço não entregou áudio ou vídeo. Use o link direto do arquivo.');
  }
  let bytes = 0;
  await pipeline(
    response,
    new Transform({
      transform(chunk, enc, cb) {
        bytes += chunk.length;
        cb(bytes > max ? fail(413, 'Limite de 100 MB.') : null, chunk);
      }
    }),
    createWriteStream(dest),
    { signal }
  );
}

async function find(q, options) {
  if (typeof q !== 'string' || !q.trim() || q.length > 300) throw fail(400, 'Informe uma música ou um link.');
  let title = q.trim();
  const track = parseTrackRef(title);
  const id = videoId(title);
  if (track) {
    const response = await fetch(
      'https://open.spotify.com/oembed?url=' + encodeURIComponent('https://open.spotify.com/track/' + track),
      { signal: options.signal }
    );
    if (!response.ok) throw fail(422, 'Faixa indisponível. Busque pelo nome e artista.');
    title = (await response.json()).title;
    if (!title) throw fail(422, 'Não foi possível identificar a faixa.');
  } else if (!id && /^https?:/i.test(title)) {
    throw fail(400, 'Para links diretos, escolha Arquivo ou URL.');
  }
  const url = id ? 'https://www.youtube.com/watch?v=' + id : 'ytsearch5:' + title;
  const { stdout } = await run(
    yt,
    [
      ...yargs,
      '--flat-playlist',
      '--skip-download',
      '--print',
      '%(.{id,title,channel,uploader,duration,is_live})j',
      '--',
      url
    ],
    options
  );
  const items = stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((x) => validId.test(x.id) && !x.is_live && !(x.duration > 1800))
    .map((x) => ({ id: x.id, title: x.title, artist: x.channel || x.uploader || '', duration: x.duration }));
  return { title, track, items };
}

export function mediaRouter() {
  const router = express.Router();
  let active = 0;
  router.use((req, res, next) => {
    const host = req.headers.host || '';
    if (
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
      !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) ||
      (req.headers.origin && req.headers.origin !== 'http://' + host) ||
      (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site']))
    ) {
      return res.status(403).json({ error: 'Disponível apenas no aplicativo local.' });
    }
    res.removeHeader('Access-Control-Allow-Origin');
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'POST') return res.sendStatus(405);
    if (active >= 2) return res.status(429).json({ error: 'Aguarde uma das operações terminar.' });
    active++;
    const controller = new AbortController();
    res.once('close', () => {
      active--;
      controller.abort();
    });
    res.locals.options = {
      env: mediaEnvironment(process.env),
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(180000)])
    };
    next();
  });
  router.post('/search', async (req, res) => res.json(await find(req.body?.q, res.locals.options)));
  router.post('/mp3', express.raw({ type: 'application/octet-stream', limit: max }), async (req, res) => {
    const options = res.locals.options;
    const rate = String(req.query.kbps ?? '192');
    if (!['128', '192', '256', '320'].includes(rate)) throw fail(400, 'Taxa inválida.');
    const dir = await mkdtemp(join(tmpdir(), 'lyrics-'));
    const input = join(dir, 'source');
    const output = join(dir, 'audio.mp3');
    try {
      if (Buffer.isBuffer(req.body) && req.body.length) {
        await writeFile(input, req.body);
        req.body = {};
      } else if (typeof req.body?.id === 'string' && validId.test(req.body.id)) {
        await run(
          yt,
          [
            ...yargs,
            '--no-progress',
            '--max-filesize',
            '100M',
            '--match-filter',
            '!is_live & duration <= 1800',
            '-f',
            'bestaudio/best',
            '-o',
            input,
            '--',
            'https://www.youtube.com/watch?v=' + req.body.id
          ],
          options
        );
      } else if (typeof req.body?.url === 'string') await direct(req.body.url, input, options.signal);
      else throw fail(400, 'Escolha um vídeo, link ou arquivo.');
      if (!existsSync(input) || (await stat(input)).size > max)
        throw fail(413, 'Fonte indisponível ou acima dos limites.');
      const title =
        String(req.body?.title || req.query.title || 'Audio')
          .replace(/[\x00-\x1f<>:"/\\|?*]/g, ' ')
          .trim()
          .slice(0, 120) || 'Audio';
      try {
        await run(
          ff,
          [
            '-nostdin',
            '-v',
            'error',
            '-protocol_whitelist',
            'file',
            '-format_whitelist',
            'mp3,wav,flac,ogg,aac,mov,matroska,webm,asf,aiff,ape,ac3,mpegts,mpeg,opus',
            '-i',
            input,
            '-t',
            '1800',
            '-map',
            '0:a:0',
            '-vn',
            '-map_metadata',
            '-1',
            '-metadata',
            'title=' + title,
            '-c:a',
            'libmp3lame',
            '-b:a',
            rate + 'k',
            '-ar',
            '44100',
            '-ac',
            '2',
            output
          ],
          options
        );
      } catch (err) {
        if (err.code === 'ENOENT' || options.signal.aborted) throw err;
        throw fail(422, 'Não foi possível converter o áudio. Confira o formato do arquivo.');
      }
      await new Promise((ok, bad) => res.download(output, title + '.mp3', (err) => (err ? bad(err) : ok())));
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  router.use((err, req, res, next) => {
    if (res.headersSent || res.destroyed) return next(err);
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Limite de 100 MB.' });
    const message =
      err.code === 'ENOENT'
        ? 'Confira a instalação de FFmpeg e yt-dlp.'
        : 'A fonte não respondeu ou bloqueou o acesso. Tente outro resultado ou arquivo.';
    res.status(err.publicStatus || 502).json({ error: err.publicStatus ? err.message : message });
  });
  return router;
}
