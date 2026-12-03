/**
 * text-zoom.js — terminal text size (webview zoom factor) steps.
 *
 * No DOM / Electron dependency. Works in the renderer (window.TextZoom) and in
 * Node (module.exports). The main process uses isValid() to accept only these
 * values from the renderer for the saved 'ui_zoom' setting.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TextZoom = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STEPS = Object.freeze([0.5, 0.6, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5]);
  const DEFAULT = 1.0;

  function isValid(z) {
    return typeof z === 'number' && STEPS.includes(z);
  }

  /** Next step from `current` in direction +1 (bigger) or -1 (smaller); clamps at the ends. */
  function step(current, dir) {
    let i = STEPS.indexOf(current);
    if (i < 0) i = STEPS.indexOf(DEFAULT);
    const j = Math.min(STEPS.length - 1, Math.max(0, i + (dir > 0 ? 1 : -1)));
    return STEPS[j];
  }

  /** Toolbar text, e.g. 'Yazı %80'. */
  function label(z) {
    return `Yazı %${Math.round((isValid(z) ? z : DEFAULT) * 100)}`;
  }

  return {STEPS, DEFAULT, isValid, step, label};
});
