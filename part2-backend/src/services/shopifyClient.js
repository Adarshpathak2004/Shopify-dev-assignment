const { backoffDelay, parseRetryAfter, throttleWait, sleep } = require('../utils/retry');
const { UpstreamError, RateLimitedError } = require('../utils/errors');

/**
 * Admin GraphQL client with: timeouts, 401 re-auth (once), 429/Retry-After, THROTTLED
 * (cost-based wait), 5xx + network retries with exponential backoff + jitter.
 * Non-idempotent mutations (opts.idempotent === false) are only retried when Shopify
 * certainly did not process them (429 / THROTTLED), to avoid duplicate creates.
 */
class ShopifyClient {
  constructor({ shop, apiVersion, auth, maxRetries = 4, timeoutMs = 15000, fetchImpl = fetch, sleepImpl = sleep, logger }) {
    Object.assign(this, { shop, apiVersion, auth, maxRetries, timeoutMs, fetchImpl, sleepImpl, logger });
    this.url = `https://${shop}/admin/api/${apiVersion}/graphql.json`;
  }

  async request(query, variables = {}, { idempotent = true } = {}) {
    let attempt = 0;
    let reauthed = false;
    for (;;) {
      let res;
      try {
        const token = await this.auth.getToken();
        res = await this.fetchImpl(this.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Shopify-Access-Token': token },
          body: JSON.stringify({ query, variables }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        if (err.name === 'AppError') throw err; // auth failures are already mapped
        if (!idempotent || attempt >= this.maxRetries) {
          throw UpstreamError('Shopify request failed (network/timeout)', { reason: err.name }, 503);
        }
        await this.sleepImpl(backoffDelay(attempt++));
        continue;
      }

      if (res.status === 401 && !reauthed && !this.auth.isStatic) {
        this.auth.invalidate();
        reauthed = true;
        continue;
      }
      if (res.status === 401 || res.status === 403) throw UpstreamError('Shopify rejected credentials/scopes', { status: res.status });
      if (res.status === 429) {
        if (attempt >= this.maxRetries) throw RateLimitedError('Shopify rate limit exceeded', { retries: attempt });
        const wait = parseRetryAfter(res.headers.get('retry-after')) ?? backoffDelay(attempt);
        this.logger?.warn('shopify 429, waiting', { waitMs: wait });
        await this.sleepImpl(wait);
        attempt++;
        continue;
      }
      if (res.status >= 500) {
        if (!idempotent || attempt >= this.maxRetries) throw UpstreamError('Shopify upstream error', { status: res.status }, res.status === 503 ? 503 : 502);
        await this.sleepImpl(parseRetryAfter(res.headers.get('retry-after')) ?? backoffDelay(attempt++));
        continue;
      }
      if (!res.ok) throw UpstreamError('Unexpected Shopify response', { status: res.status });

      let body;
      try {
        body = await res.json();
      } catch {
        throw UpstreamError('Shopify returned a non-JSON response');
      }

      if (body.errors?.length) {
        const throttled = body.errors.some((e) => e.extensions?.code === 'THROTTLED');
        if (throttled) {
          if (attempt >= this.maxRetries) throw RateLimitedError('Shopify GraphQL cost budget exhausted', { retries: attempt });
          await this.sleepImpl(throttleWait(body.extensions?.cost));
          attempt++;
          continue;
        }
        throw UpstreamError('Shopify GraphQL error', { errors: body.errors.map((e) => ({ message: e.message, code: e.extensions?.code })) });
      }
      return { data: body.data, cost: body.extensions?.cost };
    }
  }
}

module.exports = { ShopifyClient };

