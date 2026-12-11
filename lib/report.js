'use strict';
const { fmtTokens, fmtUsd } = require('./util');
const pricing = require('./pricing');

const CATEGORY_NAMES = {
  mcp: 'Unused MCP servers',
  claudemd: 'CLAUDE.md size and repeats',
  reads: 'Repeated file reads',
  outputs: 'Huge tool outputs',
  models: 'Expensive model for simple work',
};

function period(days) {
  return days === 7 ? 'last week' : `in the last ${days} days`;
}

function topFixPhrase(a) {
  const fs = a.findings;
  if (!fs.length) return null;
  const top = fs[0].avoidable > 0 ? fs[0] : [...fs].sort((x, y) => y.cost - x.cost)[0];
  switch (top.category) {
    case 'mcp': {
      const n = fs.filter((f) => f.category === 'mcp' && f.unused && f.fixable).length;
      if (top.unused && n > 1) return `disable ${n} unused MCP servers`;
      return top.unused ? `disable the unused MCP server "${top.server}"` : `disable the rarely used MCP server "${top.server}"`;
    }
    case 'claudemd':
      return top.fixable ? `remove repeated lines from ${shortPath(top.file)}` : `shorten ${top.file ? shortPath(top.file) : 'your CLAUDE.md files'}`;
    case 'reads':
      return `stop re-reading ${shortPath(top.key)}`;
    case 'outputs':
      return `shorten the output of ${top.title.split(':')[0]}`;
    case 'models':
      return top.key.startsWith('subagent:') ? `run the "${top.key.slice(9)}" subagent on a cheaper model` : 'use a cheaper model for quick questions';
    default:
      return null;
  }
}

function shortPath(p) {
  const parts = String(p).split(/[\\/]/);
  return parts.slice(-2).join('/');
}

function headline(a) {
  if (!a.totals.calls) return `No Claude Code sessions found ${a.days === 7 ? 'in the last week' : `in the last ${a.days} days`}.`;
  const pct = (a.avoidable / a.totals.tokens) * 100;
  const pctText = pct >= 1 ? `About ${Math.round(pct)}%` : 'Under 1%';
  const fix = topFixPhrase(a);
  const first = `${pctText} of your tokens ${period(a.days)} were avoidable.`;
  return fix ? `${first} Top fix: ${fix}.` : `${first} Nothing worth fixing.`;
}

function render(a) {
  const out = [];
  const T = a.totals;
  out.push(headline(a));
  if (!T.calls) return out.join('\n') + '\n';
  out.push('');
  out.push(`## Where tokens went (${period(a.days)})`);
  out.push('');
  out.push(`Total: ${fmtTokens(T.tokens)} tokens over ${T.sessions} session${T.sessions === 1 ? '' : 's'}, ${T.subagentRuns} subagent run${T.subagentRuns === 1 ? '' : 's'}, ${T.calls.toLocaleString('en-US')} API calls. Est. cost: ${fmtUsd(T.cost)}${T.costKnown ? '' : ' (some models not priced)'}.`);
  out.push('');
  out.push('| Kind | Tokens | Share |');
  out.push('|---|---:|---:|');
  const rows = [
    ['Cache reads (context re-sent each call)', T.usage.cacheRead],
    ['Cache writes', T.usage.cacheWrite5m + T.usage.cacheWrite1h],
    ['Uncached input', T.usage.input],
    ['Output (incl. thinking)', T.usage.output],
  ];
  for (const [k, v] of rows) out.push(`| ${k} | ${fmtTokens(v)} | ${pct(v, T.tokens)} |`);
  out.push('');
  out.push('| Model | Tokens | Calls | Est. cost |');
  out.push('|---|---:|---:|---:|');
  for (const m of T.byModel) out.push(`| ${m.model} | ${fmtTokens(m.tokens)} | ${m.calls.toLocaleString('en-US')} | ${fmtUsd(m.cost)} |`);

  out.push('');
  out.push('## Waste, biggest first');
  out.push('');
  if (!a.findings.length) out.push('Nothing found. Nice.');
  let n = 0;
  for (const f of a.findings) {
    n++;
    const tokens = f.avoidable > 0 ? `${fmtTokens(f.avoidable)} avoidable tokens (est.)` : `${fmtTokens(f.affectedTokens || 0)} tokens affected`;
    out.push(`${n}. **${f.title}**`);
    out.push(`   ${CATEGORY_NAMES[f.category]} · ${tokens} · est. ${f.category === 'models' ? 'saving' : 'cost'} ${fmtUsd(f.cost)}${f.fixable ? ' · fixable with /tokenfix:fix' : ''}`);
    for (const d of f.detail) out.push(`   - ${d}`);
    out.push(`   - Fix: ${f.fix}`);
    out.push('');
  }
  out.push('---');
  out.push(`Tokens come from the usage your transcripts recorded. "Avoidable" is an estimate: it counts each piece of waste once per API call that carried it, so most of it is cache reads, which bill at a fraction of the input price. Costs are estimates from a local price table (${pricing.PRICES_AS_OF}), not your bill. Nothing left this machine.`);
  return out.join('\n') + '\n';
}

function pct(v, total) {
  if (!total) return '0%';
  const p = (v / total) * 100;
  return p > 0 && p < 1 ? '<1%' : Math.round(p) + '%';
}

function toJson(a) {
  return {
    headline: headline(a),
    days: a.days,
    now: new Date(a.now).toISOString(),
    totals: { ...a.totals, byModel: a.totals.byModel.map(({ model, tokens, calls, cost }) => ({ model, tokens, calls, cost })) },
    avoidableTokens: a.avoidable,
    findings: a.findings.map(({ category, key, title, avoidable, affectedTokens, cost, detail, fix, fixable }) => ({ category, key, title, avoidableTokens: avoidable, affectedTokens, estCostUsd: cost, detail, fix, fixable })),
  };
}

module.exports = { render, headline, toJson };
