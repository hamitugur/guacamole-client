const test = require('node:test');
const assert = require('node:assert');
const P = require('../cert-pin.js');

// Throwaway self-signed test certificate (CN=localhost). Its SHA-256
// fingerprint was taken from `openssl x509 -fingerprint -sha256`, and
// ELECTRON_FP is what Electron 34 reported for the same certificate in
// setCertificateVerifyProc (request.certificate.fingerprint).
const PEM = `-----BEGIN CERTIFICATE-----
MIIDJTCCAg2gAwIBAgIUeQCMXbVo40PxZI0MZ+IG2MeS71owDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIwMzA0NDM1MFoXDTI2MTIw
NTA0NDM1MFowFDESMBAGA1UEAwwJbG9jYWxob3N0MIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAi8SMSbNZzWeMu9lglg2SHGUSKUq6rNsb5cFhBfJpD+iV
FAIh330fAgeHjjNkJjNW3VE2n/FT/UAvVerr9Bm+JHiwOY/TmwbiUH85XblPQkjn
63zdzqa8ocPM1x6gANv3+dzCmh/Dg0ApHC7DAZSI2696FfmFvqisZVkf2P9acZa8
HDZk+yyr2kDe0GfQWgjujsal8sxRgZ9Fq1gtyDCeKOoymerEVgYW/xeWlg80K3BH
fx1XmuKVfBNcogks/JjLbH1cTC/9WpZtfo1ZkApxaCxArILhQ0GzzU1WfCJucTUB
DPunaDD6pi47AVa/ohydS6Y+t1Vueolj3j+bedsgcwIDAQABo28wbTAdBgNVHQ4E
FgQUOgsztzv2i4k+ar5qaZRgCuk68hswHwYDVR0jBBgwFoAUOgsztzv2i4k+ar5q
aZRgCuk68hswDwYDVR0TAQH/BAUwAwEB/zAaBgNVHREEEzARgglsb2NhbGhvc3SH
BH8AAAEwDQYJKoZIhvcNAQELBQADggEBAFf9B6BCDKXJjoXDWzQFgl2L3snGoc1D
yBLIQiL7T5aF6QeNo0ndY4MTu1T+BUx/esURwB9zDOpIotNLfy+excrP4PdGLP4k
+N46rpokElCWPbsyH8YmcXm6f01vophFdgFyE5njV6G9GtVj8XpYsweZ3HPcR3gX
UK4QoarAJqrQYlqu8n9SFtxfy6cyDnDS0pzV+wN5j0CjnVPYBx1eY7gRb0vMdoKM
9qKNFZi2jkx9BsNzvib/WAUU9FAX5tA/6BvwFg107vUiprb0keszR30vCXQ60XYB
jt3z73+2e2fq+coMji7EV1CjZXMeThdLuUnliK25Xxq0i8jKZOvVm7M=
-----END CERTIFICATE-----
`;
const OPENSSL_FP = '9B:25:10:B3:03:70:97:87:00:13:90:CD:1A:A9:85:5C:A2:31:D5:E3:5D:F5:67:F3:7B:75:7D:7E:3A:D8:51:A2';
const ELECTRON_FP = 'sha256/myUQswNwl4cAE5DNGqmFXKIx1eNd9Wfze3V9fjrYUaI=';
const OTHER_FP = 'AA'.repeat(32);

test('fingerprintOfPem matches openssl and Electron', () => {
  assert.strictEqual(P.fingerprintOfPem(PEM), OPENSSL_FP);
  assert.strictEqual(P.fromElectronFingerprint(ELECTRON_FP), OPENSSL_FP);
  assert.throws(() => P.fingerprintOfPem('nope'));
  assert.strictEqual(P.fromElectronFingerprint('sha1/abc'), null);
});

test('normalizeFingerprint accepts any separator / case, rejects wrong length', () => {
  assert.strictEqual(P.normalizeFingerprint(OPENSSL_FP.toLowerCase().replace(/:/g, '')), OPENSSL_FP);
  assert.strictEqual(P.normalizeFingerprint(OPENSSL_FP.replace(/:/g, ' ')), OPENSSL_FP);
  assert.strictEqual(P.normalizeFingerprint('AB:CD'), null);
  assert.strictEqual(P.normalizeFingerprint(''), null);
});

test('checkPin: none / match / mismatch, host is case-insensitive', () => {
  const pins = [{ host: 'guac.local', fingerprint: OPENSSL_FP }];
  assert.strictEqual(P.checkPin(pins, 'other.local', OPENSSL_FP), 'none');
  assert.strictEqual(P.checkPin(pins, 'GUAC.local', OPENSSL_FP.toLowerCase()), 'match');
  assert.strictEqual(P.checkPin(pins, 'guac.local', OTHER_FP), 'mismatch');
  assert.strictEqual(P.checkPin(pins, 'guac.local', 'garbage'), 'mismatch');
  assert.strictEqual(P.checkPin(undefined, 'guac.local', OPENSSL_FP), 'none');
  assert.strictEqual(P.checkPin([{ host: 'guac.local', fingerprint: 'broken' }], 'guac.local', OPENSSL_FP), 'mismatch');
});

