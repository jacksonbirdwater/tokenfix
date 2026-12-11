'use strict';
// Turns findings into proposed edits. `list` only writes tokenfix's own
// pending.json; `apply` changes one user file, after backing it up.
const fs = require('fs');
const path = require('path');
const { sha256, readText, detectIndent, atomicWrite, tildify, fmtTokens } = require('./util');
const { unifiedDiff } = require('./diff');
const backup = require('./backup');

function pendingPath(dataDir) {
  return path.join(dataDir, 'pending.json');
}

// ---- edit operations ----------------------------------------------------------
// json-add: add `value` to the array at `pointer` (creating objects/array as
// needed, but never creating a missing project entry in ~/.claude.json).
// Nothing is ever removed from a JSON config file.

function applyOp(op, currentText) {
  if (op.type === 'replace-text') {
    if (currentText == null || sha256(currentText) !== op.beforeSha) {
      throw new Error(`${op.file} changed since the fix was listed. Run /tokenfix:fix again.`);
    }
    return op.after;
  }
  if (op.type === 'json-add') {
    let data = {};
    let indent = 2;
    let trailingNewline = true;
    if (currentText != null) {
      try {
        data = JSON.parse(currentText);
      } catch {
        throw new Error(`${op.file} is not valid JSON, so tokenfix won't touch it.`);
      }
      indent = detectIndent(currentText);
      trailingNewline = currentText.endsWith('\n');
      const roundTrip = JSON.stringify(data, null, indent) + (trailingNewline ? '\n' : '');
      if (roundTrip !== currentText) {
        throw new Error(`${op.file} uses formatting tokenfix can't keep exactly, so it won't rewrite it. Make this change by hand or with /mcp instead.`);
      }
    }
    let node = data;
    op.pointer.slice(0, -1).forEach((key, i) => {
      if (node[key] == null) {
        if (op.mustExist && i < op.mustExist) throw new Error(`${op.pointer.slice(0, i + 1).join(' > ')} is missing in ${op.file}.`);
        node[key] = {};
      }
      if (typeof node[key] !== 'object' || Array.isArray(node[key])) throw new Error(`Unexpected shape at ${key} in ${op.file}.`);
      node = node[key];
    });
    const last = op.pointer[op.pointer.length - 1];
    if (node[last] == null) node[last] = [];
    if (!Array.isArray(node[last])) throw new Error(`${last} in ${op.file} is not a list.`);
    for (const v of op.values) if (!node[last].includes(v)) node[last].push(v);
    return JSON.stringify(data, null, indent) + (trailingNewline ? '\n' : '');
  }
  throw new Error(`Unknown edit type ${op.type}`);
}

// ---- proposals -----------------------------------------------------------------

