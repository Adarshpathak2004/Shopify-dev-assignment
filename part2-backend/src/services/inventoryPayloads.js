const { ValidationError } = require('../utils/errors');

/**
 * Pure payload builders for 2026-04 inventory mutations.
 * changeFromQuantity is REQUIRED in every row: a number (compare-and-swap) or explicit null (opt out).
 * Legacy compare fields were removed in 2026-04.
 */
function assertChangeFrom(value) {
  if (value === undefined) {
    throw ValidationError('changeFromQuantity must be provided explicitly (number, or null to opt out)');
  }
  if (value !== null && !Number.isInteger(value)) throw ValidationError('changeFromQuantity must be an integer or null');
}

function buildSetQuantitiesVariables({ inventoryItemId, locationId, quantity, changeFromQuantity, idempotencyKey, reason = 'correction', name = 'available' }) {
  assertChangeFrom(changeFromQuantity);
  if (!Number.isInteger(quantity) || quantity < 0) throw ValidationError('quantity must be a non-negative integer');
  if (!idempotencyKey) throw ValidationError('idempotencyKey is required');
  return {
    idempotencyKey,
    input: { reason, name, quantities: [{ inventoryItemId, locationId, quantity, changeFromQuantity }] },
  };
}

function buildAdjustQuantitiesVariables({ inventoryItemId, locationId, delta, changeFromQuantity = null, idempotencyKey, reason = 'correction', name = 'available' }) {
  assertChangeFrom(changeFromQuantity);
  if (!Number.isInteger(delta) || delta === 0) throw ValidationError('delta must be a non-zero integer');
  if (!idempotencyKey) throw ValidationError('idempotencyKey is required');
  return {
    idempotencyKey,
    input: { reason, name, changes: [{ inventoryItemId, locationId, delta, changeFromQuantity }] },
  };
}

module.exports = { buildSetQuantitiesVariables, buildAdjustQuantitiesVariables };

