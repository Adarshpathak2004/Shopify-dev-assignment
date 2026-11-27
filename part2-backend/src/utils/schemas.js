const { z } = require('zod');

const money = z.union([z.string(), z.number()]).transform(String).refine((v) => /^\d+(\.\d{1,2})?$/.test(v), 'must be a non-negative decimal with up to 2 places');
const gidOrNumeric = z.string().regex(/^(\d+|gid:\/\/shopify\/[A-Za-z]+\/\d+)$/, 'must be numeric id or GID');
const status = z.enum(['ACTIVE', 'DRAFT', 'ARCHIVED']);

const listQuery = z
  .object({
    first: z.coerce.number().int().min(1).max(100).optional(),
    last: z.coerce.number().int().min(1).max(100).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    after: z.string().min(1).max(500).optional(),
    before: z.string().min(1).max(500).optional(),
    status: z.string().transform((s) => s.toUpperCase()).pipe(status).optional(),
    q: z.string().max(200).optional(),
    vendor: z.string().max(100).optional(),
    productType: z.string().max(100).optional(),
    tag: z.string().max(100).optional(),
  })
  .strict()
  .refine((v) => !(v.after && v.before), { message: 'use either after or before, not both' })
  .refine((v) => !(v.after && v.last) && !(v.before && v.first), { message: 'after pairs with first; before pairs with last' });

const inventoryRow = z.object({
  variantId: gidOrNumeric.optional(),
  inventoryItemId: gidOrNumeric.optional(),
  locationId: gidOrNumeric.optional(),
  // set semantics
  quantity: z.number().int().min(0).optional(),
  // adjust semantics
  delta: z.number().int().refine((n) => n !== 0, 'must be non-zero').optional(),
  // number => compare-and-swap, null => explicit opt-out, omitted => server reads current value
  expectedQuantity: z.number().int().nullable().optional(),
  reason: z.string().max(40).optional(),
}).strict().refine((r) => r.variantId || r.inventoryItemId, 'variantId or inventoryItemId is required')
  .refine((r) => (r.quantity === undefined) !== (r.delta === undefined), 'provide exactly one of quantity (set) or delta (adjust)');

const createVariant = z.object({
  options: z.array(z.string().min(1)).max(3).optional(),
  sku: z.string().max(255).optional(),
  price: money,
  compareAtPrice: money.optional(),
  tracked: z.boolean().optional(),
  inventoryQuantity: z.number().int().min(0).optional(),
}).strict();

const createProduct = z.object({
  title: z.string().min(1).max(255),
  description: z.string().max(5000).optional(),
  descriptionHtml: z.string().max(50000).optional(),
  vendor: z.string().max(255).optional(),
  productType: z.string().max(255).optional(),
  tags: z.array(z.string().min(1).max(255)).max(250).optional(),
  status: status.default('DRAFT'),
  options: z.array(z.object({ name: z.string().min(1), values: z.array(z.string().min(1)).min(1).max(100) })).max(3).optional(),
  variants: z.array(createVariant).min(1).max(100),
  locationId: gidOrNumeric.optional(),
}).strict().superRefine((p, ctx) => {
  const n = p.options?.length ?? 0;
  p.variants.forEach((v, i) => {
    if ((v.options?.length ?? 0) !== n) ctx.addIssue({ code: 'custom', path: ['variants', i, 'options'], message: `must have ${n} value(s), one per product option` });
  });
  if (n === 0 && p.variants.length > 1) ctx.addIssue({ code: 'custom', path: ['variants'], message: 'multiple variants require options' });
  if (p.variants.some((v) => v.inventoryQuantity !== undefined && v.tracked === false)) {
    ctx.addIssue({ code: 'custom', path: ['variants'], message: 'inventoryQuantity requires tracked != false' });
  }
});

const updateProduct = z.object({
  title: z.string().min(1).max(255).optional(),
  descriptionHtml: z.string().max(50000).optional(),
  vendor: z.string().max(255).optional(),
  productType: z.string().max(255).optional(),
  tags: z.array(z.string().min(1).max(255)).max(250).optional(),
  status: status.optional(),
  variants: z.array(z.object({
    id: gidOrNumeric,
    price: money.optional(),
    compareAtPrice: money.nullable().optional(),
    sku: z.string().max(255).optional(),
    tracked: z.boolean().optional(),
  }).strict()).max(100).optional(),
  inventory: z.array(inventoryRow).max(100).optional(),
  locationId: gidOrNumeric.optional(),
}).strict().refine((b) => Object.keys(b).length > 0, 'at least one field is required');

module.exports = { listQuery, createProduct, updateProduct };

