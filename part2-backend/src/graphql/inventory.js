const { withIdempotency } = require('./idempotent');

const LOCATIONS = `
query Locations {
  locations(first: 10, includeInactive: false) { edges { node { id name isActive } } }
}`;

const INVENTORY_LEVEL = `
query InventoryLevel($itemId: ID!, $locationId: ID!) {
  inventoryItem(id: $itemId) {
    id tracked
    inventoryLevel(locationId: $locationId) { id quantities(names: ["available"]) { name quantity } }
  }
}`;

const INVENTORY_ACTIVATE = withIdempotency(`
mutation InventoryActivate($inventoryItemId: ID!, $locationId: ID!, $idempotencyKey: String!) /*IDEM_OP*/ {
  inventoryActivate(inventoryItemId: $inventoryItemId, locationId: $locationId) /*IDEM_FIELD*/ {
    inventoryLevel { id }
    userErrors { field message }
  }
}`);

const INVENTORY_SET_QUANTITIES = withIdempotency(`
mutation InventorySetQuantities($input: InventorySetQuantitiesInput!, $idempotencyKey: String!) /*IDEM_OP*/ {
  inventorySetQuantities(input: $input) /*IDEM_FIELD*/ {
    inventoryAdjustmentGroup { id reason changes { name delta quantityAfterChange } }
    userErrors { field message code }
  }
}`);

const INVENTORY_ADJUST_QUANTITIES = withIdempotency(`
mutation InventoryAdjustQuantities($input: InventoryAdjustQuantitiesInput!, $idempotencyKey: String!) /*IDEM_OP*/ {
  inventoryAdjustQuantities(input: $input) /*IDEM_FIELD*/ {
    inventoryAdjustmentGroup { id reason changes { name delta quantityAfterChange } }
    userErrors { field message code }
  }
}`);

module.exports = { LOCATIONS, INVENTORY_LEVEL, INVENTORY_ACTIVATE, INVENTORY_SET_QUANTITIES, INVENTORY_ADJUST_QUANTITIES };

