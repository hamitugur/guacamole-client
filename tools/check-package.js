#!/usr/bin/env node
/**
 * tools/check-package.js — checks what a packaged build ships. Read-only.
 *
 * Run after `npm run make` (or `npm run package`):
 *   node tools/check-package.js            # looks under ./out
 *   node tools/check-package.js <outDir>   # another output folder
 *   node tools/check-package.js --list     # also print every file in app.asar
 *
 * For every resources/app.asar found under the output folder (inside a macOS
 * .app this is Contents/Resources/app.asar) it reads the asar header (no
 * extraction, no dependencies) and fails when:
 *   - the app is not packed into app.asar (a plain resources/app folder),
 *   - a forbidden path is inside: test/, test-artifacts/, .claude/,
 *     CLAUDE.local.md, PLAN-*.md, tools/, docs/, out/, .git/, .env*,
 *     forge.config.js, client_id.json, .gitignore, playwright-core or any
 *     devDependency from package.json,
 *   - main.js, preload.js, renderer.js, index.html, styles.css or package.json
 *     is missing.
 * It does not check the Electron fuses of the packaged binary.
 * Files in app.asar.unpacked are checked with the same rules.
 * Exit code 0 = all good, 1 = a problem was found, 2 = nothing to check.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const listAll = args.includes('--list');
const outDir = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(ROOT, 'out'));

const REQUIRED = ['main.js', 'preload.js', 'renderer.js', 'index.html', 'styles.css', 'package.json'];

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const devDeps = Object.keys(pkg.devDependencies || {});
if (!devDeps.includes('playwright-core')) devDeps.push('playwright-core');

// Top-level paths that must never ship (relative to the app root).
const FORBIDDEN_TOP = [
  [/^test(\/|$)/, 'test/'],
  [/^test-artifacts(\/|$)/, 'test-artifacts/'],
  [/^\.claude(\/|$)/, '.claude/'],
  [/^CLAUDE\.local\.md$/, 'CLAUDE.local.md'],
  [/^PLAN-[^/]*\.md$/, 'PLAN-*.md'],
  [/^tools(\/|$)/, 'tools/'],
  [/^docs(\/|$)/, 'docs/'],
  [/^out(\/|$)/, 'out/'],
  [/^\.git(\/|$)/, '.git/'],
  [/^\.env/, '.env'],
  [/^forge\.config\.js$/, 'forge.config.js'],
  [/^client_id\.json$/, 'client_id.json'],
  [/^\.gitignore$/, '.gitignore'],
];

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// devDependencies anywhere in a node_modules tree (also nested copies).
const FORBIDDEN_DEPS = devDeps.map((name) => [
  new RegExp(`(^|/)node_modules/${escapeRe(name)}(/|$)`),
  `devDependency ${name}`,
]);

/** Find resources/app.asar (and resources/app folders) under dir. */
function findTargets(dir, found = {asars: [], plainApps: []}) {
  let entries;
  try {
    entries = fs.readdirSync(dir, {withFileTypes: true});
  } catch (e) {
    return found;
  }
  const isResources = /^resources$/i.test(path.basename(dir));
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (isResources && ent.name === 'app.asar' && ent.isFile()) found.asars.push(full);
    else if (isResources && ent.name === 'app' && ent.isDirectory()) found.plainApps.push(full);
    else if (ent.isDirectory() && !ent.isSymbolicLink() && !ent.name.endsWith('.asar.unpacked')) {
      findTargets(full, found);
    }
  }
  return found;
}

/**
 * Read the asar header: [uint32 4][uint32 headerPickleSize] then a pickle
 * [uint32 payloadSize][int32 jsonLength][json...].
 */
function readAsarHeader(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const sizeBuf = Buffer.alloc(8);
    if (fs.readSync(fd, sizeBuf, 0, 8, 0) !== 8) throw new Error('file too short');
    const headerPickleSize = sizeBuf.readUInt32LE(4);
    const headerBuf = Buffer.alloc(headerPickleSize);
    if (fs.readSync(fd, headerBuf, 0, headerPickleSize, 8) !== headerPickleSize) {
      throw new Error('truncated header');
    }
    const jsonLength = headerBuf.readInt32LE(4);
    return JSON.parse(headerBuf.toString('utf8', 8, 8 + jsonLength));
  } finally {
    fs.closeSync(fd);
  }
}

