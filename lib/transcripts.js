'use strict';
// Reads Claude Code session transcripts (~/.claude/projects/<project>/<session>.jsonl
// and <session>/subagents/agent-*.jsonl). The docs call this format internal, so
// every field is read defensively and lines that don't parse are skipped.
const fs = require('fs');
const path = require('path');
const { TOKENS_PER_IMAGE, estTokens, listDir, isDir, readJson } = require('./util');

function findTranscriptFiles(projectsDir, sinceMs) {
  const out = [];
  for (const proj of listDir(projectsDir)) {
    const projDir = path.join(projectsDir, proj);
    if (!isDir(projDir)) continue;
    for (const name of listDir(projDir)) {
      const full = path.join(projDir, name);
      if (name.endsWith('.jsonl')) {
        if (recentEnough(full, sinceMs)) {
          out.push({ file: full, projectDir: proj, sessionId: name.slice(0, -6), isSubagent: false });
        }
      } else if (isDir(path.join(full, 'subagents'))) {
        const subDir = path.join(full, 'subagents');
        for (const sub of listDir(subDir)) {
          if (!sub.endsWith('.jsonl')) continue;
          const subFile = path.join(subDir, sub);
          if (recentEnough(subFile, sinceMs)) {
            out.push({ file: subFile, projectDir: proj, sessionId: name, isSubagent: true });
          }
        }
      }
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

function recentEnough(file, sinceMs) {
  try {
    return fs.statSync(file).mtimeMs >= sinceMs;
  } catch {
    return false;
  }
}

function measureContent(content) {
  if (content == null) return { chars: 0, images: 0 };
  if (typeof content === 'string') return { chars: content.length, images: 0 };
  if (Array.isArray(content)) {
    let chars = 0;
    let images = 0;
    for (const b of content) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'image') images++;
      else if (typeof b.text === 'string') chars += b.text.length;
      else chars += JSON.stringify(b).length;
    }
    return { chars, images };
  }
  return { chars: JSON.stringify(content).length, images: 0 };
}

function mcpServerOf(toolName) {
  if (typeof toolName !== 'string' || !toolName.startsWith('mcp__')) return null;
  const rest = toolName.slice(5);
  const i = rest.indexOf('__');
  return i > 0 ? rest.slice(0, i) : null;
}

function emptyUsage() {
  return { input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 };
}

function readUsage(u) {
  const out = emptyUsage();
  if (!u || typeof u !== 'object') return out;
  out.input = num(u.input_tokens);
  out.cacheRead = num(u.cache_read_input_tokens);
  out.output = num(u.output_tokens);
  const created = num(u.cache_creation_input_tokens);
  const split = u.cache_creation;
  if (split && typeof split === 'object') {
    out.cacheWrite1h = num(split.ephemeral_1h_input_tokens);
    out.cacheWrite5m = num(split.ephemeral_5m_input_tokens);
    const rest = created - out.cacheWrite1h - out.cacheWrite5m;
    if (rest > 0) out.cacheWrite5m += rest;
  } else {
    out.cacheWrite5m = created;
  }
  return out;
}

function num(x) {
  return typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0;
}

function totalOf(u) {
  return u.input + u.cacheWrite5m + u.cacheWrite1h + u.cacheRead + u.output;
}

function addUsage(a, b) {
  for (const k of Object.keys(a)) a[k] += b[k];
  return a;
}

/**
 * Parse one transcript file into a session summary.
 * Window: only API calls with sinceMs <= timestamp < untilMs are counted.
 */
function parseTranscript(info, sinceMs, untilMs) {
  let text;
  try {
    text = fs.readFileSync(info.file, 'utf8');
  } catch {
    return null;
  }
  const s = {
    file: info.file,
    projectDir: info.projectDir,
    sessionId: info.sessionId,
    isSubagent: info.isSubagent,
    agentType: null,
    cwd: null,
    calls: [], // unique API responses, in order
    toolUses: new Map(), // tool_use id -> { name, input, server }
    results: [], // tool results, in order
    timeline: [], // { k: 'call'|'result'|'compact', ref }
    mcpLoaded: new Map(), // server -> Set(tool names) seen loading
    mcpInstrChars: new Map(), // server -> chars of server instructions
    mcpUsed: new Map(), // server -> count of tool calls (in window)
    badLines: 0,
  };
  if (info.isSubagent) {
    const meta = readJson(info.file.replace(/\.jsonl$/, '.meta.json')).data;
    if (meta && typeof meta.agentType === 'string') s.agentType = meta.agentType;
    if (meta && meta.isBuiltIn === true) s.agentBuiltIn = true;
  }

  const callById = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let d;
    try {
      d = JSON.parse(line);
    } catch {
      s.badLines++;
      continue;
    }
    if (!d || typeof d !== 'object') continue;
    if (!s.cwd && typeof d.cwd === 'string') s.cwd = d.cwd;
    const ts = Date.parse(d.timestamp);
    const inWindow = Number.isFinite(ts) ? ts >= sinceMs && ts < untilMs : false;

    if (d.type === 'system' && d.subtype === 'compact_boundary') {
      s.timeline.push({ k: 'compact' });
      continue;
    }
    if (d.isCompactSummary) s.timeline.push({ k: 'compact' });

    const att = d.attachment;
    if (att && typeof att === 'object') {
      readAttachment(s, att);
      continue;
    }

    const msg = d.message;
    if (!msg || typeof msg !== 'object') continue;

    if (d.type === 'assistant' && msg.role === 'assistant') {
      if (msg.model === '<synthetic>') continue;
      const id = msg.id || d.requestId || d.uuid;
      // One API response is written as several lines that share message.id and
      // each repeat the full usage block. Count it once.
      let call = callById.get(id);
      if (!call) {
        call = { id, model: msg.model || 'unknown', ts, inWindow, usage: readUsage(msg.usage), tools: [] };
        callById.set(id, call);
        s.calls.push(call);
        s.timeline.push({ k: 'call', ref: call });
      }
      for (const b of Array.isArray(msg.content) ? msg.content : []) {
        if (b && b.type === 'tool_use' && b.id) {
          const server = mcpServerOf(b.name);
          s.toolUses.set(b.id, { name: b.name, input: b.input || {}, server });
          call.tools.push(b.name);
          if (server && call.inWindow) s.mcpUsed.set(server, (s.mcpUsed.get(server) || 0) + 1);
        }
      }
      continue;
    }

    if (d.type === 'user' && Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (!b || b.type !== 'tool_result') continue;
        const { chars, images } = measureContent(b.content);
        const r = {
          toolUseId: b.tool_use_id,
          chars,
          images,
          tokens: estTokens(chars) + images * TOKENS_PER_IMAGE,
          isError: !!b.is_error,
          inWindow,
          carry: 0,
          counted: false,
        };
        s.results.push(r);
        s.timeline.push({ k: 'result', ref: r });
      }
    }
  }

  // carry = how many later API calls re-sent this tool result as context,
  // until the session ended or was compacted.
  let after = 0;
  for (let i = s.timeline.length - 1; i >= 0; i--) {
    const e = s.timeline[i];
    if (e.k === 'call' && e.ref.inWindow) after++;
    else if (e.k === 'compact') after = 0;
    else if (e.k === 'result') e.ref.carry = after;
  }

  s.windowCalls = s.calls.filter((c) => c.inWindow);
  s.usage = s.windowCalls.reduce((acc, c) => addUsage(acc, c.usage), emptyUsage());
  s.totalTokens = totalOf(s.usage);
  s.mainModel = dominantModel(s.windowCalls);
  return s;
}

