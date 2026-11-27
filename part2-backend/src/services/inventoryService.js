const Q = require('../graphql/inventory');
const { buildSetQuantitiesVariables, buildAdjustQuantitiesVariables } = require('./inventoryPayloads');
const { toGid } = require('../utils/ids');
const { uuid } = require('../utils/retry');
const { ConflictError, NotFoundError, UnprocessableError, UpstreamError } = require('../utils/errors');
const P = require('../graphql/products');

/**
 * Inventory chain: Product -> Variant -> InventoryItem -> InventoryLevel@Location.
 * Quantities are never edited on the product/variant; only via inventory mutations with a locationId.
 */
class InventoryService {
  constructor(client) {
    this.client = client;
    this.defaultLocationId = null;
  }

  async getDefaultLocation() {
    if (this.defaultLocationId) return this.defaultLocationId;
    const { data } = await this.client.request(Q.LOCATIONS);
    const loc = data.locations.edges.map((e) => e.node).find((l) => l.isActive);
    if (!loc) throw UnprocessableError('No active location found; pass locationId explicitly');
    this.defaultLocationId = loc.id;
    return loc.id;
  }

  async resolveLocation(locationId) {
    return locationId ? toGid('Location', locationId) : this.getDefaultLocation();
  }

  /** @returns {Promise<number|null>} available qty, null when the item is not stocked at the location */
  async getAvailable(inventoryItemId, locationId) {
    const { data } = await this.client.request(Q.INVENTORY_LEVEL, { itemId: inventoryItemId, locationId });
    if (!data.inventoryItem) throw NotFoundError('Inventory item not found', { inventoryItemId });
    const level = data.inventoryItem.inventoryLevel;
    return level ? level.quantities.find((q) => q.name === 'available')?.quantity ?? 0 : null;
  }

  async activate(inventoryItemId, locationId) {
    const { data } = await this.client.request(Q.INVENTORY_ACTIVATE, { inventoryItemId, locationId, idempotencyKey: uuid() });
    this.throwUserErrors(data.inventoryActivate.userErrors, { inventoryItemId, locationId });
  }

  throwUserErrors(userErrors, ctx = {}) {
    if (!userErrors?.length) return;
    const stale = userErrors.find((e) => e.code === 'CHANGE_FROM_QUANTITY_STALE');
    if (stale) throw ConflictError('Inventory changed since it was last read (CHANGE_FROM_QUANTITY_STALE)', { ...ctx, userErrors });
    if (userErrors.some((e) => /NOT_FOUND/.test(e.code || ''))) throw NotFoundError('Inventory resource not found', { ...ctx, userErrors });
    throw UnprocessableError('Shopify rejected the inventory change', { ...ctx, userErrors });
  }

  /**
   * Absolute "set". expectedQuantity: number => CAS (409 on stale), null => opt out,
   * undefined => read current value ourselves and retry on stale (race between read and write).
   */
  async setQuantity({ inventoryItemId, locationId, quantity, expectedQuantity, reason }) {
    const serverRead = expectedQuantity === undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      let current = await this.getAvailable(inventoryItemId, locationId);
      if (current === null) {
        await this.activate(inventoryItemId, locationId);
        current = 0;
      }
      const changeFromQuantity = serverRead ? current : expectedQuantity;
      const vars = buildSetQuantitiesVariables({ inventoryItemId, locationId, quantity, changeFromQuantity, idempotencyKey: uuid(), reason });
      try {
        const { data } = await this.client.request(Q.INVENTORY_SET_QUANTITIES, vars); // idempotent key => safe network retries
        this.throwUserErrors(data.inventorySetQuantities.userErrors, { inventoryItemId, locationId });
        return { inventoryItemId, locationId, previous: current, quantity };
      } catch (err) {
        if (err.status === 409 && serverRead && attempt < 2) continue;
        if (err.status === 409) {
          err.details = { ...err.details, currentQuantity: await this.getAvailable(inventoryItemId, locationId) };
        }
        throw err;
      }
    }
    throw UpstreamError('Could not apply inventory change');
  }

  /** Relative change (delta). Prefer when several writers (orders, warehouse) touch the same level. */
  async adjustQuantity({ inventoryItemId, locationId, delta, expectedQuantity, reason }) {
    let current = await this.getAvailable(inventoryItemId, locationId);
    if (current === null) {
      await this.activate(inventoryItemId, locationId);
      current = 0;
    }
    const vars = buildAdjustQuantitiesVariables({
      inventoryItemId, locationId, delta, changeFromQuantity: expectedQuantity === undefined ? null : expectedQuantity, idempotencyKey: uuid(), reason,
    });
    const { data } = await this.client.request(Q.INVENTORY_ADJUST_QUANTITIES, vars);
    this.throwUserErrors(data.inventoryAdjustQuantities.userErrors, { inventoryItemId, locationId });
    return { inventoryItemId, locationId, previous: current, delta, quantity: current + delta };
  }

  async resolveInventoryItem(row) {
    if (row.inventoryItemId) return toGid('InventoryItem', row.inventoryItemId);
    const { data } = await this.client.request(P.VARIANT_INVENTORY_ITEM, { id: toGid('ProductVariant', row.variantId) });
    if (!data.productVariant) throw NotFoundError('Variant not found', { variantId: row.variantId });
    return data.productVariant.inventoryItem.id;
  }

  async apply(rows, defaultLocationId) {
    const results = [];
    for (const row of rows) {
      const inventoryItemId = await this.resolveInventoryItem(row);
      const locationId = await this.resolveLocation(row.locationId || defaultLocationId);
      results.push(row.delta !== undefined
        ? await this.adjustQuantity({ inventoryItemId, locationId, delta: row.delta, expectedQuantity: row.expectedQuantity, reason: row.reason })
        : await this.setQuantity({ inventoryItemId, locationId, quantity: row.quantity, expectedQuantity: row.expectedQuantity, reason: row.reason }));
    }
    return results;
  }
}

module.exports = { InventoryService };

