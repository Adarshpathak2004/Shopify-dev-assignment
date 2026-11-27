const P = require('../graphql/products');
const { buildListVariables } = require('../utils/query');
const { toGid, toNumericId } = require('../utils/ids');
const { NotFoundError, UnprocessableError, AppError } = require('../utils/errors');

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function shapeVariant(n) {
  return {
    id: n.id,
    title: n.title,
    sku: n.sku,
    price: n.price,
    compareAtPrice: n.compareAtPrice,
    inventoryItemId: n.inventoryItem?.id,
    tracked: n.inventoryItem?.tracked,
    options: (n.selectedOptions || []).map((o) => o.value),
  };
}

function shapeProduct(p) {
  return {
    id: p.id,
    numericId: toNumericId(p.id),
    title: p.title,
    handle: p.handle,
    description: p.descriptionHtml,
    status: p.status,
    vendor: p.vendor,
    productType: p.productType,
    tags: p.tags,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    options: p.options,
    variants: (p.variants?.edges || []).map((e) => shapeVariant(e.node)),
    variantsTruncated: p.variants?.pageInfo?.hasNextPage || false,
  };
}

class ProductService {
  constructor({ client, inventory, cache }) {
    Object.assign(this, { client, inventory, cache });
  }

  userErrors(list, message, ctx) {
    if (list?.length) throw UnprocessableError(message, { ...ctx, userErrors: list });
  }

  async list(params) {
    const key = JSON.stringify(params);
    const hit = this.cache.get(key);
    if (hit) return { ...hit, cached: true };
    const vars = buildListVariables(params);
    const { limit, ...gqlVars } = vars;
    const { data } = await this.client.request(P.LIST_PRODUCTS, gqlVars);
    const out = {
      data: data.products.edges.map((e) => shapeProduct(e.node)),
      pageInfo: data.products.pageInfo,
      limit,
      cached: false,
    };
    this.cache.set(key, out);
    return out;
  }

  async get(id) {
    const { data } = await this.client.request(P.GET_PRODUCT, { id: toGid('Product', id) });
    if (!data.product) throw NotFoundError('Product not found', { id });
    return shapeProduct(data.product);
  }

  /** productCreate -> reconcile the auto-created variant -> bulk create/update variants -> inventory. */
  async create(body) {
    const productInput = {
      title: body.title,
      descriptionHtml: body.descriptionHtml ?? (body.description ? `<p>${escapeHtml(body.description)}</p>` : undefined),
      vendor: body.vendor,
      productType: body.productType,
      tags: body.tags,
      status: body.status,
    };
    if (body.options?.length) {
      productInput.productOptions = body.options.map((o) => ({ name: o.name, values: o.values.map((name) => ({ name })) }));
    }
    // Not idempotent -> never auto-retried after the request was sent.
    const created = await this.client.request(P.PRODUCT_CREATE, { product: productInput }, { idempotent: false });
    this.userErrors(created.data.productCreate.userErrors, 'Product could not be created');
    const product = created.data.productCreate.product;
    let step = 'variants';
    try {
      const variantNodes = await this.reconcileVariants(product, body);
      step = 'inventory';
      const needsStock = body.variants.map((v, i) => ({ v, node: variantNodes[i] })).filter((x) => x.v.inventoryQuantity !== undefined);
      if (needsStock.length) {
        const locationId = await this.inventory.resolveLocation(body.locationId);
        await this.inventory.apply(
          needsStock.map((x) => ({ inventoryItemId: x.node.inventoryItem.id, quantity: x.v.inventoryQuantity, expectedQuantity: undefined })),
          locationId,
        );
      }
    } catch (err) {
      const rolledBack = await this.rollback(product.id);
      throw new AppError(err.status || 502, err.code || 'PARTIAL_FAILURE', `Product creation failed at step "${step}": ${err.message}`, {
        ...err.details, failedStep: step, createdProductId: product.id, rolledBack,
      });
    }
    this.cache.clear();
    return this.get(product.id);
  }

  async rollback(productId) {
    try {
      const { data } = await this.client.request(P.PRODUCT_DELETE, { input: { id: productId } }, { idempotent: false });
      return !data.productDelete.userErrors?.length;
    } catch {
      return false;
    }
  }

