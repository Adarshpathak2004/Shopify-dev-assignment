const { UpstreamError } = require('../utils/errors');

const REFRESH_MARGIN_MS = 5 * 60 * 1000; // refresh proactively 5 min before the 24h expiry

/**
 * Admin API token provider.
 *  1. Static SHOPIFY_ACCESS_TOKEN (legacy custom app) if configured.
 *  2. Otherwise client-credentials grant, cached in memory with single-flight refresh.
 */
class ShopifyAuth {
  constructor({ shop, clientId, clientSecret, staticToken, fetchImpl = fetch, now = Date.now, timeoutMs = 15000 }) {
    Object.assign(this, { shop, clientId, clientSecret, staticToken, fetchImpl, now, timeoutMs });
    this.cached = null; // { token, expiresAt }
    this.inflight = null;
    this.refreshCount = 0;
  }

  get isStatic() {
    return Boolean(this.staticToken);
  }

  async getToken() {
    if (this.isStatic) return this.staticToken;
    if (this.cached && this.cached.expiresAt - REFRESH_MARGIN_MS > this.now()) return this.cached.token;
    if (!this.inflight) {
      // single-flight: concurrent callers share one network request
      this.inflight = this.refresh().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  invalidate() {
    this.cached = null;
  }

  async refresh() {
    let res;
    try {
      res = await this.fetchImpl(`https://${this.shop}/admin/oauth/access_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.clientId, client_secret: this.clientSecret }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw UpstreamError('Could not reach Shopify to obtain an access token', { reason: err.name }, 503);
    }
    if (!res.ok) throw UpstreamError('Shopify rejected the client-credentials request', { status: res.status });
    const body = await res.json().catch(() => ({}));
    if (!body.access_token) throw UpstreamError('Shopify token response had no access_token');
    const ttlMs = (Number(body.expires_in) || 86399) * 1000;
    this.cached = { token: body.access_token, expiresAt: this.now() + ttlMs };
    this.refreshCount += 1;
    return this.cached.token;
  }
}

module.exports = { ShopifyAuth, REFRESH_MARGIN_MS };

