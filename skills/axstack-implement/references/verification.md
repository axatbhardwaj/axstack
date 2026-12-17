# Verification on real targets

Start from the user journey, exact build or artifact digest and observable
result. Read the applicable repository verification recipe from a trusted
revision. Confirm launch, readiness, instance ownership, test identity and
cleanup before driving. A missing or stale recipe is a gap to report.
Verify as much as possible on an isolated instance. Test production only
within explicit authority.

## Consent and limits

- Pin the authorized host, environment, accounts, actions, time, resource
  and spending limits before testing. Use disposable fixtures and loopback
  with private scratch. Keep real accounts and shared data out of fixtures.
- Retain one worker through a credential-sensitive flow. Never expose
  credentials, session material, personal data or wallet details. Never infer
  permission for new accounts, signatures, spending, transactions, grants,
  recovery, reset or irreversible effects from access. Stop before any
  uncovered action. Unattended production money paths remain read-only.
- Reserve one emulator per host. Respect thermal limits and desktop safety.
  Use an appropriate testing host and avoid taking focus on a user's machine.
  If a requested host or surface is unavailable, state what remains unverified.

## Browser and device

Follow [T3 dispatch](../../axstack/references/t3-runtime.md) with
`axstack-verifier` (`gpt-6.3-astra` medium) for browser or
device. Check the selected catalog and report missing capability. Video uses
Astra high. The verifier never edits source. Give it the served SHA,
target, allowed interactions, cleanup boundaries and a private output path.

1. Use the Ardia CLI on `io` and close each agent-owned tab. Use Playwright
   only for anonymous checks, because it lacks sign-ins. An unavailable
   `io` or container is a gap, because the CLI cannot reach it. Check
   desktop and narrow mobile layouts, keyboard and focus, accessible names,
   contrast, reduced motion, loading, empty, error, retry and rollback
   behavior where relevant. Check external requests and console errors
   without leaking private payloads.
2. For native devices obtain `hostId` and `deviceId` with `device_list`,
   use `device_open`, then its returned `agent-device` command for every
   app launch, interaction and recording. Open the app before input.
   Inspect state with `device_screenshot`. Report tool failures and follow
   their recovery instructions. Mobile browser emulation proves no native
   behavior. Check paired platforms independently.
3. Capture the action, end state and side effects per check, including
   evidence for skipped effects in dry runs. Repeat relevant checks on a
   changed build. Keep failures distinct from unavailable coverage. Preserve
   sanitized evidence before closing only owned sessions and processes,
   including failed attempts. Verify cleanup without disturbing user sessions.

For inline HTML use [Explain](../../axstack-explain/references/inline-pages.md)
for driver previews, image checks and exact-byte interactive verification.
For peer code use the [sandbox boundary](../../axstack/sandbox/host-execution.md).
