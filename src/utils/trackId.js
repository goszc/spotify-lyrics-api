const TRACK_ID_RE = /^[A-Za-z0-9]{22}$/;
const TRACK_URI_RE = /^spotify:track:([A-Za-z0-9]{22})$/i;
const TRACK_URL_RE = /^(?:https?:\/\/)?(?:open|play)\.spotify\.com\/(?:intl-[a-z-]{2,5}\/)?track\/([A-Za-z0-9]{22})(?:[/?#].*)?$/i;

/**
 * Accepts a bare 22-character Spotify track ID, a spotify:track: URI or an
 * open.spotify.com / play.spotify.com track URL (including /intl-xx/ URLs and
 * query strings such as ?si=...). Returns the track ID or null when invalid.
 */
export function parseTrackRef(value) {
  if (typeof value !== 'string') return null;
  const input = value.trim();
  if (!input) return null;

  const uriMatch = input.match(TRACK_URI_RE);
  if (uriMatch) return uriMatch[1];

  const urlMatch = input.match(TRACK_URL_RE);
  if (urlMatch) return urlMatch[1];

  if (TRACK_ID_RE.test(input)) return input;

  return null;
}

export function isValidTrackId(value) {
  return typeof value === 'string' && TRACK_ID_RE.test(value);
}
