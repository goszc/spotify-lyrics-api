export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Spotify Lyrics API',
    version: '2.0.0',
    description:
      'Unofficial API to fetch Spotify synced lyrics as JSON, LRC, SRT or plain text. Includes automatic TOTP secret rotation, token caching, cookie pool failover and response caching.',
    license: { name: 'MIT' }
  },
  servers: [{ url: '/' }],
  tags: [
    { name: 'Lyrics', description: 'Fetch lyrics for a track' },
    { name: 'System', description: 'Health and readiness' }
  ],
  paths: {
    '/api/lyrics': {
      get: {
        tags: ['Lyrics'],
        summary: 'Fetch lyrics by track ID, URI or URL',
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
            description: 'open.spotify.com/track/... URL (takes precedence over trackId)',
            schema: { type: 'string' }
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
                    lines: { type: 'array', items: { type: 'object' } }
                  }
                }
              },
              'text/plain': { schema: { type: 'string' } }
            }
          },
          400: { description: 'Invalid parameters', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          404: { description: 'Lyrics not available for this track', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          429: { description: 'Rate limit exceeded', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          502: { description: 'Upstream or authentication failure', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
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
      Error: {
        type: 'object',
        properties: {
          error: { type: 'string' },
          code: { type: 'string' },
          requestId: { type: 'string' }
        }
      }
    }
  }
};
