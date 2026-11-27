/* Multipurpose listing — vanilla JS, one controller per [data-listing-root]. */
(function () {
  'use strict';
  if (window.__mplLoaded) return; // script tag is rendered once per section instance; load logic once
  window.__mplLoaded = true;

  var ROOT = '[data-listing-root]';
  var instances = new WeakMap();

  function reducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function Listing(root) {
    this.root = root;
    this.track = root.querySelector('[data-listing-track]');
    this.prev = root.querySelector('[data-listing-prev]');
    this.next = root.querySelector('[data-listing-next]');
    this.controls = root.querySelector('[data-listing-controls]');
    this.ticking = false;
    this.onScroll = this.requestUpdate.bind(this);
    this.onPrev = this.scrollByPage.bind(this, -1);
    this.onNext = this.scrollByPage.bind(this, 1);
    this.bind();
    this.update();
  }

  Listing.prototype.bind = function () {
    if (!this.track || this.root.dataset.slider !== 'true') return;
    this.track.addEventListener('scroll', this.onScroll, { passive: true });
    if (this.prev) this.prev.addEventListener('click', this.onPrev);
    if (this.next) this.next.addEventListener('click', this.onNext);
    if ('ResizeObserver' in window) {
      this.ro = new ResizeObserver(this.onScroll);
      this.ro.observe(this.track);
    } else {
      window.addEventListener('resize', this.onScroll);
    }
  };

  Listing.prototype.requestUpdate = function () {
    if (this.ticking) return;
    this.ticking = true;
    var self = this;
    requestAnimationFrame(function () { self.ticking = false; self.update(); });
  };

  Listing.prototype.scrollByPage = function (dir) {
    var t = this.track;
    if (!t) return;
    var rtl = getComputedStyle(t).direction === 'rtl' ? -1 : 1;
    t.scrollBy({ left: dir * rtl * t.clientWidth * 0.9, behavior: reducedMotion() ? 'auto' : 'smooth' });
  };

  Listing.prototype.setDisabled = function (btn, disabled) {
    if (!btn) return;
    btn.disabled = disabled;
    btn.setAttribute('aria-disabled', String(disabled));
  };

  Listing.prototype.update = function () {
    var t = this.track;
    if (!t || this.root.dataset.slider !== 'true') return;
    var max = t.scrollWidth - t.clientWidth;
    var pos = Math.abs(t.scrollLeft);
    var overflow = max > 1;
    if (this.controls) this.controls.hidden = !overflow; // nothing to scroll -> hide arrows
    this.setDisabled(this.prev, pos <= 1);
    this.setDisabled(this.next, pos >= max - 1);
  };

  Listing.prototype.destroy = function () {
    if (this.track) this.track.removeEventListener('scroll', this.onScroll);
    if (this.prev) this.prev.removeEventListener('click', this.onPrev);
    if (this.next) this.next.removeEventListener('click', this.onNext);
    if (this.ro) this.ro.disconnect();
    window.removeEventListener('resize', this.onScroll);
  };

  function init(root) {
    if (root.dataset.mplInit === 'true' || instances.has(root)) return; // double-init guard
    root.dataset.mplInit = 'true';
    instances.set(root, new Listing(root));
  }

  function destroy(root) {
    var inst = instances.get(root);
    if (inst) { inst.destroy(); instances.delete(root); }
    delete root.dataset.mplInit;
  }

  function each(scope, fn) {
    (scope || document).querySelectorAll(ROOT).forEach(fn);
  }

  function boot() { each(document, init); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  // Theme Editor: sections are re-rendered / removed without a page load.
  document.addEventListener('shopify:section:load', function (e) { each(e.target, init); });
  document.addEventListener('shopify:section:unload', function (e) { each(e.target, destroy); });
})();

