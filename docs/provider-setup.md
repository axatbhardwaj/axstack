# T3 provider binary setup

Register and enable each provider in T3 first, because Axstack only fills
an absent `config.binaryPath` on one existing enabled instance per driver.
Use native Antigravity for Google models, because this setup supports no
Google proxy binding.

The optional user-owned `~/.config/axstack/harness/providers.json` is a
nonempty JSON object. Its only keys are a subset of `claudeAgent`, `codex`
and `antigravity`. Each value is one absolute executable path without
whitespace, shell syntax, arguments or variable expansion. Ordinary vendor
links may point to regular executable files owned by you or root. Each link and
directory on the way to the executable is checked again before saving,
because a changed intermediate link can redirect the same configured path.
Shim directories and group- or world-writable binaries are rejected.
A nondefault `T3CODE_HOME` holds the command before reading settings.

1. Run `axstack providers install` for a read-only preview.
2. Run `axstack providers install --apply` to fill missing paths. One
   conflict holds every change. An exact match needs no write.
3. After a change on hosts managed by `t3-provider-fix`, run
   `t3-provider-fix --dry-run` and review the plan before running the
   helper, because it manages additional host-specific provider settings.
   Verify the resulting bindings with `axstack providers doctor` and check
   the enabled instances and catalog separately in T3.

All commands support `--json`. Exit 0 means success or a skipped check
when the profile is absent. A skip leaves T3 settings unread. Exit 1 means
invalid arguments. Exit 2 means a safety hold or missing paths in doctor.
Doctor reads local bindings and executable metadata only. It never starts
a provider, tests authentication, queries catalogs or contacts services.

Keep `~/.t3/userdata/settings.json` owner-only and both files unlinked,
because replacement requires trusted inputs. Disabled, unmatched or
ambiguous registrations and different existing values require manual
reconciliation in T3. Duplicate JSON keys and numbers that change spelling
on serialization also cause a hold. Apply rechecks the inputs before one
atomic replacement, preserves owner and permissions, and may reformat JSON.
It creates no backup and leaves credentials, account homes, proxies,
optional integrations, MCP servers and opt-ins unchanged.
