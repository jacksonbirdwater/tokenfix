---
description: Show tokenfix's proposed fixes one at a time as diffs, and apply each only if the user says yes. Backs the file up first.
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/tokenfix.js" fix --list *)
disallowed-tools: Edit, Write, MultiEdit, NotebookEdit
---

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/tokenfix.js" fix --list --soft`

The text above lists tokenfix's proposed fixes. Nothing has been changed yet.

Go through the fixes in the order listed, one at a time:

1. Show the fix's title, the "Why" line, any "Note" line, the file, and the diff
   exactly as given (in a ```diff block). Do not change the diff.
2. Ask the user: "Apply this change to <file>? (yes / no)". Then stop and wait for
   their answer. Ask about one fix per message.
3. Only if the user clearly says yes to this fix, run:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/tokenfix.js" fix --apply <id>`
   with the 8-character id from that fix's heading. Show the user its output,
   which names the backup. If the user says no, or anything unclear, skip it.
4. Move on to the next fix.

Rules:
- Never change files any other way. Do not use Edit or Write, and do not run any
  other command that changes files. Only `fix --apply <id>` changes files, and only
  after a yes for that id. A yes to one fix is not a yes to the others.
- If `fix --apply` prints an error, show it and move on; do not try to work around it.
- When there are no fixes left, say how to undo: /tokenfix:undo.
- The "Suggestions to do by hand" section is advice only. List it at the end; do
  not carry those out unless the user asks.
- If the list starts with "tokenfix:", it is an error message: show it and stop.
