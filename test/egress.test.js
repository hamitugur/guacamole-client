const test = require('node:test');
const assert = require('node:assert');
const { createEgress, parseGuacUrl, githubReleasesUrl, GA_COLLECT, PERMIT_MAX_MS } = require('../egress.js');

const RELEASES = githubReleasesUrl('emin100/guacamole-client');
const make = () => createEgress({ releasesUrl: RELEASES });
const ok = (e, url, opts) => assert.strictEqual(e.check(url, opts).allowed, true, url);
const no = (e, url, opts) => assert.strictEqual(e.check(url, opts).allowed, false, url);

test('local schemes are always allowed', () => {
  const e = make();
  ok(e, 'file:///Applications/x/index.html');
  ok(e, 'devtools://devtools/bundled/inspector.html');
  ok(e, 'data:text/html,<h1>x</h1>');
  ok(e, 'blob:https://guac.example.com/1234');
  ok(e, 'about:blank');
});

test('nothing on the network is allowed before login', () => {
  const e = make();
  no(e, 'https://guac.example.com/guacamole/');
  no(e, 'http://localhost:8080/guacamole/api/tokens');
});

test('https Guacamole origin: https + wss on the same host:port only', () => {
  const e = make();
  e.setGuacUrl('https://guac-ank.misli.com/guacamole');
  ok(e, 'https://guac-ank.misli.com/guacamole/api/tokens');
  ok(e, 'https://guac-ank.misli.com/guacamole/#/client/abc?token=x');
  ok(e, 'wss://guac-ank.misli.com/guacamole/websocket-tunnel?token=x');
  ok(e, 'https://guac-ank.misli.com:443/x'); // default port normalises away
  no(e, 'http://guac-ank.misli.com/guacamole/'); // downgrade
  no(e, 'ws://guac-ank.misli.com/guacamole/websocket-tunnel');
  no(e, 'https://guac-ank.misli.com:8443/x'); // other port
  no(e, 'https://other.misli.com/');
  no(e, 'https://guac-ank.misli.com.evil.com/');
  no(e, 'https://guac-ank.misli.com@evil.com/');
  no(e, 'https://evil.com/?u=https://guac-ank.misli.com');
});

test('http Guacamole origin: http + ws', () => {
  const e = make();
  e.setGuacUrl('http://localhost:8080/guacamole');
  ok(e, 'http://localhost:8080/guacamole/api/tokens');
  ok(e, 'ws://localhost:8080/guacamole/websocket-tunnel');
  no(e, 'https://localhost:8080/');
  no(e, 'http://localhost:8081/');
  no(e, 'http://127.0.0.1:8080/'); // different host spelling = different origin
});

test('changing the Guacamole URL replaces the previous origin', () => {
  const e = make();
  e.setGuacUrl('https://a.example.com/guacamole');
  e.setGuacUrl('https://b.example.com/guacamole');
  no(e, 'https://a.example.com/x');
  ok(e, 'https://b.example.com/x');
  assert.strictEqual(e.getGuacHost(), 'b.example.com');
  e.clearGuacUrl();
  no(e, 'https://b.example.com/x');
  assert.strictEqual(e.getGuacHost(), null);
});

test('analytics and GitHub releases: main process + permit, exact URL', () => {
  const e = make();
  const ga = GA_COLLECT + '?measurement_id=G-X&api_secret=Y';
  no(e, ga, { fromMain: true }); // no permit yet
  assert.strictEqual(e.check(ga, { fromMain: true }).reason, 'no-permit');
  assert.strictEqual(e.grant(ga), true);
  no(e, ga); // renderer / webview / other session: permit not used...
  ok(e, ga, { fromMain: true }); // ...and still there for the real request
  assert.strictEqual(e.grant(RELEASES), true);
  ok(e, RELEASES, { fromMain: true });
  // not grantable at all
  for (const url of [
    'https://www.google-analytics.com/g/collect',
    'https://www.google-analytics.com/mp/collect/../x', // normalises to /mp/x
    'https://api.github.com/repos/emin100/guacamole-client/releases',
    'https://api.github.com/repos/hamitugur/guacamole-client/releases/latest', // another repo
    'https://github.com/emin100/guacamole-client',
    'https://example.com/',
    'not a url',
  ]) {
    assert.strictEqual(e.grant(url), false, url);
    no(e, url, { fromMain: true });
  }
});

