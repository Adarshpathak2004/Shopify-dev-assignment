const { parseToUtcIso } = require('../utils/time');
const { EXPORT_COLUMNS, activityToCsvRow, csvRow } = require('../utils/csv');

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const SURFACE = (a) => (a.source === 'deployment_pipeline' ? 'Deployment pipeline'
  : a.source === 'api_integration' ? 'API integration'
  : a.actor_type === 'app' ? 'App'
  : a.actor_type === 'staff' || a.actor_type === 'collaborator' || a.actor_type.startsWith('staff_or') ? 'Shopify Admin'
  : 'Unknown');

const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const dec = (s) => { try { return JSON.parse(Buffer.from(s, 'base64url').toString()); } catch { return null; } };
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const parseJson = (s) => (s ? JSON.parse(s) : null);

function shape(a) {
  return {
    id: a.id, store_id: a.store_id, store_name: a.store_name, shop_domain: a.shop_domain,
    resource_type: a.resource_type, resource_id: a.resource_id, resource_name: a.resource_name,
    category: a.category, action: a.action, description: a.description,
    actor_id: a.actor_id, actor_name: a.actor_name, actor_type: a.actor_type, actor_app: a.actor_app,
    actor_display: a.actor_name || a.actor_app || null, surface: SURFACE(a), source: a.source,
    changed_fields: parseJson(a.changed_fields) || [], previous_values: parseJson(a.previous_values), updated_values: parseJson(a.updated_values),
    attribution_note: a.attribution_note, before_after_note: a.before_after_note, flags: parseJson(a.flags) || [],
    is_out_of_order: !!a.is_out_of_order, is_simulated: !!a.is_simulated,
    event_timestamp_utc: a.event_timestamp_utc, received_at_utc: a.received_at_utc, processed_at_utc: a.processed_at_utc,
  };
}

class ActivityService {
  constructor({ db, now = () => new Date() }) { Object.assign(this, { db, now }); }

  /** Tenant-constrained WHERE: ALWAYS limited to the user's permitted stores. */
  where(allowedStoreIds, f) {
    if (f.store_id !== undefined && !allowedStoreIds.includes(Number(f.store_id))) throw fail(403, 'FORBIDDEN', 'No access to this store');
    const ids = f.store_id !== undefined ? [Number(f.store_id)] : allowedStoreIds;
    if (!ids.length) return { sql: '0', params: [] };
    const c = [`a.store_id IN (${ids.map(() => '?').join(',')})`]; const p = [...ids];
    const from = f.from ? parseToUtcIso(f.from) : null; const to = f.to ? parseToUtcIso(f.to) : null;
    if (f.from && !from) throw fail(400, 'VALIDATION_ERROR', 'Invalid "from" (use YYYY-MM-DDTHH:mm in IST, or ISO with zone)');
    if (f.to && !to) throw fail(400, 'VALIDATION_ERROR', 'Invalid "to"');
    if (from) { c.push('a.event_timestamp_utc >= ?'); p.push(from); }
    if (to) { c.push('a.event_timestamp_utc <= ?'); p.push(to); }
    for (const k of ['category', 'action', 'actor_type']) if (f[k]) { c.push(`a.${k} = ?`); p.push(f[k]); }
    if (f.q) { const like = `%${likeEscape(String(f.q))}%`; c.push("(a.resource_name LIKE ? ESCAPE '\\' OR a.resource_id LIKE ? ESCAPE '\\' OR a.description LIKE ? ESCAPE '\\')"); p.push(like, like, like); }
    return { sql: c.join(' AND '), params: p };
  }

  list(allowed, f) {
    const limit = Math.min(Math.max(Number(f.limit) || 25, 1), 200);
    const w = this.where(allowed, f);
    let sql = w.sql; const params = [...w.params];
    let offset = '';
    if (f.cursor) {
      const cur = dec(f.cursor);
      if (!cur?.ts || !cur?.id) throw fail(400, 'VALIDATION_ERROR', 'Invalid cursor');
      sql += ' AND (a.event_timestamp_utc < ? OR (a.event_timestamp_utc = ? AND a.id < ?))'; params.push(cur.ts, cur.ts, cur.id);
    } else if (f.offset) offset = ` OFFSET ${Math.max(0, parseInt(f.offset, 10) || 0)}`;
    const rows = this.db.prepare(`SELECT a.*, s.store_name, s.shop_domain FROM activities a JOIN stores s ON s.id=a.store_id WHERE ${sql}
      ORDER BY a.event_timestamp_utc DESC, a.id DESC LIMIT ?${offset}`).all(...params, limit + 1);
    const more = rows.length > limit; const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { data: page.map(shape), next_cursor: more && last ? enc({ ts: last.event_timestamp_utc, id: last.id }) : null, limit };
  }

