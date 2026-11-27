const { normalizeWebhook, diffSnapshots } = require('../normalizers');
const { describe, computeFlags } = require('./alerts');

/** Admin `events` subject types we can map to our resources (anything else is NOT attributed — never guessed). */
const SUBJECT_TO_RESOURCE = { PRODUCT: 'product', COLLECTION: 'collection', PAGE: 'page', ARTICLE: 'article', BLOG: 'blog' };
const RESOURCE_TO_SUBJECT = { product: 'PRODUCT', collection: 'COLLECTION' };
const EVENT_ONLY = { page: { category: 'pages' }, article: { category: 'blogs_articles' }, blog: { category: 'blogs_articles' } };
const EVENT_ACTION = { create: 'create', update: 'update', destroy: 'delete' };

class ActivityProcessor {
  constructor({ db, config, logger, bus, alerts, now = () => new Date() }) {
    Object.assign(this, { db, config, logger, bus, alerts, now });
  }

  // ---------------- core insert ----------------
  /** Idempotent insert (UNIQUE store_id+source_event_id). Returns inserted row or null for duplicates. */
  insertActivity(input) {
    const { highRisk, ...a } = input;
    const flags = computeFlags({ ...a, highRisk, actor_type: a.actor_type || 'unknown' }, this.config);
    const processedAt = this.now().toISOString();
    const r = this.db.prepare(`INSERT OR IGNORE INTO activities
      (store_id, source_event_id, delivery_row_id, resource_type, resource_id, resource_name, category, action, description,
       actor_id, actor_name, actor_type, actor_app, source, changed_fields, previous_values, updated_values, attribution_note,
       before_after_note, flags, is_out_of_order, is_simulated, event_timestamp_utc, received_at_utc, processed_at_utc)
      VALUES (@store_id,@source_event_id,@delivery_row_id,@resource_type,@resource_id,@resource_name,@category,@action,@description,
       @actor_id,@actor_name,@actor_type,@actor_app,@source,@changed_fields,@previous_values,@updated_values,@attribution_note,
       @before_after_note,@flags,@is_out_of_order,@is_simulated,@event_timestamp_utc,@received_at_utc,@processed_at_utc)`).run({
      delivery_row_id: null, actor_id: null, actor_name: null, actor_type: 'unknown', actor_app: null, resource_name: null, resource_id: null,
      attribution_note: null, before_after_note: null, is_out_of_order: 0, is_simulated: 0,
      ...a,
      changed_fields: a.changed_fields ? JSON.stringify(a.changed_fields) : null,
      previous_values: a.previous_values ? JSON.stringify(a.previous_values) : null,
      updated_values: a.updated_values ? JSON.stringify(a.updated_values) : null,
      flags: JSON.stringify(flags), processed_at_utc: processedAt,
    });
    if (!r.changes) return null;
    return this.db.prepare('SELECT * FROM activities WHERE id=?').get(r.lastInsertRowid);
  }

  afterInsert(row) {
    if (!row) return;
    const store = this.db.prepare('SELECT store_name FROM stores WHERE id=?').get(row.store_id);
    this.bus?.emit('activity', { id: row.id, store_id: row.store_id });
    this.alerts?.notify(row, store?.store_name || `store ${row.store_id}`).catch(() => {});
  }

  // ---------------- queue handler ----------------
  async handleDelivery({ delivery_row_id: deliveryId, payload }) {
    const d = this.db.prepare('SELECT * FROM webhook_deliveries WHERE id=?').get(deliveryId);
    if (!d) throw new Error('delivery not found');
    const inserted = d.source === 'deployment_pipeline' ? this.processDeployment(d, payload) : this.processShopify(d, payload);
    this.db.prepare("UPDATE webhook_deliveries SET processing_status=?, error_summary=NULL WHERE id=?").run(inserted === 'ignored' ? 'ignored' : 'processed', d.id);
    if (inserted && inserted !== 'ignored') this.afterInsert(inserted);
  }

  onJobFailure(payload, msg, dead, attempts) {
    if (!payload?.delivery_row_id) return;
    this.db.prepare('UPDATE webhook_deliveries SET retry_count=?, error_summary=?, processing_status=? WHERE id=?').run(attempts, msg, dead ? 'failed' : 'received', payload.delivery_row_id);
  }

