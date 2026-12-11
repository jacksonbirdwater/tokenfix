---
description: Report where Claude Code tokens went over the last 7 days, biggest waste first. Read-only; works offline.
argument-hint: "[days]"
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/tokenfix.js" audit *)
---

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/tokenfix.js" audit $ARGUMENTS --soft`

The text above is the tokenfix audit report. It was made on this machine from the
user's session logs and config; nothing was sent anywhere.

Show the report to the user exactly as written. Keep its first line first. Do not
add numbers of your own, do not re-estimate anything, and do not open the session
logs yourself: the report already covers them, and reading them would waste tokens.

After the report, add one short line: if any item says "fixable with /tokenfix:fix",
say that /tokenfix:fix will show each change as a diff and ask before applying it.
If the report starts with "tokenfix:", it is an error message: show it and stop.
