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
    const ev = K.eventsFor(down(c), 'darwin');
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

test('AltGr (ctrl+alt) still types text off macOS, without ctrl/alt', () => {
  const ev = K.eventsFor(down('@', { control: true, alt: true }), 'win32');
  assert.deepStrictEqual(ev, [
    { type: 'keyDown', keyCode: '@', modifiers: [] },
    { type: 'char', keyCode: '@', modifiers: [] },
  ]);
  // Ctrl+Alt+letter is a shortcut there, not AltGr
  assert.deepStrictEqual(K.eventsFor(down('t', { control: true, alt: true }), 'win32'), [
    { type: 'keyDown', keyCode: 't', modifiers: ['control', 'alt'] },
  ]);
  // Alt+B (bash word-back) off macOS keeps Alt
  assert.deepStrictEqual(K.eventsFor(down('b', { alt: true }), 'linux').map((e) => e.modifiers), [['alt'], ['alt']]);
  // Ctrl+Option on macOS is not a text combination
  assert.strictEqual(K.eventsFor(down('@', { control: true, alt: true }), 'darwin').length, 1);
});

// Electron's sendInputEvent maps a one-char keyCode through a US layout:
// 'A' is the A key without Shift (DOM key 'a'), '@' gets Shift added. The
// target's before-input-event then reports that DOM key, and main.js matches
// it against the injected keyCode to spot its own echo. So an uppercase ASCII
// letter must be sent with Shift, everything else that types text without
// any modifier.
const TR = 'çğıiöşüÇĞIİÖŞÜ';
const SHIFT_SYMBOLS = `!'^+%&/()=?_"<>;:,`;
const OPTION_CHARS = '@#${}[]|\\~';
const textMods = (c) => (c >= 'A' && c <= 'Z' ? ['shift'] : []);

test('paste: "Ahmet" types A once, with Shift on its key events (regression: "aAhmet")', () => {
  const ev = K.textToEvents('Ahmet');
  assert.deepStrictEqual(ev.slice(0, 4), [
    { type: 'keyDown', keyCode: 'A', modifiers: ['shift'] },
    { type: 'char', keyCode: 'A', modifiers: ['shift'] },
    { type: 'keyUp', keyCode: 'A', modifiers: ['shift'] },
    { type: 'keyDown', keyCode: 'h', modifiers: [] },
  ]);
  assert.deepStrictEqual(ev.filter((e) => e.type === 'char').map((e) => e.keyCode).join(''), 'Ahmet');
  assert.strictEqual(ev.length, 15);
});

test('paste: every checklist character is one keyDown/char/keyUp with text modifiers', () => {
  const all = 'abcdefghijklmnopqrstuvwxyz' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' + TR + SHIFT_SYMBOLS + OPTION_CHARS;
  for (const c of all) {
    const m = textMods(c);
    assert.deepStrictEqual(K.textToEvents(c), [
      { type: 'keyDown', keyCode: c, modifiers: m },
      { type: 'char', keyCode: c, modifiers: m },
      { type: 'keyUp', keyCode: c, modifiers: m },
    ], c);
  }
  assert.deepStrictEqual(K.textToEvents(' ').map((e) => e.keyCode), ['Space', ' ', 'Space']);
  assert.deepStrictEqual(K.textToEvents('\t'), [
    { type: 'keyDown', keyCode: 'Tab', modifiers: [] }, { type: 'keyUp', keyCode: 'Tab', modifiers: [] },
  ]);
  assert.deepStrictEqual(K.textToEvents('\n'), [
    { type: 'keyDown', keyCode: 'Enter', modifiers: [] }, { type: 'keyUp', keyCode: 'Enter', modifiers: [] },
  ]);
});

test('live: plain and Shift letters', () => {
  for (const c of 'az') {
    assert.deepStrictEqual(K.eventsFor(down(c), 'darwin'), [
      { type: 'keyDown', keyCode: c, modifiers: [] }, { type: 'char', keyCode: c, modifiers: [] },
    ]);
  }
  for (const c of 'AZ') {
    assert.deepStrictEqual(K.eventsFor(down(c, { shift: true }), 'darwin'), [
      { type: 'keyDown', keyCode: c, modifiers: ['shift'] }, { type: 'char', keyCode: c, modifiers: ['shift'] },
    ]);
    assert.deepStrictEqual(K.eventsFor(up(c, { shift: true }), 'darwin'),
      [{ type: 'keyUp', keyCode: c, modifiers: ['shift'] }]);
  }
  // Shift released before the letter: keyUp reports the lowercase key
  assert.deepStrictEqual(K.eventsFor(up('a'), 'darwin'), [{ type: 'keyUp', keyCode: 'a', modifiers: [] }]);
});

test('live: Turkish letters never carry Shift (it would stay pressed in Guacamole)', () => {
  for (const c of TR) {
    const shift = c !== c.toLocaleLowerCase('tr');
    const m = textMods(c); // only ASCII 'I' needs Shift
    assert.deepStrictEqual(K.eventsFor(down(c, { shift }), 'darwin'), [
      { type: 'keyDown', keyCode: c, modifiers: m }, { type: 'char', keyCode: c, modifiers: m },
    ], c);
    assert.deepStrictEqual(K.eventsFor(up(c, { shift }), 'darwin'), [{ type: 'keyUp', keyCode: c, modifiers: m }], c);
  }
});

