const test = require('node:test');
const assert = require('node:assert');
const {pasteLineCount, multiLineWarning, hasControlChars, pasteWarning, TRAILING_ENTER_WARNING} =
  require('../paste-guard.js');

// Built from code points so no raw separator character sits in this file.
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const NEL = String.fromCharCode(0x85);

test('control characters other than tab / line breaks are detected', () => {
  for (const s of ['a\x03', '\x1b[201~', 'x\x7f', 'a' + NEL + 'b', 'a' + LS + 'b', 'a' + PS + 'b', '\x00']) {
    assert.ok(hasControlChars(s), JSON.stringify(s));
  }
  for (const s of ['', 'ls -la', 'a\tb', 'a\nb', 'a\r\nb', 'Ünlü İşçi @#$ {a}[b] |\\~ "x" 100%']) {
    assert.ok(!hasControlChars(s), JSON.stringify(s));
  }
});

test('pasteWarning: any line break or control character asks, plain one-liners do not', () => {
  assert.strictEqual(pasteWarning('ls -la'), null);
  assert.strictEqual(pasteWarning('Ünlü İşçi @#$ {a}[b] |\\~ "x" 100%'), null);
  assert.strictEqual(pasteWarning('a\nb'), multiLineWarning(2));
  assert.strictEqual(pasteWarning('a\nb\n'), multiLineWarning(2));
  assert.match(pasteWarning('ls\x1b[201~'), /kontrol karakterleri/);
});

test('pasteWarning: one line ending with Enter asks', () => {
  assert.strictEqual(TRAILING_ENTER_WARNING,
    'Panodaki metin Enter ile bitiyor; yapıştırılınca hemen çalışır. Devam edilsin mi?');
  for (const s of ['ls -la\n', 'ls -la\r\n', 'ls -la\r', 'rm -rf x\n', '\n']) {
    assert.strictEqual(pasteWarning(s), TRAILING_ENTER_WARNING, JSON.stringify(s));
  }
});

test('empty clipboard is 0 lines', () => {
  assert.strictEqual(pasteLineCount(''), 0);
  assert.strictEqual(pasteLineCount(null), 0);
  assert.strictEqual(pasteLineCount(undefined), 0);
});

test('one trailing line break does not count', () => {
  assert.strictEqual(pasteLineCount('ls -la'), 1);
  assert.strictEqual(pasteLineCount('ls -la\n'), 1);
  assert.strictEqual(pasteLineCount('ls -la\r\n'), 1);
  assert.strictEqual(pasteLineCount('ls -la\r'), 1);
  assert.strictEqual(pasteLineCount('\n'), 1);
});

test('more lines', () => {
  assert.strictEqual(pasteLineCount('a\nb'), 2);
  assert.strictEqual(pasteLineCount('a\nb\n'), 2);
  assert.strictEqual(pasteLineCount('a\n\n'), 2); // only ONE trailing break is ignored
  assert.strictEqual(pasteLineCount('a\r\nb\r\nc'), 3);
  assert.strictEqual(pasteLineCount('a\rb'), 2);
  assert.strictEqual(pasteLineCount('Ünlü İşçi\nğüşıöç'), 2);
});

test('warning text', () => {
  assert.strictEqual(multiLineWarning(3),
    'Panodaki metin 3 satır. Yapıştırılırsa her satır komut olarak çalışabilir. Devam edilsin mi?');
});
