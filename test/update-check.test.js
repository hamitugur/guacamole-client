const test = require('node:test');
const assert = require('node:assert');
const U = require('../update-check.js');

test('isNewer compares numerically, ignores leading v', () => {
  assert.strictEqual(U.isNewer('v1.0.10', '1.0.9'), true);
  assert.strictEqual(U.isNewer('1.0.10', 'v1.0.9'), true);
  assert.strictEqual(U.isNewer('v2.0.0', '1.99.99'), true);
  assert.strictEqual(U.isNewer('v1.1.0', '1.0.99'), true);
  assert.strictEqual(U.isNewer('v1.0.9', '1.0.10'), false);
});

test('equal versions are not newer', () => {
  assert.strictEqual(U.isNewer('v1.0.2', '1.0.2'), false);
  assert.strictEqual(U.isNewer('1.0.2', '1.0.2'), false);
});

test('pre-release tags are never announced; stable beats running pre-release', () => {
  assert.strictEqual(U.isNewer('v1.1.0-beta.1', '1.0.2'), false);
  assert.strictEqual(U.isNewer('v1.0.2', '1.0.2-rc.1'), true);
  assert.strictEqual(U.isNewer('v1.0.1', '1.0.2-rc.1'), false);
  assert.strictEqual(U.isNewer('v1.0.3+build.5', '1.0.2'), true); // build metadata ignored
});

test('malformed tags never trigger a notice', () => {
  for (const bad of ['', null, undefined, 'latest', 'v1.0', '1.0.0.0', 'v1.x.0', ' v', 'release-2025']) {
    assert.strictEqual(U.isNewer(bad, '1.0.2'), false, String(bad));
  }
  assert.strictEqual(U.isNewer('v9.9.9', 'garbage'), false);
});

test('shouldCheck: weekly', () => {
  const now = 1_000_000_000_000;
  assert.strictEqual(U.shouldCheck(undefined, now), true);
  assert.strictEqual(U.shouldCheck(null, now), true);
  assert.strictEqual(U.shouldCheck('yesterday', now), true);
  assert.strictEqual(U.shouldCheck(now - U.WEEK_MS, now), true);
  assert.strictEqual(U.shouldCheck(now - U.WEEK_MS + 1, now), false);
  assert.strictEqual(U.shouldCheck(now - 60_000, now), false);
  assert.strictEqual(U.shouldCheck(now + 60_000, now), true); // clock went backwards
});

test('only https://github.com URLs may be opened', () => {
  assert.strictEqual(U.isSafeReleaseUrl('https://github.com/hamitugur/guacamole-client/releases/tag/v1.0.3'), true);
  assert.strictEqual(U.isSafeReleaseUrl('http://github.com/x'), false);
  assert.strictEqual(U.isSafeReleaseUrl('https://github.com.evil.com/x'), false);
  assert.strictEqual(U.isSafeReleaseUrl('https://github.com@evil.com/x'), false);
  assert.strictEqual(U.isSafeReleaseUrl('javascript:alert(1)'), false);
  assert.strictEqual(U.isSafeReleaseUrl(undefined), false);
});
