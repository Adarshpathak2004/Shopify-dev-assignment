const { EventEmitter } = require('node:events');
const { insideDeployWindow, formatIst } = require('../utils/time');

/** In-process pub/sub used by SSE. */
const createBus = () => new EventEmitter();

class Alerts {
  constructor({ config, logger, fetchImpl = fetch }) { Object.assign(this, { config, logger, fetchImpl }); }

  /** Slack notification for high-risk events. Message contains no PII (store, category, action, resource, actor label, time). */
  async notify(activity, storeName) {
    const flags = JSON.parse(activity.flags || '[]');
    if (!this.config.slackWebhookUrl || !(flags.includes('high_risk') || flags.includes('outside_approved_window'))) return false;
    const actor = activity.actor_app || activity.actor_name || (activity.actor_type === 'unknown' ? 'Unknown / not supplied by event source' : activity.actor_type);
    const text = `:rotating_light: *${storeName}* · ${activity.category}/${activity.action} · ${activity.resource_name || activity.resource_id} · actor: ${actor} · ${formatIst(activity.event_timestamp_utc)}${flags.includes('outside_approved_window') ? ' · OUTSIDE APPROVED DEPLOY WINDOW' : ''}${activity.is_simulated ? ' · (simulated)' : ''}`;
    try {
      await this.fetchImpl(this.config.slackWebhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(5000) });
      return true;
    } catch (e) { this.logger?.warn('slack alert failed', { message: e.message }); return false; }
  }
}

const LABEL = { product: 'Product', collection: 'Collection', discount: 'Discount', theme: 'Theme', app: 'App', page: 'Page', article: 'Article', blog: 'Blog' };
const VERB = { create: 'created', update: 'updated', delete: 'deleted', publish: 'published', uninstall: 'uninstalled', deploy: 'deployed to' };

function describe(n, changed) {
  const name = n.resource_name ? `"${n.resource_name}"` : `#${n.resource_id}`;
  if (n.resource_type === 'app') return 'App uninstalled from the store';
  const tail = n.action === 'update' && changed?.length ? ` (${changed.join(', ')})` : '';
  return `${LABEL[n.resource_type] || n.resource_type} ${name} ${VERB[n.action] || n.action}${tail}`;
}

function computeFlags({ highRisk, actor_type, action, resource_type, source, event_timestamp_utc }, config) {
  const flags = [];
  if (highRisk) flags.push('high_risk');
  if (actor_type === 'unknown' || actor_type === 'staff_or_collaborator (unnamed)') flags.push('incomplete_attribution');
  const windowed = (action === 'publish' && resource_type === 'theme') || source === 'deployment_pipeline';
  if (windowed && config.deployWindow.enabled && !insideDeployWindow(event_timestamp_utc, config.deployWindow)) {
    flags.push('outside_approved_window');
    if (!flags.includes('high_risk')) flags.push('high_risk');
  }
  return flags;
}

module.exports = { createBus, Alerts, describe, computeFlags };

