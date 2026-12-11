'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { findDuplicates } = require('../lib/analyze');
const { unifiedDiff } = require('../lib/diff');
const { readUsage } = require('../lib/transcripts');
const pricing = require('../lib/pricing');
const { importsOf } = require('../lib/config');

test('findDuplicates keeps the first copy and leaves code fences and headings alone', () => {
  const text = [
    '# Rules',
    '- Always write tests for every new function you add.',
    '- Keep functions short.',
    '```',
    '- Always write tests for every new function you add.',
    '```',
    '# Rules',
    '- Always   write tests for every NEW function you add.',
    '',
  ].join('\n');
  const d = findDuplicates(text, 40);
  assert.deepEqual(d.removedLines, [7]);
  assert.equal(d.newText.split('\n').filter((l) => l.includes('Always')).length, 2);
});

test('unifiedDiff shows only changed regions', () => {
  const a = Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n') + '\n';
  const b = a.replace('line 25\n', 'line 25 changed\n');
  const d = unifiedDiff(a, b, 'f.txt');
  assert.match(d, /^--- a\/f\.txt\n\+\+\+ b\/f\.txt\n@@ -23,7 \+23,7 @@/);
  assert.equal(d.split('\n').filter((l) => /^[-+][^-+]/.test(l)).length, 2);
  assert.equal(unifiedDiff(a, a, 'f.txt'), '');
});

test('readUsage splits cache writes by TTL', () => {
  const u = readUsage({ input_tokens: 5, cache_creation_input_tokens: 300, cache_read_input_tokens: 7, output_tokens: 9, cache_creation: { ephemeral_1h_input_tokens: 100, ephemeral_5m_input_tokens: 200 } });
  assert.deepEqual(u, { input: 5, cacheWrite5m: 200, cacheWrite1h: 100, cacheRead: 7, output: 9 });
  assert.equal(readUsage({ cache_creation_input_tokens: 50 }).cacheWrite5m, 50);
  assert.equal(readUsage(null).input, 0);
});

test('pricing matches model ids, suffixes and cloud prefixes', () => {
  assert.equal(pricing.priceFor('claude-opus-5-5').input, 4);
  assert.equal(pricing.priceFor('claude-opus-5-5[1m]').input, 4);
  assert.equal(pricing.priceFor('us.anthropic.claude-sonnet-4-6').input, 3);
  assert.equal(pricing.priceFor('claude-fable-5').cacheRead, 1);
  assert.equal(pricing.priceFor('claude-fable-5-2').cacheRead, 0.2);
  assert.equal(pricing.priceFor('gpt-x'), null);
  assert.equal(pricing.tierOf('claude-haiku-5-5'), 'small');
  assert.equal(pricing.tierOf('claude-fable-5-2'), 'top');
});

test('CLAUDE.md @imports are found outside code blocks only', () => {
  const imps = importsOf('/p/CLAUDE.md', 'See @docs/a.md and @~/x.md\n```\n@skip.md\n```\nmail me@example.com', '/home/u');
  assert.deepEqual(imps, ['/p/docs/a.md', '/home/u/x.md']);
});

test('no source file opens a network connection', () => {
  const root = path.join(__dirname, '..');
  const files = ['scripts/tokenfix.js', ...fs.readdirSync(path.join(root, 'lib')).map((f) => 'lib/' + f)];
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(src, /require\(['"](node:)?(https?|http2|net|tls|dgram|dns)['"]\)|\bfetch\(|XMLHttpRequest|WebSocket/, f);
  }
});
