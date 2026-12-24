# Spotify Lyrics API

[![Node.js](https://img.shields.io/badge/node-%3E%3D20-1ed760)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-1ed760)](./LICENSE)

API **não oficial** para buscar letras sincronizadas do Spotify em **JSON, LRC, SRT e TXT**, por **link/ID** ou **pelo nome da música**, com autenticação resiliente (TOTP rotativo, cache de token e pool de cookies `sp_dc`), busca integrada com descoberta automática de hash, cache de respostas, rate limit, logs estruturados, testes e documentação OpenAPI.

> [!WARNING]
> Este projeto usa endpoints internos/não documentados do Spotify e pode violar os [Termos de Serviço do Spotify](https://www.spotify.com/legal/end-user-agreement/). Use por sua conta e risco. Não armazene nem redistribua letras protegidas por direitos autorais sem autorização.

---

## Destaques

- **Formatos:** `json` (original do Spotify), `lrc`, `srt` e `txt` — em JSON ou como arquivo texto puro (`raw=1`).
- **Busca por nome:** `GET /api/lyrics?q=Diário+de+um+Detento&artist=Racionais+MC's` resolve a faixa sozinho; `GET /api/search?q=...` lista candidatas. Usa o backend de busca do web player do Spotify (`searchDesktop`) e descobre automaticamente o hash atual se o Spotify rotacionar.
- **Fallback inteligente:** se a primeira faixa encontrada não tiver letra no Spotify, a API tenta as próximas candidatas (até `SEARCH_LYRICS_ATTEMPTS`, padrão 3) e devolve os metadados da faixa escolhida.
- **Autenticação atualizada:** fluxo `web-player` com `totp`, `totpServer` (hora do servidor) e `totpVer` atual; segredos TOTP são baixados do upstream, armazenados em cache e renovados automaticamente (inclusive quando o Spotify sinaliza `totpVerExpired` ou responde HTTP 400).
- **Pool de cookies `SP_DC`:** aceita vários cookies separados por vírgula; se um for rejeitado (401/403 ou token anônimo), o próximo é tentado automaticamente, com cooldown dos cookies inválidos.
- **Token caching + single-flight:** um único request de token por vez, reaproveitado até perto de expirar.
- **Cache de letras e buscas:** TTL + LRU em memória, com deduplicação de requisições concorrentes.
- **Resiliência:** timeouts em todas as chamadas, retry para erros transitórios (5xx/429/rede), erros claros com códigos estáveis (`SP_DC_MISSING`, `SP_DC_INVALID`, `TRACK_NOT_FOUND`, `LYRICS_NOT_FOUND`, etc.).
- **Segurança:** cookie e token nunca aparecem em logs ou respostas; headers de segurança e CSP; limite de payload; `X-Request-Id`; CORS configurável.
- **Observabilidade:** `/health`, `/ready`, logs em texto ou JSON.
- **Interface web** em `/` para testar a API direto no navegador (digite o nome da música!), **OpenAPI 3.0** em `/openapi.json`.
- **Qualidade:** suíte de testes com `node --test` (72 testes, sem dependências de teste), Dockerfile multi-stage non-root, `docker-compose.yml`, teste live (`npm run test:live`) e deploy pronto para Vercel/Render/Railway/VPS.

---

## Início rápido

### 1. Requisitos

- Node.js **20+**
- Um cookie `sp_dc` de uma sessão logada em [open.spotify.com](https://open.spotify.com)

### 2. Instalação

```bash
git clone https://github.com/goszc/spotify-lyrics-api.git
cd spotify-lyrics-api
npm install
cp .env.example .env
```

### 3. Configurar o `SP_DC`

Com sua conta logada no Spotify Web:

1. Abra o DevTools do navegador (**F12**) → aba **Application** (Aplicativo) → **Cookies** → `https://open.spotify.com`.
2. Copie o valor do cookie **`sp_dc`** (ele é `HttpOnly`, então não aparece em `document.cookie`).
3. Cole no `.env`:

```env
SP_DC=seu_cookie_sp_dc_aqui
```

> Você pode colar vários cookies separados por vírgula (`SP_DC=cookie1,cookie2`). O serviço tenta o próximo automaticamente se um deles expirar.
>
> Quando o cookie expirar, o Spotify rejeita o token e a API responde `502 SP_DC_INVALID`. Basta gerar um novo `sp_dc` e atualizar o `.env` (ou a variável de ambiente no deploy).

### 4. Rodar

```bash
npm start
# http://localhost:3000
```

Para desenvolvimento com reload automático: `npm run dev`.

### 5. Testar

```bash
# Teste completo ponta a ponta contra o Spotify real (usa o .env)
npm run test:live

# Letra pelo NOME da música (Diário de um Detento — Racionais MC's)
curl "http://localhost:3000/api/lyrics?q=Di%C3%A1rio%20de%20um%20Detento&artist=Racionais%20MC's&format=lrc"

# Listar candidatas da busca
curl "http://localhost:3000/api/search?q=Middle%20School%20Free%20Party&limit=3"

# Ou direto por track ID
curl "http://localhost:3000/api/lyrics?trackId=7wglwZzZoWUr8sOECwpu6L&format=lrc"
```

Abra `http://localhost:3000` para usar o playground web.

---

## Variáveis de ambiente

Todas as variáveis são opcionais, exceto `SP_DC` (ou `SP_ACCESS_TOKEN`) para autenticação.

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `SP_DC` | — | Cookie `sp_dc` (ou lista separada por vírgula) de sessão logada no Spotify Web. |
| `SP_ACCESS_TOKEN` | — | Token de acesso efêmero (avançado/testes). Usado enquanto válido; depois o serviço volta para o fluxo `SP_DC`. |
| `SP_ACCESS_TOKEN_EXPIRES_AT` | — | Expiração do token acima (epoch em s/ms ou ISO 8601). Sem valor, assume 30 min. |
| `PORT` | `3000` | Porta HTTP. |
| `HOST` | `0.0.0.0` | Interface de escuta. |
| `CORS_ORIGIN` | `*` | Origem única, lista separada por vírgula ou `*`. |
| `TRUST_PROXY` | `false` (`1` no Vercel) | Hops de proxy confiáveis para obter o IP real no rate limit. |
| `CACHE_TTL_MS` | `600000` | TTL do cache de letras em ms (`0` desativa). |
| `CACHE_MAX_ENTRIES` | `500` | Máximo de letras em cache. |
| `SEARCH_CACHE_TTL_MS` | `300000` | TTL do cache de buscas por nome em ms. |
| `SEARCH_MAX_LIMIT` | `20` | Máximo de candidatas retornadas por `/api/search`. |
| `SEARCH_LYRICS_ATTEMPTS` | `3` | Quantas candidatas tentar ao buscar letra por nome quando a top não tem letra. |
| `SEARCH_HASH_REFRESH_MS` | `300000` | Intervalo mínimo entre tentativas de descobrir um novo hash de busca. |
| `SEARCH_PERSISTED_HASHES` | hashes atuais | Hashes `searchDesktop` separados por vírgula (sobrescreve os padrões; a descoberta automática continua ativa). |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Janela do rate limit em ms. |
| `RATE_LIMIT_MAX` | `120` | Requisições por janela por IP (`0` desativa). |
| `UPSTREAM_TIMEOUT_MS` | `15000` | Timeout das chamadas de letras e busca. |
| `TOKEN_TIMEOUT_MS` | `10000` | Timeout das chamadas de autenticação. |
| `COOKIE_COOLDOWN_MS` | `300000` | Tempo que um cookie rejeitado fica em cooldown. |
| `SECRETS_URLS` | espelhos do `spot-secrets-go` | URLs dos segredos TOTP, separadas por vírgula, tentadas em ordem. |
| `SECRETS_CACHE_FILE` | `<tmp>/spotify-lyrics-api-secrets.json` | Cache local dos segredos TOTP derivados. |
| `SECRETS_REFRESH_MS` | `3600000` | Intervalo de renovação dos segredos TOTP. |
| `SECRETS_MAX_AGE_MS` | `86400000` | Idade máxima aceita para o cache em disco. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` ou `silent`. |
| `LOG_FORMAT` | `pretty` | `pretty` ou `json`. |

---

## API

Base: `http://localhost:3000` (ou a URL do seu deploy).

### `GET /api/lyrics`

Aceita três formas de identificar a faixa (em ordem de precedência: `url` > `trackId` > `q`):

| Parâmetro | Descrição |
| --- | --- |
| `q` | **Nome da música** ou texto livre (até 200 caracteres). A API busca no Spotify e usa a melhor correspondência. |
| `artist` | Opcional, usado junto com `q` para refinar a busca (ex.: `Racionais MC's`). |
| `trackId` | ID de 22 caracteres, URI `spotify:track:...` ou URL `open.spotify.com/track/...`. |
| `url` | URL do Spotify (aceita `/intl-xx/track/...` e `?si=...`). |
| `format` | `json` (padrão), `lrc`, `srt` ou `txt` (`text` é alias de `txt`). |
| `raw` | `1`/`true` retorna arquivo texto puro (`text/plain`) para `lrc`, `srt` e `txt`. Ignorado em `json`. |

```bash
# Por nome
curl "http://localhost:3000/api/lyrics?q=Middle%20School&artist=Free%20Party&format=lrc"

# Por URL / ID
curl "http://localhost:3000/api/lyrics?url=https://open.spotify.com/track/7wglwZzZoWUr8sOECwpu6L&format=lrc"
curl "http://localhost:3000/api/lyrics?trackId=7wglwZzZoWUr8sOECwpu6L"
```

Quando a letra é resolvida por `q`, as respostas JSON incluem o objeto `track` com a faixa escolhida:

```json
{
  "track": {
    "id": "3jhqpJK154neWpSjMRvQwa",
    "name": "Middle School",
    "artists": ["Free Party"],
    "album": "Mirrors In A Dark Room",
    "durationMs": 148000,
    "url": "https://open.spotify.com/track/3jhqpJK154neWpSjMRvQwa"
  },
  "syncType": "LINE_SYNCED",
  "lines": [
    { "timeTag": "00:06.14", "words": "Yeah" }
  ]
}
```

> Em qualquer formato, o header `X-Spotify-Track-Id` traz o ID resolvido. Em `raw=1` (texto puro) use esse header para saber qual faixa foi escolhida.

Se a primeira faixa encontrada não tiver letra no Spotify, a API tenta automaticamente as próximas candidatas (até `SEARCH_LYRICS_ATTEMPTS`, padrão 3). Se nenhuma tiver letra, retorna `404 LYRICS_NOT_FOUND` com `details.tried`.

### `GET /api/search`

Busca faixas no Spotify e retorna candidatas já filtradas por relevância (resultados sem relação com o texto digitado são descartados).

| Parâmetro | Descrição |
| --- | --- |
| `q` | Obrigatório. Nome da música ou texto livre (até 200 caracteres). |
| `artist` | Opcional. Nome do artista para refinar (até 100 caracteres). |
| `limit` | Opcional. Quantidade de candidatas, de 1 a `SEARCH_MAX_LIMIT` (padrão 5). |

```bash
curl "http://localhost:3000/api/search?q=Middle%20School%20Free%20Party&limit=3"
```

```json
{
  "query": "Middle School Free Party",
  "resolvedQuery": "Middle School Free Party",
  "tracks": [
    {
      "id": "3jhqpJK154neWpSjMRvQwa",
      "name": "Middle School",
      "artists": ["Free Party"],
      "album": "Mirrors In A Dark Room",
      "durationMs": 148000,
      "url": "https://open.spotify.com/track/3jhqpJK154neWpSjMRvQwa"
    }
  ]
}
```

Quando nada relevante é encontrado, retorna `200` com `"tracks": []` (em `/api/lyrics?q=...`, isso vira `404 TRACK_NOT_FOUND`).

### `GET /api/lyrics/{trackId}`

Mesma resposta, com o track ID (ou URI) no caminho:

```bash
curl "http://localhost:3000/api/lyrics/7wglwZzZoWUr8sOECwpu6L?format=srt&raw=1"
```

### Formatos de resposta

**`format=json` (padrão)** — mantém o formato do projeto original:

```json
{
  "syncType": "LINE_SYNCED",
  "lines": [
    { "startTimeMs": "240", "words": "São Paulo, dia primeiro de outubro de 1992", "syllables": [], "endTimeMs": "0" }
  ]
}
```

**`format=lrc`** (JSON):

```json
{
  "syncType": "LINE_SYNCED",
  "lines": [
    { "timeTag": "00:00.24", "words": "São Paulo, dia primeiro de outubro de 1992" },
    { "timeTag": "00:05.66", "words": "Oito horas da manhã" }
  ]
}
```

**`format=lrc&raw=1`** (`text/plain`, com `Content-Disposition: inline; filename="<id>.lrc"`):

```text
[00:00.24] São Paulo, dia primeiro de outubro de 1992
[00:05.66] Oito horas da manhã
```

**`format=srt`** (JSON) e **`format=srt&raw=1`** (`text/plain`, `.srt`):

```json
{
  "syncType": "LINE_SYNCED",
  "lines": [
    { "index": 1, "startTime": "00:00:00,240", "endTime": "00:00:05,660", "words": "São Paulo, dia primeiro de outubro de 1992" },
    { "index": 2, "startTime": "00:00:05,660", "endTime": "00:00:10,660", "words": "Oito horas da manhã" }
  ]
}
```

> Diferente do projeto original, o SRT agora inclui **todas** as linhas (a última recebe `startTime + 5s` quando o Spotify não informa `endTimeMs`).

**`format=txt`** (JSON `{ syncType, lines: string[] }`) e **`format=txt&raw=1`** (texto puro, `.txt`).

### Formatos de erro

```json
{
  "error": "Mensagem legível",
  "code": "CODIGO_ESTAVEL",
  "requestId": "uuid-da-requisicao"
}
```

| HTTP | `code` | Quando acontece |
| --- | --- | --- |
| 400 | `MISSING_PARAMETER` | Faltou `q`, `trackId` ou `url`. |
| 400 | `INVALID_QUERY` | `q` vazio/muito longo ou `artist` muito longo. |
| 400 | `INVALID_LIMIT` | `limit` fora do intervalo permitido em `/api/search`. |
| 400 | `INVALID_TRACK_ID` | ID/URI/URL inválidos ou que não apontam para uma track. |
| 400 | `INVALID_FORMAT` | `format` fora de `json`, `lrc`, `srt`, `txt`. |
| 404 | `TRACK_NOT_FOUND` | A busca por nome não encontrou nenhuma faixa relevante. |
| 404 | `LYRICS_NOT_FOUND` | Autenticação ok, mas o Spotify não tem letra para a faixa (ou para as top candidatas). |
| 429 | `RATE_LIMITED` | Limite de requisições excedido (headers `RateLimit-*` e `Retry-After`). |
| 502 | `SP_DC_INVALID` | Cookie(s) `SP_DC` rejeitado(s), expirado(s) ou revogado(s). |
| 502 | `TOKEN_FAILED` | Spotify recusou a geração do token (TOTP/relógio dessincronizado). |
| 502 | `TOKEN_REJECTED` / `LYRICS_REQUEST_REJECTED` | Token recusado ao buscar letras (sessão inválida). |
| 502 | `LYRICS_UPSTREAM_ERROR` / `UPSTREAM_UNREACHABLE` / `UPSTREAM_TIMEOUT` | Falha transitória no Spotify. |
| 502 | `SEARCH_UPSTREAM_ERROR` | Busca do Spotify indisponível (hash desatualizado sem descoberta ou erro upstream). |
| 502 | `SEARCH_AUTH_FAILED` | Token recusado durante a busca. |
| 503 | `SP_DC_MISSING` | Servidor sem `SP_DC` configurado. |
| 503 | `TOTP_UNAVAILABLE` | Não foi possível baixar os segredos TOTP e não há cache local. |
| 500 | `INTERNAL_ERROR` | Erro inesperado (detalhes ficam apenas no log do servidor). |

### Outros endpoints

| Rota | Descrição |
| --- | --- |
| `GET /` e `GET /docs` | Playground web + documentação. |
| `GET /health` | Liveness: `{ status, service, version, uptimeSec, timestamp }`. |
| `GET /ready` | Readiness: `200` se há credencial utilizável; `503` com dica caso contrário. |
| `GET /openapi.json` | Especificação OpenAPI 3.0.3. |

### Headers úteis

- `X-Spotify-Track-Id`: ID da faixa resolvida (útil principalmente com `q=` e `raw=1`).
- `X-Request-Id`: ID da requisição (aceita `X-Request-Id` do cliente com 8–64 caracteres `[A-Za-z0-9_-]`).
- `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, `Retry-After`.
- `Access-Control-Allow-Origin` conforme `CORS_ORIGIN`.
- `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Content-Security-Policy`, `Permissions-Policy`.

---

## Testes

```bash
npm test          # 72 testes unitários e de integração com mocks (sem rede)
npm run test:live # teste ponta a ponta contra o Spotify real usando .env
```

O `test:live` sobe o servidor em uma porta efêmera e valida contra o Spotify real: JSON, LRC, SRT, TXT e arquivos raw de *Diário de um Detento*, busca por nome (`/api/search` e `/api/lyrics?q=`) com *Diário de um Detento* e *Middle School — Free Party*, filtro de resultados irrelevantes, cache e validação de entrada. Você pode passar outro track ID: `npm run test:live -- <trackId>`.

---

## Deploy

### Vercel

1. Importe o repositório na Vercel (o `vercel.json` já aponta tudo para `index.js`, que exporta o app Express).
2. Em **Settings → Environment Variables**, adicione `SP_DC` com um cookie válido.
3. Faça o deploy (ou **Redeploy** depois de alterar variáveis).

> Em serverless, cache de letras/buscas, rate limit e cache de token são por instância. O cache de segredos TOTP usa `/tmp` e é compartilhado enquanto a instância estiver quente.

### Docker

```bash
docker build -t spotify-lyrics-api .
docker run --rm -p 3000:3000 -e SP_DC="seu_cookie" spotify-lyrics-api
# ou
SP_DC="seu_cookie" docker compose up --build
```

### Render / Railway / VPS

- Build: `npm ci --omit=dev`
- Start: `npm start`
- Health check: `/health` (readiness em `/ready`)
- Variável obrigatória: `SP_DC`

---

## Arquitetura

```text
.
├── index.js                      # Entrypoint serverless (Vercel) — exporta o app
├── src/
│   ├── server.js                 # Servidor HTTP, graceful shutdown
│   ├── bootstrap.js              # Injeção de dependências / composição
│   ├── app.js                    # Express app, segurança, CORS, logs, rotas
│   ├── config.js                 # Configuração validada via env
│   ├── openapi.js                # Especificação OpenAPI 3.0.3
│   ├── controllers/{lyricsController,searchController}.js
│   ├── routes/{lyrics,search}.js
│   ├── middleware/{errorHandler,rateLimit}.js
│   ├── services/
│   │   ├── secretsManager.js     # Segredos TOTP: fetch, cache, refresh, decode
│   │   ├── authService.js        # Pool SP_DC, token cache, TOTP, retries
│   │   ├── searchService.js      # Busca por nome (Pathfinder) + descoberta de hash
│   │   └── lyricsService.js      # Letras: fetch, cache, single-flight, retry
│   ├── lib/{cache,errors,http,logger}.js
│   ├── utils/{lyricsFormatter,trackId}.js
│   └── public/index.html         # Playground web
├── scripts/live-check.mjs        # Teste live ponta a ponta
├── test/                         # Testes (node:test)
├── test-utils/helpers.js         # Mocks e fixtures compartilhados
├── Dockerfile / docker-compose.yml / vercel.json
└── .env.example
```

### Fluxo de autenticação

1. `secretsManager` baixa o `secretDict.json` (com fallback para espelhos), decodifica o segredo da versão mais recente (`XOR (i % 33) + 9` → base32) e guarda em cache no diretório temporário.
2. `authService` consulta `/api/server-time`, gera `totp` (relógio local) e `totpServer` (relógio do Spotify) e chama `/api/token?reason=init&productType=web-player&totp=...&totpServer=...&totpVer=...` com o cookie `sp_dc`.
3. Se o Spotify sinalizar `totpVerExpired` ou responder `400`, os segredos são renovados e a chamada é repetida uma vez.
4. Se o cookie for rejeitado (`401`/`403`/token anônimo), o próximo cookie do pool é testado; cookies inválidos entram em cooldown.
5. O access token é cacheado até ~60s antes da expiração. Em `401/403/400` na busca de letras ou na busca por nome, o token é invalidado, o cookie é rotacionado e a requisição é repetida uma vez.

### Fluxo de busca por nome

1. `searchService` faz `POST https://api-partner.spotify.com/pathfinder/v2/query` com `operationName=searchDesktop`, os parâmetros do web player e um dos hashes de persisted query conhecidos (lista `SEARCH_PERSISTED_HASHES`).
2. Se o Spotify responder `412`, `PersistedQueryNotFound` ou erro de hash, tenta o próximo hash. Se todos falharem, baixa a home do `open.spotify.com`, localiza o bundle `web-player.*.js`, encontra o chunk `xpui-routes-search`, extrai o hash atual de `searchDesktop` e repete a busca. O hash descoberto fica em memória e passa a ser usado primeiro (com cooldown para não martelar o Spotify em caso de falha).
3. Os resultados são normalizados (`tracksV2.items[].item.data`), filtrados por relevância (tokens do texto digitado precisam aparecer em título/artista/álbum) e cacheados por `SEARCH_CACHE_TTL_MS`.
4. Em `/api/lyrics?q=...`, as candidatas são testadas em ordem até encontrar uma com letra disponível.

---

## Solução de problemas

| Sintoma | Causa provável | Correção |
| --- | --- | --- |
| `503 SP_DC_MISSING` | `SP_DC` não definido (ou literal `undefined`). | Defina `SP_DC` no `.env`/painel de deploy. |
| `502 SP_DC_INVALID` | Cookie expirado/revogado. | Faça login novamente em `open.spotify.com`, copie um `sp_dc` novo e atualize a variável. |
| `502 TOKEN_FAILED` | Segredos TOTP desatualizados ou relógio do servidor errado. | Verifique o relógio (NTP) e as `SECRETS_URLS`; o serviço já tenta renovar sozinho. |
| `503 TOTP_UNAVAILABLE` | Sem rede para baixar segredos e sem cache local. | Verifique conectividade de saída ou aponte `SECRETS_URLS` para um espelho. |
| `502 SEARCH_UPSTREAM_ERROR` | Hashes de busca desatualizados e a descoberta automática falhou (ou Spotify fora do ar). | Verifique conectividade com `open.spotify.com`/`open.spotifycdn.com`; a descoberta é tentada de novo após `SEARCH_HASH_REFRESH_MS`. Opcionalmente defina `SEARCH_PERSISTED_HASHES`. |
| `404 TRACK_NOT_FOUND` | A busca não achou nada relevante para o texto. | Inclua o nome do artista em `artist` ou confira a grafia. |
| `404 LYRICS_NOT_FOUND` | A faixa (ou as top candidatas) não tem letra no Spotify. | Normal — use `trackId`/`url` de outra versão ou teste outra faixa. |
| `429 RATE_LIMITED` | Muitas requisições do mesmo IP. | Ajuste `RATE_LIMIT_MAX`/`RATE_LIMIT_WINDOW_MS` ou aguarde `Retry-After`. |
| Deploy Vercel continua com erro após trocar `SP_DC` | Variável só é aplicada em novos deploys. | Faça **Redeploy**. |

---

## Créditos e licença

- Inspirado no projeto original de [Paxsenix0](https://github.com/Paxsenix0/Spotify-Lyrics-API) e em [akashrchandran/spotify-lyrics-api](https://github.com/akashrchandran/spotify-lyrics-api).
- Segredos TOTP obtidos de [xyloflake/spot-secrets-go](https://github.com/xyloflake/spot-secrets-go).
- Código reescrito e mantido por [goszc](https://github.com/goszc) sob licença [MIT](./LICENSE).

## Faixa • webapp local

Busque música e letras, arraste arquivos e organize até dez conversões em uma fila. É possível cancelar ou repetir uma conversão e salvar o MP3 manualmente se o navegador bloquear downloads automáticos. Use **Ver letra** no player para acompanhar os versos e clicar em um deles para mudar a posição do áudio. A sincronização depende de a versão escolhida corresponder à gravação da letra. A fila e as buscas recentes ficam na memória da aba.

Depois de instalar as dependências, execute `python launch-web.pyw` no Windows. O inicializador usa uma instância local compatível ou inicia uma na porta 3001 (3002 se estiver ocupada). A aba pode ser fechada sem interromper o servidor. Para executar em primeiro plano, use `$env:HOST='127.0.0.1'; $env:PORT='3001'; npm start` no PowerShell. O estúdio e as rotas de mídia só são ativados com HOST local. O painel anterior continua em `/docs`.

Além das dependências Node, são necessários FFmpeg com libmp3lame e yt-dlp com suporte a JavaScript (`python -m pip install "yt-dlp[default]"`). Instale no PATH ou configure YTDLP_PATH e FFMPEG_PATH no ambiente. O executável local em `../.venv-media/Scripts/yt-dlp.exe` também é reconhecido.

- POST `/api/media/search` recebe JSON com `q` (nome, link de vídeo ou faixa Spotify) e retorna candidatos do YouTube. O Spotify identifica a faixa pelo título via oEmbed. Confira artista, canal e duração.
- POST `/api/media/mp3?kbps=192` recebe JSON com `id` de vídeo ou `url` HTTPS de mídia, ou o arquivo em application/octet-stream. Retorna audio/mpeg. Taxas de saída em kbps: 128, 192, 256, 320. A recodificação não recupera qualidade perdida.
- Limites locais de duas operações simultâneas, 100 MB e três minutos de processamento por requisição. Vídeos do YouTube até 30 minutos. Em arquivos e links diretos, somente os primeiros 30 minutos são convertidos. Use apenas fontes autorizadas.
