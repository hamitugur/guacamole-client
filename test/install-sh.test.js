// tools/install.sh against a fake GitHub on 127.0.0.1. Never touches the real
// /Applications or the network: GUAC_APPS_DIR is a temp folder, the API and
// download bases point at the local server (the script refuses any other
// plain-http host), and codesign / xattr / pgrep / id / uname are fakes on PATH.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {spawn, execFileSync} = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'tools', 'install.sh');
const REPO = 'emin100/guacamole-client';
const APP = 'guacamole-client.app';
const darwin = process.platform === 'darwin';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guac-install-test-'));
const fakeBin = path.join(root, 'bin');
const logFile = path.join(root, 'calls.log');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function plist(version) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>guacamole-client</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>
`;
}

function writeApp(dir, version, marker) {
  const app = path.join(dir, APP);
  fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), {recursive: true});
  fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), plist(version));
  fs.writeFileSync(path.join(app, 'Contents', 'MacOS', 'guacamole-client'), marker);
  return app;
}

let zipCount = 0;
// Like a real Electron bundle: framework symlinks that stay inside the app,
// and (to check the chmod) a group/other-writable file.
function makeZip(version, marker = `new ${version}`, {extraLink} = {}) {
  const dir = path.join(root, `zip-${zipCount++}`);
  fs.mkdirSync(dir);
  const app = writeApp(dir, version, marker);
  const fw = path.join(app, 'Contents', 'Frameworks', 'X.framework');
  fs.mkdirSync(path.join(fw, 'Versions', 'A'), {recursive: true});
  fs.writeFileSync(path.join(fw, 'Versions', 'A', 'X'), 'framework');
  fs.symlinkSync('A', path.join(fw, 'Versions', 'Current'));
  fs.symlinkSync('Versions/Current/X', path.join(fw, 'X'));
  fs.chmodSync(path.join(fw, 'Versions', 'A', 'X'), 0o777);
  if (extraLink) fs.symlinkSync(extraLink, path.join(app, 'Contents', 'evil'));
  execFileSync('zip', ['-qry', 'out.zip', APP], {cwd: dir});
  return fs.readFileSync(path.join(dir, 'out.zip'));
}

function marker(appsDir, name = APP) {
  return fs.readFileSync(path.join(appsDir, name, 'Contents', 'MacOS', 'guacamole-client'), 'utf8');
}

function writeFake(name, body) {
  const p = path.join(fakeBin, name);
  fs.writeFileSync(p, `#!/bin/bash\n${body}\n`);
  fs.chmodSync(p, 0o755);
}

// --- fake GitHub -----------------------------------------------------------

let routes = new Map();
let requests = [];
const server = http.createServer((req, res) => {
  requests.push(req.url);
  const route = routes.get(req.url);
  if (!route) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  if (route.truncate) {
    // Announce the full length, send half, then drop the connection.
    res.writeHead(200, {'Content-Length': route.body.length});
    res.write(route.body.subarray(0, Math.floor(route.body.length / 2)));
    setTimeout(() => res.socket.destroy(), 20);
    return;
  }
  res.writeHead(route.status || 200);
  res.end(route.body);
});
let base;

function zipName(version, arch = 'arm64') {
  return `guacamole-client-darwin-${arch}-${version}.zip`;
}

// Publishes a release; returns the paths so tests can break individual files.
function release(tag, {zip, sums, arch = 'arm64', latest = true} = {}) {
  const version = tag.slice(1);
  const name = zipName(version, arch);
  zip = zip || makeZip(version);
  const sumsBody = sums !== undefined ? sums : `${sha256(zip)}  ${name}\n${'0'.repeat(64)}  other.zip\n`;
  const dl = `/dl/${REPO}/releases/download/${tag}`;
  routes.set(`${dl}/${name}`, {body: zip});
  routes.set(`${dl}/SHA256SUMS`, {body: Buffer.from(sumsBody)});
  if (latest) {
    routes.set(`/api/repos/${REPO}/releases/latest`, {body: JSON.stringify({tag_name: tag, name: tag, assets: []}, null, 2)});
  }
  return {zipPath: `${dl}/${name}`, sumsPath: `${dl}/SHA256SUMS`, zip};
}

// --- running the script ----------------------------------------------------

