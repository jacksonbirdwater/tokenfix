---
description: List the backups tokenfix made and restore the ones the user picks.
argument-hint: "[backup id | all]"
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/tokenfix.js" undo --list *)
disallowed-tools: Edit, Write, MultiEdit, NotebookEdit
---

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/tokenfix.js" undo --list --soft`

The table above lists the backups tokenfix made before changing a file.
The user's request (may be empty): $ARGUMENTS

1. Show the table as given.
2. If there is nothing with status "can restore" or "file changed since", say so and stop.
3. Ask which backup to restore (an id, or "all"), unless the request above already
   names one. Then confirm: "Restore <file> from backup <id>? (yes / no)", and wait.
4. Only after a clear yes, run:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/tokenfix.js" undo --restore <id>`
   (or `--restore all`). Show its output.
5. If it says the file changed since tokenfix edited it, explain that restoring
   would also undo those later changes, and ask again. Only add `--force` if the
   user says yes to that.

Never restore files any other way, and never delete a backup.
