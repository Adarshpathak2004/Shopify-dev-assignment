#!/usr/bin/env node
/** Retention purge: node scripts/purge.js */
const { boot } = require('./_boot');
const { purge } = require('../src/services/retention');
const c = boot();
console.log(purge({ db: c.db, config: c.config }));

