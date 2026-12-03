/**
 * update-check.js — pure helpers for the weekly "new version available"
 * notice. No Electron dependency, unit-tested in test/update-check.test.js.
 */
'use strict';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** 'v1.2.3', '1.2.3', '1.2.3-beta.1' -> { nums: [1,2,3], pre } ; null if malformed. */
function parseVersion(s) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(s == null ? '' : s).trim());
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || null };
}

/**
 * Is the release `latestTag` newer than the running `currentVersion`?
 * Only stable releases are announced: a pre-release tag is never "newer".
 * A stable release with the same numbers as a running pre-release is newer.
 * Malformed input -> false (never nag on garbage).
 */
function isNewer(latestTag, currentVersion) {
  const a = parseVersion(latestTag);
  const b = parseVersion(currentVersion);
  if (!a || !b || a.pre) return false;
  for (let i = 0; i < 3; i++) {
    if (a.nums[i] !== b.nums[i]) return a.nums[i] > b.nums[i];
  }
  return !!b.pre;
}

/** Check again when the last successful check is missing, in the future, or >= 7 days old. */
function shouldCheck(lastCheck, now, intervalMs = WEEK_MS) {
  if (typeof lastCheck !== 'number' || !Number.isFinite(lastCheck)) return true;
  if (lastCheck > now) return true; // clock went backwards
  return now - lastCheck >= intervalMs;
}

/** Only https://github.com/... may be opened from the update notice. */
function isSafeReleaseUrl(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' && u.hostname === 'github.com' && !u.username && !u.password;
  } catch (e) {
    return false;
  }
}

module.exports = { parseVersion, isNewer, shouldCheck, isSafeReleaseUrl, WEEK_MS };
