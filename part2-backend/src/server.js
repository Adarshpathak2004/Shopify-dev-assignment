require('dotenv').config();
const { loadConfig } = require('./config/env');
const { createLogger } = require('./utils/logger');
const { openDb } = require('./db');
const { ShopifyAuth } = require('./services/shopifyAuth');
const { ShopifyClient } = require('./services/shopifyClient');
const { InventoryService } = require('./services/inventoryService');
const { ProductService } = require('./services/productService');
const { WebhookService } = require('./services/webhookService');
const { TtlCache } = require('./utils/cache');
const { createApp } = require('./app');

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err.message); // names + reasons only, never values
  process.exit(1);
}

const logger = createLogger(config.logLevel);
const db = openDb(config.databasePath);
const cache = new TtlCache(config.cacheTtlSeconds);
const auth = new ShopifyAuth({ shop: config.shop, clientId: config.clientId, clientSecret: config.clientSecret, staticToken: config.staticToken, timeoutMs: config.timeoutMs });
const client = new ShopifyClient({ shop: config.shop, apiVersion: config.apiVersion, auth, maxRetries: config.maxRetries, timeoutMs: config.timeoutMs, logger });
const inventory = new InventoryService(client);
const productService = new ProductService({ client, inventory, cache });
const webhookService = new WebhookService({ db, config, cache, logger });
webhookService.startWorker();

const app = createApp({ config, logger, productService, webhookService });
app.listen(config.port, () => logger.info('part2 api listening', { port: config.port, apiVersion: config.apiVersion, authMode: auth.isStatic ? 'static-token' : 'client-credentials' }));

