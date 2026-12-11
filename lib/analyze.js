'use strict';
// The five waste checks. Each finding has:
//   category, title, avoidable (tokens, est.), cost (USD est.), detail lines,
//   fix (string advice), fixable (true when /tokenfix:fix can propose a diff).
// "avoidable" counts the tokens the waste added to API calls, including the
// times it was re-sent as context on later calls in the same session.
const { estTokens, tildify } = require('./util');
const { totalOf, addUsage, emptyUsage } = require('./transcripts');
const pricing = require('./pricing');
const config = require('./config');

const DEFAULTS = {
  // MCP: est. context per deferred tool name (the full schema loads only when
  // the tool is searched for). Transcripts don't record schema sizes.
  tokensPerDeferredTool: 20,
  rarelyUsedShare: 0.1, // used in <= 10% of the sessions it loaded in
  rarelyUsedMinSessions: 3,
  // CLAUDE.md
  longFileTokens: 2500,
  longFileLines: 200,
  minDuplicateChars: 40,
  // Tool outputs
  hugeOutputTokens: 10000,
  reasonableOutputTokens: 2000,
  // Models
  simpleMaxAvgOutput: 800,
};

const READ_ONLY_TOOLS = new Set([
  'Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'TodoWrite', 'ToolSearch',
  'TaskList', 'TaskGet', 'NotebookRead',
]);
const MUTATING_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

