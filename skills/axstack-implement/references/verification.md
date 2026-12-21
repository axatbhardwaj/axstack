# Verification on real targets

Pin the user journey, exact build or artifact digest and observable result.
Read the repo recipe at a trusted revision and report stale or missing recipes.
Before driving confirm launch, readiness, instance ownership, test identity
and cleanup.
Verify as much as possible on an isolated instance. Test production only
within explicit authority.

## Consent and limits

- Before testing pin authorized host, environment, accounts, actions and limits
  for time, resources and spend. Use disposable fixtures, loopback and private scratch.
  Keep real accounts and shared data out of fixtures.
- Retain one worker through a credential-sensitive flow. Never expose
  credentials, session material, personal data or wallet details. Never infer
  permission for new accounts, signatures, spending, transactions, grants,
  recovery, reset or irreversible effects from access. Stop before any
  uncovered action. Unattended production money paths remain read-only.
- Reserve one emulator per host. Respect thermal limits and desktop safety.
  Use a suitable host and avoid taking focus on a user's machine. Report unverified
  coverage when the requested host or surface is unavailable.

## Browser and device

Follow [T3 dispatch](../../axstack/references/t3-runtime.md) with
`axstack-verifier` (`gpt-6.3-astra` medium) for browser or device. Report
missing capability. Video uses Astra high. Verifiers never edit source. Pass
served SHA, target, allowed actions, cleanup bounds and private output path.

1. For browser checks use the Ardia CLI on `io` and close owned tabs, because
   `io` hosts the test browser. Use Playwright only for anonymous checks,
   because it lacks sign-ins. Unavailable `io` is a gap. The CLI can open
   Work-container tabs, so verify the tab's container and signed-in account
   before acting, because container access proves no sign-in. Build a
   `teams-read` snapshot from `axstack host check --probe-ardia --json`,
   because the default check never runs Ardia. Where relevant check desktop
   and narrow mobile layouts, keyboard, focus, accessible names, contrast,
   reduced motion, loading, empty, error, retry and rollback. Check external
   requests and console errors without leaking private payloads.
2. For native devices obtain `hostId` and `deviceId` with `device_list`,
   use `device_open`, then its returned `agent-device` command for every
   app launch, interaction and recording. Open the app before input.
   Inspect state with `device_screenshot`. Report tool failures and follow
   their recovery instructions. Mobile browser emulation proves no native
   behavior. Check paired platforms independently.
3. Capture each check's action, end state and side effects, with evidence of
   dry-run skips. Repeat relevant checks on changed builds. Distinguish failures
   from unavailable coverage. Save sanitized evidence before closing only owned
   sessions and processes, including failed attempts. Verify cleanup without
   disturbing user sessions.

For inline HTML use [Explain](../../axstack-explain/references/inline-pages.md)
for driver previews, image checks and exact-byte interactive verification.
For peer code use the [sandbox boundary](../../axstack/sandbox/host-execution.md).
