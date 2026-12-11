'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Rough text-to-token conversion. Transcripts record exact usage for API calls,
// but not for individual pieces of context (a tool result, a CLAUDE.md file),
// so those are estimated at ~4 characters per token.
const CHARS_PER_TOKEN = 4;
const TOKENS_PER_IMAGE = 1600;

function estTokens(chars) {
  return Math.round(chars / CHARS_PER_TOKEN);
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function fmtTokens(n) {
  n = Math.round(n);
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e4) return Math.round(n / 1e3) + 'k';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return String(n);
}

function fmtUsd(n) {
  if (n == null || Number.isNaN(n)) return 'n/a';
  if (n < 0.01) return '<$0.01';
  if (n < 100) return '$' + n.toFixed(2);
  return '$' + Math.round(n).toLocaleString('en-US');
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function readJson(file) {
  const text = readText(file);
  if (text == null) return { text: null, data: null };
  try {
    return { text, data: JSON.parse(text) };
  } catch {
    return { text, data: null, error: 'invalid JSON' };
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function listDir(p) {
  try {
    return fs.readdirSync(p);
  } catch {
    return [];
  }
}

// Detect the indentation a JSON file was written with, so a rewrite keeps it.
function detectIndent(text) {
  const m = /^[{[]\r?\n([ \t]+)\S/.exec(text);
  if (!m) return 2;
  return m[1].startsWith('\t') ? '\t' : m[1].length;
}

// Write via a temp file and rename, keeping the original file mode.
function atomicWrite(file, text) {
  let mode;
  try {
    mode = fs.statSync(file).mode & 0o777;
  } catch {
    mode = undefined;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tokenfix-${process.pid}-${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, mode != null ? { mode } : undefined);
  fs.renameSync(tmp, file);
}

function tildify(p, home) {
  if (home && (p === home || p.startsWith(home + path.sep))) return '~' + p.slice(home.length);
  return p;
}

module.exports = {
  CHARS_PER_TOKEN,
  TOKENS_PER_IMAGE,
  estTokens,
  sha256,
  fmtTokens,
  fmtUsd,
  readText,
  readJson,
  isFile,
  isDir,
  listDir,
  detectIndent,
  atomicWrite,
  tildify,
};
