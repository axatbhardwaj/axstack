# Inline pages

## Prototype pages

For a [Plan prototype](../../axstack-plan/SKILL.md#prototype), label the
page “prototype” and use theme fallbacks. Only the word limit, independent
reviewer, design review and cosmetic repair loop are waived. Keep every
safety and interaction check. The verifier handles image observations.
At the agreed limit leave a failed check unresolved and give no verdict.

## Embed fit

Use connected stages for flow, timelines for sequence or shared axes
for comparison. Follow the live [theme](design.md).
Override the embed background. Keep html, body and outer wrapper transparent,
fluid, without horizontal padding, borders or banner. Give colored inner panels
16px padding and theme corners. Use 34% card tint by default with opaque
text and marks. Let content set height, avoiding viewport units. Set the
frame to the larger preview contentHeight capped at 2000.

## Page rules

Use one self-contained page with inline CSS and scripts, data URI images,
system fonts and accessible SVG. Follow [Design](design.md). Exclude
local paths, storage, cookies, modals and popups. Allow source links.
Prefer semantic static content. Count reply and page together under 700 words,
including collapsed text and SVG labels.

### Embed Mermaid

Use [checked HTML figures](mermaid.md#html-figures) and text alternatives.
Keep dense diagrams at intrinsic width in keyboard-accessible horizontal
scrollers with `min-width:0`, `max-width:100%` and `overflow-x:auto`.
Set SVG `max-width:none !important`. Bind `--pele-bg`, `--pele-fg`,
`--pele-muted`, `--pele-line`, `--pele-surface`, `--pele-surface-alt`,
`--pele-border`, `--pele-accent` and `--pele-critical` respectively to
T3 background, foreground, muted foreground twice, secondary, accent,
foreground, primary and destructive tokens. Use the viewer for wide figures.
Preserve the scroll frame and Fit checkbox without JavaScript.

## Check the exact bytes

1. Save final UTF-8 bytes and SHA-256. Require [glass check](../scripts/inline-glass-check.js)
   exit 0 on those bytes, because opacity hides the theme. Check resource
   attributes, srcset, CSS imports and URLs, requests, sockets and meta refresh.
   Reject external loads. Allow local SVG fragments like `url(#id)`.
   Reviewers use [image evidence](../../axstack/scripts/image-evidence.js)
   with Playwright MCP on those bytes. Verify load and decode for all images
   including lazy, CSS and dynamic. Unknowns stay unverified.
2. The driver runs `html_preview` at 728px dark and 360px light. Inspect both
   screenshots, any requested override, layout, contrast, overflow,
   height, word count, zero network requests and zero console errors.
   Apply [visual QA](visual-qa.md).
3. For scripts, controls or details elements require a real-browser
   `axstack-verifier` pass on those bytes. Test clicks, keyboard, focus,
   expansion, reduced motion and resource entries. For viewers test zoom,
   Fit, Reset, drag, pinch, literal Find, fallback and wheel containment at
   360, 390, 728 and 1440px. Plain links alone need no interaction pass.
4. After [review](delivery.md), only the driver calls `html_render` with
   precisely those bytes, once per answer. Preserve the attachment identity.
   On ambiguity inspect `t3_thread_read` and never retry.
   If absent, report the page blocked.
