# Anatomy source and theme

Entry points: `skills/axstack-anatomy/SKILL.md`, `skills/axstack-anatomy/theme.js`, `skills/axstack-anatomy/SOURCE-PROOF.json`. Prerequisites: Launch and Doctor, Bun `>=1.3.14`, and an owned scratch directory. Never run retained Chrome-spawning scripts or React examples.

```bash
doctor > "$EVIDENCE/anatomy-doctor.log" 2>&1
STATUS=0
bun run test \
  tests/workflows/anatomy.test.js \
  tests/workflows/anatomy-source.test.js \
  tests/workflows/anatomy-theme.test.js \
  tests/workflows/anatomy-boundary.test.js \
  > "$EVIDENCE/anatomy-contracts.log" 2>&1 || STATUS=$?
printf '%s\n' "$STATUS" > "$EVIDENCE/anatomy-contracts-exit.txt"
test "$STATUS" -eq 0
DISC=0
bun test skills/axstack-anatomy > "$EVIDENCE/anatomy-discovery.log" 2>&1 || DISC=$?
test "$DISC" -eq 1
grep -Fq 'did not match any test files' "$EVIDENCE/anatomy-discovery.log"
```

For a mechanical Bun build smoke, copy `kit/`, `scripts/inline-kit.mjs`, and `examples/dial-indicator/` into scratch preserving relative layout, verify the source tree stays unchanged, run `bun <scratch>/examples/dial-indicator/build.mjs`, inject `theme.js` verbatim after the kit script, and record final UTF-8 bytes and SHA-256.

## Browser acceptance handoff

For changed rendering or theme behavior, delegate this path to `axstack-verifier` (`gpt-6.2-sol` high) at the exact final head with the built page bytes, SHA-256, and a private evidence folder on its own host-loopback server:

- Test at **728px** and **360px** in both dark and light modes (including OS appearance opposite the simulated T3 frame), on load and after live `--background` / `data-axstack-theme` changes.
- Require `body[data-theme]` and computed root `color-scheme` to match the resolved theme.
- Embed in a same-origin light parent `<iframe>` and confirm the transparent outer page shows the parent backdrop with no opaque dark rectangle.
- Preserve keyboard/pointer interaction, focus, and reduced-motion checks. Live T3 theme switching remains unverified unless separately observed.
