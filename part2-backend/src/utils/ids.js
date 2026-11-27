const { ValidationError } = require('./errors');

/** Accepts "123" or "gid://shopify/<Type>/123" and returns the GID. */
function toGid(type, id) {
  const s = String(id ?? '').trim();
  if (/^\d+$/.test(s)) return `gid://shopify/${type}/${s}`;
  const m = s.match(/^gid:\/\/shopify\/([A-Za-z]+)\/(\d+)$/);
  if (m && m[1] === type) return s;
  throw ValidationError(`Invalid ${type} id`, { id: s });
}

const toNumericId = (gid) => String(gid).split('/').pop();

module.exports = { toGid, toNumericId };

