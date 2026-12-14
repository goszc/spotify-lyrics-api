import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTrackRef, isValidTrackId } from '../src/utils/trackId.js';

const ID = '7wglwZzZoWUr8sOECwpu6L';

test('parseTrackRef accepts a bare 22-character track ID', () => {
  assert.equal(parseTrackRef(ID), ID);
  assert.equal(parseTrackRef(`  ${ID}  `), ID);
  assert.equal(isValidTrackId(ID), true);
});

test('parseTrackRef accepts spotify:track URIs', () => {
  assert.equal(parseTrackRef(`spotify:track:${ID}`), ID);
  assert.equal(parseTrackRef(`SPOTIFY:TRACK:${ID}`), ID);
});

test('parseTrackRef accepts open.spotify.com and play.spotify.com URLs', () => {
  assert.equal(parseTrackRef(`https://open.spotify.com/track/${ID}`), ID);
  assert.equal(parseTrackRef(`http://open.spotify.com/track/${ID}`), ID);
  assert.equal(parseTrackRef(`open.spotify.com/track/${ID}`), ID);
  assert.equal(parseTrackRef(`https://open.spotify.com/intl-pt/track/${ID}?si=abc123&nd=1`), ID);
  assert.equal(parseTrackRef(`https://open.spotify.com/intl-es/track/${ID}`), ID);
  assert.equal(parseTrackRef(`https://play.spotify.com/track/${ID}`), ID);
});

test('parseTrackRef rejects invalid references', () => {
  const invalid = [
    undefined,
    null,
    123,
    '',
    '   ',
    'abc',
    ID.slice(0, 21),
    `${ID}x`,
    `spotify:album:${ID}`,
    `https://open.spotify.com/album/${ID}`,
    `https://open.spotify.com/track/abc`,
    `https://example.com/track/${ID}`,
    `not-a-url-${ID}`
  ];
  for (const value of invalid) {
    assert.equal(parseTrackRef(value), null, `expected null for ${String(value)}`);
  }
  assert.equal(isValidTrackId('short'), false);
  assert.equal(isValidTrackId(null), false);
});