  get(allowed, id) {
    const a = this.db.prepare('SELECT a.*, s.store_name, s.shop_domain FROM activities a JOIN stores s ON s.id=a.store_id WHERE a.id=?').get(id);
    if (!a || !allowed.includes(a.store_id)) return null; // 404 for other tenants — existence is not leaked
    const d = a.delivery_row_id ? this.db.prepare('SELECT id, source, topic, delivery_id, webhook_id, triggered_at, api_version, received_at, processing_status, retry_count, error_summary, raw_payload_redacted FROM webhook_deliveries WHERE id=?').get(a.delivery_row_id) : null;
    const sec = (x, y) => (x && y ? Math.round((Date.parse(y) - Date.parse(x)) / 1000) : null);
    return {
      ...shape(a),
      delivery: d && { ...d, raw_payload_redacted: undefined },
      raw_payload_redacted: d?.raw_payload_redacted ? JSON.parse(d.raw_payload_redacted) : null,
      ingest_delay_seconds: sec(a.event_timestamp_utc, a.received_at_utc),
      processing_delay_seconds: sec(a.received_at_utc, a.processed_at_utc),
    };
  }

  summary(allowed, f) {
    const w = this.where(allowed, { ...f, category: undefined, action: undefined, actor_type: undefined, q: undefined });
    const group = (col, join = '') => this.db.prepare(`SELECT ${col} AS key, COUNT(*) AS count FROM activities a ${join} WHERE ${w.sql} GROUP BY ${col} ORDER BY count DESC`).all(...w.params);
    const since = new Date(this.now().getTime() - 24 * 3600 * 1000);
    since.setUTCMinutes(0, 0, 0);
    const trend = this.db.prepare(`SELECT strftime('%Y-%m-%dT%H:00:00Z', a.event_timestamp_utc) AS hour, COUNT(*) AS count FROM activities a
      WHERE ${w.sql} AND a.event_timestamp_utc >= ? GROUP BY hour`).all(...w.params, since.toISOString());
    const byHour = new Map(trend.map((r) => [r.hour, r.count]));
    const last24h = [];
    for (let i = 0; i <= 24; i++) { const h = new Date(since.getTime() + i * 3600000).toISOString().replace(/\.\d+Z$/, 'Z'); last24h.push({ hour_utc: h, count: byHour.get(h) || 0 }); }
    return {
      total: this.db.prepare(`SELECT COUNT(*) c FROM activities a WHERE ${w.sql}`).get(...w.params).c,
      by_store: group('s.store_name', 'JOIN stores s ON s.id=a.store_id'),
      by_category: group('a.category'), by_action: group('a.action'), by_actor_type: group('a.actor_type'),
      unknown_actor_count: this.db.prepare(`SELECT COUNT(*) c FROM activities a WHERE ${w.sql} AND a.actor_type='unknown'`).get(...w.params).c,
      last_24h: last24h,
    };
  }

  /** Streamed CSV. Keyset-paged so memory stays flat. */
  async exportCsv(allowed, f, res) {
    const w = this.where(allowed, f);
    res.write(csvRow(EXPORT_COLUMNS));
    let cur = null;
    for (;;) {
      let sql = w.sql; const params = [...w.params];
      if (cur) { sql += ' AND (a.event_timestamp_utc < ? OR (a.event_timestamp_utc = ? AND a.id < ?))'; params.push(cur.ts, cur.ts, cur.id); }
      const rows = this.db.prepare(`SELECT a.*, s.store_name, s.shop_domain FROM activities a JOIN stores s ON s.id=a.store_id WHERE ${sql} ORDER BY a.event_timestamp_utc DESC, a.id DESC LIMIT 500`).all(...params);
      for (const r of rows) res.write(activityToCsvRow(r));
      if (rows.length < 500) break;
      const l = rows[rows.length - 1]; cur = { ts: l.event_timestamp_utc, id: l.id };
      await new Promise((r) => setImmediate(r)); // yield to the event loop between batches
    }
    res.end();
  }
}

module.exports = { ActivityService, shape };

