const { formatIst } = require('./time');

/** Neutralise CSV/Excel formula injection and quote when needed. */
function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csvRow = (cells) => cells.map(csvCell).join(',') + '\r\n';

const EXPORT_COLUMNS = ['id', 'store', 'shop_domain', 'timestamp_ist', 'timestamp_utc', 'category', 'action', 'resource_type', 'resource_id', 'resource_name', 'description', 'actor_type', 'actor_name', 'actor_app', 'source', 'simulated', 'out_of_order', 'changed_fields'];

function activityToCsvRow(a) {
  return csvRow([a.id, a.store_name, a.shop_domain, formatIst(a.event_timestamp_utc), a.event_timestamp_utc, a.category, a.action, a.resource_type, a.resource_id, a.resource_name,
    a.description, a.actor_type, a.actor_name ?? 'Unknown / not supplied by event source', a.actor_app, a.source, a.is_simulated ? 'yes' : 'no', a.is_out_of_order ? 'yes' : 'no', a.changed_fields ? JSON.parse(a.changed_fields).join('; ') : '']);
}

module.exports = { csvCell, csvRow, EXPORT_COLUMNS, activityToCsvRow };

