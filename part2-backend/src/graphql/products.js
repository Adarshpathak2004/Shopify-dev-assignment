/** Product-related GraphQL documents (Admin API 2026-04). */
const PRODUCT_FIELDS = `
  id title handle descriptionHtml status vendor productType tags createdAt updatedAt`;

const VARIANT_FIELDS = `
  id title sku price compareAtPrice
  inventoryItem { id tracked }
  selectedOptions { name value }`;

// variantsFirst is computed from the page size to stay under the 1000-point single-query cost cap.
const LIST_PRODUCTS = `
query Products($first: Int, $after: String, $last: Int, $before: String, $query: String, $variantsFirst: Int!) {
  products(first: $first, after: $after, last: $last, before: $before, query: $query) {
    edges { cursor node { ${PRODUCT_FIELDS}
      variants(first: $variantsFirst) { pageInfo { hasNextPage } edges { node { ${VARIANT_FIELDS} } } } } }
    pageInfo { hasNextPage hasPreviousPage startCursor endCursor }
  }
}`;

const GET_PRODUCT = `
query Product($id: ID!) {
  product(id: $id) { ${PRODUCT_FIELDS}
    options { id name position values }
    variants(first: 100) { edges { node { ${VARIANT_FIELDS} } } } }
}`;

const PRODUCT_CREATE = `
mutation ProductCreate($product: ProductCreateInput!) {
  productCreate(product: $product) {
    product { ${PRODUCT_FIELDS}
      options { id name position values }
      variants(first: 10) { edges { node { ${VARIANT_FIELDS} } } } }
    userErrors { field message }
  }
}`;

const PRODUCT_UPDATE = `
mutation ProductUpdate($product: ProductUpdateInput!) {
  productUpdate(product: $product) {
    product { ${PRODUCT_FIELDS} }
    userErrors { field message }
  }
}`;

const PRODUCT_DELETE = `
mutation ProductDelete($input: ProductDeleteInput!) {
  productDelete(input: $input) { deletedProductId userErrors { field message } }
}`;

const VARIANTS_BULK_CREATE = `
mutation VariantsBulkCreate($productId: ID!, $variants: [ProductVariantsBulkInput!]!, $strategy: ProductVariantsBulkCreateStrategy = DEFAULT) {
  productVariantsBulkCreate(productId: $productId, variants: $variants, strategy: $strategy) {
    productVariants { ${VARIANT_FIELDS} }
    userErrors { field message code }
  }
}`;

const VARIANTS_BULK_UPDATE = `
mutation VariantsBulkUpdate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
  productVariantsBulkUpdate(productId: $productId, variants: $variants) {
    productVariants { ${VARIANT_FIELDS} }
    userErrors { field message code }
  }
}`;

const INVENTORY_ITEM_UPDATE = `
mutation InventoryItemUpdate($id: ID!, $input: InventoryItemInput!) {
  inventoryItemUpdate(id: $id, input: $input) {
    inventoryItem { id tracked sku }
    userErrors { field message }
  }
}`;

const VARIANT_INVENTORY_ITEM = `
query VariantItem($id: ID!) {
  productVariant(id: $id) { id product { id } inventoryItem { id tracked } }
}`;

module.exports = {
  LIST_PRODUCTS, GET_PRODUCT, PRODUCT_CREATE, PRODUCT_UPDATE, PRODUCT_DELETE,
  VARIANTS_BULK_CREATE, VARIANTS_BULK_UPDATE, INVENTORY_ITEM_UPDATE, VARIANT_INVENTORY_ITEM,
};

