# Neon design language

Use [Design](design.md) for scope, precedence and hard rules.

## Palette and roles

On near-black ground, neon green marks data, blue marks links and interaction,
and purple marks comparison and emphasis.
Non-anatomy standalone HTML and published articles are dark-only by default with `color-scheme: dark`.
Explicit user themes replace Neon defaults, including Publish captures.
Never add a light theme or standalone `prefers-color-scheme` switch without an explicit user theme, so that the default stays dark.
Never switch published palettes on `prefers-color-scheme`, so that the selected theme stays fixed.
Keep text accents at 4.5:1 or higher on ground and surface after any adjustment, derivation or mix.
For an explicit user theme, emit its requested tokens while preserving role meaning.

```css
:root {
  color-scheme: dark;
  --neon-ground: #07080d;
  --neon-surface: #12141f;
  --neon-ink: #f4f6fb;
  --neon-muted: #a6adbf;
  --neon-data: #39ff88;
  --neon-link: #4cc2ff;
  --neon-emphasis: #c38bff;
}
body { background: var(--neon-ground); color: var(--neon-ink); }
a { color: var(--neon-link); }
```

## Art direction

Follow [Design](design.md) for author-led art direction.

## Inline pages

Map Neon roles to the [live T3 theme](design.md). Never copy Neon hex
values into inline pages as a theme override. Bind only page-owned tokens, for example:

```css
.explain {
  --neon-ink: var(--foreground);
  --neon-data: var(--success, var(--chart-1, var(--foreground)));
  --neon-link: var(--info, var(--foreground));
  --neon-emphasis: var(--chart-2, var(--foreground));
  color: var(--neon-ink);
}
```

Verify bindings against both live backgrounds. Mix accents toward foreground as needed.

## Evidence graphics

Use direct labels, true scales, zero-baseline bars and text alternatives for charts.
State units, period, denominator and forecast/estimate status beside the figure.
Use a shared scale for comparisons and preserve source order and diagram edges.
Never use color as the sole encoding. Distinguish comparison with outlines or
line styles, and uncertainty with explicit wording and, where helpful, dashes.
Never visualize unknown counts as proportions. Use an honest text value such as
“Not disclosed” instead of a guessed bar, slice or pictorial ratio.
Keep quiet citations adjacent to claims and preserve dates and qualifications.
Use [Visual QA](visual-qa.md) for exact-byte review.
