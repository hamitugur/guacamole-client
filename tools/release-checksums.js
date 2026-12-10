'use strict';
// Forge postMake hook: writes SHA256SUMS for the .zip outputs of a make run
// and adds it to the artifacts publisher-github uploads. tools/install.sh
// checks the downloaded zip against this file. No network access.
//
// The release gets one SHA256SUMS, so the file lists every zip of the run
// (e.g. arm64 and x64 built together with --arch=arm64,x64). A copy is
// written next to each zip, but only one copy is added to the artifacts:
// publisher-github would otherwise try to upload the same asset name twice.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SUMS_NAME = 'SHA256SUMS';

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

async function addChecksums(makeResults) {
  const zips = [];
  for (const result of makeResults) {
    for (const artifact of result.artifacts) {
      if (path.extname(artifact).toLowerCase() === '.zip') zips.push({result, file: artifact});
    }
  }
  if (zips.length === 0) return makeResults;

  const names = new Set();
  const lines = [];
  for (const {file} of zips) {
    const name = path.basename(file);
    // shasum -c matches lines by file name; two zips with one name would be ambiguous.
    if (names.has(name)) throw new Error(`SHA256SUMS: duplicate zip name ${name}`);
    names.add(name);
    lines.push(`${await sha256File(file)}  ${name}`);
  }
  lines.sort((a, b) => a.slice(66).localeCompare(b.slice(66)));
  const content = lines.join('\n') + '\n';

  let added = false;
  const written = new Set();
  for (const {result, file} of zips) {
    const sumsPath = path.join(path.dirname(file), SUMS_NAME);
    if (written.has(sumsPath)) continue;
    written.add(sumsPath);
    fs.writeFileSync(sumsPath, content);
    if (!added) {
      // Drop a stale SHA256SUMS a maker might already list, then add ours once.
      result.artifacts = result.artifacts.filter((a) => path.basename(a) !== SUMS_NAME);
      result.artifacts.push(sumsPath);
      added = true;
    }
  }
  for (const result of makeResults) {
    if (result === zips[0].result) continue;
    result.artifacts = result.artifacts.filter((a) => path.basename(a) !== SUMS_NAME);
  }
  return makeResults;
}

module.exports = {addChecksums, sha256File, SUMS_NAME};
