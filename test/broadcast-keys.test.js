const test = require('node:test');
const assert = require('node:assert');
const K = require('../broadcast-keys.js');

const down = (key, extra = {}) => ({ type: 'keyDown', key, ...extra });
const up = (key, extra = {}) => ({ type: 'keyUp', key, ...extra });

test('printable key: keyDown + char, keyUp alone', () => {
  assert.deepStrictEqual(K.eventsFor(down('a')), [
    { type: 'keyDown', keyCode: 'a', modifiers: [] },
    { type: 'char', keyCode: 'a', modifiers: [] },
  ]);
  assert.deepStrictEqual(K.eventsFor(up('a')), [{ type: 'keyUp', keyCode: 'a', modifiers: [] }]);
});

test('shifted letters and symbols keep the produced character', () => {
  const ev = K.eventsFor(down('A', { shift: true }));
  assert.deepStrictEqual(ev.map((e) => e.keyCode), ['A', 'A']);
  assert.deepStrictEqual(ev[0].modifiers, ['shift']);
  assert.strictEqual(K.eventsFor(down("'"))[1].keyCode, "'");
  assert.strictEqual(K.eventsFor(down('\\'))[1].keyCode, '\\');
  assert.strictEqual(K.eventsFor(down('"', { shift: true }))[1].keyCode, '"');
});

test('Turkish characters', () => {
  for (const c of ['ç', 'ğ', 'ı', 'ö', 'ş', 'ü', 'İ', 'Ç', 'Ğ', 'Ö', 'Ş', 'Ü']) {
    const ev = K.eventsFor(down(c));
    assert.strictEqual(ev.length, 2, c);
    assert.strictEqual(ev[0].keyCode, c);
    assert.deepStrictEqual(ev[1], { type: 'char', keyCode: c, modifiers: [] });
  }
});

test('ctrl / meta combinations are keyDown only, with modifiers', () => {
  assert.deepStrictEqual(K.eventsFor(down('c', { control: true })), [
    { type: 'keyDown', keyCode: 'c', modifiers: ['control'] },
  ]);
  assert.deepStrictEqual(K.eventsFor(down('d', { control: true }))[0].keyCode, 'd');
  assert.strictEqual(K.eventsFor(down('c', { meta: true })).length, 1);
  assert.deepStrictEqual(K.eventsFor(up('c', { control: true })), [
    { type: 'keyUp', keyCode: 'c', modifiers: ['control'] },
  ]);
});

test('AltGr (ctrl+alt) still types text', () => {
  const ev = K.eventsFor(down('@', { control: true, alt: true }));
  assert.strictEqual(ev.length, 2);
  assert.strictEqual(ev[1].keyCode, '@');
});

test('special keys map to accelerator names, no char', () => {
  const cases = {
    Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Escape: 'Escape',
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert',
  };
  for (const [key, code] of Object.entries(cases)) {
    assert.deepStrictEqual(K.eventsFor(down(key)), [{ type: 'keyDown', keyCode: code, modifiers: [] }], key);
  }
  for (let i = 1; i <= 12; i++) {
    assert.deepStrictEqual(K.eventsFor(down('F' + i)), [{ type: 'keyDown', keyCode: 'F' + i, modifiers: [] }]);
  }
  const space = K.eventsFor(down(' '));
  assert.deepStrictEqual(space.map((e) => e.type), ['keyDown', 'char']);
  assert.strictEqual(space[0].keyCode, 'Space');
});

test('bare modifiers and unknown keys are not replayed', () => {
  for (const k of ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead', 'Unidentified', 'F13', 'MediaPlayPause']) {
    assert.deepStrictEqual(K.eventsFor(down(k)), [], k);
    assert.deepStrictEqual(K.eventsFor(up(k)), [], k);
  }
  assert.deepStrictEqual(K.eventsFor({ type: 'char', key: 'a' }), []);
  assert.deepStrictEqual(K.eventsFor(null), []);
});

test('textToEvents types every character (down, char, up)', () => {
  const ev = K.textToEvents('aç');
  assert.deepStrictEqual(ev.map((e) => e.type), ['keyDown', 'char', 'keyUp', 'keyDown', 'char', 'keyUp']);
  assert.deepStrictEqual(ev.filter((e) => e.type === 'char').map((e) => e.keyCode), ['a', 'ç']);
});

test('textToEvents handles newlines, tabs and quotes', () => {
  const ev = K.textToEvents("ls\r\n'x'\t\\");
  const codes = ev.filter((e) => e.type === 'keyDown').map((e) => e.keyCode);
  assert.deepStrictEqual(codes, ['l', 's', 'Enter', "'", 'x', "'", 'Tab', '\\']); // CRLF -> single Enter
  assert.deepStrictEqual(K.textToEvents('a\nb').filter((e) => e.keyCode === 'Enter').length, 2);
  assert.deepStrictEqual(K.textToEvents(''), []);
  assert.deepStrictEqual(K.textToEvents('\u0007'), []); // control chars dropped
});

test('accelerator and input signatures agree', () => {
  const mac = (a) => K.acceleratorSig(a, true);
  const other = (a) => K.acceleratorSig(a, false);
  assert.strictEqual(mac('CmdOrCtrl+Shift+D'), K.inputSig({ meta: true, shift: true, key: 'D' }));
  assert.strictEqual(other('CmdOrCtrl+Shift+D'), K.inputSig({ control: true, shift: true, key: 'D' }));
  assert.strictEqual(other('CmdOrCtrl+Alt+Left'), K.inputSig({ control: true, alt: true, key: 'ArrowLeft' }));
  assert.strictEqual(other('Ctrl+Alt+Shift+Up'), K.inputSig({ control: true, alt: true, shift: true, key: 'ArrowUp' }));
  assert.strictEqual(other('CmdOrCtrl+Shift+Enter'), K.inputSig({ control: true, shift: true, key: 'Enter' }));
  assert.strictEqual(mac('Cmd+Ctrl+Right'), K.inputSig({ meta: true, control: true, key: 'ArrowRight' }));
  assert.strictEqual(other('CmdOrCtrl+W'), K.inputSig({ control: true, key: 'w' }));
  // a plain Ctrl+C is not an app shortcut
  assert.notStrictEqual(other('CmdOrCtrl+W'), K.inputSig({ control: true, key: 'c' }));
});
