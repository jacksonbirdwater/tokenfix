'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const crypto = require('crypto');

const FIXTURE = path.join(__dirname, 'fixtures', 'home');
const CLI = path.join(__dirname, '..', 'scripts', 'tokenfix.js');
const NO_NET = path.join(__dirname, 'no-network.js');
const NOW = '2026-12-08T12:00:00Z';

// Copy the fixture home into a temp dir, filling in __HOME__.
function makeHome() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tokenfix-test-')));
  const esc = JSON.stringify(home).slice(1, -1);
  const copy = (src, dst) => {
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, ent.name);
      const d = path.join(dst, ent.name);
      if (ent.isDirectory()) {
        fs.mkdirSync(d, { recursive: true });
        copy(s, d);
      } else {
        const text = fs.readFileSync(s, 'utf8');
        fs.writeFileSync(d, text.split('__HOME__').join(s.endsWith('.json') || s.endsWith('.jsonl') ? esc : home));
      }
    }
  };
  copy(FIXTURE, home);
  return home;
}

function run(home, args, { allowFail = false } = {}) {
  const r = spawnSync(process.execPath, ['--require', NO_NET, CLI, ...args, '--home', home, '--now', NOW], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, TOKENFIX_TEST: '1' },
  });
  if (r.status !== 0 && !allowFail) throw new Error(`tokenfix ${args.join(' ')} exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r;
}

// Hash of every file under dir (path -> sha256), to prove nothing changed.
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

function fixIds(listOutput) {
  const ids = {};
  for (const m of listOutput.matchAll(/^### Fix ([0-9a-f]{8}): (.*)$/gm)) ids[m[2]] = m[1];
  return ids;
}

module.exports = { makeHome, run, snapshot, fixIds, NOW, FIXTURE };
