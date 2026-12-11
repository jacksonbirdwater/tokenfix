'use strict';
// Backups live in ~/.claude/tokenfix/backups/<id>/ so they survive the plugin
// being uninstalled. Each holds the original file and a manifest.
const fs = require('fs');
const path = require('path');
const { sha256, readJson, listDir, isFile, atomicWrite } = require('./util');

function backupsDir(dataDir) {
  return path.join(dataDir, 'backups');
}

let seq = 0;

function newId(now = new Date()) {
  // Millisecond stamp plus a counter, so backups sort in the order they were made.
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('.', '');
  seq = (seq + 1) % 1000;
  return `${stamp}-${String(seq).padStart(3, '0')}${Math.random().toString(16).slice(2, 6)}`;
}

/** Copy `file` into a new backup. Returns the backup record. */
function createBackup(dataDir, file, info) {
  const id = newId();
  const dir = path.join(backupsDir(dataDir), id);
  fs.mkdirSync(dir, { recursive: true });
  const existed = isFile(file);
  const original = existed ? fs.readFileSync(file) : null;
  if (existed) fs.writeFileSync(path.join(dir, 'original'), original, { mode: 0o600 });
  const manifest = {
    id,
    created: new Date().toISOString(),
    // created has millisecond precision; id also carries a per-process counter.
    file,
    existed,
    sha256Before: existed ? sha256(original) : null,
    sha256After: null,
    proposalId: info.proposalId,
    title: info.title,
    restored: null,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  return manifest;
}

function saveManifest(dataDir, manifest) {
  fs.writeFileSync(path.join(backupsDir(dataDir), manifest.id, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
}

function listBackups(dataDir) {
  const dir = backupsDir(dataDir);
  return listDir(dir)
    .map((id) => readJson(path.join(dir, id, 'manifest.json')).data)
    .filter(Boolean)
    // Newest first, so "restore all" undoes changes in reverse order.
    .sort((a, b) => b.created.localeCompare(a.created) || b.id.localeCompare(a.id));
}

function currentState(m) {
  const text = isFile(m.file) ? fs.readFileSync(m.file) : null;
  if (text == null) return 'missing';
  const h = sha256(text);
  if (h === m.sha256After) return 'as-tokenfix-left-it';
  if (h === m.sha256Before) return 'already-original';
  return 'changed-since';
}

/**
 * Put the original back. Refuses when the file changed after tokenfix edited
 * it, unless force is set. Before overwriting, the current file is saved too.
 */
function restore(dataDir, id, { force = false } = {}) {
  const m = listBackups(dataDir).find((b) => b.id === id);
  if (!m) throw new Error(`No backup with id ${id}.`);
  if (m.restored) return { manifest: m, result: 'already restored' };
  const state = currentState(m);
  if (state === 'already-original') {
    m.restored = new Date().toISOString();
    saveManifest(dataDir, m);
    return { manifest: m, result: 'file already matches the backup' };
  }
  if (state === 'changed-since' && !force) {
    throw new Error(`${m.file} changed after tokenfix edited it. Restoring would undo those later changes too. Re-run with --force to restore anyway.`);
  }
  // Keep a copy of what is there now, so an undo can itself be undone.
  if (isFile(m.file)) fs.copyFileSync(m.file, path.join(backupsDir(dataDir), m.id, 'before-undo'));
  if (m.existed) {
    atomicWrite(m.file, fs.readFileSync(path.join(backupsDir(dataDir), m.id, 'original')));
  } else if (isFile(m.file)) {
    // tokenfix created this file; restoring means taking it away again.
    // Only reached if it is unchanged since (or --force), and a copy was just kept.
    fs.unlinkSync(m.file);
  }
  m.restored = new Date().toISOString();
  saveManifest(dataDir, m);
  return { manifest: m, result: 'restored' };
}

module.exports = { createBackup, saveManifest, listBackups, restore, currentState, backupsDir };
