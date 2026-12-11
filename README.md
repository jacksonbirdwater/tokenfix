# tokenfix

A Claude Code plugin that finds where your coding agent wastes tokens, and fixes it.

```
About 34% of your tokens last week were avoidable. Top fix: shorten the output of Bash `npm test`.
```

It reads your local Claude Code session logs and config, reports where tokens went over the
last 7 days with the biggest waste first, and offers fixes as diffs that are applied only if
you say yes. Every change is backed up and can be undone.

**Everything stays on your machine.** tokenfix makes no network calls (the test suite fails
if it even loads a networking module), has no dependencies, and only needs the Node.js that
Claude Code already uses.

## Install

```bash
claude plugin marketplace add jacksonbirdwater/tokenfix && claude plugin install tokenfix@tokenfix
```

Or from inside Claude Code:

```
/plugin marketplace add jacksonbirdwater/tokenfix
/plugin install tokenfix@tokenfix
```

## Commands

| Command | What it does | Changes files? |
|---|---|---|
| `/tokenfix:audit [days]` | Report where tokens went over the last 7 days (or `days`), biggest waste first. | No |
| `/tokenfix:fix` | Show each fix as a diff, one at a time. Applies a fix only after you say yes to it, and backs the file up first. | Only with your yes |
| `/tokenfix:undo` | List backups and restore the ones you pick. | Only with your yes |

## What it finds

| Waste | How it is measured | Fix |
|---|---|---|
| **MCP servers that load every session but are rarely used** | Servers listed in a session's tool list (`deferred_tools_delta`) compared with actual `mcp__<server>__*` calls. | Adds the server to a disabled list: `disabledMcpServers` for that project in `~/.claude.json` (user or local scope), or `disabledMcpjsonServers` in the project's `.claude/settings.local.json` (`.mcp.json` servers). The server's config is never removed. |
| **CLAUDE.md files that are too long or repeat themselves** | Every memory file a session loads (user, project, ancestors, `CLAUDE.local.md`, `.claude/rules`, `@imports`), times the API calls it was loaded for. | Removes exact repeated lines within a file. Long files and repeats across files get advice only. |
| **The same file read again and again in one session** | `Read` of the same file and range with no `Edit`/`Write` to it in between. | Advice only. |
| **Huge tool outputs** | Tool results over ~10k tokens, grouped by tool and command (for example `npm test`). | Advice only. |
| **Expensive models used for simple tasks** | Subagents or short sessions on Opus/Fable that used only read-only tools and wrote short replies. | Advice only. This saves money, not tokens, so it does not count toward the "avoidable" percentage. |

### How the numbers work

- **Tokens are the main number.** Totals come straight from the `usage` your transcripts
  record. Each API response is counted once, even though Claude Code writes it as several lines.
- **"Avoidable" is an estimate.** Anything that sits in context, such as a tool result, a
  CLAUDE.md file or an MCP tool list, is re-sent on every later API call until the session
  ends or is compacted. tokenfix counts it once for each of those calls. Sizes are estimated
  at about 4 characters per token, because transcripts don't record the size of each piece.
- **MCP load cost is the roughest estimate.** Transcripts list tool names but not their schema
  sizes, so tokenfix assumes about 20 tokens per listed tool, plus the server's instructions
  (which are measured).
- **Costs are estimates** from the price table in [`lib/pricing.js`](lib/pricing.js) (Anthropic
  list prices, November 2026). They are not your bill, and on a subscription plan you may not
  pay per token at all. Most avoidable tokens are cache reads, which bill at a fraction of
  the input price.

## Safety

- `/tokenfix:audit` reads files and writes nothing.
- `/tokenfix:fix` asks about each fix separately, and Claude Code also asks for permission
  before running each apply command. Edit and Write are switched off while the skill runs.
- Before a file is changed, the original is copied to `~/.claude/tokenfix/backups/<id>/`.
  Backups stay there after the plugin is uninstalled.
- A CLAUDE.md fix is refused if the file changed after the fix was shown. A JSON fix is
  refused if tokenfix can't keep the file's formatting exactly.
- Undo refuses to overwrite changes made after the fix unless you confirm (`--force`), and
  saves the current file before restoring.
- Config is never deleted. MCP fixes only add a name to a disabled list. The only file
  tokenfix ever removes is a `settings.local.json` it created itself, and only on undo.

**Note on `~/.claude.json`:** Claude Code rewrites this file while it runs. Restart Claude
Code after an MCP fix there. If the change doesn't stick, turn the server off with `/mcp`.

## Command line

The skills call a plain Node script, which you can also run yourself:

```bash
node scripts/tokenfix.js audit 14
```

The script also takes these:

- `audit --json`: the same report as JSON.
- `fix --list`: write `~/.claude/tokenfix/pending.json` and print the diffs.
- `fix --apply <id>`: apply one listed fix.
- `undo --list` and `undo --restore <id|all> [--force]`.
- Options: `--days N`, `--home DIR` (test against another home directory),
  `--now ISO-TIME`, `--data DIR`. `CLAUDE_CONFIG_DIR` is respected.

## Development

```bash
npm test
```

The tests run against fake logs in [`test/fixtures/home`](test/fixtures/home), copied into a
temp folder for each run. They are written in the shape real Claude Code 2.1.x transcripts
use: one response split over several lines, subagent files with `.meta.json`, MCP tool-list
attachments, compaction records and a cut-off line. To regenerate them, run
`node test/make-fixtures.js`.

Claude Code's transcript format is internal and can change. tokenfix skips lines it doesn't
understand instead of failing. If a new version breaks a check, please open an issue.

## License

MIT
