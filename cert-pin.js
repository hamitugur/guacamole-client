/**
 * cert-pin.js — pure helpers for pinning a self-signed server certificate
 * (host + SHA-256 fingerprint of the DER certificate). No Electron
 * dependency, unit-tested in test/cert-pin.test.js.
 *
 * Known limit: a pin is keyed by host NAME, not host:port (Chromium's verify
 * proc only reports the host name). Another port of the same host uses the
 * same pin — but only if it is itself the Guacamole target entered at login,
 * because every decision first requires host === current Guacamole host.
 */
'use strict';

const crypto = require('crypto');

function pemToDer(pem) {
  const m = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(String(pem || ''));
  if (!m) throw new Error('not a PEM certificate');
  return Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
}

/** 'AA:BB:...' (32 bytes, upper-case hex) or null if not a SHA-256 fingerprint. */
function normalizeFingerprint(fp) {
  const hex = String(fp || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (hex.length !== 64) return null;
  return hex.match(/../g).join(':');
}

/** SHA-256 fingerprint of a PEM certificate, as 'AA:BB:...'. */
function fingerprintOfPem(pem) {
  const hex = crypto.createHash('sha256').update(pemToDer(pem)).digest('hex');
  return normalizeFingerprint(hex);
}

/** Electron's Certificate.fingerprint ('sha256/<base64>') -> 'AA:BB:...' or null. */
function fromElectronFingerprint(fp) {
  const m = /^sha256\/(.+)$/.exec(String(fp || ''));
  if (!m) return null;
  return normalizeFingerprint(Buffer.from(m[1], 'base64').toString('hex'));
}

// '[::1]' (URL.hostname) and '::1' (Chromium) are the same host.
function normalizeHost(host) {
  return String(host || '').trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
}

/**
 * pins: [{ host, fingerprint, ... }] (one pin per host).
 * -> 'none' (no pin for host) | 'match' | 'mismatch'
 */
function checkPin(pins, host, fingerprint) {
  const h = normalizeHost(host);
  const entry = (Array.isArray(pins) ? pins : []).find((p) => p && normalizeHost(p.host) === h);
  if (!entry) return 'none';
  const want = normalizeFingerprint(entry.fingerprint);
  const got = normalizeFingerprint(fingerprint);
  return want && got && want === got ? 'match' : 'mismatch';
}

/** New pin list with `entry` replacing any existing pin for the same host. */
function addPin(pins, entry) {
  const host = normalizeHost(entry.host);
  const fingerprint = normalizeFingerprint(entry.fingerprint);
  if (!host || !fingerprint) throw new Error('pin needs a host and a SHA-256 fingerprint');
  const rest = (Array.isArray(pins) ? pins : []).filter((p) => p && normalizeHost(p.host) !== host);
  return rest.concat([Object.assign({}, entry, { host, fingerprint })]);
}

function removePin(pins, host) {
  const h = normalizeHost(host);
  return (Array.isArray(pins) ? pins : []).filter((p) => p && normalizeHost(p.host) !== h);
}

// The only Chromium error a user may override by pinning: an unknown issuer
// (typically self-signed). Chromium reports ONE error per certificate and
// AUTHORITY_INVALID wins over COMMON_NAME_INVALID / DATE_INVALID, so a
// self-signed certificate that is also expired or for another name still
// arrives as AUTHORITY_INVALID. Name and validity are therefore checked here
// separately (certFacts) and must both be OK, pinned or not.
const TRUSTABLE_ERROR = 'net::ERR_CERT_AUTHORITY_INVALID';

/**
 * Independent name / validity check of a PEM certificate.
 * -> { nameOk, dateOk } (false when the certificate cannot be parsed)
 */
function certFacts(pem, host, nowMs = Date.now()) {
  let x;
  try {
    x = new crypto.X509Certificate(String(pem || ''));
  } catch (e) {
    return { nameOk: false, dateOk: false };
  }
  const h = normalizeHost(host);
  const isIp = /^[\d.]+$/.test(h) || h.includes(':');
  let nameOk = false;
  try {
    nameOk = !!(isIp ? x.checkIP(h) : x.checkHost(h, { wildcards: true, partialWildcards: false }));
  } catch (e) {
    nameOk = false;
  }
  const from = Date.parse(x.validFrom);
  const to = Date.parse(x.validTo);
  const dateOk = Number.isFinite(from) && Number.isFinite(to) && nowMs >= from && nowMs <= to;
  return { nameOk, dateOk };
}

// Name / validity problems that no pin or user consent can override.
function factsProblem(nameOk, dateOk) {
  if (nameOk !== true) return 'name-mismatch';
  if (dateOk !== true) return 'date-invalid';
  return null;
}
const MAX_CA_VALID_HOSTS = 200;

function hostInList(list, host) {
  const h = normalizeHost(host);
  return (Array.isArray(list) ? list : []).some((x) => normalizeHost(x) === h);
}

/** New list with `host` (hosts seen with a CA-valid certificate), newest last, capped. */
function rememberCaValidHost(list, host) {
  const h = normalizeHost(host);
  const rest = (Array.isArray(list) ? list : []).filter((x) => normalizeHost(x) !== h);
  return h ? rest.concat([h]).slice(-MAX_CA_VALID_HOSTS) : rest;
}

/**
 * Decision for a certificate that failed Chromium's standard verification.
 *  host, guacHost     — server being connected to / current Guacamole host
 *  error              — Chromium error ('net::ERR_CERT_...')
 *  fingerprint        — SHA-256 of the presented certificate
 *  nameOk, dateOk     — certFacts(): certificate valid for host / now (must be true)
 *  pins, caValidHosts — stored state
 *  interactive        — may the user be asked (login attempt)?
 * -> { action: 'accept' | 'ask' | 'reject' | 'changed', reason }
 *  'changed': the server used to present a different (pinned or CA-valid)
 *  certificate — reject and warn, never ask.
 * Order: Guacamole host, then pin, then CA-valid history, then error type,
 * name and validity, then interactivity.
 */
function decideUntrusted({ host, guacHost, error, fingerprint, nameOk, dateOk, pins, caValidHosts, interactive }) {
  const h = normalizeHost(host);
  if (!h || h !== normalizeHost(guacHost)) return { action: 'reject', reason: 'not-guacamole-host' };
  if (!normalizeFingerprint(fingerprint)) return { action: 'reject', reason: 'no-fingerprint' };
  const pin = checkPin(pins, h, fingerprint);
  if (pin === 'mismatch') return { action: 'changed', reason: 'pin-mismatch' };
  if (pin === 'none' && hostInList(caValidHosts, h)) return { action: 'changed', reason: 'was-ca-valid' };
  if (error !== TRUSTABLE_ERROR) return { action: 'reject', reason: 'not-overridable' };
  const problem = factsProblem(nameOk, dateOk);
  if (problem) return { action: 'reject', reason: problem };
  if (pin === 'match') return { action: 'accept', reason: 'pin-match' };
  return interactive ? { action: 'ask', reason: 'unknown-issuer' } : { action: 'reject', reason: 'not-interactive' };
}

module.exports = {
  TRUSTABLE_ERROR,
  normalizeHost,
  certFacts,
  hostInList,
  rememberCaValidHost,
  decideUntrusted,
  pemToDer,
  normalizeFingerprint,
  fingerprintOfPem,
  fromElectronFingerprint,
  checkPin,
  addPin,
  removePin,
};
