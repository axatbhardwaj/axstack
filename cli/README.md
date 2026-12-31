# Axstack CLI

Build from this directory with Blood 0.0.26 and Clang 16 or newer.
The offline tests also need Python 3 and Node on PATH.

```sh
mkdir -p build
blood build --release -o build/axstack
blood check
blood lint
BLOOD_NO_VERDICT_CACHE=1 blood test
python3 -m unittest discover -s tests -v
```

## Cards and paths

Only `route` needs model cards. Run `python3 build_model_cards.py --fetch`
to create the ignored `model_cards.json` here, or use `--snapshot FILE`
with a local snapshot. [Priors](https://mypriors.com/) and the benchmark
publishers provide the data. Check their reuse terms before republishing
any scores or generated cards. The test cards use invented scores.

Pass a JSON file with `--config FILE`. For example, adapt these paths to
your checkout and omit entries you do not use.

```json
{
  "node": "/usr/bin/node",
  "quota_script": "/opt/axstack/runtime/allocation/quota.mjs",
  "load_script": "/opt/axstack/runtime/fleet/load.mjs",
  "cards": "/opt/axstack/cli/model_cards.json"
}
```

Flags `--node`, `--quota-script`, `--load-script` and `--cards` override
the file. All config paths and Node and script flags must be absolute.
The CLI has no default config or runtime paths. Each script has 45 seconds.

Live reads run `quota.mjs status --json --no-cache`. The script needs
`HOME` to find its settings. Without it, unknown pools give exit 2.
For several commands in one pass, save a single reading and supply
`--quota-json FILE` to each. This needs no Node or quota script.
Use `--load-json FILE` for saved fleet data or `--live-load` to probe.

## Commands

```sh
build/axstack route --config paths.json --strength coding_bugfix --tier standard
build/axstack status --config paths.json
build/axstack candidates --config paths.json --threads threads.json --state history.json
build/axstack candidates --config paths.json --pressure-only --gate
```

- `route` ranks eligible models by strength, cost and quota. It reports
  the card source, snapshot date and host decision. Use `--router-json FILE`
  instead of direct inputs for a saved prediction. Strict roles follow the
  repository picker with no author purpose. `--allow-expanded-models`
  opts into a wider set outside the picker's table.
- `status` reports quota availability and pools under pressure.
- `candidates` only plans moves. It never switches a thread. Ordinary chats
  require `--include-ordinary-chats`. Use `--protected FILE` to exclude chats.
- `candidates --pressure-only` checks pools without reading chats. A hot pool
  can wake the scheduler even if no chat can move.
- Only `candidates record` writes history. Run it **after verifying a switch**.
  Supply `--now` with a timezone or configure the quota script for its clock.

```sh
build/axstack candidates record --config paths.json --state history.json \
  --environment env-1 --thread chat-1 --from google --to claude
```

## Exit codes

Normally 0 means success, 1 means an input or runtime error and 2 means
a hold, including unknown quota. Without `--gate`, hot and quiet checks
both exit 0. With `--gate` (requires `candidates --pressure-only`), start
the agent only on 0. The JSON is unchanged.

| Gate exit | Meaning |
| --- | --- |
| 0 | A pool is hot and `should_wake` is true |
| 1 | Error |
| 2 | Unknown quota |
| 3 | No pool is hot |
