#!/usr/bin/env node
'use strict';
// Writes the fake home directory in test/fixtures/home. Run it again after
// changing the scenario: node test/make-fixtures.js
//
// The records copy the shape of real Claude Code 2.1.x transcripts: one API
// response split over several lines that share message.id and repeat usage,
// tool results in user records, deferred_tools_delta / mcp_instructions_delta
// attachments, compact_boundary records, and subagents/<agent>.jsonl + .meta.json.
// "__HOME__" is replaced with a temp directory when the tests copy the tree.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, 'fixtures', 'home');
const H = '__HOME__';
const P = `${H}/code/webapp`;
const PROJ_DIR = '-fake-code-webapp';

let uuidN = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++uuidN).padStart(12, '0')}`;

function session({ id, cwd, start, isSidechain = false, agentId }) {
  const lines = [];
  let t = Date.parse(start);
  let parent = null;
  let msgN = 0;
  let toolN = 0;
  const base = () => ({
    parentUuid: parent,
    isSidechain,
    ...(agentId ? { agentId } : {}),
    userType: 'external',
    entrypoint: 'cli',
    cwd,
    sessionId: id,
    version: '2.1.345',
    gitBranch: 'main',
  });
  const push = (rec) => {
    const u = uuid();
    lines.push(JSON.stringify({ ...base(), ...rec, uuid: u, timestamp: new Date(t).toISOString() }));
    parent = u;
    t += 15e3;
  };
  const api = {
    lines,
    raw(s) {
      lines.push(s);
    },
    user(text) {
      push({ type: 'user', message: { role: 'user', content: text } });
    },
    attachment(att) {
      push({ type: 'attachment', attachment: att });
    },
    compact() {
      push({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'auto' } });
    },
    // One API response. Written as one line per content block, all sharing
    // message.id and repeating the same usage, the way Claude Code does it.
    assistant({ model = 'claude-opus-5-5', usage, text, tools = [] }) {
      const id = `msg_fake${String(++msgN).padStart(4, '0')}${id_suffix(cwd, isSidechain)}`;
      const u = {
        input_tokens: usage.input || 2,
        cache_creation_input_tokens: usage.cacheWrite || 0,
        cache_read_input_tokens: usage.cacheRead || 0,
        output_tokens: usage.output || 100,
        cache_creation: { ephemeral_1h_input_tokens: usage.cacheWrite || 0, ephemeral_5m_input_tokens: 0 },
        service_tier: 'standard',
      };
      const blocks = [{ type: 'thinking', thinking: '', signature: 'sig' }];
      if (text) blocks.push({ type: 'text', text });
      const toolIds = [];
      for (const tool of tools) {
        const tid = `toolu_fake${String(++toolN).padStart(4, '0')}${id_suffix(cwd, isSidechain)}`;
        toolIds.push(tid);
        blocks.push({ type: 'tool_use', id: tid, name: tool.name, input: tool.input });
      }
      for (const b of blocks) {
        push({
          type: 'assistant',
          requestId: `req_${id}`,
          message: { model, id, type: 'message', role: 'assistant', content: [b], stop_reason: tools.length ? 'tool_use' : 'end_turn', usage: u },
        });
      }
      return toolIds;
    },
    result(toolUseId, content, extra = {}) {
      push({ type: 'user', message: { role: 'user', content: [{ tool_use_id: toolUseId, type: 'tool_result', content, ...extra }] }, toolUseResult: {} });
    },
  };
  return api;
}

function id_suffix(cwd, side) {
  return side ? 's' : 'm';
}

const chars = (n, word = 'line of output ') => word.repeat(Math.ceil(n / word.length)).slice(0, n);

function deferredTools(servers) {
  const names = [];
  for (const [server, n] of Object.entries(servers)) for (let i = 1; i <= n; i++) names.push(`mcp__${server}__tool_${i}`);
  return { type: 'deferred_tools_delta', addedNames: ['WebSearch', ...names], addedLines: names, removedNames: [], readdedNames: [], pendingMcpServers: [], needsAuthMcpServers: [], failedMcpServers: [] };
}

function build() {
  fs.rmSync(ROOT, { recursive: true, force: true });
  const projDir = path.join(ROOT, '.claude', 'projects', PROJ_DIR);
  fs.mkdirSync(projDir, { recursive: true });
  const write = (rel, text) => {
    const f = path.join(ROOT, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };

  // ---- Session 1: 2026-12-03 ----
  const s1id = '11111111-1111-4111-8111-111111111111';
  const s1 = session({ id: s1id, cwd: P, start: '2026-12-03T10:00:00Z' });
  s1.raw(JSON.stringify({ type: 'api-request-route', provider: 'anthropic', credential: 'login', sessionId: s1id }));
  s1.attachment(deferredTools({ notion: 12, github: 20, postgres: 5 }));
  s1.attachment({ type: 'mcp_instructions_delta', addedNames: ['notion'], addedBlocks: ['## notion\n' + chars(2000, 'Use the notion tools to search pages. ')] });
  s1.user('Fix the failing test in src/app.js');
  let [r1] = s1.assistant({ usage: { cacheWrite: 20000, output: 300 }, tools: [{ name: 'Read', input: { file_path: `${P}/src/app.js` } }] });
  s1.result(r1, chars(8000, 'const x = 1;\n'));
  let [r2] = s1.assistant({ usage: { cacheRead: 20000, cacheWrite: 2100, output: 200 }, tools: [{ name: 'Read', input: { file_path: `${P}/src/app.js` } }] });
  s1.result(r2, chars(8000, 'const x = 1;\n'));
  s1.raw('{"type":"assistant","message": this line is cut off');
  let [r3] = s1.assistant({ usage: { cacheRead: 22100, cacheWrite: 2100, output: 150 }, tools: [{ name: 'Bash', input: { command: 'cd /x && npm test', description: 'Run tests' } }] });
  s1.result(r3, chars(80000, 'PASS test/thing.test.js ok\n'));
  let [r4] = s1.assistant({ usage: { cacheRead: 24200, cacheWrite: 20100, output: 120 }, tools: [{ name: 'mcp__github__list_prs', input: { repo: 'x/y' } }] });
  s1.result(r4, [{ type: 'text', text: '[]' }]);
  let [r5] = s1.assistant({ usage: { cacheRead: 44300, cacheWrite: 300, output: 400 }, tools: [{ name: 'Edit', input: { file_path: `${P}/src/app.js`, old_string: 'a', new_string: 'b' } }] });
  s1.result(r5, 'The file has been updated.');
  let [r6] = s1.assistant({ usage: { cacheRead: 44600, cacheWrite: 2100, output: 100 }, tools: [{ name: 'Read', input: { file_path: `${P}/src/app.js` } }] });
  s1.result(r6, chars(8000, 'const x = 2;\n'));
  let [r7] = s1.assistant({ usage: { cacheRead: 46700, cacheWrite: 2100, output: 100 }, tools: [{ name: 'Read', input: { file_path: `${P}/src/app.js` } }] });
  s1.result(r7, chars(8000, 'const x = 2;\n'));
  let [r8] = s1.assistant({ usage: { cacheRead: 48800, cacheWrite: 100, output: 80 }, tools: [{ name: 'Agent', input: { subagent_type: 'Explore', prompt: 'find config' } }] });
  s1.result(r8, 'Config is in config/.');
  s1.assistant({ usage: { cacheRead: 48900, cacheWrite: 50, output: 250 }, text: 'Fixed the test.' });
  write(`.claude/projects/${PROJ_DIR}/${s1id}.jsonl`, s1.lines.join('\n') + '\n');

  // Subagent of session 1: an Explore agent on Opus doing read-only work.
  const sub = session({ id: s1id, cwd: P, start: '2026-12-03T10:05:00Z', isSidechain: true, agentId: 'afake01' });
  sub.user('find config');
  let [g1] = sub.assistant({ usage: { cacheWrite: 15000, output: 120 }, tools: [{ name: 'Glob', input: { pattern: 'config/**' } }] });
  sub.result(g1, 'config/a.json\nconfig/b.json');
  let [g2] = sub.assistant({ usage: { cacheRead: 15000, cacheWrite: 400, output: 90 }, tools: [{ name: 'Grep', input: { pattern: 'port' } }] });
  sub.result(g2, 'config/a.json:3: "port": 3000');
  sub.assistant({ usage: { cacheRead: 15400, cacheWrite: 100, output: 60 }, text: 'Config is in config/.' });
  write(`.claude/projects/${PROJ_DIR}/${s1id}/subagents/agent-afake01.jsonl`, sub.lines.join('\n') + '\n');
  write(`.claude/projects/${PROJ_DIR}/${s1id}/subagents/agent-afake01.meta.json`, JSON.stringify({ agentType: 'Explore', isBuiltIn: true, description: 'find config', model: 'claude-opus-5-5', finished: true }) + '\n');

  // ---- Session 2: 2026-12-05, compacts halfway ----
  const s2id = '22222222-2222-4222-8222-222222222222';
  const s2 = session({ id: s2id, cwd: P, start: '2026-12-05T09:00:00Z' });
  s2.attachment(deferredTools({ notion: 12, github: 20, postgres: 5 }));
  s2.attachment({ type: 'mcp_instructions_delta', addedNames: ['notion'], addedBlocks: ['## notion\n' + chars(2000, 'Use the notion tools to search pages. ')] });
  s2.user('Summarise docs/big.md');
  let [q1] = s2.assistant({ usage: { cacheWrite: 21000, output: 200 }, tools: [{ name: 'Read', input: { file_path: `${P}/docs/big.md` } }] });
  s2.result(q1, chars(60000, 'Some documentation text. '));
  s2.assistant({ usage: { cacheRead: 21000, cacheWrite: 15000, output: 900 }, text: 'Here is the summary.' });
  s2.compact();
  s2.user('Thanks. Now list the routes.');
  let [q2] = s2.assistant({ usage: { cacheWrite: 22000, output: 100 }, tools: [{ name: 'Grep', input: { pattern: 'router\\.' } }] });
  s2.result(q2, 'src/routes.js:1');
  s2.assistant({ usage: { cacheRead: 22000, cacheWrite: 100, output: 300 }, text: 'One route file.' });
  s2.assistant({ model: '<synthetic>', usage: { output: 0 }, text: 'No response requested.' });
  write(`.claude/projects/${PROJ_DIR}/${s2id}.jsonl`, s2.lines.join('\n') + '\n');

  // ---- Session 3: 2026-11-20, outside the 7-day window ----
  const s3id = '33333333-3333-4333-8333-333333333333';
  const s3 = session({ id: s3id, cwd: P, start: '2026-11-20T09:00:00Z' });
  s3.user('old work');
  let [o1] = s3.assistant({ usage: { cacheWrite: 900000, output: 5000 }, tools: [{ name: 'Read', input: { file_path: `${P}/src/app.js` } }] });
  s3.result(o1, 'x');
  write(`.claude/projects/${PROJ_DIR}/${s3id}.jsonl`, s3.lines.join('\n') + '\n');

  // ---- Config ----
  const claudeJson = {
    numStartups: 42,
    mcpServers: {
      notion: { type: 'http', url: 'https://mcp.notion.example/mcp' },
      github: { type: 'stdio', command: 'npx', args: ['-y', 'github-mcp'] },
    },
    projects: {
      [P]: { allowedTools: [], mcpServers: {}, enabledMcpjsonServers: [], disabledMcpjsonServers: [], hasTrustDialogAccepted: true },
    },
  };
  write('.claude.json', JSON.stringify(claudeJson, null, 2) + '\n');
  write('code/webapp/.mcp.json', JSON.stringify({ mcpServers: { postgres: { command: 'npx', args: ['-y', 'pg-mcp'] } } }, null, 2) + '\n');
  write('.claude/settings.json', JSON.stringify({ model: 'opus' }, null, 2) + '\n');
  write('.claude/CLAUDE.md', ['# My preferences', '', '- Always run the linter before committing any change to the codebase.', '- Prefer small, focused commits.', ''].join('\n'));

  const body = [];
  body.push('# webapp', '', 'Express app with a React front end.', '');
  body.push('## Testing', '', 'Run the whole suite with npm test before you say a task is done.', 'Tests live next to the code they cover, in *.test.js files.', '');
  body.push('- Always run the linter before committing any change to the codebase.', '');
  body.push('## Style', '', 'Use two spaces for indentation in every JavaScript file.', 'Prefer async/await over raw promise chains in new code.', '');
  for (let i = 1; i <= 220; i++) body.push(`- Note ${i}: the ${['billing', 'auth', 'search', 'upload'][i % 4]} module owns its own database tables (ticket ${1000 + i}).`);
  body.push('');
  body.push('## Testing again', '', 'Run the whole suite with npm test before you say a task is done.', 'Tests live next to the code they cover, in *.test.js files.', '');
  body.push('Use two spaces for indentation in every JavaScript file.', '');
  body.push('```bash', 'npm test', 'npm test', '```', '');
  write('code/webapp/CLAUDE.md', body.join('\n'));
  write('code/webapp/src/app.js', 'const x = 2;\n');

  // Old file times for session 3, so the mtime filter also excludes it.
  const old = new Date('2026-11-20T10:00:00Z');
  fs.utimesSync(path.join(projDir, `${s3id}.jsonl`), old, old);
}

build();
console.log('Wrote', ROOT);
