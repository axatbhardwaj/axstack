# Visual QA

Bind all screenshots, actions and results to the exact final SHA-256. Use
[verification](../../axstack-implement/references/verification.md) for
`axstack-verifier` browser and interaction checks. For inline pages use the
[driver previews](inline-pages.md#check-the-exact-bytes) for design review.
For Anatomy the reviewer also previews both themes independently.

For standalone HTML and Publish, capture 360, 390, 728 and 1440px with
Playwright MCP before review. Use dark Neon only unless the user requested
another theme. Anatomy retains its own themes. Give the reviewer readable
PNGs, paths and hashes. Verify interactions and [diagram controls](inline-pages.md#check-the-exact-bytes)
where present.

Inspect typography, hierarchy, margins, line length, spacing, clipping and
label fit at each width. Check keyboard focus, accessible names, reduced motion,
and text accent contrast of at least 4.5:1 on ground and surface. For non-Anatomy
HTML judge the composition against [frontend-design](frontend-design/FRONTEND-DESIGN.md),
[design](design.md) and [Neon](neon.md). Check source fidelity independently.
Unreadable or stale evidence stays unknown under [Delivery](delivery.md).
