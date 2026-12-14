import { AppError } from '../lib/errors.js';
import { parseTrackRef } from '../utils/trackId.js';
import {
  normalizeFormat,
  SUPPORTED_FORMATS,
  toLrcLines,
  toSrtLines,
  toTextLines,
  lrcToText,
  srtToText,
  textToText
} from '../utils/lyricsFormatter.js';
import { parseQueryText } from './searchController.js';

function parseRawFlag(value) {
  if (value === undefined) return false;
  const normalized = String(value).trim().toLowerCase();
  return normalized === '' || normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

function isBlank(value) {
  return value === undefined || value === null || String(value).trim() === '';
}

function validateFormat(formatRaw) {
  const format = normalizeFormat(formatRaw);
  if (!format) {
    throw new AppError(
      400,
      'INVALID_FORMAT',
      `Unsupported format "${String(formatRaw)}". Use one of: ${SUPPORTED_FORMATS.join(', ')}.`
    );
  }
  return format;
}

function sendLyrics(res, { trackId, lyricsData, format, raw, track = null }) {
  const lyrics = lyricsData?.lyrics;
  if (!lyrics || !Array.isArray(lyrics.lines)) {
    throw new AppError(404, 'LYRICS_NOT_FOUND', 'Lyrics for this track are not available on Spotify.');
  }
  const syncType = lyrics.syncType ?? 'UNKNOWN';
  res.setHeader('X-Spotify-Track-Id', trackId);
  const extra = track ? { track } : {};

  if (format === 'json') {
    return res.status(200).json({ syncType, lines: lyrics.lines, ...extra });
  }

  if (format === 'lrc') {
    const lines = toLrcLines(lyrics.lines);
    if (raw) {
      return res
        .status(200)
        .type('text/plain; charset=utf-8')
        .set('Content-Disposition', `inline; filename="${trackId}.lrc"`)
        .send(lrcToText(lines));
    }
    return res.status(200).json({ syncType, lines, ...extra });
  }

  if (format === 'srt') {
    const lines = toSrtLines(lyrics.lines);
    if (raw) {
      return res
        .status(200)
        .type('text/plain; charset=utf-8')
        .set('Content-Disposition', `inline; filename="${trackId}.srt"`)
        .send(srtToText(lines));
    }
    return res.status(200).json({ syncType, lines, ...extra });
  }

  const lines = toTextLines(lyrics.lines);
  if (raw) {
    return res
      .status(200)
      .type('text/plain; charset=utf-8')
      .set('Content-Disposition', `inline; filename="${trackId}.txt"`)
      .send(textToText(lines));
  }
  return res.status(200).json({ syncType, lines, ...extra });
}

export function createLyricsController({ lyricsService, searchService = null, config = {} }) {
  const attempts = Math.max(1, Math.min(10, config.searchLyricsAttempts ?? 3));

  async function respondDirect(res, reference, format, raw) {
    const trackId = parseTrackRef(reference);
    if (!trackId) {
      throw new AppError(
        400,
        'INVALID_TRACK_ID',
        'Invalid Spotify track reference. Provide a 22-character track ID, a spotify:track:... URI or an open.spotify.com/track/... URL.'
      );
    }
    const lyricsData = await lyricsService.getLyrics(trackId);
    return sendLyrics(res, { trackId, lyricsData, format, raw });
  }

  async function respondSearch(res, qRaw, artistRaw, format, raw) {
    const { q, artist } = parseQueryText(qRaw, artistRaw);
    if (!searchService) {
      throw new AppError(503, 'SEARCH_UNAVAILABLE', 'Search is not available on this server.');
    }

    const result = await searchService.search(q, { artist, limit: 5 });
    const candidates = Array.isArray(result?.tracks) ? result.tracks : [];
    const suffix = artist ? ` by "${artist}"` : '';
    if (candidates.length === 0) {
      throw new AppError(
        404,
        'TRACK_NOT_FOUND',
        `No tracks found for "${q}"${suffix}. Try including the artist name or checking the spelling.`
      );
    }

    const tried = [];
    for (const candidate of candidates.slice(0, attempts)) {
      tried.push({ id: candidate.id, name: candidate.name, artists: candidate.artists });
      try {
        const lyricsData = await lyricsService.getLyrics(candidate.id);
        return sendLyrics(res, { trackId: candidate.id, lyricsData, format, raw, track: candidate });
      } catch (error) {
        if (error instanceof AppError && error.code === 'LYRICS_NOT_FOUND') continue;
        throw error;
      }
    }

    throw new AppError(
      404,
      'LYRICS_NOT_FOUND',
      `No lyrics available on Spotify for the top results of "${q}"${suffix}.`,
      { details: { tried } }
    );
  }

  return {
    async getLyrics(req, res, next) {
      try {
        const { url, trackId, q, artist, format, raw } = req.query;
        const normalizedFormat = validateFormat(format);
        const rawFlag = parseRawFlag(raw);

        if (!isBlank(url)) return await respondDirect(res, url, normalizedFormat, rawFlag);
        if (!isBlank(trackId)) return await respondDirect(res, trackId, normalizedFormat, rawFlag);
        if (q !== undefined) return await respondSearch(res, q, artist, normalizedFormat, rawFlag);

        throw new AppError(400, 'MISSING_PARAMETER', 'Missing "trackId", "url" or "q" query parameter.');
      } catch (error) {
        return next(error);
      }
    },

    async getLyricsByTrackId(req, res, next) {
      try {
        const format = validateFormat(req.query.format);
        const raw = parseRawFlag(req.query.raw);
        return await respondDirect(res, req.params.trackId, format, raw);
      } catch (error) {
        return next(error);
      }
    }
  };
}
