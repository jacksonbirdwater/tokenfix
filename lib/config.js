'use strict';
// Finds the config files Claude Code documents: ~/.claude.json (user and local
// MCP scope), <project>/.mcp.json (project scope), settings files, and the
// CLAUDE.md memory files a session in a given directory loads. Read-only.
const fs = require('fs');
const path = require('path');
const { readJson, readText, isFile, isDir, listDir } = require('./util');

function locations(home, env = process.env) {
  home = realDir(home);
  const configDir = env.CLAUDE_CONFIG_DIR ? realDir(env.CLAUDE_CONFIG_DIR) : path.join(home, '.claude');
  const claudeJson = env.CLAUDE_CONFIG_DIR ? path.join(configDir, '.claude.json') : path.join(home, '.claude.json');
  return {
    home,
    configDir,
    claudeJson,
    projectsDir: path.join(configDir, 'projects'),
    userSettings: path.join(configDir, 'settings.json'),
  };
}

// Absolute path with symlinks resolved, so one file is never counted as two.
function realDir(p) {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

// MCP tool names use the server name with anything outside [A-Za-z0-9_-] as "_".
function normServer(name) {
  return String(name).replace(/[^A-Za-z0-9_-]/g, '_');
}

function keysOf(obj) {
  return obj && typeof obj === 'object' && !Array.isArray(obj) ? Object.keys(obj) : [];
}

function loadMcpConfig(loc, cwds) {
  const cj = readJson(loc.claudeJson);
  const claude = cj.data || {};
  const userServers = keysOf(claude.mcpServers);
  const projects = {};
  for (const cwd of cwds) {
    const projEntry = (claude.projects && claude.projects[cwd]) || null;
    const mcpJsonPath = path.join(cwd, '.mcp.json');
    const mcpJson = readJson(mcpJsonPath).data;
    const disabledMcpjson = new Set();
    for (const f of [loc.userSettings, path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')]) {
      const d = readJson(f).data;
      for (const n of (d && Array.isArray(d.disabledMcpjsonServers) ? d.disabledMcpjsonServers : [])) disabledMcpjson.add(n);
    }
    projects[cwd] = {
      hasEntry: !!projEntry,
      localServers: keysOf(projEntry && projEntry.mcpServers),
      projectServers: keysOf(mcpJson && mcpJson.mcpServers),
      mcpJsonPath,
      disabledMcpjson,
      disabledMcpServers: new Set(projEntry && Array.isArray(projEntry.disabledMcpServers) ? projEntry.disabledMcpServers : []),
    };
  }
  return { claudeJsonPath: loc.claudeJson, claudeJsonValid: !!cj.data, userServers, projects };
}

// Where a server seen in a session's transcript was configured, by precedence:
// local, then project, then user. null = plugin or claude.ai connector.
function scopeOf(mcp, cwd, server) {
  const p = mcp.projects[cwd];
  const match = (list) => list.find((n) => normServer(n) === server);
  if (p) {
    const local = match(p.localServers);
    if (local) return { scope: 'local', name: local };
    const proj = match(p.projectServers);
    if (proj) return { scope: 'project', name: proj };
  }
  const user = match(mcp.userServers);
  if (user) return { scope: 'user', name: user };
  return null;
}

// ---- CLAUDE.md ---------------------------------------------------------------

function hasPathsFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  return !!(m && /^paths\s*:/m.test(m[1]));
}

function rulesIn(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of listDir(d).sort()) {
      const full = path.join(d, name);
      if (isDir(full)) walk(full);
      else if (name.endsWith('.md')) out.push(full);
    }
  };
  if (isDir(dir)) walk(dir);
  return out;
}

const IMPORT_RE = /(^|\s)@((?:~|\.{1,2})?\/[^\s`)]+|[A-Za-z0-9_.-]+\/[^\s`)]*|[A-Za-z0-9_-]+\.md)/g;

function importsOf(file, text, home) {
  const out = [];
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    for (const m of line.matchAll(IMPORT_RE)) {
      let p = m[2];
      if (p.startsWith('~/')) p = path.join(home, p.slice(2));
      else if (!path.isAbsolute(p)) p = path.resolve(path.dirname(file), p);
      out.push(p);
    }
  }
  return out;
}

/**
 * Memory files loaded at startup for a session in `cwd`, in load order.
 * Rules with `paths:` frontmatter load only for matching files, so they are skipped.
 */
function memoryFilesFor(loc, cwd) {
  const found = [];
  const seen = new Set();
  const add = (file, kind, depth = 0) => {
    if (!isFile(file)) return;
    file = realDir(file);
    if (seen.has(file)) return;
    const text = readText(file);
    if (text == null) return;
    if (kind === 'rule' && hasPathsFrontmatter(text)) return;
    seen.add(file);
    found.push({ path: file, kind, text });
    if (depth < 5) for (const imp of importsOf(file, text, loc.home)) add(imp, 'import', depth + 1);
  };

  add(path.join(loc.configDir, 'CLAUDE.md'), 'user');
  for (const r of rulesIn(path.join(loc.configDir, 'rules'))) add(r, 'rule');

  const dirs = [];
  let d = realDir(cwd);
  while (true) {
    const parent = path.dirname(d);
    if (parent === d) break; // filesystem root is not scanned
    dirs.unshift(d);
    d = parent;
  }
  for (const dir of dirs) {
    add(path.join(dir, 'CLAUDE.md'), 'project');
    add(path.join(dir, '.claude', 'CLAUDE.md'), 'project');
    add(path.join(dir, 'CLAUDE.local.md'), 'local');
    if (dir !== loc.home) for (const r of rulesIn(path.join(dir, '.claude', 'rules'))) add(r, 'rule');
  }
  return found;
}

module.exports = { locations, normServer, loadMcpConfig, scopeOf, memoryFilesFor, importsOf };