function analyze({ sessions, loc, now, days, opts = {} }) {
  const o = { ...DEFAULTS, ...opts };
  const home = loc.home;
  const t = (p) => tildify(p, home);

  // ---- totals ----
  const usage = emptyUsage();
  const byModel = new Map();
  let cost = 0;
  let costKnown = true;
  for (const s of sessions) {
    for (const c of s.windowCalls) {
      addUsage(usage, c.usage);
      const m = byModel.get(c.model) || { model: c.model, usage: emptyUsage(), calls: 0 };
      addUsage(m.usage, c.usage);
      m.calls++;
      byModel.set(c.model, m);
    }
  }
  for (const m of byModel.values()) {
    m.tokens = totalOf(m.usage);
    m.cost = pricing.costOf(m.model, m.usage);
    if (m.cost == null) costKnown = false;
    else cost += m.cost;
  }
  const totals = {
    tokens: totalOf(usage),
    usage,
    cost,
    costKnown,
    sessions: sessions.filter((s) => !s.isSubagent).length,
    subagentRuns: sessions.filter((s) => s.isSubagent).length,
    calls: sessions.reduce((n, s) => n + s.windowCalls.length, 0),
    byModel: [...byModel.values()].sort((a, b) => b.tokens - a.tokens),
  };

  const mains = sessions.filter((s) => !s.isSubagent && s.cwd);
  const cwds = [...new Set(mains.map((s) => s.cwd))].sort();
  const mcp = config.loadMcpConfig(loc, cwds);
  const findings = [];

  // ---- 1. MCP servers loaded every session but rarely used ----
  const servers = new Map();
  for (const s of mains) {
    for (const [server, tools] of s.mcpLoaded) {
      const e = servers.get(server) || { server, loaded: 0, used: 0, uses: 0, avoidable: 0, cost: 0, cwds: new Map(), toolCount: 0 };
      e.loaded++;
      e.toolCount = Math.max(e.toolCount, tools.size);
      const uses = s.mcpUsed.get(server) || 0;
      e.uses += uses;
      if (uses) e.used++;
      else {
        const perCall = tools.size * o.tokensPerDeferredTool + estTokens(s.mcpInstrChars.get(server) || 0);
        const tokens = perCall * s.windowCalls.length;
        e.avoidable += tokens;
        e.cost += pricing.cacheReadCost(s.mainModel, tokens) || 0;
      }
      const c = e.cwds.get(s.cwd) || { loaded: 0, used: 0 };
      c.loaded++;
      if (uses) c.used++;
      e.cwds.set(s.cwd, c);
      servers.set(server, e);
    }
  }
  for (const e of servers.values()) {
    const share = e.used / e.loaded;
    const unused = e.used === 0;
    const rarely = !unused && e.loaded >= o.rarelyUsedMinSessions && share <= o.rarelyUsedShare;
    if (!unused && !rarely) continue;
    const scopes = new Map();
    for (const cwd of e.cwds.keys()) {
      const sc = config.scopeOf(mcp, cwd, e.server);
      scopes.set(cwd, sc);
    }
    const configured = [...scopes.values()].some(Boolean);
    findings.push({
      category: 'mcp',
      key: e.server,
      unused,
      server: e.server,
      title: unused
        ? `MCP server "${e.server}" loaded in ${e.loaded} session${e.loaded === 1 ? '' : 's'}, never used`
        : `MCP server "${e.server}" used in only ${e.used} of ${e.loaded} sessions`,
      avoidable: e.avoidable,
      cost: e.cost,
      detail: [
        `${e.toolCount} tool${e.toolCount === 1 ? '' : 's'} listed each session; ${e.uses} tool call${e.uses === 1 ? '' : 's'} in total.`,
        `Projects: ${[...e.cwds.keys()].map(t).join(', ')}`,
        `Load cost is an estimate (${o.tokensPerDeferredTool} tokens per listed tool + its instructions, per API call).`,
      ],
      fix: configured
        ? 'Turn it off for the projects where it is not used. tokenfix adds it to a "disabled" list; the server\'s config is kept.'
        : 'It comes from a plugin or a claude.ai connector, so tokenfix can\'t turn it off. Use /mcp or your connector settings.',
      fixable: configured,
      scopes,
      cwdUse: e.cwds,
    });
  }

  // ---- 2. CLAUDE.md files that are too long or repeat themselves ----
  const memByFile = new Map(); // path -> { file, calls, sessions, cost }
  const sessionsLoadingBoth = new Map(); // "a\0b" -> calls
  for (const s of mains) {
    const files = config.memoryFilesFor(loc, s.cwd);
    const calls = s.windowCalls.length;
    for (const f of files) {
      const e = memByFile.get(f.path) || { file: f, calls: 0, sessions: 0, model: s.mainModel };
      e.calls += calls;
      e.sessions++;
      memByFile.set(f.path, e);
    }
    for (let i = 0; i < files.length; i++) {
      for (let j = i + 1; j < files.length; j++) {
        const k = files[i].path + '\0' + files[j].path;
        sessionsLoadingBoth.set(k, (sessionsLoadingBoth.get(k) || 0) + calls);
      }
    }
  }
  for (const e of memByFile.values()) {
    const text = e.file.text;
    const tokens = estTokens(text.length);
    const lines = text.split('\n').length;
    const dup = findDuplicates(text, o.minDuplicateChars);
    const dupTokens = estTokens(dup.removedChars);
    const long = tokens > o.longFileTokens || lines > o.longFileLines;
    if (!long && !dup.removedLines.length) continue;
    const excess = long ? Math.max(0, tokens - dupTokens - o.longFileTokens) : 0;
    const avoidable = (dupTokens + excess) * e.calls;
    const detail = [`About ${tokens.toLocaleString('en-US')} tokens, ${lines} lines, loaded into ${e.sessions} session${e.sessions === 1 ? '' : 's'} (${e.calls.toLocaleString('en-US')} API calls).`];
    if (dup.removedLines.length) detail.push(`${dup.removedLines.length} line${dup.removedLines.length === 1 ? '' : 's'} repeat earlier text in the same file (about ${dupTokens.toLocaleString('en-US')} tokens).`);
    if (long) detail.push(`Longer than ${o.longFileTokens.toLocaleString('en-US')} tokens / ${o.longFileLines} lines. Trimming to that size would save about ${excess.toLocaleString('en-US')} tokens per call (est.).`);
    findings.push({
      category: 'claudemd',
      key: e.file.path,
      file: e.file.path,
      title: `${t(e.file.path)} is ${long && dup.removedLines.length ? 'long and repeats itself' : long ? 'long' : 'repeating itself'}`,
      avoidable,
      cost: pricing.cacheReadCost(e.model, avoidable) || 0,
      detail,
      fix: dup.removedLines.length
        ? 'Remove the repeated lines (tokenfix can do this).' + (long ? ' Then move rarely needed sections into a skill or a rules file with `paths:` so they load only when relevant.' : '')
        : 'Move rarely needed sections into a skill, or a `.claude/rules/` file with `paths:` frontmatter so it loads only for matching files.',
      fixable: dup.removedLines.length > 0,
      dedupe: dup,
    });
  }
  // Text repeated across two files that load together.
  const files = [...memByFile.values()].map((e) => e.file);
  for (let i = 0; i < files.length; i++) {
    for (let j = i + 1; j < files.length; j++) {
      const calls = sessionsLoadingBoth.get(files[i].path + '\0' + files[j].path) || sessionsLoadingBoth.get(files[j].path + '\0' + files[i].path) || 0;
      if (!calls) continue;
      const shared = sharedLines(files[i].text, files[j].text, o.minDuplicateChars);
      if (!shared.length) continue;
      const chars = shared.reduce((n, l) => n + l.length + 1, 0);
      const avoidable = estTokens(chars) * calls;
      const model = memByFile.get(files[i].path).model;
      findings.push({
        category: 'claudemd',
        key: files[i].path + '|' + files[j].path,
        title: `${t(files[i].path)} and ${t(files[j].path)} repeat ${shared.length} line${shared.length === 1 ? '' : 's'}`,
        avoidable,
        cost: pricing.cacheReadCost(model, avoidable) || 0,
        detail: [`Both load together. Example: "${truncate(shared[0].trim(), 80)}"`],
        fix: 'Keep each instruction in one file. tokenfix won\'t pick which file to edit; remove the copy you don\'t want.',
        fixable: false,
      });
    }
  }

  // ---- 3. The same file read again and again in one session ----
  const repeatByFile = new Map();
  for (const s of sessions) {
    const lastRead = new Map(); // key -> true when read and not changed since
    for (const r of s.results) {
      const u = s.toolUses.get(r.toolUseId);
      if (!u || !r.inWindow) continue;
      const fp = u.input.file_path || u.input.notebook_path;
      if (MUTATING_TOOLS.has(u.name) && fp) {
        for (const k of [...lastRead.keys()]) if (k.startsWith(fp + '\0')) lastRead.delete(k);
        continue;
      }
      if (u.name !== 'Read' || !fp || r.isError) continue;
      const key = `${fp}\0${u.input.offset || ''}\0${u.input.limit || ''}`;
      if (lastRead.has(key)) {
        const tokens = r.tokens * Math.max(1, r.carry);
        r.counted = true;
        const e = repeatByFile.get(fp) || { file: fp, repeats: 0, sessions: new Set(), avoidable: 0, cost: 0 };
        e.repeats++;
        e.sessions.add(s.file);
        e.avoidable += tokens;
        e.cost += pricing.cacheReadCost(s.mainModel, tokens) || 0;
        repeatByFile.set(fp, e);
      }
      lastRead.set(key, true);
    }
  }
  for (const e of repeatByFile.values()) {
    findings.push({
      category: 'reads',
      key: e.file,
      title: `${t(e.file)} re-read ${e.repeats} time${e.repeats === 1 ? '' : 's'} without changes`,
      avoidable: e.avoidable,
      cost: e.cost,
      detail: [`In ${e.sessions.size} session${e.sessions.size === 1 ? '' : 's'}. Each copy stays in context for the rest of the session.`],
      fix: 'If this file is needed every time, put the key facts in CLAUDE.md. Otherwise ask for one section (offset/limit) instead of the whole file.',
      fixable: false,
    });
  }

  // ---- 4. Huge tool outputs ----
  const hugeByKind = new Map();
  for (const s of sessions) {
    for (const r of s.results) {
      if (!r.inWindow || r.counted || r.tokens < o.hugeOutputTokens) continue;
      const u = s.toolUses.get(r.toolUseId);
      const kind = outputKind(u);
      const excess = r.tokens - o.reasonableOutputTokens;
      const tokens = excess * Math.max(1, r.carry);
      const e = hugeByKind.get(kind.key) || { ...kind, count: 0, biggest: 0, avoidable: 0, cost: 0 };
      e.count++;
      e.biggest = Math.max(e.biggest, r.tokens);
      e.avoidable += tokens;
      e.cost += pricing.cacheReadCost(s.mainModel, tokens) || 0;
      hugeByKind.set(kind.key, e);
    }
  }
  for (const e of hugeByKind.values()) {
    findings.push({
      category: 'outputs',
      key: e.key,
      title: `${e.label}: ${e.count} output${e.count === 1 ? '' : 's'} over ${(o.hugeOutputTokens / 1000).toFixed(0)}k tokens`,
      avoidable: e.avoidable,
      cost: e.cost,
      detail: [`Largest was about ${e.biggest.toLocaleString('en-US')} tokens. Counted: everything above ${o.reasonableOutputTokens.toLocaleString('en-US')} tokens, for every API call that carried it.`],
      fix: e.advice,
      fixable: false,
    });
  }

  // ---- 5. Expensive models used for simple tasks ----
  const simpleGroups = new Map();
  for (const s of sessions) {
    const calls = s.windowCalls.filter((c) => pricing.tierOf(c.model) === 'top');
    if (!calls.length || calls.length !== s.windowCalls.length) continue;
    const tools = calls.flatMap((c) => c.tools);
    const readOnly = tools.every((n) => READ_ONLY_TOOLS.has(n));
    const avgOut = calls.reduce((n, c) => n + c.usage.output, 0) / calls.length;
    if (!readOnly || avgOut > o.simpleMaxAvgOutput) continue;
    if (!s.isSubagent && calls.length > 3) continue; // main sessions: only short Q&A
    const key = s.isSubagent ? `subagent:${s.agentType || 'unknown'}` : 'main:short';
    const model = s.mainModel;
    const g = simpleGroups.get(key) || { key, isSubagent: s.isSubagent, agentType: s.agentType, isBuiltIn: s.agentBuiltIn, runs: 0, tokens: 0, cost: 0, cheaper: 0, models: new Set() };
    g.runs++;
    g.tokens += s.totalTokens;
    g.models.add(model);
    const actual = pricing.costOf(model, s.usage) || 0;
    const alt = pricing.costOf(pricing.CHEAPER_MODEL, s.usage) || 0;
    g.cost += actual;
    g.cheaper += alt;
    simpleGroups.set(key, g);
  }
  for (const g of simpleGroups.values()) {
    const saving = g.cost - g.cheaper;
    if (saving <= 0) continue;
    const models = [...g.models].join(', ');
    findings.push({
      category: 'models',
      key: g.key,
      title: g.isSubagent
        ? `"${g.agentType || 'unknown'}" subagent ran on ${models} for read-only work (${g.runs} run${g.runs === 1 ? '' : 's'})`
        : `${g.runs} short read-only session${g.runs === 1 ? '' : 's'} on ${models}`,
      avoidable: 0, // switching models changes cost, not tokens
      affectedTokens: g.tokens,
      cost: saving,
      detail: [`${g.tokens.toLocaleString('en-US')} tokens. Only read-only tools and short replies. On ${pricing.CHEAPER_MODEL} the same tokens would cost about ${fmtPct(saving / g.cost)} less (est.).`],
      fix: g.isSubagent
        ? (g.isBuiltIn
          ? 'It is a built-in agent: ask Claude to start it with model "sonnet" or "haiku" (the Agent tool takes a model), or say so in CLAUDE.md.'
          : 'Set `model: sonnet` (or `haiku`) in that agent\'s frontmatter.')
        : 'For quick questions, switch with /model before asking, then switch back.',
      fixable: false,
    });
  }

  findings.sort((a, b) => b.avoidable - a.avoidable || b.cost - a.cost);
  const avoidable = Math.min(totals.tokens, findings.reduce((n, f) => n + f.avoidable, 0));
  return { now, days, totals, findings, avoidable, mcp, cwds, opts: o };
}

