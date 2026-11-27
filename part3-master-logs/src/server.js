require('dotenv').config();
const { loadConfig } = require('./config/env');
const { createLogger } = require('./utils/security');
const { openDb } = require('./db');
const { buildContainer } = require('./container');
const { createApp } = require('./app');
const { purge } = require('./services/retention');

let config;
try { config = loadConfig(); } catch (e) { console.error(e.message); process.exit(1); } // names + reasons only

const logger = createLogger(config.logLevel);
const db = openDb(config.databasePath);
const c = buildContainer({ config, db, logger });
c.queue.start();
c.poller.start();
setInterval(() => { try { logger.info('retention purge', purge({ db, config })); } catch (e) { logger.error('purge failed', { message: e.message }); } }, 24 * 3600 * 1000).unref();

createApp(c).listen(config.port, () => logger.info('master-logs listening', { port: config.port, apiVersion: config.apiVersion, polling: config.pollIntervalSeconds || 'off' }));

