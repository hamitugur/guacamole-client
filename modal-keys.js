/**
 * modal-keys.js — what a key does in the confirmation modal (renderer.js,
 * appConfirm). No DOM / Electron dependency: works in the renderer
 * (window.ModalKeys) and in Node (module.exports).
 *
 *   Tab / ArrowRight          next button (wraps)
 *   Shift+Tab / ArrowLeft     previous button (wraps)
 *   Enter                     the selected button (not on auto-repeat: an
 *                             Enter held down before the modal opened must
 *                             not answer it)
 *   Escape                    the cancel button
 *   Cmd / Ctrl + key          passed on (menu / OS shortcuts; the page ignores
 *                             app commands while the modal is open)
 *   anything else             swallowed (Space included: Enter only)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ModalKeys = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const wrap = (i, n) => ((i % n) + n) % n;

  /**
   * @param {{key: string, shiftKey?: boolean, metaKey?: boolean, ctrlKey?: boolean, altKey?: boolean, repeat?: boolean}} e
   * @param {number} selected index of the selected button
   * @param {number} count number of buttons (>= 1)
   * @returns {{type: 'move'|'activate', index: number} | {type: 'cancel'|'block'|'pass'}}
   */
  function action(e, selected, count) {
    const ev = e || {};
    const n = Math.max(1, count | 0);
    const sel = wrap(selected | 0, n);
    if (ev.metaKey || ev.ctrlKey) return {type: 'pass'};
    switch (ev.key) {
      case 'Tab':
        return {type: 'move', index: wrap(sel + (ev.shiftKey ? -1 : 1), n)};
      case 'ArrowRight':
        return ev.altKey ? {type: 'block'} : {type: 'move', index: wrap(sel + 1, n)};
      case 'ArrowLeft':
        return ev.altKey ? {type: 'block'} : {type: 'move', index: wrap(sel - 1, n)};
      case 'Enter':
        return ev.repeat || ev.shiftKey || ev.altKey ? {type: 'block'} : {type: 'activate', index: sel};
      case 'Escape':
        return {type: 'cancel'};
      default:
        return {type: 'block'};
    }
  }

  return {action};
});