function buildProposals(analysis, loc) {
  const proposals = [];
  const home = loc.home;
  for (const f of analysis.findings) {
    if (!f.fixable) continue;
    if (f.category === 'mcp') {
      // Group edits by file: one proposal per (server, file).
      const byFile = new Map();
      for (const [cwd, use] of f.cwdUse) {
        // Only where it went unused, or (rarely used servers) where it was used
        // in no more than the rarely-used share of sessions.
        if (use.used > 0 && (f.unused || use.used / use.loaded > analysis.opts.rarelyUsedShare)) continue;
        const sc = f.scopes.get(cwd);
        if (!sc) continue;
        const p = analysis.mcp.projects[cwd];
        if (sc.scope === 'project') {
          if (p && p.disabledMcpjson.has(sc.name)) continue;
          const file = path.join(cwd, '.claude', 'settings.local.json');
          byFile.set(file, { type: 'json-add', file, pointer: ['disabledMcpjsonServers'], values: [sc.name], projects: [cwd] });
        } else {
          if (!p || !p.hasEntry || p.disabledMcpServers.has(sc.name)) continue;
          const file = analysis.mcp.claudeJsonPath;
          const op = byFile.get(file + '\0' + cwd) || { type: 'json-add', file, pointer: ['projects', cwd, 'disabledMcpServers'], values: [sc.name], mustExist: 2, projects: [cwd] };
          byFile.set(file + '\0' + cwd, op);
        }
      }
      const ops = [...byFile.values()];
      // Merge ~/.claude.json edits for several projects into one proposal.
      const cj = ops.filter((o) => o.file === analysis.mcp.claudeJsonPath);
      const others = ops.filter((o) => o.file !== analysis.mcp.claudeJsonPath);
      if (cj.length) proposals.push(mcpProposal(f, cj, home));
      for (const o of others) proposals.push(mcpProposal(f, [o], home));
    } else if (f.category === 'claudemd' && f.dedupe) {
      const before = readText(f.file);
      if (before == null) continue;
      const op = { type: 'replace-text', file: f.file, beforeSha: sha256(before), after: f.dedupe.newText };
      proposals.push(finish({
        kind: 'claudemd-dedupe',
        title: `Remove ${f.dedupe.removedLines.length} repeated line${f.dedupe.removedLines.length === 1 ? '' : 's'} from ${tildify(f.file, home)}`,
        why: f.title,
        saves: f.avoidable,
        file: f.file,
        ops: [op],
        diff: unifiedDiff(before, op.after, tildify(f.file, home).replace(/^~\//, '')),
      }));
    }
  }
  return proposals;
}

function mcpProposal(f, ops, home) {
  const file = ops[0].file;
  const before = readText(file);
  let after = before;
  let error = null;
  try {
    for (const o of ops) after = applyOp(o, after);
  } catch (e) {
    error = e.message;
  }
  const projects = ops.flatMap((o) => o.projects).map((p) => tildify(p, home));
  const isClaudeJson = ops[0].pointer[0] === 'projects';
  return finish({
    kind: 'mcp-disable',
    title: `Turn off MCP server "${ops[0].values[0]}" in ${projects.length === 1 ? projects[0] : projects.length + ' projects'}`,
    why: f.title,
    saves: f.avoidable,
    file,
    ops,
    note: (f.unused ? '' : 'You did use this server a little; turn it back on with /mcp when you need it. ') + (isClaudeJson
      ? 'Adds the server to that project\'s disabledMcpServers list in ~/.claude.json (the list /mcp writes). The server\'s config is kept. Restart Claude Code afterwards. A running Claude Code session can rewrite this file; if the change disappears, turn the server off with /mcp instead.'
      : 'Adds the server to disabledMcpjsonServers in your personal, uncommitted settings.local.json. .mcp.json is not changed.'),
    error,
    diff: error ? '' : unifiedDiff(before, after, tildify(file, home).replace(/^~\//, '')),
  });
}

function finish(p) {
  p.id = sha256(p.kind + JSON.stringify(p.ops)).slice(0, 8);
  return p;
}

function writePending(dataDir, proposals) {
  fs.mkdirSync(dataDir, { recursive: true });
  const slim = proposals.filter((p) => !p.error).map(({ id, kind, title, file, ops }) => ({ id, kind, title, file, ops }));
  fs.writeFileSync(pendingPath(dataDir), JSON.stringify({ created: new Date().toISOString(), proposals: slim }, null, 2) + '\n', { mode: 0o600 });
}

function renderList(proposals, analysis, home) {
  const out = [];
  const ok = proposals.filter((p) => !p.error);
  out.push(ok.length ? `${ok.length} fix${ok.length === 1 ? '' : 'es'} ready. Nothing has been changed yet.` : 'No automatic fixes to offer. Nothing has been changed.');
  for (const p of ok) {
    out.push('');
    out.push(`### Fix ${p.id}: ${p.title}`);
    out.push(`Why: ${p.why}. Saves about ${fmtTokens(p.saves)} tokens a week (est.).`);
    if (p.note) out.push(`Note: ${p.note}`);
    out.push(`File: ${tildify(p.file, home)}${readText(p.file) == null ? ' (new file)' : ''}`);
    out.push('```diff');
    out.push(p.diff);
    out.push('```');
  }
  const failed = proposals.filter((p) => p.error);
  if (failed.length) {
    out.push('');
    out.push('### Fixes tokenfix could not prepare');
    for (const p of failed) out.push(`- ${p.title}: ${p.error}`);
  }
  const manual = analysis.findings.filter((f) => !f.fixable);
  if (manual.length) {
    out.push('');
    out.push('### Suggestions to do by hand');
    for (const f of manual.slice(0, 10)) out.push(`- ${f.title}. ${f.fix}`);
  }
  return out.join('\n') + '\n';
}

function apply(dataDir, id) {
  let pending;
  try {
    pending = JSON.parse(fs.readFileSync(pendingPath(dataDir), 'utf8'));
  } catch {
    throw new Error('No fixes listed yet. Run /tokenfix:fix first.');
  }
  const p = pending.proposals.find((x) => x.id === id);
  if (!p) throw new Error(`No listed fix with id ${id}. Run /tokenfix:fix again.`);
  const before = readText(p.file);
  let after = before;
  for (const op of p.ops) after = applyOp(op, after);
  if (after === before) return { result: 'nothing to change; already applied', file: p.file };
  const m = backup.createBackup(dataDir, p.file, { proposalId: p.id, title: p.title });
  atomicWrite(p.file, after);
  if (p.file.endsWith('.json')) JSON.parse(fs.readFileSync(p.file, 'utf8')); // sanity check
  m.sha256After = sha256(fs.readFileSync(p.file));
  backup.saveManifest(dataDir, m);
  return { result: 'applied', file: p.file, backupId: m.id, backupDir: path.join(backup.backupsDir(dataDir), m.id) };
}

module.exports = { buildProposals, renderList, writePending, apply, applyOp };
