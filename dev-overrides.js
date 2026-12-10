/**
 * dev-overrides.js — test-only environment overrides, honoured ONLY in an
 * unpackaged (development) run. A packaged app ignores them completely.
 *
 *   GUAC_CLIENT_USERDATA=/abs/tmp/dir  userData (and the log folder) live in
 *                                      this folder; must be an absolute path.
 *   GUAC_CLIENT_ANALYTICS=0            analytics is not sent; only a
 *                                      "would have been sent" log line.
 *
 * No Electron dependency so it can be unit-tested.
 */
'use strict';

const path = require('path');

/**
 * @param {boolean} isPackaged  app.isPackaged
 * @param {object} env          process.env
 * @returns {{userData: string|null, analytics: boolean}}
 */
function testOverrides(isPackaged, env) {
  const none = {userData: null, analytics: true};
  if (isPackaged !== false || !env) return none;
  const u = env.GUAC_CLIENT_USERDATA;
  const userData = typeof u === 'string' && u.trim() !== '' && path.isAbsolute(u) ? path.normalize(u) : null;
  return {userData, analytics: env.GUAC_CLIENT_ANALYTICS !== '0'};
}

module.exports = {testOverrides};
