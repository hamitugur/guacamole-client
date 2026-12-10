const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Must stay byte-identical to the official apache/guacamole-client 1.5.5
// Keyboard.js (see test/vendor/README.md).
const OFFICIAL_SHA256 = '5d4a69bb1c5fd85e724de1c734efd40478c9ca410d69b37cba289a04edf8efd8';

test('vendored Guacamole Keyboard.js is the official 1.5.5 file', () => {
  const buf = fs.readFileSync(path.join(__dirname, 'vendor', 'guacamole-keyboard-1.5.5.js'));
  assert.strictEqual(crypto.createHash('sha256').update(buf).digest('hex'), OFFICIAL_SHA256);
  assert.match(buf.toString('utf8', 0, 400), /Licensed to the Apache Software Foundation/);
});
