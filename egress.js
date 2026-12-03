/**
 * egress.js — pure network allowlist ("egress lock") logic. No Electron
 * dependency, unit-tested in test/egress.test.js.
 *
 * Allowed:
 *  - local schemes (file:, devtools:, data:, blob:, about:) — they never leave the machine
 *  - the Guacamole server entered on the login form: same host+port, http/ws
 *    for an http server, https/wss for an https server
 *  - from the MAIN PROCESS only: Google Analytics collect and the GitHub
 *    releases/latest URL of the configured repo. Being "from main" is not
 *    enough: each such request needs a single-use permit for its exact URL,
 *    issued by the main process right before it fetches (grant), valid for at
 *    most 10 s and consumed by the first matching request.
 * Everything else is blocked. Blocked requests are remembered by host only
 * (no path, query, headers or body).
 */
'use strict';

const LOCAL_SCHEMES = new Set(['file:', 'devtools:', 'data:', 'blob:', 'about:']);
const GA_COLLECT = 'https://www.google-analytics.com/mp/collect';

function githubReleasesUrl(repo) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(String(repo))) {
    throw new Error('invalid repo: ' + repo);
  }
  return `https://api.github.com/repos/${repo}/releases/latest`;
}

/**
 * Validates a Guacamole URL from the login form.
 * Returns { origin, host, protocol, baseUrl } (baseUrl = origin + path, no
 * trailing slash, no query/hash). Throws on anything that is not plain http(s).
 */
function parseGuacUrl(input) {
  let u;
  try {
    u = new URL(String(input).trim());
  } catch (e) {
    throw new Error('Geçersiz Guacamole adresi');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Guacamole adresi http:// ya da https:// olmalı');
  if (u.username || u.password) throw new Error('Guacamole adresinde kullanıcı bilgisi olamaz');
  if (!u.hostname) throw new Error('Geçersiz Guacamole adresi');
  return {
    origin: u.origin,
    host: u.host,
    protocol: u.protocol,
    baseUrl: (u.origin + u.pathname).replace(/\/+$/, ''),
  };
}

function urlWithoutQuery(u) {
  return u.origin + u.pathname;
}

const PERMIT_MAX_MS = 10000;

function createEgress({ releasesUrl, now = () => Date.now(), maxBlocked = 100 } = {}) {
  let guac = null; // { host, protocol }
  let blocked = [];
  let permits = []; // { href, expires }

  /** GA collect or GitHub releases/latest (query ignored)? */
  function isMainOnlyTarget(url) {
    let u;
    try {
      u = new URL(String(url));
    } catch (e) {
      return false;
    }
    const base = urlWithoutQuery(u);
    return base === GA_COLLECT || (!!releasesUrl && base === releasesUrl);
  }

  /** Single-use permit for this exact URL, for main-process requests only. */
  function grant(url, ttlMs = PERMIT_MAX_MS) {
    if (!isMainOnlyTarget(url)) return false;
    const t = now();
    permits = permits.filter((p) => p.expires > t);
    permits.push({ href: new URL(String(url)).href, expires: t + Math.min(Math.max(0, ttlMs), PERMIT_MAX_MS) });
    return true;
  }

  function takePermit(u) {
    const t = now();
    permits = permits.filter((p) => p.expires > t);
    const i = permits.findIndex((p) => p.href === u.href);
    if (i < 0) return false;
    permits.splice(i, 1);
    return true;
  }

  function setGuacUrl(input) {
    const parsed = parseGuacUrl(input);
    guac = { host: parsed.host, protocol: parsed.protocol };
    return parsed;
  }

  function isGuac(u) {
    if (!guac || u.host !== guac.host) return false;
    if (guac.protocol === 'https:') return u.protocol === 'https:' || u.protocol === 'wss:';
    return u.protocol === 'http:' || u.protocol === 'ws:';
  }

  /**
   * { allowed: boolean, reason: string }. GA / GitHub pass only when fromMain
   * AND a permit for the exact URL exists; the permit is consumed.
   */
  function check(url, { fromMain = false } = {}) {
    let u;
    try {
      u = new URL(String(url));
    } catch (e) {
      return { allowed: false, reason: 'invalid-url' };
    }
    if (LOCAL_SCHEMES.has(u.protocol)) return { allowed: true, reason: 'local' };
    if (isGuac(u)) return { allowed: true, reason: 'guacamole' };
    const base = urlWithoutQuery(u);
    const reason = base === GA_COLLECT ? 'analytics' : (releasesUrl && base === releasesUrl ? 'update-check' : null);
    if (reason && fromMain && takePermit(u)) return { allowed: true, reason };
    return { allowed: false, reason: reason ? 'no-permit' : 'not-allowed' };
  }

  /** Remember a blocked request by host only. Returns the host. */
  function recordBlocked(url) {
    let host;
    try {
      const u = new URL(String(url));
      host = u.host || u.protocol;
    } catch (e) {
      host = '(invalid url)';
    }
    blocked.push({ host, time: now() });
    if (blocked.length > maxBlocked) blocked = blocked.slice(-maxBlocked);
    return host;
  }

  /** Newest first. */
  function getBlocked() {
    return blocked.slice().reverse();
  }

  return {
    setGuacUrl,
    clearGuacUrl: () => { guac = null; },
    getGuacHost: () => (guac ? guac.host : null),
    isMainOnlyTarget,
    grant,
    check,
    recordBlocked,
    getBlocked,
  };
}

module.exports = { createEgress, parseGuacUrl, githubReleasesUrl, GA_COLLECT, PERMIT_MAX_MS };
