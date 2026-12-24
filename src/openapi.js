export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Spotify Lyrics API',
    version: '2.1.0',
    description:
      'Unofficial API to fetch Spotify synced lyrics as JSON, LRC, SRT or plain text. Supports track IDs/URLs and searching by song name, with automatic TOTP secret rotation, token caching, SP_DC cookie pool failover, response caching and dynamic search-hash discovery.',
    license: { name: 'MIT' }
  },
  servers: [{ url: '/' }],
  tags: [
    { name: 'Lyrics', description: 'Fetch lyrics by track reference or by song name' },
    { name: 'Search', description: 'Search tracks by name/artist' },
    { name: 'System', description: 'Health and readiness' }
  ],
  paths: {
    '/api/media/search': {
      post: {
        summary: 'Local only • Find YouTube audio candidates by title, Spotify track or video URL',
        requestBody: { required: true, content: { 'application/json': { schema: {
          type: 'object', required: ['q'], properties: { q: { type: 'string', maxLength: 300 } }
        } } } },
        responses: { 200: { description: 'Candidates with id, title, artist and duration in seconds' } }
      }
    },
    '/api/media/mp3': {
      post: {
        summary: 'Local only • Convert authorized audio to MP3 (100 MiB, up to 30 minutes)',
        parameters: [
          { in: 'query', name: 'kbps', schema: { type: 'integer', enum: [128, 192, 256, 320], default: 192 } },
          { in: 'query', name: 'title', schema: { type: 'string' } }
        ],
        requestBody: { required: true, content: {
          'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
          'application/json': { schema: { type: 'object', anyOf: [{ required: ['id'] }, { required: ['url'] }],
            properties: { id: { type: 'string' }, url: { type: 'string', format: 'uri' }, title: { type: 'string' } }
          } }
        } },
        responses: { 200: { description: 'MP3 file', content: { 'audio/mpeg': { schema: { type: 'string', format: 'binary' } } } } }
      }
    },
    '/api/lyrics': {
      get: {
        tags: ['Lyrics'],
        summary: 'Fetch lyrics by track ID/URL or by song name',
        description:
          'Provide trackId, url or q. Direct references (trackId/url) take precedence over q. When q is used, the best matching track is resolved via Spotify search (with fallback to the next candidates if the top result has no lyrics) and the chosen track metadata is returned in the response body (JSON formats) and in the X-Spotify-Track-Id header.',
        parameters: [
          {
            name: 'trackId',
            in: 'query',
            description: '22-character Spotify track ID, spotify:track:... URI or open.spotify.com/track/... URL',
            schema: { type: 'string' },
            example: '7wglwZzZoWUr8sOECwpu6L'
          },
          {
            name: 'url',
            in: 'query',
            description: 'open.spotify.com/track/... URL (takes precedence over trackId and q)',
            schema: { type: 'string' }
          },
          {
            name: 'q',
            in: 'query',
            description: 'Song name (or free-text search). Example: "Diário de um Detento" or "Middle School Free Party"',
            schema: { type: 'string', maxLength: 200 },
            example: 'Diário de um Detento'
          },
          {
            name: 'artist',
            in: 'query',
            description: 'Optional artist name used together with q to improve matching',
            schema: { type: 'string', maxLength: 100 },
            example: "Racionais MC's"
          },
          {
            name: 'format',
            in: 'query',
            schema: { type: 'string', enum: ['json', 'lrc', 'srt', 'txt'], default: 'json' }
          },
          {
            name: 'raw',
            in: 'query',
            description: 'When true, returns plain text file content for lrc, srt and txt formats',
            schema: { type: 'boolean', default: false }
          }
        ],
        responses: {
          200: {
            description: 'Lyrics payload (JSON, or plain text when raw=true for lrc/srt/txt)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    syncType: { type: 'string', example: 'LINE_SYNCED' },
                    lines: { type: 'array', items: { type: 'object' } },
                    track: { $ref: '#/components/schemas/Track' }
                  }
                }
              },
              'text/plain': { schema: { type: 'string' } }
            }
          },
          400: { description: 'Invalid parameters (INVALID_TRACK_ID, INVALID_FORMAT, INVALID_QUERY, MISSING_PARAMETER)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          404: { description: 'Lyrics or track not found (LYRICS_NOT_FOUND, TRACK_NOT_FOUND)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          429: { description: 'Rate limit exceeded', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          502: { description: 'Upstream, search or authentication failure', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          503: { description: 'Service not configured (missing SP_DC)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } }
        }
      }
    },
    '/api/lyrics/{trackId}': {
      get: {
        tags: ['Lyrics'],
        summary: 'Fetch lyrics by path track ID',
        parameters: [
          {
            name: 'trackId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
            example: '7wglwZzZoWUr8sOECwpu6L'
          },
          { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'lrc', 'srt', 'txt'], default: 'json' } },
          { name: 'raw', in: 'query', schema: { type: 'boolean', default: false } }
        ],
        responses: {
          200: { description: 'Lyrics payload' },
          400: { description: 'Invalid parameters', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          404: { description: 'Lyrics not available', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          429: { description: 'Rate limit exceeded', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          502: { description: 'Upstream or authentication failure', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } }
        }
      }
    },
    '/api/search': {
      get: {
        tags: ['Search'],
        summary: 'Search Spotify tracks by name (and optional artist)',
        description: 'Uses the Spotify web player search backend and returns relevance-filtered track candidates. Results are cached for a short TTL.',
        parameters: [
          {
            name: 'q',
            in: 'query',
            required: true,
            description: 'Song name or free-text query',
            schema: { type: 'string', maxLength: 200 },
            example: 'Middle School Free Party'
          },
          {
            name: 'artist',
            in: 'query',
            description: 'Optional artist name to refine the search',
            schema: { type: 'string', maxLength: 100 },
            example: 'Free Party'
          },
          {
            name: 'limit',
            in: 'query',
            description: 'Number of candidates to return (1-20 by default)',
            schema: { type: 'integer', minimum: 1, maximum: 20, default: 5 }
          }
        ],
        responses: {
          200: {
            description: 'Track candidates (tracks may be empty when nothing relevant is found)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    query: { type: 'string' },
                    resolvedQuery: { type: 'string' },
                    tracks: { type: 'array', items: { $ref: '#/components/schemas/Track' } }
                  }
                }
              }
            }
          },
          400: { description: 'Invalid query or limit (MISSING_PARAMETER, INVALID_QUERY, INVALID_LIMIT)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          429: { description: 'Rate limit exceeded', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          502: { description: 'Search or authentication failure (SEARCH_UPSTREAM_ERROR, SEARCH_AUTH_FAILED)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } }
        }
      }
    },
    '/health': {
      get: {
        tags: ['System'],
        summary: 'Liveness probe',
        responses: { 200: { description: 'Service is alive' } }
      }
    },
    '/ready': {
      get: {
        tags: ['System'],
        summary: 'Readiness probe (checks authentication configuration)',
        responses: {
          200: { description: 'Service is configured and ready' },
          503: { description: 'Service is missing credentials (SP_DC)' }
        }
      }
    }
  },
  components: {
    schemas: {
      Track: {
        type: 'object',
        properties: {
          id: { type: 'string', example: '3jhqpJK154neWpSjMRvQwa' },
          name: { type: 'string', example: 'Middle School' },
          artists: { type: 'array', items: { type: 'string' }, example: ['Free Party'] },
          album: { type: 'string', nullable: true, example: 'Mirrors In A Dark Room' },
          durationMs: { type: 'integer', nullable: true, example: 148000 },
          url: { type: 'string', example: 'https://open.spotify.com/track/3jhqpJK154neWpSjMRvQwa' }
        }
      },
      Error: {
        type: 'object',
        properties: {
          error: { type: 'string' },
          code: { type: 'string' },
          requestId: { type: 'string' },
          details: { type: 'object' }
        }
      }
    }
  }
};
