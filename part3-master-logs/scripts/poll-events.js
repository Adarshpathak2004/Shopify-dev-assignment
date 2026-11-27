#!/usr/bin/env node
/** One Events API poll for every connected store: node scripts/poll-events.js */
const { boot } = require('./_boot');
boot().poller.pollAll().then((r) => console.log(JSON.stringify(r, null, 2))).catch((e) => { console.error(e.message); process.exit(1); });

