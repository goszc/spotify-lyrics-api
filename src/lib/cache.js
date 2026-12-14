/**
 * In-memory TTL cache with LRU eviction and basic hit/miss statistics.
 */
export function createTtlCache({ ttlMs = 10 * 60 * 1000, maxEntries = 500, now = Date.now } = {}) {
  const store = new Map();
  const counters = { hits: 0, misses: 0, sets: 0, evictions: 0, expirations: 0 };

  function isExpired(entry, currentTime) {
    return entry.expiresAt <= currentTime;
  }

  function get(key) {
    const entry = store.get(key);
    if (!entry) {
      counters.misses++;
      return undefined;
    }
    if (isExpired(entry, now())) {
      store.delete(key);
      counters.expirations++;
      counters.misses++;
      return undefined;
    }
    // Refresh recency (Map preserves insertion order)
    store.delete(key);
    store.set(key, entry);
    counters.hits++;
    return entry.value;
  }

  function set(key, value, customTtlMs = ttlMs) {
    if (store.has(key)) store.delete(key);
    store.set(key, { value, expiresAt: now() + customTtlMs });
    counters.sets++;
    while (store.size > maxEntries) {
      const oldestKey = store.keys().next().value;
      store.delete(oldestKey);
      counters.evictions++;
    }
    return value;
  }

  function remove(key) {
    return store.delete(key);
  }

  function clear() {
    store.clear();
  }

  function prune() {
    const currentTime = now();
    let removed = 0;
    for (const [key, entry] of store) {
      if (isExpired(entry, currentTime)) {
        store.delete(key);
        counters.expirations++;
        removed++;
      }
    }
    return removed;
  }

  function stats() {
    return { ...counters, size: store.size, maxEntries, ttlMs };
  }

  return { get, set, delete: remove, clear, prune, stats };
}