function readAttachment(s, att) {
  if (att.type === 'deferred_tools_delta') {
    for (const name of arr(att.addedNames)) {
      const server = mcpServerOf(name);
      if (!server) continue;
      if (!s.mcpLoaded.has(server)) s.mcpLoaded.set(server, new Set());
      s.mcpLoaded.get(server).add(name);
    }
  } else if (att.type === 'mcp_instructions_delta') {
    const names = arr(att.addedNames);
    const blocks = arr(att.addedBlocks);
    names.forEach((name, i) => {
      const server = String(name).replace(/[^A-Za-z0-9_-]/g, '_');
      const chars = typeof blocks[i] === 'string' ? blocks[i].length : 0;
      s.mcpInstrChars.set(server, Math.max(s.mcpInstrChars.get(server) || 0, chars));
      if (!s.mcpLoaded.has(server)) s.mcpLoaded.set(server, new Set());
    });
  }
}

function arr(x) {
  return Array.isArray(x) ? x : [];
}

function dominantModel(calls) {
  const byModel = new Map();
  for (const c of calls) byModel.set(c.model, (byModel.get(c.model) || 0) + totalOf(c.usage));
  let best = null;
  let bestN = -1;
  for (const [m, n] of byModel) if (n > bestN) [best, bestN] = [m, n];
  return best;
}

function loadSessions(projectsDir, sinceMs, untilMs) {
  const files = findTranscriptFiles(projectsDir, sinceMs);
  const sessions = [];
  for (const f of files) {
    const s = parseTranscript(f, sinceMs, untilMs);
    if (s && s.windowCalls.length) sessions.push(s);
  }
  return sessions;
}

module.exports = {
  findTranscriptFiles,
  parseTranscript,
  loadSessions,
  mcpServerOf,
  readUsage,
  totalOf,
  addUsage,
  emptyUsage,
};
