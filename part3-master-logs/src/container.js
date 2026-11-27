const { DbQueue } = require('./queue');
const { createBus, Alerts } = require('./services/alerts');
const { ActivityProcessor } = require('./services/processor');
const { StoreService } = require('./services/stores');
const { IngestService } = require('./services/ingest');
const { ActivityService } = require('./services/activities');
const { EventsPoller } = require('./connectors/eventsPoller');
const { createShopifyGraphql } = require('./connectors/shopifyApi');

/** Composition root shared by the server, scripts and tests. */
function buildContainer({ config, db, logger, fetchImpl = fetch, graphqlFor, now }) {
  const bus = createBus();
  const alerts = new Alerts({ config, logger, fetchImpl });
  const processor = new ActivityProcessor({ db, config, logger, bus, alerts, now });
  const queue = new DbQueue({ db, logger, now, onFailure: (p, msg, dead, n) => processor.onJobFailure(p, msg, dead, n) });
  queue.register('process_delivery', (payload) => processor.handleDelivery(payload));

  const stores = new StoreService({ db, config, logger, fetchImpl, now, graphqlFor: (s) => graphqlFor(s) });
  // default GraphQL factory: decrypt token, talk to Shopify
  const defaultGraphqlFor = async (store) => createShopifyGraphql({ shop: store.shop_domain, token: await stores.getAccessToken(store), apiVersion: config.apiVersion, fetchImpl });
  stores.graphqlFor = graphqlFor || defaultGraphqlFor;

  const ingest = new IngestService({ db, config, queue, stores, logger, now });
  const activities = new ActivityService({ db, now });
  const poller = new EventsPoller({ db, config, logger, processor, graphqlFor: (s) => stores.graphqlFor(s), now });
  return { config, db, logger, bus, alerts, processor, queue, stores, ingest, activities, poller, fetchImpl };
}

module.exports = { buildContainer };

