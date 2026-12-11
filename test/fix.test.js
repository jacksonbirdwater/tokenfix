'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeHome, run, snapshot, fixIds } = require('./helpers');

const NOTION = 'Turn off MCP server "notion" in ~/code/webapp';
const POSTGRES = 'Turn off MCP server "postgres" in ~/code/webapp';
const DEDUPE = 'Remove 3 repeated lines from ~/code/webapp/CLAUDE.md';

test('fix --list shows diffs and changes no user file', () => {
  const home = makeHome();
  const before = snapshot(home);
  const out = run(home, ['fix', '--list']).stdout;
  assert.match(out, /^3 fixes ready\. Nothing has been changed yet\./);
  assert.deepEqual(Object.keys(fixIds(out)).sort(), [DEDUPE, NOTION, POSTGRES].sort());
  assert.match(out, /```diff\n--- a\/\.claude\.json/);
  const after = snapshot(home);
  // Only tokenfix's own pending list may appear.
  const changed = Object.keys(after).filter((k) => after[k] !== before[k]);
  assert.deepEqual(changed, [path.join('.claude', 'tokenfix', 'pending.json')]);
});

test('applying an MCP fix keeps the server config and only adds to a disabled list', () => {
  const home = makeHome();
  const cjPath = path.join(home, '.claude.json');
  const original = JSON.parse(fs.readFileSync(cjPath, 'utf8'));
  const ids = fixIds(run(home, ['fix', '--list']).stdout);
  const out = run(home, ['fix', '--apply', ids[NOTION]]).stdout;
  assert.match(out, /^Applied\. Changed ~\/\.claude\.json\. Backup \S+ saved/);
  const now = JSON.parse(fs.readFileSync(cjPath, 'utf8'));
  assert.deepEqual(now.mcpServers, original.mcpServers, 'server definitions untouched');
  const proj = now.projects[path.join(home, 'code', 'webapp')];
  assert.deepEqual(proj.disabledMcpServers, ['notion']);
  // Everything else is the same.
  delete proj.disabledMcpServers;
  assert.deepEqual(now, original);
});

test('a project .mcp.json server is turned off in settings.local.json; .mcp.json is not touched', () => {
  const home = makeHome();
  const mcpJson = path.join(home, 'code', 'webapp', '.mcp.json');
  const before = fs.readFileSync(mcpJson, 'utf8');
  const ids = fixIds(run(home, ['fix', '--list']).stdout);
  run(home, ['fix', '--apply', ids[POSTGRES]]);
  assert.equal(fs.readFileSync(mcpJson, 'utf8'), before);
  const local = JSON.parse(fs.readFileSync(path.join(home, 'code', 'webapp', '.claude', 'settings.local.json'), 'utf8'));
  assert.deepEqual(local, { disabledMcpjsonServers: ['postgres'] });
});

test('applying the CLAUDE.md fix removes only the repeated lines', () => {
  const home = makeHome();
  const file = path.join(home, 'code', 'webapp', 'CLAUDE.md');
  const before = fs.readFileSync(file, 'utf8');
  const ids = fixIds(run(home, ['fix', '--list']).stdout);
  run(home, ['fix', '--apply', ids[DEDUPE]]);
  const after = fs.readFileSync(file, 'utf8');
  const count = (t, s) => t.split(s).length - 1;
  assert.equal(count(after, 'Run the whole suite with npm test'), 1);
  assert.equal(count(after, 'Use two spaces for indentation'), 1);
  assert.equal(count(after, '\nnpm test\nnpm test\n'), 1, 'code block left alone');
  assert.ok(!after.includes('\n\n\n'), 'no double blank lines left behind');
  assert.equal(before.split('\n').length - after.split('\n').length, 5);
});

test('a CLAUDE.md fix is refused if the file changed after it was listed', () => {
  const home = makeHome();
  const file = path.join(home, 'code', 'webapp', 'CLAUDE.md');
  const ids = fixIds(run(home, ['fix', '--list']).stdout);
  fs.appendFileSync(file, '\nNew line the user added.\n');
  const edited = fs.readFileSync(file, 'utf8');
  const r = run(home, ['fix', '--apply', ids[DEDUPE]], { allowFail: true });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /changed since the fix was listed/);
  assert.equal(fs.readFileSync(file, 'utf8'), edited);
});

test('an MCP fix still applies cleanly after Claude Code rewrites unrelated parts of ~/.claude.json', () => {
  const home = makeHome();
  const cjPath = path.join(home, '.claude.json');
  const ids = fixIds(run(home, ['fix', '--list']).stdout);
  const d = JSON.parse(fs.readFileSync(cjPath, 'utf8'));
  d.numStartups = 43;
  fs.writeFileSync(cjPath, JSON.stringify(d, null, 2) + '\n');
  run(home, ['fix', '--apply', ids[NOTION]]);
  const now = JSON.parse(fs.readFileSync(cjPath, 'utf8'));
  assert.equal(now.numStartups, 43);
  assert.deepEqual(now.projects[path.join(home, 'code', 'webapp')].disabledMcpServers, ['notion']);
});

test('tokenfix refuses to rewrite JSON it cannot keep the formatting of', () => {
  const home = makeHome();
  const cjPath = path.join(home, '.claude.json');
  const ids = fixIds(run(home, ['fix', '--list']).stdout);
  const odd = fs.readFileSync(cjPath, 'utf8').replace('"numStartups": 42', '"numStartups":   42');
  fs.writeFileSync(cjPath, odd);
  const r = run(home, ['fix', '--apply', ids[NOTION]], { allowFail: true });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /won't rewrite it/);
  assert.equal(fs.readFileSync(cjPath, 'utf8'), odd);
});

test('unknown fix ids are refused and nothing changes', () => {
  const home = makeHome();
  run(home, ['fix', '--list']);
  const before = snapshot(home);
  const r = run(home, ['fix', '--apply', 'deadbeef'], { allowFail: true });
  assert.equal(r.status, 1);
  assert.deepEqual(snapshot(home), before);
});

test('undo restores every file byte for byte, including removing a file tokenfix created', () => {
  const home = makeHome();
  const watched = ['.claude.json', 'code/webapp/CLAUDE.md'].map((f) => path.join(home, f));
  const originals = watched.map((f) => fs.readFileSync(f));
  const localSettings = path.join(home, 'code', 'webapp', '.claude', 'settings.local.json');
  const ids = fixIds(run(home, ['fix', '--list']).stdout);
  for (const id of Object.values(ids)) run(home, ['fix', '--apply', id]);
  assert.ok(fs.existsSync(localSettings));
  const list = run(home, ['undo', '--list']).stdout;
  assert.equal((list.match(/can restore/g) || []).length, 3);
  run(home, ['undo', '--restore', 'all']);
  watched.forEach((f, i) => assert.deepEqual(fs.readFileSync(f), originals[i]));
  assert.ok(!fs.existsSync(localSettings));
  assert.equal((run(home, ['undo', '--list']).stdout.match(/\| restored \|/g) || []).length, 3);
});

test('undo will not overwrite later changes without --force', () => {
  const home = makeHome();
  const file = path.join(home, 'code', 'webapp', 'CLAUDE.md');
  const original = fs.readFileSync(file, 'utf8');
  const ids = fixIds(run(home, ['fix', '--list']).stdout);
  run(home, ['fix', '--apply', ids[DEDUPE]]);
  fs.appendFileSync(file, 'Later edit.\n');
  const id = /\| (\d{8}T\d{9}Z-[0-9a-f]+) \|/.exec(run(home, ['undo', '--list']).stdout)[1];
  const r = run(home, ['undo', '--restore', id], { allowFail: true });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /--force/);
  run(home, ['undo', '--restore', id, '--force']);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  // The state before undo was kept too.
  const kept = path.join(home, '.claude', 'tokenfix', 'backups', id, 'before-undo');
  assert.match(fs.readFileSync(kept, 'utf8'), /Later edit\./);
});

// Regression tests for bugs found by running tokenfix on independently generated sample logs.

test('a rarely used MCP server gets a fix too, and two fixes to one file undo in the right order', () => {
  const home = makeHome();
  const projDir = path.join(home, '.claude', 'projects', '-fake-code-webapp');
  const s2 = fs.readFileSync(path.join(projDir, '22222222-2222-4222-8222-222222222222.jsonl'), 'utf8');
  // Nine more sessions like session 2: github is now used in 1 of 11 sessions.
  for (let i = 0; i < 9; i++) fs.writeFileSync(path.join(projDir, `2222222${i}-copy.jsonl`), s2);
  const cjPath = path.join(home, '.claude.json');
  const original = fs.readFileSync(cjPath);
  const list = run(home, ['fix', '--list']).stdout;
  const ids = fixIds(list);
  const github = ids['Turn off MCP server "github" in ~/code/webapp'];
  assert.ok(github, list);
  assert.match(list, /You did use this server a little/);
  // Apply both ~/.claude.json fixes back to back, then undo everything.
  run(home, ['fix', '--apply', ids[NOTION]]);
  run(home, ['fix', '--apply', github]);
  const proj = JSON.parse(fs.readFileSync(cjPath, 'utf8')).projects[path.join(home, 'code', 'webapp')];
  assert.deepEqual(proj.disabledMcpServers, ['notion', 'github']);
  run(home, ['undo', '--restore', 'all']);
  assert.deepEqual(fs.readFileSync(cjPath), original);
});

test('a home folder given as a relative path does not make a file look like two', () => {
  const home = makeHome();
  const { spawnSync } = require('child_process');
  const cli = path.join(__dirname, '..', 'scripts', 'tokenfix.js');
  const r = spawnSync(process.execPath, [cli, 'audit', '--json', '--home', path.basename(home), '--now', '2026-12-08T12:00:00Z'], { cwd: path.dirname(home), encoding: 'utf8' });
  const out = JSON.parse(r.stdout);
  for (const f of out.findings.filter((x) => x.category === 'claudemd')) {
    const [a, b] = f.title.split(' and ');
    assert.ok(!/\.claude\/CLAUDE\.md and .*\.claude\/CLAUDE\.md/.test(f.title), f.title);
  }
  assert.ok(!out.findings.some((f) => f.title.includes(home)), 'paths are shown with ~');
});
