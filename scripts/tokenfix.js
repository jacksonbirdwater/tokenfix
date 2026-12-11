#!/usr/bin/env node
'use strict';
// tokenfix: find where Claude Code spends tokens it didn't need to, and fix it.
// Runs fully offline: it reads local files only and never opens a network connection.
//
//   tokenfix audit [days] [--json]
//   tokenfix fix --list            propose fixes (changes nothing)
//   tokenfix fix --apply <id>      apply one listed fix, after backing the file up
//   tokenfix undo --list           list backups
//   tokenfix undo --restore <id>   restore one backup (--force if the file changed since)
//
// Options: --days N, --home DIR, --data DIR, --now ISO-TIME
const os = require('os');
const path = require('path');
const { locations } = require('../lib/config');
const { loadSessions } = require('../lib/transcripts');
const { analyze } = require('../lib/analyze');
const report = require('../lib/report');
const fix = require('../lib/fix');
const backup = require('../lib/backup');
const { tildify } = require('../lib/util');

function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      const takesValue = ['days', 'home', 'data', 'now', 'apply', 'restore'].includes(k);
      args.flags[k] = v != null ? v : takesValue ? argv[++i] : true;
    } else args._.push(a);
  }
  return args;
}

function context(args) {
  const home = args.flags.home || process.env.TOKENFIX_HOME || os.homedir();
  const env = args.flags.home ? {} : process.env;
  const loc = locations(home, env);
  const now = args.flags.now ? Date.parse(args.flags.now) : Date.now();
  if (!Number.isFinite(now)) throw new Error('--now must be a date, like 2026-12-01T00:00:00Z');
  const daysArg = args.flags.days || args._[1];
  const days = daysArg && /^\d+$/.test(String(daysArg)) ? Math.max(1, Math.min(90, Number(daysArg))) : 7;
  const dataDir = args.flags.data || path.join(loc.configDir, 'tokenfix');
  return { home: loc.home, loc, now, days, dataDir };
}

function runAnalysis(ctx) {
  const since = ctx.now - ctx.days * 86400e3;
  const sessions = loadSessions(ctx.loc.projectsDir, since, ctx.now + 60e3);
  return analyze({ sessions, loc: ctx.loc, now: ctx.now, days: ctx.days });
}

function main(argv) {
  const args = parseArgs(argv);
  const cmd = args._[0];
  const ctx = context(args);
  const out = (s) => process.stdout.write(s);

  if (cmd === 'audit') {
    const a = runAnalysis(ctx);
    out(args.flags.json ? JSON.stringify(report.toJson(a), null, 2) + '\n' : report.render(a));
    return 0;
  }

  if (cmd === 'fix') {
    if (args.flags.apply) {
      const r = fix.apply(ctx.dataDir, String(args.flags.apply));
      if (r.result !== 'applied') out(`Nothing changed: ${r.result} (${tildify(r.file, ctx.home)}).\n`);
      else out(`Applied. Changed ${tildify(r.file, ctx.home)}. Backup ${r.backupId} saved in ${tildify(r.backupDir, ctx.home)}. Undo with /tokenfix:undo.\n`);
      return 0;
    }
    const a = runAnalysis(ctx);
    const proposals = fix.buildProposals(a, ctx.loc);
    fix.writePending(ctx.dataDir, proposals);
    out(fix.renderList(proposals, a, ctx.home));
    return 0;
  }

  if (cmd === 'undo') {
    if (args.flags.restore) {
      const ids = args.flags.restore === 'all'
        ? backup.listBackups(ctx.dataDir).filter((b) => !b.restored).map((b) => b.id)
        : [String(args.flags.restore)];
      if (!ids.length) out('No backups left to restore.\n');
      for (const id of ids) {
        const r = backup.restore(ctx.dataDir, id, { force: !!args.flags.force });
        out(`${id}: ${r.result} (${tildify(r.manifest.file, ctx.home)}).\n`);
      }
      return 0;
    }
    const list = backup.listBackups(ctx.dataDir);
    if (!list.length) {
      out('No tokenfix backups. Nothing to undo.\n');
      return 0;
    }
    out('| Backup | Made | File | Change | Status |\n|---|---|---|---|---|\n');
    for (const b of list) {
      const status = b.restored ? 'restored' : { 'as-tokenfix-left-it': 'can restore', 'already-original': 'already original', 'changed-since': 'file changed since (needs --force)', missing: 'file missing' }[backup.currentState(b)];
      out(`| ${b.id} | ${b.created.slice(0, 16).replace('T', ' ')} | ${tildify(b.file, ctx.home)} | ${b.title} | ${status} |\n`);
    }
    return 0;
  }

  out('Usage: tokenfix audit [days] [--json] | fix --list | fix --apply <id> | undo --list | undo --restore <id|all> [--force]\n');
  return cmd ? 2 : 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    process.stdout.write(`tokenfix: ${e.message}\n`);
    // --soft: report the error but exit 0, for commands a skill runs before
    // Claude sees it (a non-zero exit there would hide the message).
    process.exitCode = process.argv.includes('--soft') ? 0 : 1;
  }
}

module.exports = { main };
