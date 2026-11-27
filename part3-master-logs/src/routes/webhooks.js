const express = require('express');

/** express.raw is scoped to these routes (needed for HMAC over the exact bytes) and mounted before express.json. */
module.exports = function webhookRoutes({ ingest, queue, logger }) {
  const r = express.Router();
  const raw = express.raw({ type: '*/*', limit: '1mb' });
  const kick = () => setImmediate(() => queue.runDue().catch((e) => logger.error('inline queue run failed', { message: e.message })));

  r.post('/shopify', raw, (req, res, next) => {
    try {
      const result = ingest.shopify(req.body, req.headers);
      res.status(200).json({ received: true, ...result });          // respond fast; processing is async
      if (result.status === 'queued') kick();
    } catch (e) { next(e); }
  });

  r.post('/deployments', raw, (req, res, next) => {
    try {
      const result = ingest.deployment(req.body, req.headers);
      res.status(result.status === 'duplicate' ? 200 : 202).json({ received: true, ...result });
      if (result.status === 'queued') kick();
    } catch (e) { next(e); }
  });
  return r;
};