function outputKind(u) {
  if (!u) return { key: 'unknown', label: 'Unknown tool', advice: 'Ask for shorter output.' };
  if (u.name === 'Bash') {
    const cmd = String(u.input.command || '').trim().replace(/^(cd [^&;]+(&&|;)\s*)+/, '');
    const words = cmd.split(/\s+/).filter((w) => !/^[A-Z_]+=/.test(w)).slice(0, 2).join(' ');
    return {
      key: 'Bash:' + words,
      label: `Bash \`${words || '?'}\``,
      advice: `Make \`${words}\` quieter: pipe it through \`tail -n 50\` or \`grep\`, or use its quiet/summary flag. A line in CLAUDE.md can tell Claude to do this every time.`,
    };
  }
  if (u.name === 'Read') return { key: 'Read', label: 'Read (whole files)', advice: 'Read large files in parts (offset/limit), or Grep for the part you need first.' };
  if (u.name === 'Grep') return { key: 'Grep', label: 'Grep', advice: 'Narrow searches with a path or glob, and use files-only output first.' };
  if (u.name === 'WebFetch') return { key: 'WebFetch', label: 'WebFetch', advice: 'Ask WebFetch a narrow question about the page instead of for the whole page.' };
  if (u.server) return { key: u.name, label: `MCP \`${u.name}\``, advice: 'Use the tool\'s filter or limit arguments, if it has them.' };
  return { key: u.name, label: u.name, advice: 'Ask for shorter output.' };
}

