const crypto = require('node:crypto');
const { UnauthorizedError, ValidationError, AppError } = require('../utils/errors');

const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();

/** Bearer / x-api-key guard (constant-time). Protects the product endpoints from acting as an open admin proxy. */
function requireApiKey(expected) {
  const want = digest(expected);
  return (req, _res, next) => {
    const auth = req.get('authorization') || '';
    const given = auth.startsWith('Bearer ') ? auth.slice(7) : req.get('x-api-key');
    if (!given || !crypto.timingSafeEqual(want, digest(given))) return next(UnauthorizedError('Missing or invalid API credentials'));
    next();
  };
}

const validate = (schema, where = 'body') => (req, _res, next) => {
  const r = schema.safeParse(req[where]);
  if (!r.success) {
    return next(ValidationError('Request validation failed', { issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) }));
  }
  if (where === 'query') req.validQuery = r.data; else req[where] = r.data;
  next();
};

const notFound = (req, _res, next) => next(new AppError(404, 'NOT_FOUND', `Route ${req.method} ${req.path} not found`));

function errorHandler(logger) {
  return (err, req, res, _next) => {
    let status = err.status || 500;
    let code = err.code || 'INTERNAL_ERROR';
    let message = err.message;
    if (err.type === 'entity.parse.failed') { status = 400; code = 'INVALID_JSON'; message = 'Malformed JSON body'; }
    if (err.type === 'entity.too.large') { status = 413; code = 'PAYLOAD_TOO_LARGE'; message = 'Request body too large'; }
    if (!(err instanceof AppError) && status >= 500) {
      logger.error('unhandled error', { err, path: req.path });
      message = 'Internal server error';
      code = 'INTERNAL_ERROR';
    } else if (status >= 500) {
      logger.warn('upstream/app error', { code, path: req.path });
    }
    res.status(status).json({ error: { code, message, details: err.details ?? null } });
  };
}

module.exports = { requireApiKey, validate, notFound, errorHandler };