test('a pin only covers its own host', () => {
  const pins = [{ host: 'a.local', fingerprint: OPENSSL_FP }];
  assert.strictEqual(P.checkPin(pins, 'b.local', OPENSSL_FP), 'none');
  assert.strictEqual(P.checkPin(pins, 'a.local.evil.com', OPENSSL_FP), 'none');
});

const AUTH = 'net::ERR_CERT_AUTHORITY_INVALID';
const decide = (over) => P.decideUntrusted(Object.assign({
  host: 'guac.local', guacHost: 'guac.local', error: AUTH, fingerprint: OPENSSL_FP,
  nameOk: true, dateOk: true, pins: [], caValidHosts: [], interactive: true,
}, over));

// The test certificate: CN/SAN localhost + IP 127.0.0.1, valid
// 2026-12-03T04:43:50Z .. 2026-12-05T04:43:50Z.
const INSIDE = Date.parse('2026-12-04T00:00:00Z');
const AFTER = Date.parse('2026-12-06T00:00:00Z');
const BEFORE = Date.parse('2026-12-01T00:00:00Z');

test('certFacts: name and validity are checked independently of Chromium', () => {
  assert.deepStrictEqual(P.certFacts(PEM, 'localhost', INSIDE), { nameOk: true, dateOk: true });
  assert.deepStrictEqual(P.certFacts(PEM, 'LOCALHOST', INSIDE), { nameOk: true, dateOk: true });
  assert.deepStrictEqual(P.certFacts(PEM, '127.0.0.1', INSIDE), { nameOk: true, dateOk: true });
  assert.deepStrictEqual(P.certFacts(PEM, 'guac.local', INSIDE), { nameOk: false, dateOk: true });
  assert.deepStrictEqual(P.certFacts(PEM, '127.0.0.2', INSIDE), { nameOk: false, dateOk: true });
  assert.deepStrictEqual(P.certFacts(PEM, 'localhost', AFTER), { nameOk: true, dateOk: false });
  assert.deepStrictEqual(P.certFacts(PEM, 'localhost', BEFORE), { nameOk: true, dateOk: false });
  assert.deepStrictEqual(P.certFacts('garbage', 'localhost', INSIDE), { nameOk: false, dateOk: false });
});

test('decideUntrusted: expired self-signed certificate is rejected even with a matching pin', () => {
  const pins = [{ host: 'localhost', fingerprint: OPENSSL_FP }];
  const facts = P.certFacts(PEM, 'localhost', AFTER);
  // Chromium reports AUTHORITY_INVALID for it (that error wins over DATE_INVALID)
  assert.deepStrictEqual(decide(Object.assign({ host: 'localhost', guacHost: 'localhost', pins }, facts)),
    { action: 'reject', reason: 'date-invalid' });
  assert.deepStrictEqual(decide(Object.assign({ host: 'localhost', guacHost: 'localhost', pins },
    P.certFacts(PEM, 'localhost', INSIDE))), { action: 'accept', reason: 'pin-match' });
});

test('decideUntrusted: a certificate for another name is never offered for trust', () => {
  const facts = P.certFacts(PEM, 'guac.local', INSIDE); // cert is for localhost
  assert.deepStrictEqual(decide(facts), { action: 'reject', reason: 'name-mismatch' });
  assert.deepStrictEqual(decide({ nameOk: undefined }), { action: 'reject', reason: 'name-mismatch' });
  assert.deepStrictEqual(decide({ dateOk: undefined }), { action: 'reject', reason: 'date-invalid' });
  assert.deepStrictEqual(decide({ dateOk: false, interactive: false }), { action: 'reject', reason: 'date-invalid' });
});

test('decideUntrusted: only the current Guacamole host, checked before the pin', () => {
  const pins = [{ host: 'other.local', fingerprint: OPENSSL_FP }];
  // pinned elsewhere, but not the Guacamole host -> reject
  assert.deepStrictEqual(decide({ host: 'other.local', pins }), { action: 'reject', reason: 'not-guacamole-host' });
  assert.strictEqual(decide({ guacHost: null }).action, 'reject');
  assert.strictEqual(decide({ host: 'GUAC.local' }).action, 'ask'); // case-insensitive
  assert.strictEqual(decide({ guacHost: 'guac.local.evil.com' }).action, 'reject');
  // IPv6 literal: URL.hostname has brackets, Chromium's hostname does not
  assert.strictEqual(decide({ host: '::1', guacHost: '[::1]' }).action, 'ask');
  assert.strictEqual(P.checkPin([{ host: '[::1]', fingerprint: OPENSSL_FP }], '::1', OPENSSL_FP), 'match');
  // ...but brackets never make two different hosts equal
  assert.deepStrictEqual(decide({ host: 'evil', guacHost: '[guac.local]' }), { action: 'reject', reason: 'not-guacamole-host' });
  assert.deepStrictEqual(decide({ host: '::2', guacHost: '[::1]' }), { action: 'reject', reason: 'not-guacamole-host' });
  assert.strictEqual(P.checkPin([{ host: '[::1]', fingerprint: OPENSSL_FP }], '::2', OPENSSL_FP), 'none');
  assert.strictEqual(P.normalizeHost('[[::1]]'), '[::1]'); // one layer only
  assert.strictEqual(P.normalizeHost(' [::1] '), '::1');
});

