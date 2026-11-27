const SENSITIVE_KEY = /(token|secret|hmac|authorization|password|passwd|api[-_]?key|cookie|email|phone|signature|credential)/i;
const SENSITIVE_VALUE = /(shp(at|ss|ca|pa)_[a-f0-9]{16,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,})/gi;
const REDACTED = '[REDACTED]';

/** Deep-clone `value`, masking sensitive keys and token-looking strings. */
function redact(value, depth = 0) {
  if (depth > 8) return '[TRUNCATED]';
  if (value == null) return value;
  if (typeof value === 'string') return value.replace(SENSITIVE_VALUE, REDACTED);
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

function createLogger(level = 'info', sink = (line) => process.stdout.write(line + '\n')) {
  const min = LEVELS[level] || 20;
  const log = (lvl, msg, meta) => {
    if (LEVELS[lvl] < min) return;
    sink(JSON.stringify({ t: new Date().toISOString(), level: lvl, msg: redact(msg), ...(meta ? { meta: redact(meta) } : {}) }));
  };
  return {
    debug: (m, x) => log('debug', m, x),
    info: (m, x) => log('info', m, x),
    warn: (m, x) => log('warn', m, x),
    error: (m, x) => log('error', m, x),
  };
}

module.exports = { redact, createLogger, REDACTED };

