/** Queue interface (enqueue / register / runDue / start / stop / listDead / requeueDead).
 *  DbQueue is the prototype implementation (durable `jobs` table, retry w/ exponential backoff, dead-letter state).
 *  Swap for BullMQ / SQS / Cloud Tasks / Pub-Sub by implementing the same methods. */
class DbQueue {
  constructor({ db, logger, now = () => new Date(), onFailure }) {
    Object.assign(this, { db, logger, now, onFailure });
    this.handlers = new Map();
    this.running = false;
  }

  register(type, fn) { this.handlers.set(type, fn); }

  enqueue(type, payload, { runAt, maxAttempts = 5 } = {}) {
    const nowIso = this.now().toISOString();
    return this.db.prepare('INSERT INTO jobs (type, payload, max_attempts, next_run_at, created_at) VALUES (?,?,?,?,?)')
      .run(type, JSON.stringify(payload), maxAttempts, runAt || nowIso, nowIso).lastInsertRowid;
  }

  async runDue(limit = 25) {
    if (this.running) return 0;
    this.running = true;
    let n = 0;
    try {
      const jobs = this.db.prepare("SELECT * FROM jobs WHERE status='pending' AND next_run_at <= ? ORDER BY id LIMIT ?").all(this.now().toISOString(), limit);
      for (const job of jobs) {
        const claimed = this.db.prepare("UPDATE jobs SET status='running', attempts=attempts+1 WHERE id=? AND status='pending'").run(job.id);
        if (!claimed.changes) continue;
        n++;
        const attempts = job.attempts + 1;
        try {
          const handler = this.handlers.get(job.type);
          if (!handler) throw new Error(`no handler for job type ${job.type}`);
          await handler(JSON.parse(job.payload), job);
          this.db.prepare("UPDATE jobs SET status='done', last_error=NULL, payload='{}' WHERE id=?").run(job.id); // drop payload after success
        } catch (err) {
          const msg = String(err.message).slice(0, 500);
          const dead = attempts >= job.max_attempts;
          if (dead) this.db.prepare("UPDATE jobs SET status='dead', last_error=?, dead_at=? WHERE id=?").run(msg, this.now().toISOString(), job.id);
          else {
            const delay = Math.min(300000, 2000 * 2 ** attempts);
            this.db.prepare("UPDATE jobs SET status='pending', last_error=?, next_run_at=? WHERE id=?").run(msg, new Date(this.now().getTime() + delay).toISOString(), job.id);
          }
          this.logger?.warn('job failed', { id: job.id, type: job.type, attempts, dead, error: msg });
          try { this.onFailure?.(JSON.parse(job.payload), msg, dead, attempts); } catch { /* hook must not break the queue */ }
        }
      }
    } finally { this.running = false; }
    return n;
  }

  start(intervalMs = 2000) {
    this.timer = setInterval(() => this.runDue().catch((e) => this.logger?.error('queue loop error', { message: e.message })), intervalMs);
    this.timer.unref();
  }
  stop() { clearInterval(this.timer); }

  listDead() { return this.db.prepare("SELECT id, type, attempts, last_error, dead_at FROM jobs WHERE status='dead' ORDER BY id").all(); }
  requeueDead(id) {
    return this.db.prepare("UPDATE jobs SET status='pending', attempts=0, next_run_at=?, dead_at=NULL WHERE id=? AND status='dead'").run(this.now().toISOString(), id).changes > 0;
  }
}

module.exports = { DbQueue };

