'use strict';

/**
 * Pure helpers for the in-app updater. No Electron / fs dependencies so the
 * version and manifest rules can be unit-tested directly with node:test.
 */

function normalizeVersion(value) {
  const text = String(value === undefined || value === null ? '' : value).trim().replace(/^v/i, '');
  const match = text.match(/^(\d+)\.(\d+)\.(\d+)(?:[-+]([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] || '',
  };
}

/**
 * Compare two dotted versions. Returns 1 when a > b, -1 when a < b, 0 when equal.
 * Unparseable values sort below valid versions.
 */
function compareVersions(a, b) {
  const left = normalizeVersion(a);
  const right = normalizeVersion(b);
  if (!left && !right) return 0;
  if (!left) return -1;
  if (!right) return 1;
  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] !== right.core[i]) return left.core[i] > right.core[i] ? 1 : -1;
  }
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  return left.pre > right.pre ? 1 : -1;
}

function isNewerVersion(latest, current) {
  return compareVersions(latest, current) > 0;
}

/**
 * Accept "owner/repo", "https://github.com/owner/repo" or the git clone form.
 * Returns '' for empty input, the normalized "owner/repo" when valid, or null
 * when the input cannot be understood.
 */
function normalizeRepo(value) {
  let text = String(value === undefined || value === null ? '' : value).trim();
  if (!text) return '';
  text = text
    .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
    .replace(/^git@github\.com:/i, '')
    .replace(/\.git$/i, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '');
  const match = text.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!match) return null;
  const owner = match[1];
  const repo = match[2];
  if ([owner, repo].some((part) => part === '.' || part === '..' || part.length > 100)) return null;
  return `${owner}/${repo}`;
}

function manifestUrlForRepo(repo) {
  const normalized = normalizeRepo(repo);
  if (!normalized) return '';
  return `https://github.com/${normalized}/releases/latest/download/latest.json`;
}

function normalizeAsset(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const url = String(raw.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return null;
  const sha256 = String(raw.sha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha256)) return null;
  const size = Number(raw.size);
  return {
    url,
    sha256,
    size: Number.isFinite(size) && size > 0 ? Math.round(size) : 0,
  };
}

/**
 * Parse a latest.json manifest. Returns null when the manifest is unusable.
 * `asset` is the package the current version should download; it can be null
 * when the manifest is newer than what this client is allowed to patch from
 * and no full package is available.
 */
function parseManifest(raw, currentVersion) {
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (normalizeVersion(data.version) === null) return null;
  const version = String(data.version).trim().replace(/^v/i, '');
  const notes = typeof data.notes === 'string' ? data.notes.trim().slice(0, 2000) : '';
  const patch = normalizeAsset(data.patch);
  const full = normalizeAsset(data.full);
  if (!patch && !full) return null;
  const minPatchVersion = typeof data.minPatchVersion === 'string' ? data.minPatchVersion.trim().replace(/^v/i, '') : '';

  let mode = 'none';
  let asset = null;
  const patchAllowed = Boolean(patch) && (
    !minPatchVersion ||
    (normalizeVersion(minPatchVersion) !== null && compareVersions(currentVersion, minPatchVersion) >= 0)
  );
  if (patchAllowed) {
    mode = 'patch';
    asset = patch;
  } else if (full) {
    mode = 'full';
    asset = full;
  }

  return {
    version,
    notes,
    minPatchVersion,
    patch,
    full,
    mode,
    asset,
    newer: compareVersions(version, currentVersion) > 0,
  };
}

module.exports = {
  normalizeVersion,
  compareVersions,
  isNewerVersion,
  normalizeRepo,
  manifestUrlForRepo,
  parseManifest,
};