// Exact repeats inside one file: whole paragraphs first, then single lines.
// Code fences and headings are left alone.
function findDuplicates(text, minChars) {
  const lines = text.split('\n');
  const inFence = [];
  let fence = false;
  for (const l of lines) {
    const toggles = /^\s*(```|~~~)/.test(l);
    inFence.push(fence || toggles);
    if (toggles) fence = !fence;
  }
  const remove = new Set();
  const norm = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase();

  // paragraphs: runs of non-blank, non-fenced lines
  const seenBlocks = new Set();
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].trim() || inFence[i]) { i++; continue; }
    let j = i;
    while (j < lines.length && lines[j].trim() && !inFence[j]) j++;
    if (j - i >= 2) {
      const key = lines.slice(i, j).map(norm).join('\n');
      if (key.length >= minChars) {
        if (seenBlocks.has(key)) {
          for (let k = i; k < j; k++) remove.add(k);
          if (i > 0 && !lines[i - 1].trim()) remove.add(i - 1);
        } else seenBlocks.add(key);
      }
    }
    i = j;
  }
  // single lines
  const seenLines = new Set();
  for (let k = 0; k < lines.length; k++) {
    if (remove.has(k) || inFence[k]) continue;
    const n = norm(lines[k]);
    if (n.length < minChars || n.startsWith('#')) continue;
    if (seenLines.has(n)) remove.add(k);
    else seenLines.add(n);
  }
  // Don't leave two blank lines where something was taken out.
  let prevKeptBlank = false;
  let removedSincePrev = false;
  for (let k = 0; k < lines.length; k++) {
    if (remove.has(k)) {
      removedSincePrev = true;
      continue;
    }
    const blank = !lines[k].trim();
    if (blank && prevKeptBlank && removedSincePrev) remove.add(k);
    else {
      prevKeptBlank = blank;
      removedSincePrev = false;
    }
  }
  const removedLines = [...remove].sort((a, b) => a - b).filter((k) => lines[k].trim());
  const removedChars = removedLines.reduce((n, k) => n + lines[k].length + 1, 0);
  const newText = lines.filter((_, k) => !remove.has(k)).join('\n');
  return { removedLines, removedChars, newText };
}

function sharedLines(a, b, minChars) {
  const norm = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const setA = new Set(a.split('\n').map(norm).filter((l) => l.length >= minChars && !l.startsWith('#') && !l.startsWith('```')));
  const out = [];
  const seen = new Set();
  for (const l of b.split('\n')) {
    const n = norm(l);
    if (setA.has(n) && !seen.has(n)) {
      seen.add(n);
      out.push(l);
    }
  }
  return out;
}

function truncate(s, n) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function fmtPct(x) {
  return Math.round(x * 100) + '%';
}

module.exports = { analyze, findDuplicates, DEFAULTS };
