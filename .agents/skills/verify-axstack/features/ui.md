# Explain, Publish, and UI verification

Entry points: `skills/axstack/scripts/{mermaid-check,mermaid-export,mermaid-figure,image-evidence}.js`, `skills/axstack-explain/`, `skills/axstack-publish/`. Prerequisites: Launch and Doctor; no live T3 server or publish credentials required.

## Mermaid and diagram viewer

```bash
doctor > "$EVIDENCE/ui-mermaid-doctor.log" 2>&1
bun "$SCRIPTS/mermaid-check.js" --help > "$EVIDENCE/mermaid-help.txt"
STATUS=0
bun run test \
  tests/workflows/mermaid-check.test.js \
  tests/workflows/diagram-viewer.test.js \
  > "$EVIDENCE/ui-mermaid.log" 2>&1 || STATUS=$?
printf '%s\n' "$STATUS" > "$EVIDENCE/ui-mermaid-exit.txt"
test "$STATUS" -eq 0
```

Proof: pinned Pele `1.13.0` checks Mermaid fences and chat sizing; with Chromium present, ELK SVG export (`mermaid-export.js` / `command-capture.js` watchdog cleanup) and interactive viewer zoom/pan/find (`mermaid-figure.js`) pass. Missing Chromium skips browser cases with an explicit reason; record that gap if skipped.

## Browser verification handoff

For interactive Explain pages, Publish articles, or product UI changes, delegate browser inspection to `axstack-verifier` (`gpt-6.3-astra` medium) at the exact artifact SHA-256 on its own loopback instance:

- **Inline T3 pages:** capture 728px dark and 360px light screenshots verifying transparent outer wrapper, T3 theme inheritance, console/network cleanliness, and interactive states.
- **Publish articles:** capture dark Neon screenshots at **360, 390, 728, and 1440px** before exact-byte cross-lab review; verify private or public audience authority per request.
- See [Anatomy browser handoff](anatomy.md#browser-acceptance-handoff) for isometric figure compositing. Live T3 `html_render` delivery and live article hosting remain separate driver-owned checks.