  // ---------------- Shopify webhooks with snapshot diffing ----------------
  processShopify(d, payload) {
    const n = normalizeWebhook(d.topic, payload, { triggeredAt: d.triggered_at, receivedAt: d.received_at });
    if (!n) return 'ignored';
    const tx = this.db.transaction(() => {
      let changed = null; let prev = null; let next = n.fields; let note = null; let outOfOrder = 0;
      if (!n.noSnapshot) {
        const snap = this.db.prepare('SELECT * FROM resource_snapshots WHERE store_id=? AND resource_type=? AND resource_id=?').get(d.store_id, n.resource_type, n.resource_id);
        const snapObj = snap ? JSON.parse(snap.snapshot) : null;
        outOfOrder = snap && Date.parse(n.version_ts) < Date.parse(snap.version_ts) ? 1 : 0;
        if (n.action === 'delete') {
          if (snapObj) { prev = snapObj; note = 'Resource deleted. Showing last known snapshot; the delete payload contains only the id.'; }
          else note = 'Previous values unavailable (no prior snapshot). Delete payloads contain only the resource id.';
        } else if (!snapObj) {
          note = n.action === 'create' ? 'Resource created; there is no previous state.' : 'Previous values unavailable (no prior snapshot).';
        } else if (outOfOrder) {
          note = 'Out-of-order event: older than the stored snapshot, so no diff was computed and the snapshot was not advanced.';
        } else {
          const diff = diffSnapshots(snapObj, n.fields);
          changed = diff.changed_fields; prev = diff.previous_values; next = diff.updated_values;
          if (!changed.length) note = 'No tracked fields changed (the change may be in a field this prototype does not track).';
        }
        if (!outOfOrder) {
          if (n.action === 'delete') {
            if (snap) this.db.prepare('UPDATE resource_snapshots SET deleted=1, version_ts=?, updated_at=? WHERE store_id=? AND resource_type=? AND resource_id=?').run(n.version_ts, this.now().toISOString(), d.store_id, n.resource_type, n.resource_id);
          } else {
            this.db.prepare(`INSERT INTO resource_snapshots (store_id,resource_type,resource_id,snapshot,version_ts,deleted,updated_at) VALUES (?,?,?,?,?,0,?)
              ON CONFLICT(store_id,resource_type,resource_id) DO UPDATE SET snapshot=excluded.snapshot, version_ts=excluded.version_ts, deleted=0, updated_at=excluded.updated_at`)
              .run(d.store_id, n.resource_type, n.resource_id, JSON.stringify(n.fields), n.version_ts, this.now().toISOString());
          }
        }
      } else note = 'No field-level values available for this event type.';

      const row = this.insertActivity({
        store_id: d.store_id, source_event_id: d.delivery_id, delivery_row_id: d.id,
        resource_type: n.resource_type, resource_id: n.resource_id, resource_name: n.resource_name, category: n.category, action: n.action,
        description: describe(n, changed), actor_type: 'unknown', source: 'shopify_webhook',
        changed_fields: changed, previous_values: prev, updated_values: next,
        attribution_note: 'Webhook payloads do not identify who made the change. Actor stays unknown unless the Admin Events API poll can attribute it.',
        before_after_note: note, is_out_of_order: outOfOrder, highRisk: n.highRisk,
        event_timestamp_utc: n.event_timestamp_utc, received_at_utc: d.received_at,
      });
      if (row) this.applyBufferedEvent(row);
      return row ? this.db.prepare('SELECT * FROM activities WHERE id=?').get(row.id) : null;
    });
    return tx();
  }

  // ---------------- deployment pipeline (Git/CI) ----------------
  processDeployment(d, p) {
    const when = p.deployed_at || d.triggered_at || d.received_at;
    this.db.prepare(`INSERT INTO actors (store_id, external_actor_id, display_name, actor_type, metadata) VALUES (?,?,?,?,?)
      ON CONFLICT(store_id, actor_type, display_name) DO UPDATE SET metadata=excluded.metadata`)
      .run(d.store_id, p.author_login || null, p.author, 'deployment_system', JSON.stringify({ repo: p.repo }));
    const n = { resource_id: String(p.theme_id ?? ''), resource_name: p.theme_name || null };
    const row = this.insertActivity({
      store_id: d.store_id, source_event_id: d.delivery_id, delivery_row_id: d.id, resource_type: 'theme', resource_id: n.resource_id, resource_name: n.resource_name,
      category: 'themes_code', action: 'deploy',
      description: `Theme code ${p.theme_id ? `#${p.theme_id} ` : ''}deployed from ${p.repo}@${p.branch} (${String(p.commit_sha).slice(0, 7)}): ${String(p.message).split('\n')[0].slice(0, 120)}`,
      actor_id: p.author_login || null, actor_name: p.author, actor_type: 'deployment_system', actor_app: `${p.repo}@${p.branch}`, source: 'deployment_pipeline',
      updated_values: { repo: p.repo, branch: p.branch, commit_sha: p.commit_sha, author: p.author, message: String(p.message).slice(0, 500), theme_id: p.theme_id ?? null, target_store: p.target_store },
      attribution_note: 'Actor is the Git commit author reported by the CI/CD pipeline, not a Shopify staff account. Distinct from Shopify Admin activity.',
      before_after_note: 'Git/CI events record commit metadata, not before/after theme values. Use the commit diff in the repository.',
      is_simulated: p.simulated ? 1 : 0, event_timestamp_utc: new Date(when).toISOString(), received_at_utc: d.received_at,
    });
    return row;
  }

