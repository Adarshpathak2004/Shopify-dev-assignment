const express = require('express');

/**
 * express.raw is mounted ONLY here, so req.body is the untouched Buffer needed for HMAC.
 * Must be registered before express.json() in app.js.
 */
module.exports = function webhookRoutes(webhookService, logger) {
  const r = express.Router();
  r.post('/products-update', express.raw({ type: 'application/json', limit: '1mb' }), (req, res, next) => {
    try {
      const result = webhookService.ingest(req.body, req.headers);
      res.status(200).json({ received: true, duplicate: result.duplicate });
      if (!result.duplicate) setImmediate(() => { try { webhookService.runDueJobs(); } catch (e) { logger.error('inline worker error', { message: e.message }); } });
    } catch (err) {
      next(err);
    }
  });
  return r;
};

