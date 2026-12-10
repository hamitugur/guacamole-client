const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const {testOverrides} = require('../dev-overrides.js');

// electron-log under plain Node would write to ~/Library/Logs/<package name>/
// (the installed app's log): turn every transport off and capture log.info.
const log = require('electron-log');
log.transports.file.level = false;
log.transports.console.level = false;
const {sendEvent} = require('../analytics.js');

const ABS = path.join(path.sep, 'tmp', 'guac-e2e-xyz');

test('packaged app ignores every override', () => {
  const env = {GUAC_CLIENT_USERDATA: ABS, GUAC_CLIENT_ANALYTICS: '0'};
  assert.deepStrictEqual(testOverrides(true, env), {userData: null, analytics: true});
  assert.deepStrictEqual(testOverrides(undefined, env), {userData: null, analytics: true});
  assert.deepStrictEqual(testOverrides('false', env), {userData: null, analytics: true});
});

test('development run honours the overrides', () => {
  assert.deepStrictEqual(testOverrides(false, {GUAC_CLIENT_USERDATA: ABS, GUAC_CLIENT_ANALYTICS: '0'}),
    {userData: ABS, analytics: false});
  assert.deepStrictEqual(testOverrides(false, {}), {userData: null, analytics: true});
  assert.deepStrictEqual(testOverrides(false, undefined), {userData: null, analytics: true});
});

test('userData must be a non-empty absolute path', () => {
  for (const u of ['', '   ', 'relative/dir', './x', '~/x', 42, null]) {
    assert.strictEqual(testOverrides(false, {GUAC_CLIENT_USERDATA: u}).userData, null, String(u));
  }
  assert.strictEqual(testOverrides(false, {GUAC_CLIENT_USERDATA: ABS + path.sep + 'a' + path.sep + '..'}).userData, ABS);
});

test('only the exact value 0 turns analytics off', () => {
  for (const v of ['1', 'false', 'off', '', ' 0', undefined]) {
    assert.strictEqual(testOverrides(false, {GUAC_CLIENT_ANALYTICS: v}).analytics, true, String(v));
  }
});

test('analytics dryRun sends nothing and logs without parameters', async () => {
  const lines = [];
  const origInfo = log.info;
  log.info = (...a) => lines.push(a.join(' '));
  let fetched = 0;
  try {
    await sendEvent('app_start', {client: 'c1', user: 'secret-user', hostname: 'my-host'},
      async () => { fetched++; return {ok: true}; }, {dryRun: true});
  } finally {
    log.info = origInfo;
  }
  assert.strictEqual(fetched, 0);
  assert.deepStrictEqual(lines, ['analytics: app_start would have been sent (GUAC_CLIENT_ANALYTICS=0)']);
});