  // ---------------- Events API enrichment ----------------
  /** Webhook activity arrived: attribute from an already-polled events row if one matches. */
  applyBufferedEvent(activity) {
    const subject = RESOURCE_TO_SUBJECT[activity.resource_type];
    if (!subject || !activity.resource_id) return false;
    const w = this.config.attributionWindowSeconds * 1000;
    const t = Date.parse(activity.event_timestamp_utc);
    const cands = this.db.prepare(`SELECT * FROM shopify_events WHERE store_id=? AND subject_type=? AND subject_id=? AND consumed_activity_id IS NULL
      AND created_at_utc BETWEEN ? AND ?`).all(activity.store_id, subject, activity.resource_id, new Date(t - w).toISOString(), new Date(t + w).toISOString());
    if (!cands.length) return false;
    const want = activity.action;
    cands.sort((a, b) => (EVENT_ACTION[b.action] === want) - (EVENT_ACTION[a.action] === want) || Math.abs(Date.parse(a.created_at_utc) - t) - Math.abs(Date.parse(b.created_at_utc) - t));
    this.attribute(activity, cands[0]);
    return true;
  }

  attribute(activity, ev) {
    let type = 'unknown'; let app = null; let note;
    if (ev.attribute_to_app) { type = 'app'; app = ev.app_title || null; note = `Attributed via Admin Events API (${ev.event_gid}): attributeToApp=true${app ? `, app "${app}"` : ', app title not supplied'}. Matched by subject + time window (heuristic).`; }
    else if (ev.attribute_to_user) { type = 'staff_or_collaborator (unnamed)'; note = `Attributed via Admin Events API (${ev.event_gid}): attributeToUser=true. The source does not provide the staff/collaborator name or ID. Matched by subject + time window (heuristic).`; }
    else note = `Matched Events API entry ${ev.event_gid} but it carried no attribution flags; actor remains unknown.`;
    const flags = JSON.parse(activity.flags || '[]').filter((f) => f !== 'incomplete_attribution');
    if (type === 'unknown' || type.startsWith('staff_or')) flags.push('incomplete_attribution');
    this.db.prepare('UPDATE activities SET actor_type=?, actor_app=?, attribution_note=?, flags=? WHERE id=?').run(type, app, note, JSON.stringify(flags), activity.id);
    this.db.prepare('UPDATE shopify_events SET consumed_activity_id=? WHERE id=?').run(activity.id, ev.id);
    this.bus?.emit('activity', { id: activity.id, store_id: activity.store_id });
  }

  /** After a poll: attribute unattributed webhook activities, and materialise Events-API-only resources (pages/articles/blogs). */
  enrichStore(storeId) {
    let attributed = 0; let created = 0;
    const since = new Date(this.now().getTime() - 24 * 3600 * 1000).toISOString();
    const open = this.db.prepare("SELECT * FROM activities WHERE store_id=? AND source='shopify_webhook' AND actor_type='unknown' AND event_timestamp_utc>=?").all(storeId, since);
    for (const a of open) if (this.applyBufferedEvent(a)) attributed++;

    const events = this.db.prepare("SELECT * FROM shopify_events WHERE store_id=? AND consumed_activity_id IS NULL AND subject_type IN ('PAGE','ARTICLE','BLOG')").all(storeId);
    for (const ev of events) {
      const rt = SUBJECT_TO_RESOURCE[ev.subject_type];
      const action = EVENT_ACTION[ev.action] || ev.action || 'update';
      const type = ev.attribute_to_app ? 'app' : ev.attribute_to_user ? 'staff_or_collaborator (unnamed)' : 'unknown';
      const row = this.insertActivity({
        store_id: storeId, source_event_id: `evt:${ev.event_gid}`, resource_type: rt, resource_id: ev.subject_id, category: EVENT_ONLY[rt].category, action,
        description: ev.message || `${rt} ${action}`, actor_type: type, actor_app: ev.attribute_to_app ? ev.app_title : null, source: 'shopify_events_api',
        attribution_note: `From Admin Events API only (no webhook exists for this resource in the prototype). ${type === 'unknown' ? 'No attribution flags supplied.' : 'Staff/collaborator names are not provided by this source.'}`,
        before_after_note: 'Previous values unavailable: the Events API provides a message, not field-level values.',
        event_timestamp_utc: ev.created_at_utc, received_at_utc: this.now().toISOString(),
      });
      this.db.prepare('UPDATE shopify_events SET consumed_activity_id=? WHERE id=?').run(row ? row.id : -1, ev.id);
      if (row) { created++; this.afterInsert(row); }
    }
    return { attributed, created };
  }
}

module.exports = { ActivityProcessor, SUBJECT_TO_RESOURCE };
