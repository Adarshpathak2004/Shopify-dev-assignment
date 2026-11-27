require('dotenv').config();
const { loadConfig } = require('../config/env');
const { openDb } = require('./index');

const config = loadConfig();
openDb(config.databasePath);
console.log('migrations applied to', config.databasePath);