let caseCount = 0;
function newCase({oldVersion = '1.0.0', oldBak = false} = {}) {
  const dir = path.join(root, `case-${caseCount++}`);
  const appsDir = path.join(dir, 'Applications');
  const tmpDir = path.join(dir, 'tmp');
  fs.mkdirSync(appsDir, {recursive: true});
  fs.mkdirSync(tmpDir);
  if (oldVersion) writeApp(appsDir, oldVersion, `old ${oldVersion}`);
  if (oldBak) {
    const bakDir = path.join(dir, 'bak');
    fs.mkdirSync(bakDir);
    writeApp(bakDir, '0.9.0', 'older bak');
    fs.renameSync(path.join(bakDir, APP), path.join(appsDir, `${APP}.bak`));
  }
  return {appsDir, tmpDir};
}

function run(c, args = [], extraEnv = {}) {
  // Never let a test fall back to the real /Applications.
  assert.ok(c.appsDir.startsWith(root + path.sep), c.appsDir);
  fs.writeFileSync(logFile, '');
  requests = [];
  const env = {
    PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: c.tmpDir, // no ~/.curlrc
    TMPDIR: c.tmpDir,
    NO_PROXY: '*',
    GUAC_APPS_DIR: c.appsDir,
    GUAC_API_BASE: `${base}/api`,
    GUAC_DOWNLOAD_BASE: `${base}/dl`,
    FAKE_LOG: logFile,
    ...extraEnv,
  };
  return new Promise((resolve) => {
    const child = spawn('/bin/bash', [SCRIPT, ...args], {env});
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({code, stdout, stderr, calls: fs.readFileSync(logFile, 'utf8')}));
  });
}

function listing(dir) {
  return fs.readdirSync(dir).sort();
}

function assertUntouched(c, r, {bak = false} = {}) {
  assert.notStrictEqual(r.code, 0, r.stdout + r.stderr);
  assert.strictEqual(marker(c.appsDir), 'old 1.0.0');
  assert.deepStrictEqual(listing(c.appsDir), bak ? [APP, `${APP}.bak`] : [APP]);
  assert.deepStrictEqual(listing(c.tmpDir), [], 'temp folder cleaned up');
  assert.doesNotMatch(r.calls, /codesign/, 'nothing signed');
}

