const crypto = require('node:crypto');

/** Exponential backoff with full jitter. attempt starts at 0. */
function backoffDelay(attempt, { baseMs = 500, capMs = 20000, random = Math.random } = {}) {
  const ceiling = Math.min(capMs, baseMs * 2 ** attempt);
  return Math.floor(random() * ceiling) + Math.min(baseMs, ceiling) / 2;
}

/** Retry-After seconds or HTTP-date -> ms, or null. */
function parseRetryAfter(value, now = Date.now()) {
  if (value == null || value === '') return null;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

/** ms to wait until enough GraphQL cost budget has been restored (extensions.cost). */
function throttleWait(cost, { minMs = 500, random = Math.random } = {}) {
  const needed = cost?.requestedQueryCost ?? cost?.actualQueryCost ?? 100;
  const ts = cost?.throttleStatus;
  if (!ts || !ts.restoreRate) return minMs + Math.floor(random() * 250);
  const deficit = Math.max(0, needed - ts.currentlyAvailable);
  return Math.max(minMs, Math.ceil((deficit / ts.restoreRate) * 1000)) + Math.floor(random() * 250);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uuid = () => crypto.randomUUID();

module.exports = { backoffDelay, parseRetryAfter, throttleWait, sleep, uuid };

