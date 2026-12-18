# Design

For inline HTML, non-anatomy standalone HTML and Publish adaptations,
read [frontend-design](frontend-design/FRONTEND-DESIGN.md) for typography, layout,
composition and art direction. Use the required [Neon palette](neon.md).
On conflict, only these hard rules and the Neon palette requirement win over frontend-design.

- Never load network resources or font files. Inline pages use T3 font variables or system fonts. Published articles use system fonts.
- For the live T3 theme, use `--background` for ground and `--foreground` for ink. Derive other colours via `color-mix()` with these or T3 tokens (`--muted-foreground`, `--accent`, `--success`, `--warning`, `--destructive`, `--info`, `--chart-1`…`--chart-6`). Keep colours legible in both T3 themes. Allow `var()` fallbacks for standalone viewing. Never switch inline palettes on `prefers-color-scheme`, because T3's theme leaves that query unchanged. Never redefine T3's own variables in inline pages. Follow [standalone and publication themes](neon.md#palette-and-roles).
- Keep pages responsive to 360px with visible keyboard focus, reduced motion and sufficient contrast in each rendered theme.
- Never stop to confirm the subject, because the brief and evidence are the subject.
- Never keep design notes or history across pages. This overrides frontend-design's note hint.
- Source fidelity beats any design choice: diagram edges, order, tables and code paths show the source.
- For non-anatomy inline pages only, follow [inline-pages.md](inline-pages.md): its Embed fit and Page rules sections also win on conflict. Anatomy follows its own kit.

Credit: [frontend-design](frontend-design/PROVENANCE.md).
