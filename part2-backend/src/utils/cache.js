/** Tiny TTL cache for read operations. Invalidated wholesale on writes / webhooks. */
class TtlCache {
  constructor(ttlSeconds = 30, now = Date.now) {
    this.ttlMs = ttlSeconds * 1000;
    this.now = now;
    this.map = new Map();
  }
  get(key) {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires <= this.now()) {
      this.map.delete(key);
      return undefined;
    }
    return hit.value;
  }
  set(key, value) {
    if (this.ttlMs > 0) this.map.set(key, { value, expires: this.now() + this.ttlMs });
  }
  clear() {
    this.map.clear();
  }
}

module.exports = { TtlCache };

