# Private status lines

`axstack harness install` previews changes. Only `axstack harness install --apply`
writes files. Regular Axstack installation leaves these assets alone.
`axstack harness doctor` checks the same inputs without writing.
Both commands accept `--json` for the action and per-destination status.

Each private UTF-8 file in `~/.config/axstack/harness/` opts in separately.
A missing template skips that target.

| Template | Target | New mode |
| --- | --- | --- |
| `claude-statusline.sh` | `~/.claude/statusline-command.sh` | 0700 |
| `claude-gitignore` | `~/.claude/.gitignore` | 0600 |
| `codex-status-line.toml` | `~/.codex/config.toml` | 0600 |

Axstack never executes the script or enables it in Claude settings.
The Codex template accepts only a nonempty array of nonblank strings.

```toml
[tui]
status_line = ["example"]
```

Equal values stay untouched. Different existing values, unsafe paths,
redirected harness homes and a Claude Git checkout hold the install.
For an existing TUI table, insertion requires an unambiguous `[tui]`
header without multiline string ambiguity. Axstack reparses the result
and checks that all unrelated settings match.

Apply checks the inputs and targets before each atomic file replacement.
If a write fails, Axstack tries to restore matching outputs from memory.
Concurrent edits are left for reconciliation. Empty directories can remain.
There is no persistent settings backup or crash recovery across files.

Exit 0 means success. Exit 1 indicates invalid arguments. Exit 2 indicates
a hold or an incomplete check, including missing assets reported by doctor.
