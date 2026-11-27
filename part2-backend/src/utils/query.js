/** Build Shopify search syntax + pagination variables from validated query params. */
function quote(v) {
  return `"${String(v).replace(/(["\\])/g, '\\$1')}"`;
}

function buildSearchQuery({ status, vendor, productType, tag, q }) {
  const parts = [];
  if (status) parts.push(`status:${status.toLowerCase()}`);
  if (vendor) parts.push(`vendor:${quote(vendor)}`);
  if (productType) parts.push(`product_type:${quote(productType)}`);
  if (tag) parts.push(`tag:${quote(tag)}`);
  if (q) parts.push(`(${String(q).replace(/[()]/g, ' ')})`);
  return parts.length ? parts.join(' ') : null;
}

function buildListVariables(params) {
  const size = params.first ?? params.last ?? params.limit ?? 20;
  const backward = Boolean(params.before || params.last);
  // keep (products + products*variants) well below Shopify's 1000-point single-query cap
  const variantsFirst = Math.max(1, Math.min(50, Math.floor(800 / size) - 1));
  return {
    first: backward ? null : size,
    after: backward ? null : params.after ?? null,
    last: backward ? size : null,
    before: backward ? params.before ?? null : null,
    query: buildSearchQuery(params),
    variantsFirst,
    limit: size,
  };
}

module.exports = { buildSearchQuery, buildListVariables };

