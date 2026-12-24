'use strict';
const $ = (id) => document.getElementById(id);
const q = $('q'),
  file = $('file'),
  results = $('results'),
  player = $('player');
const el = (tag, text = '', cls = '') => {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = cls;
  return node;
};
function action(label, fn, cls = '') {
  const button = el('button', label, cls);
  button.type = 'button';
  button.onclick = fn;
  return button;
}
function link(label, url, filename) {
  const a = el('a', label);
  a.href = url;
  if (filename) a.download = filename;
  else {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  return a;
}
function nameOf(text) {
  return (
    text
      .replace(/[\x00-\x1f<>:"/\\|?*]/g, ' ')
      .trim()
      .slice(0, 120) || 'Audio'
  );
}
const clock = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
const size = (n) => (n < 1048576 ? Math.ceil(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
const descriptions = {
  music: [
    'Nome e artista ou link do Spotify ou YouTube',
    'Buscar →',
    'O áudio vem do YouTube. Confira a versão, o canal e a duração antes de baixar.'
  ],
  lyrics: [
    'Nome e artista ou link do Spotify',
    'Buscar letra →',
    'Letras do Spotify em LRC, TXT, SRT ou JSON.'
  ],
  file: [
    'https://exemplo.com/audio.wav',
    'Gerar MP3 ↓',
    'Até 100 MB. Arquivos e links diretos são convertidos até os primeiros 30 minutos.'
  ]
};
let mode = 'music',
  query = '',
  direct = '',
  selected,
  searchController,
  activeTrack,
  lyrics = [],
  currentLine = -1;
const recent = [],
  jobs = [];
function selectFile(f) {
  selected = f;
  if (f) q.value = '';
  file.value = '';
  q.required = mode !== 'file' || !selected;
  $('filename').textContent = f
    ? f.name + ' · ' + size(f.size)
    : 'Arraste um arquivo ou clique para escolher';
}
file.onchange = () => selectFile(file.files[0]);
q.oninput = () => {
  if (mode === 'file' && q.value) selectFile(null);
};
const drop = file.parentElement;
drop.ondragover = (e) => {
  e.preventDefault();
  drop.classList.add('hover');
};
drop.ondragleave = () => drop.classList.remove('hover');
drop.ondrop = (e) => {
  e.preventDefault();
  drop.classList.remove('hover');
  selectFile(e.dataTransfer.files[0]);
};
function showStatus(text = '', busy = false) {
  $('loading').hidden = !text;
  $('status').textContent = text;
  $('stop').hidden = !busy;
  $('loading').classList.toggle('busy', busy);
}
function cancel() {
  searchController?.abort();
  searchController = null;
  showStatus();
  $('welcome').hidden = results.childElementCount > 0;
}
$('stop').onclick = cancel;
function clearResults() {
  results.replaceChildren();
  lyrics = [];
  currentLine = -1;
}
function switchMode(next) {
  cancel();
  clearResults();
  $('welcome').hidden = false;
  if (mode === 'file') direct = q.value;
  else query = q.value;
  mode = next;
  q.value = mode === 'file' ? direct : query;
  for (const b of document.querySelectorAll('[data-mode]')) {
    b.classList.toggle('active', b.dataset.mode === mode);
    b.setAttribute('aria-pressed', b.dataset.mode === mode);
  }
  $('upload').hidden = mode !== 'file';
  $('rate').hidden = mode === 'lyrics';
  q.required = mode !== 'file' || !selected;
  [q.placeholder, $('go').textContent, $('hint').textContent] = descriptions[mode];
  renderRecent();
}
for (const b of document.querySelectorAll('[data-mode],[data-guide]'))
  b.onclick = () => {
    switchMode(b.dataset.mode || b.dataset.guide);
    q.focus();
  };
function remember(value) {
  if (!value || /https?:|spotify:|[?&=]/i.test(value) || value.length > 90 || /^[a-zA-Z0-9]{22}$/.test(value))
    return;
  const index = recent.indexOf(value);
  if (index >= 0) recent.splice(index, 1);
  recent.unshift(value);
  recent.splice(4);
  renderRecent();
}
function renderRecent() {
  const box = $('recent');
  box.replaceChildren(el('span', 'Nesta sessão', 'sub'));
  box.hidden = !recent.length || mode === 'file';
  for (const v of recent)
    box.append(
      action(v, () => {
        q.value = v;
        $('form').requestSubmit();
      })
    );
  box.append(
    action('Limpar', () => {
      recent.length = 0;
      renderRecent();
    })
  );
}
async function request(url, data, signal) {
  const binary = data instanceof File;
  const response = await fetch(url, {
    signal,
    ...(data
      ? {
          method: 'POST',
          headers: { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' },
          body: binary ? data : JSON.stringify(data)
        }
      : {})
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    if (response.status === 404 && url.startsWith('/api/media'))
      throw Error('Inicie o Faixa na máquina local para converter.');
    throw Error(err.error || 'Não foi possível concluir. Tente novamente.');
  }
  return response;
}
async function search(work) {
  cancel();
  clearResults();
  $('welcome').hidden = true;
  const ctrl = (searchController = new AbortController());
  showStatus(mode === 'music' ? 'Buscando no YouTube…' : 'Consultando o Spotify…', true);
  try {
    const render = await work(ctrl.signal);
    if (!ctrl.signal.aborted) {
      showStatus();
      render();
    }
  } catch (e) {
    if (!ctrl.signal.aborted) showStatus(e.message);
  } finally {
    if (searchController === ctrl) searchController = null;
  }
}
function openLyrics(value) {
  switchMode('lyrics');
  q.value = value;
  $('form').requestSubmit();
}
async function music(value, signal) {
  const data = await (await request('/api/media/search', { q: value }, signal)).json();
  if (!data.items.length) throw Error('Nenhum resultado de até 30 minutos. Tente outro título.');
  return () => {
    remember(value);
    const meta = el('div', '', 'meta');
    meta.append(
      el('h2', 'YouTube · ' + data.items.length + ' resultado' + (data.items.length === 1 ? '' : 's'))
    );
    const key = data.track || (/^https?:/i.test(value) ? data.items[0].title : value);
    meta.append(action('Buscar letra ↗', () => openLyrics(key)));
    results.append(meta);
    data.items.forEach((x, i) => {
      const row = el('div', '', 'item'),
        info = el('div', '', 'grow');
      info.append(
        el('strong', x.title),
        el('span', [x.artist, x.duration ? clock(x.duration) : ''].filter(Boolean).join(' · '), 'sub')
      );
      const b = action(
        'Baixar MP3 ↓',
        () => enqueue({ id: x.id, title: x.title, artist: x.artist }, x.title, key),
        'small'
      );
      row.append(
        el('span', '0' + (i + 1), 'idx'),
        info,
        link('Ouvir ↗', 'https://www.youtube.com/watch?v=' + x.id),
        b
      );
      results.append(row);
    });
  };
}
async function versions(value, signal) {
  const data = await (await request('/api/search?' + new URLSearchParams({ q: value }), null, signal)).json();
  if (!data.tracks.length) throw Error('Nenhuma outra versão encontrada.');
  return () => {
    results.append(el('h2', 'Escolha uma versão'));
    for (const t of data.tracks)
      results.append(action(t.name + ' · ' + t.artists.join(', '), () => openLyrics(t.id), 'item'));
  };
}
async function loadLyrics(value, signal) {
  const ref = /^(https?:|spotify:|[a-zA-Z0-9]{22}$)/i.test(value);
  const params = new URLSearchParams(ref ? { url: value } : { q: value });
  const r = await request('/api/lyrics?' + params, null, signal),
    data = await r.json();
  const id = r.headers.get('x-spotify-track-id');
  return () => {
    remember(value);
    const name = data.track?.name || 'Letra',
      meta = el('div', '', 'meta');
    meta.append(el('h2', name));
    if (!ref) meta.append(action('Outras versões', () => search((s) => versions(value, s))));
    results.append(meta);
    const actions = el('div', '', 'actions');
    for (const fmt of ['lrc', 'txt', 'srt', 'json']) {
      const p = new URLSearchParams(id ? { trackId: id } : params);
      p.set('format', fmt);
      p.set('raw', '1');
      actions.append(link(fmt.toUpperCase() + ' ↓', '/api/lyrics?' + p, nameOf(name) + '.' + fmt));
    }
    results.append(actions);
    const lines = el('div');
    lines.id = 'lines';
    const synced = data.syncType !== 'UNSYNCED';
    if (synced && activeTrack)
      results.append(el('p', 'Clique em um verso para avançar no áudio atual.', 'hint'));
    for (const l of data.lines) {
      const time = Number(l.startTimeMs) / 1000;
      const seek = synced && Number.isFinite(time) && time >= 0;
      const line =
        seek && activeTrack
          ? action(
              '',
              () => {
                player.currentTime = time;
              },
              'lyric'
            )
          : el('div', '', 'lyric');
      if (seek) {
        line.append(el('time', clock(time)));
        lyrics.push({ line, time });
      }
      line.append(el('span', l.words || '♪'));
      lines.append(line);
    }
    results.append(lines);
    syncLyrics();
  };
}
function syncLyrics() {
  if (!lyrics.length || !activeTrack) return;
  const next = lyrics.findLastIndex((x) => x.time <= player.currentTime);
  if (next === currentLine) return;
  lyrics[currentLine]?.line.classList.remove('current');
  currentLine = next;
  const line = lyrics[next]?.line;
  if (line) {
    line.classList.add('current');
    const box = $('lines');
    box.scrollTop +=
      line.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight * 0.4;
  }
}
player.ontimeupdate = syncLyrics;
function openPlayer(job) {
  activeTrack = job;
  player.src = job.url;
  $('now').textContent = job.title;
  $('save').href = job.url;
  $('save').download = job.title + '.mp3';
  $('deck').hidden = false;
  document.body.classList.add('playing');
  if (lyrics.length) {
    clearResults();
    $('welcome').hidden = false;
  }
}
function closePlayer() {
  player.pause();
  player.removeAttribute('src');
  player.load();
  activeTrack = null;
  $('deck').hidden = true;
  document.body.classList.remove('playing');
  if (lyrics.length) {
    clearResults();
    $('welcome').hidden = false;
  }
}
$('close').onclick = closePlayer;
$('follow').onclick = () => {
  if (activeTrack) openLyrics(activeTrack.key);
};
function removeJob(job) {
  job.controller?.abort();
  if (job === activeTrack) closePlayer();
  if (job.url) URL.revokeObjectURL(job.url);
  const i = jobs.indexOf(job);
  if (i >= 0) jobs.splice(i, 1);
  renderJobs();
}
$('clear').onclick = () => {
  for (const job of [...jobs]) if (!['busy', 'waiting'].includes(job.state)) removeJob(job);
};
function renderJobs() {
  const box = $('jobs');
  box.replaceChildren();
  $('empty').hidden = !!jobs.length;
  $('count').textContent = jobs.length;
  $('clear').hidden = !jobs.some((j) => ['complete', 'error'].includes(j.state));
  for (const job of jobs) {
    const row = el('div', '', 'job ' + job.state),
      controls = el('div', '', 'controls');
    row.append(el('strong', job.title), el('div', job.rate + ' kbps · ' + job.message, 'phase'));
    if (job.state === 'complete') {
      controls.append(
        action('Player', () => {
          openPlayer(job);
          player.play().catch(() => {});
        }),
        link('Salvar ↓', job.url, job.title + '.mp3')
      );
    } else if (job.state === 'error')
      controls.append(
        action('Tentar de novo', () => {
          job.state = 'waiting';
          job.message = 'Na fila';
          renderJobs();
          pump();
        })
      );
    controls.append(
      action(['busy', 'waiting'].includes(job.state) ? 'Cancelar' : 'Remover', () => removeJob(job))
    );
    row.append(controls);
    box.append(row);
  }
}
function enqueue(source, title, key) {
  const rate = parseInt($('rate').value);
  const msg =
    source instanceof File && source.size > 104857600
      ? 'O arquivo excede 100 MB.'
      : jobs.length >= 10
        ? 'Fila cheia. Remova itens para continuar.'
        : jobs.some(
              (j) =>
                j.rate === rate &&
                (j.source === source ||
                  (source.id && source.id === j.source.id) ||
                  (source.url && source.url === j.source.url))
            )
          ? 'Esta fonte já está na fila com a mesma qualidade.'
          : '';
  if (msg) {
    showStatus(msg);
    return;
  }
  showStatus();
  jobs.push({ source, rate, title: nameOf(title), key, state: 'waiting', message: 'Na fila' });
  renderJobs();
  pump();
  if (matchMedia('(max-width:950px)').matches) $('jobs').lastElementChild.scrollIntoView({ block: 'center' });
}
let running = false;
async function pump() {
  if (running) return;
  const job = jobs.find((j) => j.state === 'waiting');
  if (!job) return;
  running = true;
  job.state = 'busy';
  job.message = 'Convertendo…';
  job.controller = new AbortController();
  renderJobs();
  try {
    const params = new URLSearchParams({ kbps: job.rate, title: job.title });
    const response = await request('/api/media/mp3?' + params, job.source, job.controller.signal);
    const blob = await response.blob();
    if (job.controller.signal.aborted) return;
    job.url = URL.createObjectURL(blob);
    job.state = 'complete';
    job.message = size(blob.size);
    if (!activeTrack) openPlayer(job);
    link('Salvar', job.url, job.title + '.mp3').click();
  } catch (e) {
    job.state = 'error';
    job.message = e.message;
  } finally {
    running = false;
    renderJobs();
    pump();
  }
}
$('form').onsubmit = (e) => {
  e.preventDefault();
  const value = q.value.trim();
  if (mode === 'file') {
    let title = selected ? selected.name.replace(/\.[^.]+$/, '') : 'Audio';
    if (!selected) {
      try {
        const path = new URL(value);
        if (path.protocol !== 'https:') throw Error();
        title = decodeURIComponent(path.pathname.split('/').pop()).replace(/\.[^.]+$/, '') || 'Audio';
      } catch {
        showStatus('Informe um link HTTPS válido ou escolha um arquivo.');
        return;
      }
    }
    enqueue(selected || { url: value }, title, title);
    return;
  }
  if (!value) return;
  search((s) => (mode === 'lyrics' ? loadLyrics(value, s) : music(value, s)));
};
switchMode(mode);
fetch('/ready')
  .then((r) => {
    if (!r.ok) throw Error();
    $('health').textContent = 'API online';
    $('health').classList.add('online');
  })
  .catch(() => ($('health').textContent = 'Letras indisponíveis'));
