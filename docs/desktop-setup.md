# Pair T3 Desktop with an existing service

Use this optional command on a desktop where you want Local disabled.
No installer or server runs it automatically. The operating system retains
ownership of the service and transport. Axstack neither launches T3 nor
checks service availability or pairing. It leaves registrations, connections,
VOA and other opt-ins alone.

1. Run `axstack desktop doctor` to check the preference without writing.
2. If settings are missing, run `axstack desktop install` to preview.
3. Run `axstack desktop install --apply` to create only a missing
   `~/.t3/userdata/desktop-settings.json` with mode `0600` and missing
   directories with mode `0700`. The file contains
   `{"localEnvironmentEnabled":false}` followed by a newline.

Existing files are never backed up or rewritten, even when a field is
missing or another writer creates the file during setup. In T3 Desktop
settings, disable the Local environment and use the latest update channel.
Run doctor again. A current file has boolean `false` for
`localEnvironmentEnabled` and either no `updateChannel` or exactly
`"latest"`. Other preferences remain private.

Setup holds on unsafe ownership or permissions, links, shadow homes,
a redirected `T3CODE_HOME`, development server URLs, invalid JSON or
duplicate keys. Check the default location and resolve any conflicts
before retrying.

Both commands accept `--json` for the action and guidance. Only install
accepts `--apply`. Exit codes are 0 for current, preview or applied,
1 for invalid arguments and 2 for a hold or a missing file during doctor.