/** Flatten the header into [{path, unpacked}] for files and links. */
function flatten(node, prefix = '', out = []) {
  for (const [name, child] of Object.entries(node.files || {})) {
    const p = prefix ? `${prefix}/${name}` : name;
    if (child.files) {
      out.push({path: p, dir: true, unpacked: !!child.unpacked});
      flatten(child, p, out);
    } else {
      out.push({path: p, dir: false, unpacked: !!child.unpacked});
    }
  }
  return out;
}

/** Paths of the real files in app.asar.unpacked (relative), if any. */
function listUnpacked(dir, prefix = '', out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, {withFileTypes: true});
  } catch (e) {
    return out;
  }
  for (const ent of entries) {
    const p = prefix ? `${prefix}/${ent.name}` : ent.name;
    out.push(p);
    if (ent.isDirectory() && !ent.isSymbolicLink()) listUnpacked(path.join(dir, ent.name), p, out);
  }
  return out;
}

/** Path relative to the output folder (keeps the folder name), for display. */
function shown(p) {
  return path.join(path.basename(outDir), path.relative(outDir, p));
}

function violations(paths) {
  const hits = new Map(); // rule label -> first offending path
  for (const p of paths) {
    for (const [re, label] of [...FORBIDDEN_TOP, ...FORBIDDEN_DEPS]) {
      if (re.test(p) && !hits.has(label)) hits.set(label, p);
    }
  }
  return hits;
}

function checkAsar(asarFile) {
  console.log(`\n== ${shown(asarFile)}`);
  let entries;
  try {
    entries = flatten(readAsarHeader(asarFile));
  } catch (e) {
    console.log(`  FAIL could not read asar header: ${e.message}`);
    return false;
  }
  const files = entries.filter((e) => !e.dir);
  const unpackedDir = `${asarFile}.unpacked`;
  const unpacked = listUnpacked(unpackedDir);

  const top = [...new Set(entries.map((e) => e.path.split('/')[0]))].sort();
  console.log(`  ${files.length} files; top level: ${top.join(', ')}`);
  if (unpacked.length) console.log(`  app.asar.unpacked: ${unpacked.length} entries`);
  if (listAll) {
    for (const f of files) console.log(`    ${f.path}${f.unpacked ? '  (unpacked)' : ''}`);
    for (const u of unpacked) console.log(`    [unpacked] ${u}`);
  }

  let ok = true;
  const hits = violations([...entries.map((e) => e.path), ...unpacked]);
  for (const [label, p] of hits) {
    console.log(`  FAIL forbidden: ${label}  (${p})`);
    ok = false;
  }
  const filePaths = new Set(files.map((f) => f.path));
  for (const req of REQUIRED) {
    if (filePaths.has(req)) console.log(`  ok   ${req}`);
    else {
      console.log(`  FAIL missing: ${req}`);
      ok = false;
    }
  }
  if (!hits.size) console.log(`  ok   no forbidden paths (checked ${FORBIDDEN_TOP.length} paths, ${devDeps.length} devDependencies)`);
  return ok;
}

function main() {
  if (!fs.existsSync(outDir)) {
    console.log(`No output folder: ${outDir}. Run \`npm run make\` first.`);
    process.exit(2);
  }
  const {asars, plainApps} = findTargets(outDir);
  let ok = true;
  for (const dir of plainApps) {
    console.log(`FAIL not packed into app.asar: ${shown(dir)}`);
    ok = false;
  }
  if (!asars.length) {
    console.log(`No resources/app.asar found under ${outDir}.`);
    process.exit(plainApps.length ? 1 : 2);
  }
  for (const a of asars) ok = checkAsar(a) && ok;
  console.log(ok ? '\nPACKAGE OK' : '\nPACKAGE CHECK FAILED');
  process.exit(ok ? 0 : 1);
}

main();
