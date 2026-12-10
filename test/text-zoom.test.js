const test = require('node:test');
const assert = require('node:assert');
const Z = require('../text-zoom.js');
const K = require('../broadcast-keys.js');

test('steps and default', () => {
  assert.deepStrictEqual(Z.STEPS, [0.5, 0.6, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5]);
  assert.strictEqual(Z.DEFAULT, 1.0);
});

test('isValid accepts only the listed numbers', () => {
  for (const z of Z.STEPS) assert.ok(Z.isValid(z), String(z));
  for (const z of [0, 0.7, 2, -1, NaN, Infinity, '1', null, undefined, {}, [1]]) {
    assert.ok(!Z.isValid(z), String(z));
  }
});

test('step moves one step and clamps at the ends', () => {
  assert.strictEqual(Z.step(1.0, -1), 0.9);
  assert.strictEqual(Z.step(1.0, 1), 1.1);
  assert.strictEqual(Z.step(0.67, -1), 0.6);
  assert.strictEqual(Z.step(0.5, -1), 0.5);
  assert.strictEqual(Z.step(1.5, 1), 1.5);
  assert.strictEqual(Z.step(0.7, 1), 1.1); // unknown value: from the default
});

test('label', () => {
  assert.strictEqual(Z.label(0.8), 'Yazı %80');
  assert.strictEqual(Z.label(0.67), 'Yazı %67');
  assert.strictEqual(Z.label(1.25), 'Yazı %125');
  assert.strictEqual(Z.label(3), 'Yazı %100');
});

test('text size accelerators are app shortcuts (never broadcast)', () => {
  const mac = (a) => K.acceleratorSig(a, true);
  const other = (a) => K.acceleratorSig(a, false);
  assert.strictEqual(mac('CmdOrCtrl+-'), K.inputSig({meta: true, key: '-'}));
  assert.strictEqual(mac('CmdOrCtrl+='), K.inputSig({meta: true, key: '='}));
  assert.strictEqual(mac('CmdOrCtrl+Plus'), K.inputSig({meta: true, key: '+'}));
  assert.strictEqual(mac('CmdOrCtrl+0'), K.inputSig({meta: true, key: '0'}));
  assert.strictEqual(other('CmdOrCtrl+-'), K.inputSig({control: true, key: '-'}));
  assert.strictEqual(other('CmdOrCtrl+0'), K.inputSig({control: true, key: '0'}));
});