test('live: Turkish-Q Shift symbols drop Shift (else Electron turns \' into ", / into ?, ...)', () => {
  for (const c of SHIFT_SYMBOLS) {
    assert.deepStrictEqual(K.eventsFor(down(c, { shift: true }), 'darwin'), [
      { type: 'keyDown', keyCode: c, modifiers: [] }, { type: 'char', keyCode: c, modifiers: [] },
    ], c);
    assert.deepStrictEqual(K.eventsFor(up(c, { shift: true }), 'darwin'), [{ type: 'keyUp', keyCode: c, modifiers: [] }], c);
  }
});

test('live: macOS Option characters are sent as text, never as Alt+char', () => {
  for (const c of OPTION_CHARS) {
    assert.deepStrictEqual(K.eventsFor(down(c, { alt: true }), 'darwin'), [
      { type: 'keyDown', keyCode: c, modifiers: [] }, { type: 'char', keyCode: c, modifiers: [] },
    ], c);
    assert.deepStrictEqual(K.eventsFor(up(c, { alt: true }), 'darwin'), [{ type: 'keyUp', keyCode: c, modifiers: [] }], c);
    // Option+Shift too
    assert.deepStrictEqual(K.eventsFor(down(c, { alt: true, shift: true }), 'darwin')[0].modifiers, [], c);
  }
  // Option with a non-text key keeps Alt (e.g. Option+Left)
  assert.deepStrictEqual(K.eventsFor(down('ArrowLeft', { alt: true }), 'darwin'),
    [{ type: 'keyDown', keyCode: 'Left', modifiers: ['alt'] }]);
});

test('live: space, Tab, Enter, Backspace, Shift+Tab', () => {
  assert.deepStrictEqual(K.eventsFor(down(' ', { shift: true }), 'darwin'), [
    { type: 'keyDown', keyCode: 'Space', modifiers: [] }, { type: 'char', keyCode: ' ', modifiers: [] },
  ]);
  for (const [k, code] of [['Tab', 'Tab'], ['Enter', 'Enter'], ['Backspace', 'Backspace']]) {
    assert.deepStrictEqual(K.eventsFor(down(k), 'darwin'), [{ type: 'keyDown', keyCode: code, modifiers: [] }], k);
    assert.deepStrictEqual(K.eventsFor(up(k), 'darwin'), [{ type: 'keyUp', keyCode: code, modifiers: [] }], k);
  }
  assert.deepStrictEqual(K.eventsFor(down('Tab', { shift: true }), 'darwin'),
    [{ type: 'keyDown', keyCode: 'Tab', modifiers: ['shift'] }]);
});

test('live: Ctrl+C/D/L/U are control keys without text', () => {
  for (const c of 'cdlu') {
    for (const platform of ['darwin', 'win32']) {
      assert.deepStrictEqual(K.eventsFor(down(c, { control: true }), platform),
        [{ type: 'keyDown', keyCode: c, modifiers: ['control'] }], c + platform);
      assert.deepStrictEqual(K.eventsFor(up(c, { control: true }), platform),
        [{ type: 'keyUp', keyCode: c, modifiers: ['control'] }], c + platform);
    }
  }
  assert.deepStrictEqual(K.eventsFor(down('C', { control: true, shift: true }), 'darwin'),
    [{ type: 'keyDown', keyCode: 'C', modifiers: ['shift', 'control'] }]);
});

test('echo guard: the key a target reports for an injected keyDown maps back to the same keyCode', () => {
  // What the target's before-input-event reports (measured with Electron 34):
  // the char itself for ASCII (Shift set when the injected event had it or the
  // US layout needs it), '' for characters Electron cannot map (no echo, no
  // re-broadcast either).
  for (const c of 'aZ' + SHIFT_SYMBOLS + OPTION_CHARS + 'iI') {
    const [injected] = K.textToEvents(c);
    const reported = { type: 'keyDown', key: c, shift: injected.modifiers.includes('shift') || /[!@#$%^&*()_+{}|:"<>?~]/.test(c) };
    assert.strictEqual(K.eventsFor(reported, 'darwin')[0].keyCode, injected.keyCode, c);
  }
  assert.deepStrictEqual(K.eventsFor(down(''), 'darwin'), []);
  assert.deepStrictEqual(K.eventsFor(up(''), 'darwin'), []);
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

test('non-ASCII echo cannot loop: either matches the marker or is not replayed', () => {
  for (const c of ['ç', 'Ş', 'İ', 'ğ', 'Ü', '€']) {
    const injected = K.textToEvents(c).find((e) => e.type === 'keyDown');
    // echo reported with the character: same keyCode as the stored marker
    assert.strictEqual(K.eventsFor({ type: 'keyDown', key: c }, 'darwin')[0].keyCode, injected.keyCode, c);
    assert.strictEqual(K.eventsFor({ type: 'keyDown', key: c, shift: true }, 'darwin')[0].keyCode, injected.keyCode, c);
  }
  // echo reported with key '' (Electron 34 on macOS): nothing to replay
  assert.deepStrictEqual(K.eventsFor({ type: 'keyDown', key: '' }, 'darwin'), []);
  assert.deepStrictEqual(K.eventsFor({ type: 'keyUp', key: '' }, 'darwin'), []);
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
