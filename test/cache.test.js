import test from 'node:test';
import assert from 'node:assert/strict';
import { createTtlCache } from '../src/lib/cache.js';

test('cache stores, returns and expires entries based on TTL', () => {
  let currentTime = 1000;
  const cache = createTtlCache({ ttlMs: 100, maxEntries: 10, now: () => currentTime });

  assert.equal(cache.get('a'), undefined);
  cache.set('a', { value: 1 });
  assert.deepEqual(cache.get('a'), { value: 1 });

  currentTime = 1099;
  assert.deepEqual(cache.get('a'), { value: 1 });

  currentTime = 1101;
  assert.equal(cache.get('a'), undefined);
  const stats = cache.stats();
  assert.equal(stats.hits, 2);
  assert.equal(stats.misses, 2);
  assert.equal(stats.expirations, 1);
  assert.equal(stats.size, 0);
});

test('cache supports custom per-entry TTL', () => {
  let currentTime = 0;
  const cache = createTtlCache({ ttlMs: 1000, now: () => currentTime });
  cache.set('short', 1, 50);
  cache.set('long', 2, 500);
  currentTime = 60;
  assert.equal(cache.get('short'), undefined);
  assert.equal(cache.get('long'), 2);
});

test('cache evicts the least recently used entry when full', () => {
  const cache = createTtlCache({ ttlMs: 1000, maxEntries: 2 });
  cache.set('a', 1);
  cache.set('b', 2);
  // Access a so b becomes the least recently used
  assert.equal(cache.get('a'), 1);
  cache.set('c', 3);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('c'), 3);
  assert.equal(cache.stats().evictions, 1);
  assert.equal(cache.stats().size, 2);
});

test('cache delete, clear and prune work', () => {
  let currentTime = 0;
  const cache = createTtlCache({ ttlMs: 100, now: () => currentTime });
  cache.set('a', 1);
  cache.set('b', 2);
  cache.set('c', 3);
  cache.delete('a');
  assert.equal(cache.get('a'), undefined);
  currentTime = 500;
  assert.equal(cache.prune(), 2);
  assert.equal(cache.stats().size, 0);
  cache.set('d', 4);
  cache.clear();
  assert.equal(cache.stats().size, 0);
});
