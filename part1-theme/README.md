# Part 1 — Multipurpose Listing Section (Shopify theme)

One reusable, horizontally scrollable section for **Products, Collections, Blog articles and Pages**.
Vanilla JS/CSS/Liquid; no dependencies. **Status:** live-verified on a Shopify development store (Horizon OS 2.0 theme) for Products, Collections, two independent instances, 320px mobile swipe, disabled arrows, `custom.subtitle` metafield, and placeholder SVG fallback; see [`../README.md#screenshots`](../README.md#screenshots).

## Files
| File | Purpose |
|---|---|
| `sections/multipurpose-listing.liquid` | Markup, schema (settings, `page` block, `presets`, `enabled_on`) |
| `snippets/card-{product,collection,article,page}.liquid` | One layout per content type |
| `snippets/listing-image.liquid` | `image_url` + `image_tag` (widths/sizes/lazy) or `placeholder_svg_tag` |
| `assets/multipurpose-listing.{css,js}` | `.mpl-*` scoped CSS, per-root JS controller |
| `templates/index.json.example` | How template JSON references the section |
| `config/metafield-definitions.md` | Admin steps + GraphQL for product/collection/page metafields |

**Install:** copy `sections/`, `snippets/`, `assets/` into the theme (e.g. `shopify theme push --development` from a theme folder). Add via *Theme Editor → Add section → Multipurpose listing*.
**API version / scopes:** Liquid has no API version (theme platform). GraphQL snippets in `config/` use `2026-04` and scopes `read/write_products`, plus content scope for pages.

## Architecture
- **Settings → CSS variables** on the root `<section data-listing-root style="--mpl-…">`; CSS only uses variables → per-instance styling, zero duplicated CSS across instances.
- **IDs** derive from `section.id` (`mpl-heading-…`, `mpl-track-…`) → multiple instances never collide; `aria-controls` points to the instance's own track.
- **JS**: `Listing` class per root, `WeakMap` + `data-mpl-init` guard against double init, `scroll` (passive) + `requestAnimationFrame` throttle + `ResizeObserver`, `shopify:section:load` / `unload` handlers init/destroy listeners (no duplicates after editor re-render). The `<script defer>` tag is emitted per instance but the file self-guards with `window.__mplLoaded`.
- **Pages**: Shopify has no `page_list` setting → **blocks of type `page`** (max 12), each with a `page` picker and optional description. Page "featured image" uses the page metafield `custom.featured_image` (file reference).
- **Products**: manual `product_list` **or** a collection picker fallback. **Collections**: `collection_list` **or** "All collections".
- **Responsive**: `flex` track with `overflow-x:auto` + `scroll-snap-type: x mandatory`; card width computed from `--mpl-cols`; `overflow-x: clip` on root and `min-width:0` on flex children prevent page-level overflow (check at 320 px).
- **Tablet**: separate setting `items_per_row_tablet` (extra beyond brief, for sensible adaptation). **Mobile**: fractional "items per view" to hint swipe.

## How sections become available on templates
A section file in `sections/` with `enabled_on.templates` (here `index, collection, page, product, article, blog`) can be added in the Theme Editor for those **JSON templates**. `presets` makes it appear in the "Add section" list. Static `{% section %}`/`{% sections %}` usage is also possible but loses editor placement. `index.json.example` shows `sections` (id → `type`, `settings`, `blocks`, `block_order`) and the top-level `order`.

## Non-renderable content
- Draft / archived / unpublished-to-Online-Store products, hidden pages, deleted resources: Shopify returns blank for the picker entry; the section **`continue`s** over blank items, so nothing broken is output.
- Unavailable (sold-out) products still render with a "Sold out" badge (`product.available`).
- Empty collection / blog without articles / nothing selected → `rendered == 0` → **section outputs nothing** on the storefront; in the Theme Editor (`request.design_mode`) a dashed hint explains why.
- Optional fields (compare-at, excerpt, material, subtitle, image, date) are wrapped in `if blank` checks so no empty tags are emitted.

## Images, performance, maintainability
`image_url` (900px master) + `image_tag` with `widths: 240…900` and `sizes` derived from desktop items per row → right-sized srcset; width/height emitted by `image_tag` plus CSS `aspect-ratio` prevent CLS; `loading="lazy"` default; **first card eager + `fetchpriority="high"` only when merchant enables "Load first card image eagerly"** (use only above the fold). Shared snippet for images; one CSS/JS file; defaults in schema.

## Accessibility
`<section aria-labelledby>`, `ul/li`, `<article>` cards, arrows are `<button>` with `aria-label`, `aria-controls`, `disabled` + `aria-disabled`; track has `tabindex="0"` + `aria-label` (arrow keys scroll when focused); visible `:focus-visible`; `prefers-reduced-motion` disables smooth scrolling in CSS and JS; alt falls back to item title. Contrast depends on merchant colours (defaults ≈ 17:1).

## Testing
**Manual QA matrix**
| Case | 320 px | 768 px | 1440 px |
|---|---|---|---|
| Products (collection source / manual) | ☐ | ☐ | ☐ |
| Collections (manual / all) | ☐ | ☐ | ☐ |
| Articles | ☐ | ☐ | ☐ |
| Pages (with / without metafield image) | ☐ | ☐ | ☐ |
Also: prev disabled at start, next disabled at end, hide arrows when no overflow, slider off → grid, two instances on one page scroll independently, add/remove/reorder section in Theme Editor (no duplicate scroll handlers), keyboard Tab → arrows/track, reduced-motion OS setting, no horizontal page scroll at 320 px, missing images → placeholder, empty source → nothing/hint.
**Tooling:** `shopify theme check` (run from the theme root; Shopify CLI was **not available** here, so not run) and Lighthouse (Performance/Accessibility) on a page with 2 instances. See [`../README.md#screenshots`](../README.md#screenshots) for captured screenshots.

## Verified vs assumed
- *Verified (live dev store + static)*: JS passes `node --check`; schema is valid JSON; live-verified on Horizon OS 2.0 theme for Products, Collections, two independent instances, 320px mobile swipe, disabled arrows, compare-at price, `custom.subtitle` metafield, and `placeholder_svg_tag` fallback.
- *Implemented, not verified against a live store*: Blog articles card, Pages card (`page.metafields.custom.featured_image.value`), `shopify theme check` CLI, and Lighthouse score.

## Known limitations
- Mobile "items per view" is a select, not a range, because fractional ranges are not supported.
- Page picker needs one block per page; max 12.
- Product cards show sold-out badge but not variant-level availability. No quick-add.
- Colours are not contrast-validated automatically.