  /**
   * productCreate leaves ONE variant (Default Title, or the first option combination).
   * Requested variants matching it are UPDATED in place; the rest are CREATED
   * (REMOVE_STANDALONE_VARIANT drops a standalone default variant if it is not wanted).
   */
  async reconcileVariants(product, body) {
    const existing = product.variants.edges.map((e) => e.node);
    const keyOf = (opts) => (opts || []).join('\u0001');
    const existingByKey = new Map(existing.map((n) => [keyOf(n.selectedOptions.map((o) => o.value)), n]));
    const optionNames = (body.options || []).map((o) => o.name);
    const toInventoryItem = (v) => ({ ...(v.sku ? { sku: v.sku } : {}), tracked: v.tracked ?? v.inventoryQuantity !== undefined });

    const updates = [];
    const creates = [];
    const slots = body.variants.map((v) => {
      const match = optionNames.length ? existingByKey.get(keyOf(v.options)) : existing[0];
      if (match && !updates.some((u) => u.id === match.id)) {
        updates.push({ id: match.id, price: v.price, ...(v.compareAtPrice ? { compareAtPrice: v.compareAtPrice } : {}), inventoryItem: toInventoryItem(v) });
        return { kind: 'update', ref: match.id };
      }
      creates.push({
        optionValues: optionNames.map((optionName, k) => ({ optionName, name: v.options[k] })),
        price: v.price,
        ...(v.compareAtPrice ? { compareAtPrice: v.compareAtPrice } : {}),
        inventoryItem: toInventoryItem(v),
      });
      return { kind: 'create', ref: creates.length - 1 };
    });

    const byId = new Map();
    if (updates.length) {
      const r = await this.client.request(P.VARIANTS_BULK_UPDATE, { productId: product.id, variants: updates }, { idempotent: false });
      this.userErrors(r.data.productVariantsBulkUpdate.userErrors, 'Variants could not be updated', { productId: product.id });
      r.data.productVariantsBulkUpdate.productVariants.forEach((n) => byId.set(n.id, n));
    }
    let createdNodes = [];
    if (creates.length) {
      const strategy = updates.length ? 'DEFAULT' : 'REMOVE_STANDALONE_VARIANT';
      const r = await this.client.request(P.VARIANTS_BULK_CREATE, { productId: product.id, variants: creates, strategy }, { idempotent: false });
      this.userErrors(r.data.productVariantsBulkCreate.userErrors, 'Variants could not be created', { productId: product.id });
      createdNodes = r.data.productVariantsBulkCreate.productVariants;
    }
    return slots.map((s) => (s.kind === 'update' ? byId.get(s.ref) : createdNodes[s.ref]));
  }

  async update(id, body) {
    const gid = toGid('Product', id);
    const { data: found } = await this.client.request(P.GET_PRODUCT, { id: gid });
    if (!found.product) throw NotFoundError('Product not found', { id });

    const fields = ['title', 'descriptionHtml', 'vendor', 'productType', 'tags', 'status'].filter((k) => body[k] !== undefined);
    if (fields.length) {
      const product = { id: gid };
      fields.forEach((k) => (product[k] = body[k]));
      const r = await this.client.request(P.PRODUCT_UPDATE, { product }, { idempotent: false });
      this.userErrors(r.data.productUpdate.userErrors, 'Product could not be updated', { id: gid });
    }
    if (body.variants?.length) {
      const variants = body.variants.map((v) => ({
        id: toGid('ProductVariant', v.id),
        ...(v.price !== undefined ? { price: v.price } : {}),
        ...(v.compareAtPrice !== undefined ? { compareAtPrice: v.compareAtPrice } : {}),
        ...(v.sku !== undefined ? { inventoryItem: { sku: v.sku, ...(v.tracked !== undefined ? { tracked: v.tracked } : {}) } } : v.tracked !== undefined ? { inventoryItem: { tracked: v.tracked } } : {}),
      }));
      const r = await this.client.request(P.VARIANTS_BULK_UPDATE, { productId: gid, variants }, { idempotent: false });
      this.userErrors(r.data.productVariantsBulkUpdate.userErrors, 'Variants could not be updated', { id: gid });
    }
    let inventory;
    if (body.inventory?.length) inventory = await this.inventory.apply(body.inventory, body.locationId);
    this.cache.clear();
    return { product: await this.get(gid), ...(inventory ? { inventory } : {}) };
  }
}

module.exports = { ProductService, shapeProduct };