test('permits are single-use', () => {
  const e = make();
  e.grant(RELEASES);
  ok(e, RELEASES, { fromMain: true });
  no(e, RELEASES, { fromMain: true });
  e.grant(RELEASES);
  e.grant(RELEASES);
  ok(e, RELEASES, { fromMain: true });
  ok(e, RELEASES, { fromMain: true });
  no(e, RELEASES, { fromMain: true });
});

test('permits match the exact URL, query included', () => {
  const e = make();
  const ga = GA_COLLECT + '?measurement_id=G-X&api_secret=Y';
  e.grant(ga);
  no(e, GA_COLLECT + '?measurement_id=G-OTHER&api_secret=Y', { fromMain: true });
  no(e, GA_COLLECT, { fromMain: true });
  ok(e, ga, { fromMain: true });
});

test('permits expire after at most 10 s, even if asked for longer', () => {
  let t = 1000;
  const e = createEgress({ releasesUrl: RELEASES, now: () => t });
  e.grant(RELEASES);
  t += PERMIT_MAX_MS - 1;
  ok(e, RELEASES, { fromMain: true });
  e.grant(RELEASES, 60000);
  t += PERMIT_MAX_MS;
  no(e, RELEASES, { fromMain: true });
  e.grant(RELEASES, 2000);
  t += 2000;
  no(e, RELEASES, { fromMain: true });
  assert.strictEqual(PERMIT_MAX_MS, 10000);
});

test('invalid URLs are blocked', () => {
  const e = make();
  assert.deepStrictEqual(e.check('not a url'), { allowed: false, reason: 'invalid-url' });
  assert.strictEqual(e.check('https://example.com/').reason, 'not-allowed');
});

test('blocked log keeps the last 100 hosts only, newest first, no path/query', () => {
  let t = 0;
  const e = createEgress({ releasesUrl: RELEASES, now: () => ++t });
  for (let i = 0; i < 105; i++) e.recordBlocked(`https://h${i}.example.com/secret/path?token=abc`);
  const list = e.getBlocked();
  assert.strictEqual(list.length, 100);
  assert.deepStrictEqual(list[0], { host: 'h104.example.com', time: 105 });
  assert.strictEqual(list[99].host, 'h5.example.com');
  assert.ok(list.every((x) => !/secret|token/.test(JSON.stringify(x))));
  assert.strictEqual(e.recordBlocked('garbage'), '(invalid url)');
});

test('parseGuacUrl validates and normalises', () => {
  assert.deepStrictEqual(parseGuacUrl(' https://guac-ank.misli.com/guacamole/ '), {
    origin: 'https://guac-ank.misli.com',
    host: 'guac-ank.misli.com',
    protocol: 'https:',
    baseUrl: 'https://guac-ank.misli.com/guacamole',
  });
  assert.strictEqual(parseGuacUrl('http://localhost:8080/guacamole?x=1#y').baseUrl, 'http://localhost:8080/guacamole');
  assert.throws(() => parseGuacUrl('ftp://x/'));
  assert.throws(() => parseGuacUrl('javascript:alert(1)'));
  assert.throws(() => parseGuacUrl('https://user:pw@x.com/'));
  assert.throws(() => parseGuacUrl('guac-ank.misli.com'));
});

test('githubReleasesUrl validates the repo', () => {
  assert.strictEqual(RELEASES, 'https://api.github.com/repos/emin100/guacamole-client/releases/latest');
  assert.throws(() => githubReleasesUrl('a/b/c'));
  assert.throws(() => githubReleasesUrl('../x'));
});
