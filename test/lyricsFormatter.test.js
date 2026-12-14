import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeFormat,
  toMs,
  formatTimeTag,
  formatSrtTimestamp,
  toLrcLines,
  toSrtLines,
  toTextLines,
  lrcToText,
  srtToText,
  textToText
} from '../src/utils/lyricsFormatter.js';

test('normalizeFormat normalizes aliases and rejects unknown formats', () => {
  assert.equal(normalizeFormat(undefined), 'json');
  assert.equal(normalizeFormat(''), 'json');
  assert.equal(normalizeFormat('JSON'), 'json');
  assert.equal(normalizeFormat('Lrc'), 'lrc');
  assert.equal(normalizeFormat('text'), 'txt');
  assert.equal(normalizeFormat('txt'), 'txt');
  assert.equal(normalizeFormat('srt'), 'srt');
  assert.equal(normalizeFormat('xml'), null);
  assert.equal(normalizeFormat('lrc-file'), null);
});

test('toMs parses positive integers and falls back to 0', () => {
  assert.equal(toMs('240'), 240);
  assert.equal(toMs(5660), 5660);
  assert.equal(toMs('0'), 0);
  assert.equal(toMs(''), 0);
  assert.equal(toMs('abc'), 0);
  assert.equal(toMs('-50'), 0);
  assert.equal(toMs(null), 0);
});

test('formatTimeTag formats mm:ss.cc', () => {
  assert.equal(formatTimeTag(0), '00:00.00');
  assert.equal(formatTimeTag(240), '00:00.24');
  assert.equal(formatTimeTag(5660), '00:05.66');
  assert.equal(formatTimeTag(59999), '00:59.99');
  assert.equal(formatTimeTag(60000), '01:00.00');
  assert.equal(formatTimeTag(3_599_990), '59:59.99');
  assert.equal(formatTimeTag('invalid'), '00:00.00');
});

test('formatSrtTimestamp formats hh:mm:ss,mmm', () => {
  assert.equal(formatSrtTimestamp(0), '00:00:00,000');
  assert.equal(formatSrtTimestamp(240), '00:00:00,240');
  assert.equal(formatSrtTimestamp(3_723_004), '01:02:03,004');
});

test('toLrcLines maps startTimeMs to timeTag + words', () => {
  const lines = [
    { startTimeMs: '240', words: 'São Paulo, dia primeiro de outubro de 1992' },
    { startTimeMs: '5660', words: 'Oito horas da manhã' }
  ];
  assert.deepEqual(toLrcLines(lines), [
    { timeTag: '00:00.24', words: 'São Paulo, dia primeiro de outubro de 1992' },
    { timeTag: '00:05.66', words: 'Oito horas da manhã' }
  ]);
  assert.deepEqual(toLrcLines(null), []);
});

test('toSrtLines includes every line and derives end times', () => {
  const lines = [
    { startTimeMs: '1000', words: 'Linha um' },
    { startTimeMs: '3000', words: 'Linha dois' },
    { startTimeMs: '5000', words: 'Linha três' }
  ];
  assert.deepEqual(toSrtLines(lines), [
    { index: 1, startTime: '00:00:01,000', endTime: '00:00:03,000', words: 'Linha um' },
    { index: 2, startTime: '00:00:03,000', endTime: '00:00:05,000', words: 'Linha dois' },
    { index: 3, startTime: '00:00:05,000', endTime: '00:00:10,000', words: 'Linha três' }
  ]);
  assert.deepEqual(toSrtLines(lines, { defaultLastLineMs: 2000 })[2].endTime, '00:00:07,000');
});

test('toSrtLines uses explicit endTimeMs or a gap when timestamps are not increasing', () => {
  const single = toSrtLines([{ startTimeMs: '1000', endTimeMs: '4500', words: 'Com fim explícito' }]);
  assert.equal(single[0].endTime, '00:00:04,500');

  const lines = [
    { startTimeMs: '5000', words: 'Igual' },
    { startTimeMs: '5000', words: 'Repetida' }
  ];
  const result = toSrtLines(lines);
  assert.equal(result[0].startTime, '00:00:05,000');
  assert.equal(result[0].endTime, '00:00:10,000');
  assert.equal(result[1].startTime, '00:00:05,000');
  assert.equal(result[1].endTime, '00:00:10,000');
});

test('plain text serializers produce expected file formats', () => {
  const lines = [
    { startTimeMs: '240', words: 'São Paulo, dia primeiro de outubro de 1992' },
    { startTimeMs: '5660', words: 'Oito horas da manhã' }
  ];
  const lrc = toLrcLines(lines);
  assert.equal(lrcToText(lrc), '[00:00.24] São Paulo, dia primeiro de outubro de 1992\n[00:05.66] Oito horas da manhã\n');
  assert.equal(lrcToText([]), '');

  const srt = toSrtLines(lines);
  assert.equal(
    srtToText(srt),
    '1\n00:00:00,240 --> 00:00:05,660\nSão Paulo, dia primeiro de outubro de 1992\n\n2\n00:00:05,660 --> 00:00:10,660\nOito horas da manhã\n'
  );

  assert.deepEqual(toTextLines(lines), ['São Paulo, dia primeiro de outubro de 1992', 'Oito horas da manhã']);
  assert.equal(textToText(toTextLines(lines)), 'São Paulo, dia primeiro de outubro de 1992\nOito horas da manhã\n');
  assert.equal(textToText([]), '');
});