test.before(async () => {
  fs.mkdirSync(fakeBin);
  writeFake('codesign', 'echo "codesign $*" >> "$FAKE_LOG"');
  writeFake('xattr', 'echo "xattr $*" >> "$FAKE_LOG"');
  writeFake('pgrep', 'echo "pgrep $*" >> "$FAKE_LOG"\n[[ "${FAKE_RUNNING:-0}" == 1 ]]');
  // FAKE_MV_FAIL_TO: fail the move of the staged app into that path.
  // FAKE_MV_FAIL_FROM: fail a move whose source is that path.
  // FAKE_MV_INT_FROM: do the move, then SIGINT the installer (a Ctrl-C right
  // after that rename, before the script's next line).
  writeFake('mv', [
    'if [[ -n "${FAKE_MV_FAIL_TO:-}" && "${@: -1}" == "$FAKE_MV_FAIL_TO" && "$1" == */.guacamole-client.* ]]; then',
    '  echo "mv: simulated failure" >&2; exit 1',
    'fi',
    'if [[ -n "${FAKE_MV_FAIL_FROM:-}" && "$1" == "$FAKE_MV_FAIL_FROM" ]]; then',
    '  echo "mv: simulated failure" >&2; exit 1',
    'fi',
    '/bin/mv "$@"; s=$?',
    'if [[ -n "${FAKE_MV_INT_FROM:-}" && "$1" == "$FAKE_MV_INT_FROM" ]]; then kill -INT "$PPID"; fi',
    'exit $s',
  ].join('\n'));
  writeFake('id','if [[ "$1" == "-u" && -n "${FAKE_UID:-}" ]]; then echo "$FAKE_UID"; else exec /usr/bin/id "$@"; fi');
  writeFake('uname', [
    'case "$1" in',
    '  -s) echo "${FAKE_UNAME_S:-Darwin}" ;;',
    '  -m) echo "${FAKE_UNAME_M:-arm64}" ;;',
    '  *) exec /usr/bin/uname "$@" ;;',
    'esac',
  ].join('\n'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server.close();
  fs.rmSync(root, {recursive: true, force: true});
});

test.beforeEach(() => {
  routes = new Map();
});

const opts = {skip: darwin ? false : 'install.sh is macOS-only (PlistBuddy, zip)'};

test('correct checksum: installs the latest release, keeps the old app as .bak', opts, async () => {
  release('v2.0.0');
  const c = newCase({oldBak: true});
  const r = await run(c);
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
  assert.strictEqual(marker(c.appsDir), 'new 2.0.0');
  assert.strictEqual(marker(c.appsDir, `${APP}.bak`), 'old 1.0.0', 'previous .bak replaced by the old app');
  assert.deepStrictEqual(listing(c.appsDir), [APP, `${APP}.bak`]);
  assert.deepStrictEqual(listing(c.tmpDir), [], 'temp folder cleaned up');
  assert.match(r.stdout, /Installed guacamole-client 2\.0\.0/);
  assert.match(r.stdout, /\.app\.bak/);
  // Signed and de-quarantined in the temp folder, never in the target folder.
  assert.match(r.calls, /^xattr -cr .*\/tmp\/guacamole-install\.[^/]+\/extract\/guacamole-client\.app$/m);
  assert.match(r.calls, /^codesign --force --deep --sign - .*\/tmp\/guacamole-install\.[^/]+\/extract\/guacamole-client\.app$/m);
  assert.match(r.calls, /^pgrep -f /m);
  assert.ok(requests.includes(`/api/repos/${REPO}/releases/latest`));
  const fw = path.join(c.appsDir, APP, 'Contents', 'Frameworks', 'X.framework');
  assert.strictEqual(fs.readlinkSync(path.join(fw, 'Versions', 'Current')), 'A', 'internal symlinks kept');
  assert.strictEqual(fs.statSync(path.join(fw, 'Versions', 'A', 'X')).mode & 0o022, 0, 'no group/other write');
});

test('leftover .bak without an app (interrupted earlier run): kept, new app installed', opts, async () => {
  release('v2.0.0');
  const c = newCase({oldVersion: null, oldBak: true});
  const r = await run(c);
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
  assert.strictEqual(marker(c.appsDir), 'new 2.0.0');
  assert.strictEqual(marker(c.appsDir, `${APP}.bak`), 'older bak');
  assert.deepStrictEqual(listing(c.appsDir), [APP, `${APP}.bak`]);
});

test('moving the new app in fails: old app and old .bak are restored', opts, async () => {
  release('v2.0.0');
  const c = newCase({oldBak: true});
  const dest = path.join(fs.realpathSync(c.appsDir), APP);
  const r = await run(c, [], {FAKE_MV_FAIL_TO: dest});
  assert.notStrictEqual(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /simulated failure/);
  assert.match(r.stderr, /Restored the previous app/);
  assert.strictEqual(marker(c.appsDir), 'old 1.0.0');
  assert.strictEqual(marker(c.appsDir, `${APP}.bak`), 'older bak');
  assert.deepStrictEqual(listing(c.appsDir), [APP, `${APP}.bak`], 'staging folder removed');
  assert.deepStrictEqual(listing(c.tmpDir), []);
});

test('Ctrl-C right after the earlier .bak is set aside (no app): .bak put back', opts, async () => {
  release('v2.0.0');
  const c = newCase({oldVersion: null, oldBak: true});
  const bak = path.join(fs.realpathSync(c.appsDir), `${APP}.bak`);
  const r = await run(c, [], {FAKE_MV_INT_FROM: bak});
  assert.strictEqual(r.code, 130, r.stdout + r.stderr);
  assert.strictEqual(marker(c.appsDir, `${APP}.bak`), 'older bak');
  assert.deepStrictEqual(listing(c.appsDir), [`${APP}.bak`], 'staging folder removed');
  assert.deepStrictEqual(listing(c.tmpDir), []);
});

test('Ctrl-C right after the old app is moved aside: old app and .bak put back', opts, async () => {
  release('v2.0.0');
  const c = newCase({oldBak: true});
  const dest = path.join(fs.realpathSync(c.appsDir), APP);
  const r = await run(c, [], {FAKE_MV_INT_FROM: dest});
  assert.strictEqual(r.code, 130, r.stdout + r.stderr);
  assert.match(r.stderr, /Restored the previous app/);
  assert.strictEqual(marker(c.appsDir), 'old 1.0.0');
  assert.strictEqual(marker(c.appsDir, `${APP}.bak`), 'older bak');
  assert.deepStrictEqual(listing(c.appsDir), [APP, `${APP}.bak`]);
});

test('moving the old app aside fails: nothing changes', opts, async () => {
  release('v2.0.0');
  const c = newCase({oldBak: true});
  const dest = path.join(fs.realpathSync(c.appsDir), APP);
  const r = await run(c, [], {FAKE_MV_FAIL_FROM: dest});
  assert.notStrictEqual(r.code, 0);
  assert.match(r.stderr, /could not move .* aside/);
  assert.strictEqual(marker(c.appsDir), 'old 1.0.0');
  assert.strictEqual(marker(c.appsDir, `${APP}.bak`), 'older bak');
  assert.deepStrictEqual(listing(c.appsDir), [APP, `${APP}.bak`]);
});

test('symlink to a parent folder (..) in the bundle: refused', opts, async () => {
  release('v2.0.0', {zip: makeZip('2.0.0', 'new 2.0.0', {extraLink: '..'})});
  const c = newCase();
  const r = await run(c);
  assertUntouched(c, r);
  assert.match(r.stderr, /parent folder/);
});

test('symlink to a missing file just outside the bundle: refused', opts, async () => {
  release('v2.0.0', {zip: makeZip('2.0.0', 'new 2.0.0', {extraLink: '../../outside'})});
  const c = newCase();
  const r = await run(c);
  assertUntouched(c, r);
  assert.match(r.stderr, /outside the app bundle/);
});

test('symlink target ending in a newline: refused', opts, async () => {
  release('v2.0.0', {zip: makeZip('2.0.0', 'new 2.0.0', {extraLink: '../../\n'})});
  const c = newCase();
  const r = await run(c);
  assertUntouched(c, r);
  assert.match(r.stderr, /newline in a path|could not unzip/);
});

test('symlink pointing outside the bundle: refused before signing', opts, async () => {
  release('v2.0.0', {zip: makeZip('2.0.0', 'new 2.0.0', {extraLink: '../../../../etc'})});
  const c = newCase();
  const r = await run(c);
  assertUntouched(c, r);
  assert.doesNotMatch(r.calls, /xattr/);
  assert.match(r.stderr, /symlink/);
});

test('absolute symlink in the bundle: refused', opts, async () => {
  release('v2.0.0', {zip: makeZip('2.0.0', 'new 2.0.0', {extraLink: '/etc'})});
  const c = newCase();
  const r = await run(c);
  assertUntouched(c, r);
  // Apple's unzip may already refuse to create it ("symlink error"); either
  // way the install stops before anything is changed.
  assert.match(r.stderr, /absolute symlink|could not unzip/);
});

test('fresh install: no previous app, no .bak', opts, async () => {
  release('v2.0.0');
  const c = newCase({oldVersion: null});
  const r = await run(c);
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
  assert.deepStrictEqual(listing(c.appsDir), [APP]);
  assert.doesNotMatch(r.stdout, /\.bak/);
});

test('wrong checksum: nothing changes', opts, async () => {
  release('v2.0.0', {sums: `${'a'.repeat(64)}  ${zipName('2.0.0')}\n`});
  const c = newCase();
  const r = await run(c);
  assertUntouched(c, r);
  assert.match(r.stderr, /checksum mismatch/);
});

test('zip not listed in SHA256SUMS: nothing changes', opts, async () => {
  release('v2.0.0', {sums: `${'a'.repeat(64)}  ${zipName('2.0.0', 'x64')}\n`});
  const c = newCase({oldBak: true});
  const r = await run(c);
  assertUntouched(c, r, {bak: true});
  assert.strictEqual(marker(c.appsDir, `${APP}.bak`), 'older bak', 'old .bak kept');
  assert.match(r.stderr, /not listed in SHA256SUMS/);
});

test('zip listed twice in SHA256SUMS: nothing changes', opts, async () => {
  const zip = makeZip('2.0.0');
  release('v2.0.0', {zip, sums: `${sha256(zip)}  ${zipName('2.0.0')}\n${sha256(zip)}  ${zipName('2.0.0')}\n`});
  const c = newCase();
  assertUntouched(c, await run(c));
});

test('zip 404: old app stays', opts, async () => {
  const rel = release('v2.0.0');
  routes.delete(rel.zipPath);
  const c = newCase();
  const r = await run(c);
  assertUntouched(c, r);
  assert.match(r.stderr, /download failed/);
});

test('SHA256SUMS 404: old app stays', opts, async () => {
  const rel = release('v2.0.0');
  routes.delete(rel.sumsPath);
  const c = newCase();
  const r = await run(c);
  assertUntouched(c, r);
  assert.match(r.stderr, /SHA256SUMS/);
});

test('download cut off halfway: old app stays', opts, async () => {
  const rel = release('v2.0.0');
  routes.get(rel.zipPath).truncate = true;
  const c = newCase();
  const r = await run(c);
  assertUntouched(c, r);
  assert.match(r.stderr, /download failed/);
});

test('app version does not match the tag: nothing changes', opts, async () => {
  release('v2.0.0', {zip: makeZip('9.9.9')});
  const c = newCase();
  const r = await run(c);
  assertUntouched(c, r);
  assert.match(r.stderr, /does not match release v2\.0\.0/);
});

test('app running: stops before touching anything', opts, async () => {
  release('v2.0.0');
  const c = newCase();
  const r = await run(c, [], {FAKE_RUNNING: '1'});
  assert.notStrictEqual(r.code, 0);
  assert.strictEqual(marker(c.appsDir), 'old 1.0.0');
  assert.deepStrictEqual(listing(c.appsDir), [APP]);
  assert.deepStrictEqual(listing(c.tmpDir), []);
  assert.match(r.stderr, /Quit the app first/);
});

test('run as root: stops without any request', opts, async () => {
  release('v2.0.0');
  const c = newCase();
  const r = await run(c, [], {FAKE_UID: '0'});
  assert.notStrictEqual(r.code, 0);
  assert.match(r.stderr, /sudo/);
  assert.deepStrictEqual(requests, []);
  assert.strictEqual(marker(c.appsDir), 'old 1.0.0');
  assert.deepStrictEqual(listing(c.tmpDir), []);
});

test('version argument: installs that tag, never asks for latest', opts, async () => {
  release('v2.0.0');
  release('v1.5.0', {latest: false});
  const c = newCase();
  const r = await run(c, ['v1.5.0']);
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
  assert.strictEqual(marker(c.appsDir), 'new 1.5.0');
  assert.ok(!requests.some((u) => u.includes('latest')), requests.join(' '));
  assert.ok(requests.includes(`/dl/${REPO}/releases/download/v1.5.0/${zipName('1.5.0')}`));
});

test('version argument without the leading v', opts, async () => {
  release('v1.5.0', {latest: false});
  const c = newCase();
  const r = await run(c, ['1.5.0']);
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
  assert.strictEqual(marker(c.appsDir), 'new 1.5.0');
});

test('malformed version argument: no request', opts, async () => {
  const c = newCase();
  const r = await run(c, ['v1.0/../../x']);
  assert.notStrictEqual(r.code, 0);
  assert.match(r.stderr, /not a release tag/);
  assert.deepStrictEqual(requests, []);
});

test('Intel Mac downloads the x64 zip', opts, async () => {
  release('v2.0.0', {arch: 'x64'});
  const c = newCase();
  const r = await run(c, [], {FAKE_UNAME_M: 'x86_64'});
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
  assert.ok(requests.includes(`/dl/${REPO}/releases/download/v2.0.0/${zipName('2.0.0', 'x64')}`));
});

test('GUAC_REPO selects another repository', opts, async () => {
  const zip = makeZip('2.0.0');
  const dl = '/dl/someone/guac-fork/releases/download/v2.0.0';
  routes.set('/api/repos/someone/guac-fork/releases/latest', {body: '{"tag_name":"v2.0.0"}'});
  routes.set(`${dl}/${zipName('2.0.0')}`, {body: zip});
  routes.set(`${dl}/SHA256SUMS`, {body: Buffer.from(`${sha256(zip)}  ${zipName('2.0.0')}\n`)});
  const c = newCase();
  const r = await run(c, [], {GUAC_REPO: 'someone/guac-fork'});
  assert.strictEqual(r.code, 0, r.stdout + r.stderr);
  assert.strictEqual(marker(c.appsDir), 'new 2.0.0');
});

test('non-loopback plain-http base is refused before any request', opts, async () => {
  const c = newCase();
  const r = await run(c, [], {GUAC_API_BASE: 'http://example.com'});
  assert.notStrictEqual(r.code, 0);
  assert.match(r.stderr, /must both be https/);
  assert.deepStrictEqual(requests, []);
});

test('target folder not writable: explains and stops', {skip: opts.skip || (process.getuid() === 0 && 'root can write anywhere')}, async () => {
  release('v2.0.0');
  const c = newCase();
  fs.chmodSync(c.appsDir, 0o555);
  try {
    const r = await run(c);
    assert.notStrictEqual(r.code, 0);
    assert.match(r.stderr, /not writable/);
    assert.deepStrictEqual(requests, []);
    assert.strictEqual(marker(c.appsDir), 'old 1.0.0');
  } finally {
    fs.chmodSync(c.appsDir, 0o755);
  }
});

test('non-macOS: prints a note and exits without changes', async () => {
  const c = newCase();
  const r = await run(c, [], {FAKE_UNAME_S: 'Linux'});
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /non-macOS/);
  assert.deepStrictEqual(requests, []);
  assert.strictEqual(marker(c.appsDir), 'old 1.0.0');
});
