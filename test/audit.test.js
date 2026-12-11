'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeHome, run, snapshot } = require('./helpers');

const home = makeHome();
const report = run(home, ['audit']).stdout;
const json = JSON.parse(run(home, ['audit', '--json']).stdout);
const find = (cat, re) => json.findings.find((f) => f.category === cat && re.test(f.title));

test('first line is one plain summary sentence', () => {
  const first = report.split('\n')[0];
  assert.match(first, /^About \d+% of your tokens last week were avoidable\. Top fix: .+\.$/);
  assert.equal(first, json.headline);
});

test('each API response is counted once, though it is written over several lines', () => {
  // Session 1: 9 responses, each split over 2-3 lines. Session 2: 4 real + 1 synthetic
  // (not counted). Subagent: 3. Session 3 is outside the window.
  assert.equal(json.totals.calls, 9 + 4 + 3);
  const u = json.totals.usage;
  assert.equal(u.output, 300 + 200 + 150 + 120 + 400 + 100 + 100 + 80 + 250 + 200 + 900 + 100 + 300 + 120 + 90 + 60 + 0);
  // Inputs are 2 per call in the fixture.
  assert.equal(u.input, 2 * 16);
});

test('sessions outside the window are left out', () => {
  assert.equal(json.totals.sessions, 2);
  assert.equal(json.totals.subagentRuns, 1);
  assert.ok(json.totals.usage.cacheWrite1h < 900000);
});

test('tokens are the main number and costs are labelled as estimates', () => {
  assert.match(report, /^Total: [\d.]+k tokens/m);
  assert.match(report, /Est\. cost: \$/);
  for (const line of report.split('\n')) {
    if (/\$\d/.test(line) && !/^\|/.test(line)) assert.match(line, /[Ee]st\./, `cost without "est.": ${line}`);
  }
});

test('finds MCP servers that load every session but are never used', () => {
  const notion = find('mcp', /"notion"/);
  const postgres = find('mcp', /"postgres"/);
  assert.ok(notion && postgres);
  assert.ok(notion.fixable && postgres.fixable);
  assert.equal(find('mcp', /"github"/), undefined, 'github was used, so it is not flagged');
  // 12 tools x 20 tokens + 2,010 chars of instructions (503 tokens), for 9 + 4 calls.
  assert.equal(notion.avoidableTokens, (12 * 20 + 503) * 13);
});

test('finds a long CLAUDE.md that repeats itself, ignoring code blocks', () => {
  const f = find('claudemd', /webapp\/CLAUDE\.md is long and repeats itself/);
  assert.ok(f);
  assert.match(f.detail.join(' '), /3 lines repeat/);
  assert.ok(f.fixable);
  const cross = find('claudemd', /\.claude\/CLAUDE\.md and .*webapp\/CLAUDE\.md repeat 1 line/);
  assert.ok(cross, 'same line in user and project CLAUDE.md');
  assert.equal(cross.fixable, false);
});

test('finds the same file read again without changes, but not after an edit', () => {
  const f = find('reads', /src\/app\.js re-read 2 times/);
  assert.ok(f, report);
  // Read, Read(repeat), Edit, Read(new content), Read(repeat) -> 2 repeats.
  // Each repeat is 2,000 tokens, carried by the calls after it (7 and 2).
  assert.equal(f.avoidableTokens, 2000 * 7 + 2000 * 2);
});

test('finds huge tool outputs and counts them until compaction', () => {
  const npm = find('outputs', /Bash `npm test`/);
  assert.ok(npm);
  // 80,000 chars = 20,000 tokens; above 2,000 counted; 6 calls carried it.
  assert.equal(npm.avoidableTokens, (20000 - 2000) * 6);
  const read = find('outputs', /Read \(whole files\)/);
  // 60,000 chars = 15,000 tokens; the session compacted after 1 more call.
  assert.equal(read.avoidableTokens, (15000 - 2000) * 1);
});

test('flags an expensive model doing simple read-only subagent work', () => {
  const f = find('models', /"Explore" subagent/);
  assert.ok(f);
  assert.equal(f.avoidableTokens, 0, 'a model switch saves money, not tokens');
  assert.ok(f.estCostUsd > 0);
  assert.match(f.fix, /built-in agent/);
});

test('findings are sorted biggest waste first', () => {
  const tokens = json.findings.filter((f) => f.avoidableTokens > 0).map((f) => f.avoidableTokens);
  assert.deepEqual(tokens, [...tokens].sort((a, b) => b - a));
});

test('a cut-off log line does not stop the audit', () => {
  assert.ok(json.totals.calls > 0);
});

test('audit writes nothing', () => {
  const h = makeHome();
  const before = snapshot(h);
  run(h, ['audit']);
  run(h, ['audit', '--json']);
  assert.deepEqual(snapshot(h), before);
});

test('days argument changes the window', () => {
  const out = JSON.parse(run(home, ['audit', '--json', '--days', '30']).stdout);
  assert.equal(out.totals.sessions, 3);
  assert.match(out.headline, /in the last 30 days/);
});

test('empty home gives a clear message', () => {
  const fs = require('fs');
  const os = require('os');
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenfix-empty-'));
  const out = run(empty, ['audit']).stdout;
  assert.equal(out.trim(), 'No Claude Code sessions found in the last week.');
});
