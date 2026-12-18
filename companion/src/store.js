// Changes on disk: changes/<id>/{change.json,script.js,check.json,history/<version>/…}.
import fs from 'node:fs';
import path from 'node:path';
import { changeDir, changesDir } from './paths.js';
import { listDirs, readJson, readText, writeAtomic, writeJson } from './files.js';
import { uniqueChangeId } from './ids.js';

const REPAIR_MODES = ['auto', 'ask', 'off'];

function writeFiles(dir, { change, script, check }) {
  writeAtomic(path.join(dir, 'script.js'), script);
  writeJson(path.join(dir, 'check.json'), check);
  writeJson(path.join(dir, 'change.json'), change); // last: its version marks the files as complete
}

function readFiles(dir) {
  const change = readJson(path.join(dir, 'change.json'), null);
  if (!change) return null;
  // Older releases assigned Ask implicitly. Keep explicit Auto choices, but
  // require a new opt-in before an inherited Ask setting can spend quota.
  if (!REPAIR_MODES.includes(change.repair) || (change.repair === 'ask' && change.repairOptIn !== true)) {
    change.repair = 'off';
  }
  return { change, script: readText(path.join(dir, 'script.js'), ''), check: readJson(path.join(dir, 'check.json'), { assert: [] }) };
}

export function exists(id) {
  return fs.existsSync(path.join(changeDir(id), 'change.json'));
}

/** { change, script, check } or null. */
export function getChange(id) {
  if (!/^[a-z0-9.-]+--[a-z0-9-]+$/.test(id)) return null;
  return readFiles(changeDir(id));
}

export function listChanges() {
  return listDirs(changesDir()).map(getChange).filter(Boolean)
    .sort((a, b) => a.change.site.localeCompare(b.change.site) || a.change.createdAt.localeCompare(b.change.createdAt));
}

export function versions(id) {
  return listDirs(path.join(changeDir(id), 'history')).map(Number).filter(Number.isInteger).sort((a, b) => a - b);
}

export function getVersion(id, version) {
  const current = getChange(id);
  if (current && current.change.version === version) return current;
  return readFiles(path.join(changeDir(id), 'history', String(version)));
}

/** meta = validated { name, matches, excludeMatches, world, runAt }. */
export function createChange({ site, meta, script, check, prompt, source, repair, repairModel = null }) {
  const now = new Date().toISOString();
  const id = uniqueChangeId(site, meta.name, exists);
  const change = {
    id, name: meta.name, site, matches: meta.matches, excludeMatches: meta.excludeMatches,
    world: meta.world, runAt: meta.runAt, enabled: true, repair, repairOptIn: repair === 'ask', repairModel, version: 1, prompt,
    createdAt: now, updatedAt: now, source,
  };
  writeFiles(changeDir(id), { change, script, check });
  return change;
}

/** New version with new files; the old version goes to history/. */
export function commitChange(id, { meta, script, check, restoredFrom = null, repairModel }) {
  const current = getChange(id);
  if (!current) throw new Error(`No change ${id}`);
  const old = current.change;
  writeFiles(path.join(changeDir(id), 'history', String(old.version)), current);
  const change = { ...old, ...meta, restoredFrom, version: old.version + 1, updatedAt: new Date().toISOString() };
  if (repairModel !== undefined) change.repairModel = repairModel;
  writeFiles(changeDir(id), { change, script, check });
  return change;
}

/** Revert = commit the files of an older version as a new version (history stays linear). */
export function revertChange(id, version) {
  if (!Number.isInteger(version) || version < 1) throw new Error(`No version ${version} of ${id}`); // also keeps it out of other paths
  const target = getVersion(id, version);
  if (!target) throw new Error(`No version ${version} of ${id}`);
  const { name, matches, excludeMatches, world, runAt } = target.change;
  return commitChange(id, { meta: { name, matches, excludeMatches, world, runAt }, script: target.script, check: target.check, restoredFrom: version });
}

/** Settings that are not part of the code: no version bump. */
export function patchChange(id, patch, { repairModel } = {}) {
  const current = getChange(id);
  if (!current) throw new Error(`No change ${id}`);
  const change = { ...current.change };
  if ('enabled' in patch) {
    if (typeof patch.enabled !== 'boolean') throw new Error('enabled must be true or false');
    change.enabled = patch.enabled;
  }
  if ('repair' in patch) {
    if (!REPAIR_MODES.includes(patch.repair)) throw new Error('repair must be auto, ask or off');
    change.repair = patch.repair;
    change.repairOptIn = patch.repair === 'ask';
  }
  if ('name' in patch) {
    if (typeof patch.name !== 'string' || !patch.name.trim()) throw new Error('name must be a non-empty string');
    change.name = patch.name.trim().slice(0, 60);
  }
  if (repairModel !== undefined) change.repairModel = repairModel;
  change.settingsUpdatedAt = new Date().toISOString();
  writeJson(path.join(changeDir(id), 'change.json'), change);
  return change;
}

export function deleteChange(id) {
  if (!getChange(id)) throw new Error(`No change ${id}`);
  fs.rmSync(changeDir(id), { recursive: true, force: true });
}

export function historyEntries(change) {
  return [...versions(change.id).map(version =>
    readJson(path.join(changeDir(change.id), 'history', String(version), 'change.json'), null)), change]
    .filter(Boolean).map(({version, name, updatedAt, restoredFrom}) => ({version, name, updatedAt, restoredFrom}));
}
