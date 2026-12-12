# Fleet load telemetry

Entry points: `tools/axnet-load/axnet-load.js` (`axstack load` / `axnet-load`), `tools/axnet-load/lib.js`. Prerequisites: Launch's offline shell, Linux, Bun `>=1.3.14`. No live SSH, tailnet access, or host credentials are needed.

```bash
doctor > "$EVIDENCE/telemetry-doctor.log" 2>&1
bun "$REPO/bin/axstack.js" load --help > "$EVIDENCE/telemetry-help.txt"
STATUS=0
bun run test tests/workflows/axnet-load.test.js > "$EVIDENCE/telemetry-tests.log" 2>&1 || STATUS=$?
printf '%s\n' "$STATUS" > "$EVIDENCE/telemetry-tests-exit.txt"
test "$STATUS" -eq 0
bun -e 'const e = process.env.EVIDENCE;
await Bun.write(e + "/fleet-manifest.json", JSON.stringify({ hosts: [{ hostname: "local-fixture", role: "worker" }] }));
await Bun.write(e + "/fleet-routing.json", JSON.stringify({ pool: ["local-fixture"] }));'
LOAD_STATUS=0
bun "$REPO/bin/axstack.js" load \
  --fleet "$EVIDENCE/fleet-manifest.json" \
  --routing "$EVIDENCE/fleet-routing.json" \
  --local local-fixture \
  --max-load 100 --min-mem-gib 0.01 --max-iops 1000000 --max-io-psi 100 \
  --json > "$EVIDENCE/telemetry-local.json" || LOAD_STATUS=$?
printf '%s\n' "$LOAD_STATUS" > "$EVIDENCE/telemetry-local-exit.txt"
test "$LOAD_STATUS" -eq 0
bun -e 'const r = await Bun.file(process.env.EVIDENCE + "/telemetry-local.json").json();
if (r.recommendation?.host !== "local-fixture" || !Array.isArray(r.hosts) || r.hosts.length !== 1 || !r.hosts[0].reachable)
  throw Error("axnet-load local smoke failed: " + JSON.stringify(r));'
```

Proof: `axstack load` (`axnet-load`) parses `/proc/loadavg`, `/proc/meminfo`, `/proc/pressure/io`, and 0.25s `/proc/diskstats` read-only, dampens brief disk IOPS spikes when IO PSI `< 5%` and IOPS `< 3x` scaled limit, ranks eligible routing-pool hosts by priority then normalized pressure, and writes nothing. Multi-host SSH reachability and live fleet placement remain separate live checks.
