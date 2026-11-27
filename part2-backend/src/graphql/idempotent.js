/**
 * @idempotent placement (2026-04). Shopify requires the directive on inventory mutations
 * (inventoryActivate, inventoryAdjustQuantities, inventorySetQuantities, ...). Docs examples
 * show both field-level and operation-level forms; the placement is a single switch here.
 * Mutation documents embed the markers IDEM_FIELD / IDEM_OP (as block comments) which are
 * replaced with the directive below.
 */
const PLACEMENT = process.env.IDEMPOTENT_PLACEMENT === 'field' ? 'field' : 'operation';
const DIRECTIVE = '@idempotent(key: $idempotencyKey)';

function withIdempotency(source, placement = PLACEMENT) {
  return source
    .replace('/*IDEM_FIELD*/', placement === 'field' ? DIRECTIVE : '')
    .replace('/*IDEM_OP*/', placement === 'operation' ? DIRECTIVE : '');
}

module.exports = { withIdempotency, DIRECTIVE };
