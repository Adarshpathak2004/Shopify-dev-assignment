const { redact } = require('../utils/security');

/** Minimal Admin GraphQL client (retries on 429 / THROTTLED). Tokens are never logged. */
function createShopifyGraphql({ shop, token, apiVersion, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxAttempts = 4 }) {
  const url = `https://${shop}/admin/api/${apiVersion}/graphql.json`;
  return async function graphql(query, variables = {}) {
    for (let attempt = 1; ; attempt++) {
      const res = await fetchImpl(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
        body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(15000),
      });
      if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
        await sleep(Math.min(8000, 500 * 2 ** attempt) + Math.random() * 250);
        continue;
      }
      if (!res.ok) throw new Error(`Shopify HTTP ${res.status}`);
      const body = await res.json();
      if (body.errors?.some((e) => e.extensions?.code === 'THROTTLED') && attempt < maxAttempts) {
        const cost = body.extensions?.cost;
        const wait = cost?.throttleStatus ? Math.ceil(((cost.requestedQueryCost - cost.throttleStatus.currentlyAvailable) / cost.throttleStatus.restoreRate) * 1000) : 1000;
        await sleep(Math.max(500, wait));
        continue;
      }
      if (body.errors?.length) throw new Error(`Shopify GraphQL error: ${JSON.stringify(redact(body.errors.map((e) => e.message)))}`);
      return body.data;
    }
  };
}

const EVENTS_QUERY = `
query Events($first: Int!, $after: String, $query: String) {
  events(first: $first, after: $after, query: $query, sortKey: CREATED_AT, reverse: false) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id createdAt message
      ... on BasicEvent { action appTitle attributeToApp attributeToUser subjectId subjectType }
    }
  }
}`;

const WEBHOOK_CREATE = `
mutation Sub($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) {
    webhookSubscription { id }
    userErrors { field message }
  }
}`;
const WEBHOOK_LIST = `query { webhookSubscriptions(first: 100) { nodes { id topic endpoint { __typename ... on WebhookHttpEndpoint { callbackUrl } } } } }`;
const WEBHOOK_DELETE = `mutation Del($id: ID!) { webhookSubscriptionDelete(id: $id) { deletedWebhookSubscriptionId userErrors { field message } } }`;

const BACKFILL = {
  product: `query($first:Int!,$after:String){ products(first:$first, after:$after){ pageInfo{hasNextPage endCursor}
    nodes{ id title status vendor productType handle tags publishedAt descriptionHtml updatedAt variants(first:50){ nodes{ id price compareAtPrice } } } } }`,
  collection: `query($first:Int!,$after:String){ collections(first:$first, after:$after){ pageInfo{hasNextPage endCursor}
    nodes{ id title handle sortOrder descriptionHtml updatedAt } } }`,
  theme: `query($first:Int!,$after:String){ themes(first:$first, after:$after){ pageInfo{hasNextPage endCursor} nodes{ id name role updatedAt } } }`,
  discount: `query($first:Int!,$after:String){ discountNodes(first:$first, after:$after){ pageInfo{hasNextPage endCursor}
    nodes{ id discount{ __typename
      ... on DiscountCodeBasic{ title status updatedAt } ... on DiscountCodeBxgy{ title status updatedAt } ... on DiscountCodeFreeShipping{ title status updatedAt }
      ... on DiscountAutomaticBasic{ title status updatedAt } ... on DiscountAutomaticBxgy{ title status updatedAt } ... on DiscountAutomaticFreeShipping{ title status updatedAt } } } } }`,
};

module.exports = { createShopifyGraphql, EVENTS_QUERY, WEBHOOK_CREATE, WEBHOOK_LIST, WEBHOOK_DELETE, BACKFILL };

