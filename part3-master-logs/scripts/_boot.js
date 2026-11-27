const { loadConfig } = require('../src/config/env');
const { createLogger } = require('../src/utils/security');
const { openDb } = require('../src/db');
const { buildContainer } = require('../src/container');

/** Shared bootstrap for CLI scripts (loads .env, opens DB, builds services). */
function boot() {
  require('dotenv').config();
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  const db = openDb(config.databasePath);
  return { config, db, ...buildContainer({ config, db, logger }) };
}
module.exports = { boot };

