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

function parseRawFlag(value) {
  if (value === undefined) return false;
  const normalized = String(value).trim().toLowerCase();
  return normalized === '' || normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

function isBlank(value) {
  return value === undefined || value === null || String(value).trim() === '';
}

export function createLyricsController({ lyricsService }) {
  async function handle(req, res, next, rawReference) {
    try {
      const format = normalizeFormat(req.query.format);
      if (!format) {
        throw new AppError(
          400,
          'INVALID_FORMAT',
          `Unsupported format "${String(req.query.format)}". Use one of: ${SUPPORTED_FORMATS.join(', ')}.`
        );
      }

      const trackId = parseTrackRef(rawReference);
      if (!trackId) {
        throw new AppError(
          400,
          'INVALID_TRACK_ID',
          'Invalid Spotify track reference. Provide a 22-character track ID, a spotify:track:... URI or an open.spotify.com/track/... URL.'
        );
      }

      const raw = parseRawFlag(req.query.raw);
      const data = await lyricsService.getLyrics(trackId);
      const lyrics = data?.lyrics;
      if (!lyrics || !Array.isArray(lyrics.lines)) {
        throw new AppError(404, 'LYRICS_NOT_FOUND', 'Lyrics for this track are not available on Spotify.');
      }

      const syncType = lyrics.syncType ?? 'UNKNOWN';

      if (format === 'json') {
        return res.status(200).json({ syncType, lines: lyrics.lines });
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
        return res.status(200).json({ syncType, lines });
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
        return res.status(200).json({ syncType, lines });
      }

      const lines = toTextLines(lyrics.lines);
      if (raw) {
        return res
          .status(200)
          .type('text/plain; charset=utf-8')
          .set('Content-Disposition', `inline; filename="${trackId}.txt"`)
          .send(textToText(lines));
      }
      return res.status(200).json({ syncType, lines });
    } catch (error) {
      return next(error);
    }
  }

  return {
    getLyrics(req, res, next) {
      const { url, trackId } = req.query;
      if (isBlank(url) && isBlank(trackId)) {
        return next(new AppError(400, 'MISSING_PARAMETER', 'Missing "url" or "trackId" query parameter.'));
      }
      const reference = !isBlank(url) ? url : trackId;
      return handle(req, res, next, reference);
    },

    getLyricsByTrackId(req, res, next) {
      return handle(req, res, next, req.params.trackId);
    }
  };
}
