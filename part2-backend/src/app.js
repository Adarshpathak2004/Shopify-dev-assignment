const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const { requireApiKey, notFound, errorHandler } = require('./middleware');
const productsRoutes = require('./routes/products');
const webhookRoutes = require('./routes/webhooks');

/** Composition root: dependencies are injected so tests can use fakes. */
function createApp({ config, logger, productService, webhookService }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigins.length ? config.corsOrigins : false }));

  // 1) Webhooks first: raw body parser scoped to this router, higher rate ceiling for Shopify bursts.
  app.use('/api/webhooks', rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: true, legacyHeaders: false }), webhookRoutes(webhookService, logger));

  // 2) Everything else: JSON parser with a small size limit.
  app.use(express.json({ limit: '100kb' }));
  app.get('/health', (_req, res) => res.json({ status: 'ok', apiVersion: config.apiVersion }));

  const api = express.Router();
  api.use(rateLimit({ windowMs: 60_000, limit: config.rateLimitPerMinute, standardHeaders: true, legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests', details: null } }) }));
  api.use('/products', requireApiKey(config.apiBearerToken), productsRoutes(productService));
  api.post('/admin/dead-letter/:id/requeue', requireApiKey(config.apiBearerToken), (req, res) => {
    const ok = webhookService.requeueDeadLetter(Number(req.params.id));
    res.status(ok ? 200 : 404).json(ok ? { requeued: true } : { error: { code: 'NOT_FOUND', message: 'Dead-letter entry not found', details: null } });
  });
  app.use('/api', api);

  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}

module.exports = { createApp };

