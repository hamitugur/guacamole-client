/**
 * paste-guard.js — pure helpers for pasting into terminals.
 * No Electron dependency so it can be unit-tested.
 */
'use strict';

/**
 * Number of lines a paste would produce. One trailing line break does not
 * start a new line ("ls\n" is 1 line); CRLF, CR and LF all count as breaks.
 * Empty text is 0 lines.
 */
function pasteLineCount(text) {
  const s = String(text == null ? '' : text).replace(/(\r\n|\r|\n)$/, '');
  if (s === '' && !text) return 0;
  return s.split(/\r\n|\r|\n/).length;
}

/** Text shown before pasting more than one line. */
function multiLineWarning(n) {
  return `Panodaki metin ${n} satır. Yapıştırılırsa her satır komut olarak çalışabilir. Devam edilsin mi?`;
}

// Control characters other than Tab / line breaks: C0 (Ctrl+C, Esc sequences
// such as bracketed-paste end), DEL and C1 controls ...
const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;
// ... and the Unicode line / paragraph separators (by code point, so no raw
// separator character ever sits in this source file).
const SEPARATORS = [String.fromCharCode(0x2028), String.fromCharCode(0x2029)];

function hasControlChars(text) {
  const s = String(text == null ? '' : text);
  return CONTROL_RE.test(s) || SEPARATORS.some((c) => s.includes(c));
}

/** Text shown before pasting a single line that ends with Enter. */
const TRAILING_ENTER_WARNING = 'Panodaki metin Enter ile bitiyor; yapıştırılınca hemen çalışır. Devam edilsin mi?';

/**
 * Question to ask before pasting `text`, or null when it can go straight in.
 * Any line break asks: several lines, or one line ending with Enter (it would
 * run at once).
 */
function pasteWarning(text) {
  const n = pasteLineCount(text);
  if (n > 1) return multiLineWarning(n);
  if (/[\r\n]$/.test(String(text == null ? '' : text))) return TRAILING_ENTER_WARNING;
  if (hasControlChars(text)) {
    return 'Panodaki metin görünmeyen kontrol karakterleri içeriyor; terminalde tuş gibi çalışabilir. Devam edilsin mi?';
  }
  return null;
}

module.exports = {pasteLineCount, multiLineWarning, hasControlChars, pasteWarning, TRAILING_ENTER_WARNING};