test('decideUntrusted: pin match accepts only an unknown-issuer error', () => {
  const pins = [{ host: 'guac.local', fingerprint: OPENSSL_FP }];
  assert.deepStrictEqual(decide({ pins }), { action: 'accept', reason: 'pin-match' });
  assert.deepStrictEqual(decide({ pins, interactive: false }), { action: 'accept', reason: 'pin-match' });
  for (const error of ['net::ERR_CERT_DATE_INVALID', 'net::ERR_CERT_COMMON_NAME_INVALID',
    'net::ERR_CERT_REVOKED', 'net::ERR_CERT_WEAK_KEY', 'net::ERR_CERT_INVALID']) {
    assert.deepStrictEqual(decide({ pins, error }), { action: 'reject', reason: 'not-overridable' }, error);
  }
});

test('decideUntrusted: changed certificate is never offered for trust', () => {
  const pins = [{ host: 'guac.local', fingerprint: OTHER_FP }];
  assert.deepStrictEqual(decide({ pins }), { action: 'changed', reason: 'pin-mismatch' });
  assert.deepStrictEqual(decide({ caValidHosts: ['guac.local'] }), { action: 'changed', reason: 'was-ca-valid' });
  assert.deepStrictEqual(decide({ caValidHosts: ['GUAC.LOCAL'], error: 'net::ERR_CERT_DATE_INVALID' }),
    { action: 'changed', reason: 'was-ca-valid' });
});

test('decideUntrusted: trust is offered only for an unknown issuer, in a login attempt', () => {
  assert.deepStrictEqual(decide({}), { action: 'ask', reason: 'unknown-issuer' });
  assert.deepStrictEqual(decide({ interactive: false }), { action: 'reject', reason: 'not-interactive' });
  for (const error of ['net::ERR_CERT_DATE_INVALID', 'net::ERR_CERT_COMMON_NAME_INVALID', 'net::ERR_CERT_REVOKED', undefined]) {
    assert.deepStrictEqual(decide({ error }), { action: 'reject', reason: 'not-overridable' }, String(error));
  }
  assert.deepStrictEqual(decide({ fingerprint: 'garbage' }), { action: 'reject', reason: 'no-fingerprint' });
});

test('rememberCaValidHost: dedupes, lower-cases, caps the list', () => {
  let list = P.rememberCaValidHost(undefined, 'A.example.com');
  list = P.rememberCaValidHost(list, 'a.example.com');
  assert.deepStrictEqual(list, ['a.example.com']);
  assert.strictEqual(P.hostInList(list, 'A.EXAMPLE.COM'), true);
  assert.strictEqual(P.hostInList(list, 'b.example.com'), false);
  for (let i = 0; i < 250; i++) list = P.rememberCaValidHost(list, `h${i}.local`);
  assert.strictEqual(list.length, 200);
  assert.strictEqual(list[199], 'h249.local');
  assert.deepStrictEqual(P.rememberCaValidHost(['x'], ''), ['x']);
});

test('addPin replaces the host entry, removePin deletes it, inputs untouched', () => {
  const pins = [{ host: 'a.local', fingerprint: OPENSSL_FP }, { host: 'b.local', fingerprint: OTHER_FP }];
  const snap = JSON.stringify(pins);
  const next = P.addPin(pins, { host: 'A.LOCAL', fingerprint: OTHER_FP.toLowerCase(), subject: 'x' });
  assert.strictEqual(next.length, 2);
  assert.strictEqual(P.checkPin(next, 'a.local', OTHER_FP), 'match');
  assert.strictEqual(next.find((p) => p.host === 'a.local').subject, 'x');
  assert.strictEqual(JSON.stringify(pins), snap);
  assert.deepStrictEqual(P.removePin(next, 'a.local').map((p) => p.host), ['b.local']);
  assert.throws(() => P.addPin(pins, { host: '', fingerprint: OPENSSL_FP }));
  assert.throws(() => P.addPin(pins, { host: 'x', fingerprint: 'short' }));
});
