const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const webhookRoutes = require('./routes/webhooks');
const oauthRoutes = require('./routes/oauth');
const apiRoutes = require('./routes/api');

function createApp(c) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());

  // Raw-body webhook routes first (HMAC needs the exact bytes); JSON parsers are attached per-route in api.js.
  app.use('/api/webhooks', webhookRoutes(c));
  app.use('/auth', oauthRoutes(c));
  app.get('/health', (_req, res) => res.json({ status: 'ok', apiVersion: c.config.apiVersion }));
  app.use('/api', apiRoutes(c));
  app.use(express.static(path.join(__dirname, '..', 'dashboard')));

  app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.path} not found`, details: null } }));
  app.use((err, req, res, _next) => {
    let status = err.status || 500; let code = err.code || 'INTERNAL_ERROR'; let message = err.message;
    if (err.type === 'entity.parse.failed') { status = 400; code = 'INVALID_JSON'; message = 'Malformed JSON body'; }
    if (err.type === 'entity.too.large') { status = 413; code = 'PAYLOAD_TOO_LARGE'; message = 'Request body too large'; }
    if (status >= 500) { c.logger.error('unhandled error', { err, path: req.path }); message = 'Internal server error'; code = 'INTERNAL_ERROR'; }
    res.status(status).json({ error: { code, message, details: err.details ?? null } });
  });
  return app;
}

module.exports = { createApp };

