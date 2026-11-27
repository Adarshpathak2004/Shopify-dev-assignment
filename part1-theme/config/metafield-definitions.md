# Metafield definitions used by Part 1

API version: `2026-04` · Scopes needed to run the GraphQL snippets: `write_products`, `read_products` (product & collection metafields), `write_content`/`read_content` (page metafields; page access scope names per [access scopes docs](https://shopify.dev/docs/api/usage/access-scopes) — verify before use). Run only against a **development store**.

| Owner | Namespace.key | Type | Used by |
|---|---|---|---|
| PRODUCT | `custom.material` | `single_line_text_field` | `snippets/card-product.liquid` |
| COLLECTION | `custom.subtitle` | `single_line_text_field` | `snippets/card-collection.liquid` |
| PAGE | `custom.featured_image` | `file_reference` (image) | `snippets/card-page.liquid` (pages have no native featured image) |
| PAGE (optional) | `custom.excerpt` | `multi_line_text_field` | `snippets/card-page.liquid` |

## Admin steps (UI)
1. **Settings → Custom data → Products → Add definition**: name `Material`, namespace and key `custom.material`, type *Single line text*. Tick **Storefronts** access (needed for Liquid/dynamic sources in some contexts). Save.
2. **Products → (test product) → scroll to Metafields → Material** = `Organic cotton`. Save.
3. **Settings → Custom data → Collections → Add definition**: `Subtitle`, `custom.subtitle`, *Single line text*. Then open a test collection and fill e.g. `Spring arrivals`.
4. **Settings → Custom data → Pages → Add definition**: `Featured image`, `custom.featured_image`, type *File* → accept **images only**. Upload an image on the page.
5. Reload the storefront; the cards render the value only when it is set (empty → no element).

## GraphQL: create definitions (`metafieldDefinitionCreate`)
```graphql
mutation DefineMaterial($d: MetafieldDefinitionInput!) {
  metafieldDefinitionCreate(definition: $d) {
    createdDefinition { id namespace key }
    userErrors { field message code }
  }
}
```
```json
{ "d": { "name": "Material", "namespace": "custom", "key": "material",
         "type": "single_line_text_field", "ownerType": "PRODUCT",
         "access": { "storefront": "PUBLIC_READ" } } }
```
Collection: same with `"key": "subtitle", "ownerType": "COLLECTION", "name": "Subtitle"`.
Page: `"key": "featured_image", "type": "file_reference", "ownerType": "PAGE", "validations": [{"name":"file_type_options","value":"[\"Image\"]"}]`.

## GraphQL: populate (`metafieldsSet`)
```graphql
mutation Set($m: [MetafieldsSetInput!]!) {
  metafieldsSet(metafields: $m) {
    metafields { id namespace key value }
    userErrors { field message code }
  }
}
```
```json
{ "m": [
  { "ownerId": "gid://shopify/Product/1234567890",    "namespace": "custom", "key": "material", "type": "single_line_text_field", "value": "Organic cotton" },
  { "ownerId": "gid://shopify/Collection/1234567890", "namespace": "custom", "key": "subtitle", "type": "single_line_text_field", "value": "Spring arrivals" },
  { "ownerId": "gid://shopify/Page/1234567890",       "namespace": "custom", "key": "featured_image", "type": "file_reference", "value": "gid://shopify/MediaImage/1234567890" }
] }
```
(Replace the placeholder IDs with real ones from your dev store. `MediaImage` must be uploaded first via `fileCreate` or the Files admin.)

## Dynamic sources in the Theme Editor
- **Can connect** (click the plug icon next to the setting): `text` (heading, subheading) and `url` (CTA URL) settings, on templates that provide a resource (product, collection, page, article templates), e.g. connect *Subheading* to `product.metafields.custom.material`.
- **Cannot connect**: `select`, `range`, `checkbox`, `color`, and resource pickers (`product_list`, `collection_list`, `blog`, `page`). Therefore the card-level metafields are read **directly in Liquid** from each card's resource, not via dynamic sources.

