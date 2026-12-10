const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {addChecksums} = require('../tools/release-checksums.js');

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'guac-sums-test-'));
}

function file(dir, name, content) {
  fs.mkdirSync(dir, {recursive: true});
  const p = path.join(dir, name);
  fs.writeFileSync(p, content);
  return p;
}

function sha(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function result(artifacts, arch = 'arm64', platform = 'darwin') {
  return {artifacts, arch, platform, packageJSON: {version: '2.0.0'}};
}

test('postMake writes SHA256SUMS next to the zip and adds it to the artifacts', async () => {
  const root = tmp();
  try {
    const dir = path.join(root, 'zip', 'darwin', 'arm64');
    const zip = file(dir, 'guacamole-client-darwin-arm64-2.0.0.zip', 'zip bytes');
    const results = await addChecksums([result([zip])]);
    const sums = path.join(dir, 'SHA256SUMS');
    assert.strictEqual(fs.readFileSync(sums, 'utf8'), `${sha('zip bytes')}  guacamole-client-darwin-arm64-2.0.0.zip\n`);
    assert.deepStrictEqual(results[0].artifacts, [zip, sums]);
    if (process.platform === 'darwin') {
      // Same format shasum -c reads.
      const out = execFileSync('shasum', ['-a', '256', '-c', 'SHA256SUMS'], {cwd: dir, encoding: 'utf8'});
      assert.match(out, /guacamole-client-darwin-arm64-2\.0\.0\.zip: OK/);
    }
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('several arches: one file listing every zip, uploaded once', async () => {
  const root = tmp();
  try {
    const arm = file(path.join(root, 'arm64'), 'guacamole-client-darwin-arm64-2.0.0.zip', 'arm');
    const x64 = file(path.join(root, 'x64'), 'guacamole-client-darwin-x64-2.0.0.zip', 'intel');
    const results = await addChecksums([result([arm]), result([x64], 'x64')]);
    const expected =
      `${sha('arm')}  guacamole-client-darwin-arm64-2.0.0.zip\n` +
      `${sha('intel')}  guacamole-client-darwin-x64-2.0.0.zip\n`;
    assert.strictEqual(fs.readFileSync(path.join(root, 'arm64', 'SHA256SUMS'), 'utf8'), expected);
    assert.strictEqual(fs.readFileSync(path.join(root, 'x64', 'SHA256SUMS'), 'utf8'), expected);
    const all = results.flatMap((r) => r.artifacts);
    assert.strictEqual(all.filter((a) => path.basename(a) === 'SHA256SUMS').length, 1);
    assert.ok(all.includes(arm) && all.includes(x64));
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('non-zip outputs are left alone; no zip means no SHA256SUMS', async () => {
  const root = tmp();
  try {
    const deb = file(path.join(root, 'deb'), 'guacamole-client_2.0.0_amd64.deb', 'deb');
    const results = await addChecksums([result([deb], 'x64', 'linux')]);
    assert.deepStrictEqual(results[0].artifacts, [deb]);
    assert.ok(!fs.existsSync(path.join(root, 'deb', 'SHA256SUMS')));
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('duplicate zip names are an error', async () => {
  const root = tmp();
  try {
    const a = file(path.join(root, 'a'), 'same.zip', 'a');
    const b = file(path.join(root, 'b'), 'same.zip', 'b');
    await assert.rejects(addChecksums([result([a]), result([b])]), /duplicate zip name/);
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('forge.config.js wires the hook as postMake', async () => {
  const config = require('../forge.config.js');
  assert.strictEqual(typeof config.hooks.postMake, 'function');
  const root = tmp();
  try {
    const zip = file(root, 'x.zip', 'x');
    const results = await config.hooks.postMake(config, [result([zip])]);
    assert.deepStrictEqual(results[0].artifacts, [zip, path.join(root, 'SHA256SUMS')]);
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});
