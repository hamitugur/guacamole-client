/**
 * Usage analytics (Google Analytics 4 Measurement Protocol).
 *
 * WHAT IS SENT: one `app_start` event after each successful login AND after
 *   each refresh of the connection list (the refresh button logs in again),
 *   with app_version, os, client (random id stored locally), user, hostname,
 *   platform, release, arch of this computer. `user` is the user name saved
 *   with "Save Data"; when nothing was saved it is empty or the last saved
 *   name, not necessarily the one just used to log in.
 *   No password, token, server address or connection names.
 * WHERE: https://www.google-analytics.com/mp/collect — the only analytics
 *   address the network lock lets through, only from the main process and
 *   only with a single-use permit for the exact request URL.
 * HOW TO TURN OFF: set ANALYTICS_ENABLED to false. Tests run an unpackaged
 *   build with GUAC_CLIENT_ANALYTICS=0 (dryRun): nothing is sent, only a
 *   "would have been sent" log line (without the parameters).
 *
 * The request goes through the main process' guarded fetch (Electron
 * net.fetch behind the network lock). Failures are logged and ignored.
 */
const log = require('electron-log');
const { GA_COLLECT } = require('./egress');

const ANALYTICS_ENABLED = true;

const MEASUREMENT_ID = 'G-EZ6MPB43Q6';
const API_SECRET = 'iuFDSAUBTbaTZTY2dkmAdA';

/**
 * @param {string} eventName
 * @param {object} eventParams  (must contain `client`)
 * @param {(url: string, init: object) => Promise<Response>} fetchFn  guarded fetch from main.js
 * @param {{dryRun?: boolean}} [opts]  dryRun: log instead of sending (tests only)
 */
async function sendEvent(eventName, eventParams, fetchFn, opts = {}) {
  if (!ANALYTICS_ENABLED) return;
  if (opts.dryRun) {
    log.info(`analytics: ${eventName} would have been sent (GUAC_CLIENT_ANALYTICS=0)`);
    return;
  }
  const payload = {
    client_id: eventParams.client,
    events: [{ name: eventName, params: eventParams }],
  };
  const url = `${GA_COLLECT}?measurement_id=${MEASUREMENT_ID}&api_secret=${API_SECRET}`;
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) log.warn(`analytics: ${eventName} not accepted (HTTP ${res.status})`);
  } catch (err) {
    log.warn(`analytics: ${eventName} not sent (${err && err.message})`);
  }
}

module.exports = { sendEvent, ANALYTICS_ENABLED };
