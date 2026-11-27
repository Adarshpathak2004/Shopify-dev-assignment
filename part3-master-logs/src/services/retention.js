/** Retention: purge activities older than RETENTION_MONTHS; null raw payloads older than RAW_PAYLOAD_RETENTION_DAYS. */
function purge({ db, config, now = () => new Date() }) {
  const t = now();
  const cutoff = new Date(t); cutoff.setUTCMonth(cutoff.getUTCMonth() - config.retentionMonths);
  const rawCutoff = new Date(t.getTime() - config.rawPayloadRetentionDays * 86400000);
  const a = db.prepare('DELETE FROM activities WHERE event_timestamp_utc < ?').run(cutoff.toISOString()).changes;
  const raw = db.prepare('UPDATE webhook_deliveries SET raw_payload_redacted=NULL WHERE received_at < ? AND raw_payload_redacted IS NOT NULL').run(rawCutoff.toISOString()).changes;
  const jobs = db.prepare("DELETE FROM jobs WHERE status='done' AND created_at < ?").run(rawCutoff.toISOString()).changes;
  const events = db.prepare('DELETE FROM shopify_events WHERE created_at_utc < ?').run(rawCutoff.toISOString()).changes;
  return { activities_deleted: a, raw_payloads_cleared: raw, jobs_deleted: jobs, buffered_events_deleted: events };
}
module.exports = { purge };

