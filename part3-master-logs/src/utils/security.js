const crypto = require('node:crypto');

// ---------- redaction / logging ----------
const SENSITIVE_KEY = /(token|secret|hmac|authorization|password|passwd|api[-_]?key|cookie|signature|credential|email|phone|first_name|last_name|address)/i;
const SENSITIVE_VALUE = [
  /shp(at|ss|ca|pa)_[a-f0-9]{16,}/gi,
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, // emails
];
const REDACTED = '[REDACTED]';

function redact(value, depth = 0) {
  if (depth > 10) return '[TRUNCATED]';
  if (value == null) return value;
  if (typeof value === 'string') return SENSITIVE_VALUE.reduce((s, re) => s.replace(re, REDACTED), value);
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value instanceof Error) return { name: value.name, message: redact(value.message, depth + 1), code: value.code };
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length}b]`;
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE_KEY.test(k) ? REDACTED : redact(v, depth + 1);
    return out;
  }
  return value;
}

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
function createLogger(level = 'info', sink = (l) => process.stdout.write(l + '\n')) {
  const min = LEVELS[level] || 20;
  const log = (lvl, msg, meta) => LEVELS[lvl] >= min && sink(JSON.stringify({ t: new Date().toISOString(), level: lvl, msg: redact(msg), ...(meta ? { meta: redact(meta) } : {}) }));
  return { debug: (m, x) => log('debug', m, x), info: (m, x) => log('info', m, x), warn: (m, x) => log('warn', m, x), error: (m, x) => log('error', m, x) };
}

// ---------- HMAC ----------
const hmacBase64 = (raw, secret) => crypto.createHmac('sha256', secret).update(raw).digest('base64');
const hmacHex = (raw, secret) => crypto.createHmac('sha256', secret).update(raw).digest('hex');
function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? '')); const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const verifyWebhookHmac = (raw, header, secret) => Buffer.isBuffer(raw) && !!header && !!secret && safeEqual(hmacBase64(raw, secret), header);
/** GitHub style: X-Hub-Signature-256: sha256=<hex> */
const verifySha256Signature = (raw, header, secret) => Buffer.isBuffer(raw) && typeof header === 'string' && header.startsWith('sha256=') && safeEqual(`sha256=${hmacHex(raw, secret)}`, header);
/** Shopify OAuth callback: hex HMAC over sorted query string without `hmac`. */
function verifyOAuthQueryHmac(query, secret) {
  const { hmac, ...rest } = query;
  if (typeof hmac !== 'string') return false;
  const message = Object.keys(rest).sort().map((k) => `${k}=${Array.isArray(rest[k]) ? rest[k].join(',') : rest[k]}`).join('&');
  return safeEqual(hmacHex(message, secret), hmac);
}

// ---------- AES-256-GCM token encryption ----------
function encryptSecret(plain, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
function decryptSecret(blob, key) {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

// ---------- passwords + minimal HS256 JWT ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${crypto.scryptSync(pw, salt, 64).toString('base64')}`;
}
function verifyPassword(pw, stored) {
  const [alg, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), 64);
  const want = Buffer.from(hash, 'base64');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
const b64u = (b) => Buffer.from(b).toString('base64url');
function signJwt(payload, secret, ttlSeconds = 8 * 3600, now = Date.now()) {
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify({ ...payload, iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + ttlSeconds }));
  return `${head}.${body}.${crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')}`;
}
function verifyJwt(token, secret, now = Date.now()) {
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  const sig = crypto.createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest('base64url');
  if (!safeEqual(sig, parts[2])) return null;
  try {
    const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    return p.exp * 1000 > now ? p : null;
  } catch { return null; }
}

module.exports = {
  redact, createLogger, REDACTED, hmacBase64, hmacHex, safeEqual, verifyWebhookHmac, verifySha256Signature, verifyOAuthQueryHmac,
  encryptSecret, decryptSecret, hashPassword, verifyPassword, signJwt, verifyJwt,
};
