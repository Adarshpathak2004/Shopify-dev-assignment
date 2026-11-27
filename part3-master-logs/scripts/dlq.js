#!/usr/bin/env node
/** Dead-letter queue CLI:  node scripts/dlq.js list | node scripts/dlq.js requeue <id> */
const { boot } = require('./_boot');
const c = boot();
const [cmd, id] = process.argv.slice(2);
if (cmd === 'list') console.table(c.queue.listDead());
else if (cmd === 'requeue' && id) console.log(c.queue.requeueDead(Number(id)) ? 'requeued' : 'not found');
else console.log('usage: dlq.js list | requeue <id>');

