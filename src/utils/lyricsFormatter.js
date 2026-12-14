export const SUPPORTED_FORMATS = ['json', 'lrc', 'srt', 'txt'];

export function normalizeFormat(format) {
  if (format === undefined || format === null || format === '') return 'json';
  const value = String(format).trim().toLowerCase();
  if (value === 'text') return 'txt';
  return SUPPORTED_FORMATS.includes(value) ? value : null;
}

export function toMs(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function pad(value, size = 2) {
  return String(value).padStart(size, '0');
}

/** mm:ss.cc (centiseconds, truncated) */
export function formatTimeTag(milliseconds) {
  const ms = toMs(milliseconds);
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const centiseconds = Math.floor((ms % 1000) / 10);
  return `${pad(minutes)}:${pad(seconds)}.${pad(centiseconds, 2)}`;
}

/** hh:mm:ss,mmm */
export function formatSrtTimestamp(milliseconds) {
  const ms = toMs(milliseconds);
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  const millis = ms % 1000;
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)},${pad(millis, 3)}`;
}

export function toLrcLines(lines) {
  return (lines || []).map((line) => ({
    timeTag: formatTimeTag(line?.startTimeMs),
    words: String(line?.words ?? '')
  }));
}

/**
 * Every line gets a start and end timestamp. The end of a line is the start
 * of the next one, falling back to the provider's endTimeMs or a fixed gap
 * for the last line / out-of-order timestamps.
 */
export function toSrtLines(lines, { defaultLastLineMs = 5000 } = {}) {
  const source = lines || [];
  const result = [];
  for (let i = 0; i < source.length; i++) {
    const start = toMs(source[i]?.startTimeMs);
    let end = 0;
    if (i + 1 < source.length) end = toMs(source[i + 1]?.startTimeMs);
    if (end <= start) {
      const explicitEnd = toMs(source[i]?.endTimeMs);
      end = explicitEnd > start ? explicitEnd : start + defaultLastLineMs;
    }
    result.push({
      index: i + 1,
      startTime: formatSrtTimestamp(start),
      endTime: formatSrtTimestamp(end),
      words: String(source[i]?.words ?? '')
    });
  }
  return result;
}

export function toTextLines(lines) {
  return (lines || []).map((line) => String(line?.words ?? ''));
}

export function lrcToText(lrcLines) {
  return lrcLines.map((line) => `[${line.timeTag}] ${line.words}`).join('\n') + (lrcLines.length ? '\n' : '');
}

export function srtToText(srtLines) {
  return srtLines
    .map((line) => `${line.index}\n${line.startTime} --> ${line.endTime}\n${line.words}\n`)
    .join('\n');
}

export function textToText(textLines) {
  return textLines.join('\n') + (textLines.length ? '\n' : '');
}
