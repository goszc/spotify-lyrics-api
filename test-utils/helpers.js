import { loadConfig } from '../src/config.js';

export const TRACK_ID = '7wglwZzZoWUr8sOECwpu6L';
export const SEARCH_TRACK_ID = '3jhqpJK154neWpSjMRvQwa';

// Snapshot of xyloflake/spot-secrets-go secretDict.json version 61, used as a test vector.
export const SECRET_DICT_V61 = {
  61: [44, 55, 47, 42, 70, 40, 34, 114, 76, 74, 50, 111, 120, 97, 75, 76, 94, 102, 43, 69, 49, 120, 118, 80, 64, 78]
};

export const SECRET_BASE32_V61 = 'GM3TMMJTGYZTQNZVGM4DINJZHA4TGOBYGMZTCMRTGEYDSMJRHE4TEOBUG4YTCMRUGQ4DQOJUGQYTAMRRGA2TCMJSHE3TCMBY';

export const SAMPLE_LYRICS_RESPONSE = {
  lyrics: {
    syncType: 'LINE_SYNCED',
    lines: [
      { startTimeMs: '240', words: 'São Paulo, dia primeiro de outubro de 1992', syllables: [], endTimeMs: '0' },
      { startTimeMs: '5660', words: 'Oito horas da manhã', syllables: [], endTimeMs: '0' }
    ]
  }
};

export const SAMPLE_LYRICS_3 = {
  lyrics: {
    syncType: 'LINE_SYNCED',
    lines: [
      { startTimeMs: '1000', words: 'Linha um', syllables: [] },
      { startTimeMs: '3000', words: 'Linha dois', syllables: [] },
      { startTimeMs: '5000', words: 'Linha três', syllables: [] }
    ]
  }
};

export const SAMPLE_SEARCH_TRACKS = [
  {
    id: TRACK_ID,
    name: 'Diário de um Detento',
    artists: ["Racionais MC's"],
    album: 'Sobrevivendo no Inferno',
    durationMs: 451000,
    url: `https://open.spotify.com/track/${TRACK_ID}`
  },
  {
    id: '0ZMu7guOfQUO4fu5W8VmfB',
    name: 'Diario de um Detento - Ao Vivo',
    artists: ["Racionais MC's"],
    album: '1000 Trutas 1000 Tretas (Ao Vivo)',
    durationMs: 198786,
    url: 'https://open.spotify.com/track/0ZMu7guOfQUO4fu5W8VmfB'
  }
];

/** Builds a Pathfinder `searchDesktop` payload in the real web-player wrapper shape. */
export function buildSearchPayload(tracks) {
  return {
    data: {
      searchV2: {
        tracksV2: {
          totalCount: tracks.length,
          items: tracks.map((track) => ({
            item: {
              __typename: 'TrackResponseWrapper',
              data: {
                __typename: 'Track',
                id: track.id,
                uri: `spotify:track:${track.id}`,
                name: track.name,
                artists: {
                  items: (track.artists || []).map((artistName) => ({ profile: { name: artistName } }))
                },
                albumOfTrack: { name: track.album ?? null },
                duration: { totalMilliseconds: track.durationMs ?? 0 }
              }
            }
          }))
        }
      }
    }
  };
}

export function makeConfig(overrides = {}) {
  return loadConfig({ ...overrides });
}

export function createFetchMock(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const call = {
      url: String(url),
      method: init.method || 'GET',
      headers: init.headers || {},
      body: init.body
    };
    calls.push(call);
    const response = await handler(call, calls.length - 1);
    if (!response) throw new Error(`No mock response configured for ${call.url}`);
    return response;
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

export function jsonResponse(status, data) {
  const text = typeof data === 'string' ? data : JSON.stringify(data);
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text
  };
}

export function textResponse(status, text, contentType = 'text/javascript') {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'content-type': contentType }),
    text: async () => text
  };
}

export function createFakeSecretsManager({ version = '61' } = {}) {
  let currentVersion = String(version);
  const state = { ensureCalls: 0, forceCalls: 0, generateCalls: [] };
  return {
    state,
    setVersion(value) {
      currentVersion = String(value);
    },
    async ensureFresh() {
      state.ensureCalls++;
      return {};
    },
    async forceRefresh() {
      state.forceCalls++;
      currentVersion = String(Number(currentVersion) + 1);
      return {};
    },
    async generatePair(serverTimeMs, localTimeMs) {
      state.generateCalls.push({ serverTimeMs, localTimeMs, version: currentVersion });
      return { version: currentVersion, totp: '111111', totpServer: '222222' };
    },
    snapshot() {
      return { version: currentVersion, fetchedAt: 1 };
    }
  };
}
