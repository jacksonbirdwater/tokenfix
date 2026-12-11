'use strict';
// Local price table, USD per million tokens. Used only for the "est." cost
// figures; tokens are always the main number. Edit freely if prices change.
// Taken from Anthropic's published model table, November 2026.
// Cache writes bill at 1.25x input (5-minute TTL) or 2x input (1-hour TTL).
const PRICES_AS_OF = '2026-11';

// [model id prefix, input, output, cache read]. Longest prefixes first.
const TABLE = [
  ['claude-fable-5-2', 8, 40, 0.2],
  ['claude-mythos-5-2', 8, 40, 0.2],
  ['claude-fable-5-1', 10, 50, 0.25],
  ['claude-mythos-5-1', 10, 50, 0.25],
  ['claude-fable-5', 10, 50, 1.0],
  ['claude-mythos-5', 10, 50, 1.0],
  ['claude-opus-5-5', 4, 20, 0.2],
  ['claude-opus-5', 5, 25, 0.5],
  ['claude-opus-4-8', 5, 25, 0.5],
  ['claude-opus-4-7', 5, 25, 0.5],
  ['claude-opus-4-6', 5, 25, 0.5],
  ['claude-opus-4-5', 5, 25, 0.5],
  ['claude-opus-4', 15, 75, 1.5],
  ['claude-sonnet-5-5', 2, 10, 0.1],
  ['claude-sonnet-5', 2, 10, 0.2],
  ['claude-sonnet-4', 3, 15, 0.3],
  ['claude-haiku-5-5', 0.1, 0.5, 0.01],
  ['claude-haiku-4', 1, 5, 0.1],
];

// The model tokenfix suggests for simple work on an expensive model.
const CHEAPER_MODEL = 'claude-sonnet-5-5';

function normalizeModel(model) {
  if (!model) return '';
  return String(model)
    .toLowerCase()
    .replace(/\[.*?\]$/, '') // e.g. "[1m]" context suffix
    .replace(/^(us|eu|global|apac)\.anthropic\./, '')
    .replace(/^anthropic\./, '');
}

function priceFor(model) {
  const m = normalizeModel(model);
  for (const [prefix, input, output, cacheRead] of TABLE) {
    if (m.startsWith(prefix)) return { input, output, cacheRead };
  }
  return null;
}

// "top" = the most expensive families, the ones worth checking for simple work.
function tierOf(model) {
  const m = normalizeModel(model);
  if (/^claude-(fable|mythos|opus)/.test(m)) return 'top';
  if (/^claude-sonnet/.test(m)) return 'mid';
  if (/^claude-haiku/.test(m)) return 'small';
  return 'unknown';
}

// u: { input, cacheWrite5m, cacheWrite1h, cacheRead, output }
function costOf(model, u) {
  const p = priceFor(model);
  if (!p) return null;
  return (
    (u.input * p.input +
      u.cacheWrite5m * p.input * 1.25 +
      u.cacheWrite1h * p.input * 2 +
      u.cacheRead * p.cacheRead +
      u.output * p.output) /
    1e6
  );
}

function cacheReadCost(model, tokens) {
  const p = priceFor(model);
  return p ? (tokens * p.cacheRead) / 1e6 : null;
}

module.exports = { PRICES_AS_OF, CHEAPER_MODEL, priceFor, tierOf, costOf, cacheReadCost, normalizeModel };
