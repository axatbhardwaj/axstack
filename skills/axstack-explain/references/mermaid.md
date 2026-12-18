# Mermaid diagrams

For chat, GitHub and docs, use `flowchart` for topology and branches,
`sequenceDiagram` for ordered exchanges, `stateDiagram-v2` for states,
`erDiagram` for data models and `timeline` for events. Other types need an
explicit user request.

Include `accTitle` and `accDescr` in every Mermaid view. Name relationships
and keep labels short. Never use theme init in Mermaid (`%%{init}%%` or
`%%{initialize}%%`). Omit theme, themeVariables, themeCSS, look and font keys.
Use multiline YAML with nested maps and scalar values. An optional top-level
`title` can precede the config. Types without a listed config allow only a title.

Default `config.layout` to `elk` for `flowchart`, `stateDiagram-v2`, `erDiagram`
and explicitly requested `classDiagram`, `mindmap` and `requirementDiagram`.
For a fallback, omit `layout` and put exactly one `%% layout-fallback:` comment
immediately after the diagram header with a non-empty reason naming the target.
Example
`%% layout-fallback: target uses Mermaid 11 without the ELK plug-in`.

- Flowchart config requires `nodeSpacing` and `rankSpacing` under `config.flowchart`,
  each an integer from 40 to 150. Optional `config.flowchart.curve` accepts
  `step`, `linear`, or `basis`.
- Sequence config requires `actorMargin` and `messageMargin` under
  `config.sequence`, each an integer from 40 to 150.
- Use only these keys. Omit single-line flow mappings such as `config: { ... }`.

In Pele, flowchart spacing of 90/110 fits labels and step connectors.
Tenfold spacing shrinks labels at the same width.
ELK ignores the flowchart spacing and curve keys.
Split wide diagrams into views. The chat label floor is 12px at 860px
(`16 * min(1, 860 / renderedWidth)`). Actual edge labels render at 14px.
For ELK export, require the smallest rendered label to reach 12px in the browser
at the target width, except for the dense overview below and HTML viewers
that keep labels at intrinsic size.
Restructure diagrams that fail legibility with TB, tiers, aggregated edges or a zoom-in.
Never shrink labels to pass the legibility gate.
Density warnings prompt a split: more than 9 nodes, 12 edges or 5 participants,
labels above 40 characters, or sequence messages above 28.

Open every system-design or architecture explanation with one whole-system
overview. Use `flowchart TB` with tiered subgraphs as the default overview.
Stack tiers with about five direct nodes each. Use names with at most one status
word. Aggregate relationships to one edge per tier or component pair. Put detail
in zoom-ins after the overview.
Split only when you keep the overview.
Run the checker with `--overview`. Block 1 gets tier-size and short-label
advisories in place of general node and edge prompts.

Above 25 overview edges, LR is allowed and tiers are optional for LR or TB.
Use natural-size labels, zoom or pan and an intrinsic-size SVG scroller.
The chat estimate for this exception is 16px.

Use neutral grey strokes (HSL saturation at most 0.15) and one optional
accent hue per diagram. Keep accent stroke hues within 15° of their shared
hue. Use `classDef` and node or subgraph `style` with only `fill`, `stroke`,
`stroke-width`, and `stroke-dasharray`. Set fills to `transparent` or `none`.
Use only `stroke-width` in a `linkStyle` with `default` or edge indices.
The following class definitions illustrate blue accents and two dash patterns.

```text
classDef accent stroke:#5b7bd5,stroke-width:2px
classDef planned stroke-dasharray:6 4
classDef unknown stroke-dasharray:2 3
```

Do not use `rect`, coloured `box`, or sequence `classDef` statements.
Keep status visible in text. Include a status word in every node label that
uses a dashed class.

- Flowcharts can use dashed classes with the words planned, unknown, retiring,
  open, partial, deprecated, or proposed in the node label. Dashed edges can
  use short relationship labels such as `E3`.
- Sequences mark status in message text and keep the arrow’s meaning.
- States use status label text. Keep native transitions and omit `classDef`.
- ER uses status label text. Dotted `..` means a non-identifying relationship.
- Timelines use status label text and omit `classDef`. Use `timeline TD` past
  four periods.
- In those three types use `(planned)` or `(unknown)` as the status text.

T3 rendered semicolons in double-quoted flowchart labels and accessibility
descriptions, but a sequence participant alias failed. Allow semicolons in
those flowchart labels, `accTitle` and `accDescr`. In unquoted labels, labels
outside flowcharts, sequence aliases and messages, replace semicolons with a comma or dash.
Keep brackets and parentheses out of participant aliases. Use `✱` for an
asterisk in a flowchart label.

## Canonical overview and zoom-in

```mermaid
---
config:
  layout: elk
  flowchart:
    nodeSpacing: 90
    rankSpacing: 110
    curve: step
---
flowchart TB
  accTitle: Review routing
  accDescr: A candidate goes to the driver for review. The reviewer returns findings and a summary is planned.
  classDef accent stroke:#5b7bd5,stroke-width:2px
  classDef planned stroke-dasharray:6 4
  subgraph Intake
    candidate[Candidate]
  end
  subgraph Review
    driver[Driver] -->|requests review| reviewer[Independent reviewer]:::accent
  end
  subgraph Outcome
    findings[Findings]
    summary["Review summary (planned)"]:::planned
  end
  candidate -->|submit| driver
  reviewer -->|findings| findings
  reviewer -.->|planned| summary
```

```mermaid
---
config:
  sequence:
    actorMargin: 80
    messageMargin: 48
---
sequenceDiagram
  accTitle: Review request
  accDescr: The driver sends the candidate and receives findings.
  participant D as Driver
  participant R as Reviewer
  D->>R: Review candidate
  R-->>D: Return findings
```

## Check and render

Before delivery, parse and render every Mermaid view, including chat blocks,
with pinned Pele via `mermaid-check.js` from the installed Explain directory.

```sh
bun ../axstack/scripts/mermaid-check.js --help
bun ../axstack/scripts/mermaid-check.js --overview --svg-out ./svg review.md
```

See `mermaid-check.js --help` for inputs, diagram presence and opt-outs,
alternate pinned Pele copies, explicitly requested types and export flags.
Exit codes are 0 for pass, 1 for an input, contract or render failure, 2 for
usage and 3 for a missing, invalid or blocked renderer. Exit 3 holds visual
delivery under [Delivery](delivery.md). Export all views from one input, so that
SVG IDs are distinct. Chromium uses pinned standalone Mermaid offline for ELK-capable
types, with Dagre for recorded fallbacks. Pele renders other types.

A Chromium sandbox startup failure holds SVG export with exit 3. Prefer a
working sandbox. If it cannot start, see `mermaid-check.js --help` for the
explicit trusted-local opt-in. The offline exporter still blocks network
resource loads and uses a hash-verified bundle and CSP with `connect-src 'none'`.

## Render proof

A pass proves the contract, pinned Pele parse and size on the exact bytes.
Record the Pele version and per-block source SHA-256. T3 chat accepts
`layout: elk` and uses Pele, whose default layout leaves ELK geometry unmeasured.
GitHub Mermaid 12.3.0 registers ELK in its bundle and viewer replay. Issue-page
and mermaid.live renders remain unverified. See [issue #714](https://github.com/axatbhardwaj/axstack/issues/714).
A checker pass never proves T3 or GitHub appearance.
Save the posted Markdown and its SHA-256 with the review. For embeds, the
reviewer matches embedded SVG bytes to the checker-printed SHA-256.
Record `T3 render: unobserved` unless an actual inline render is observed.
Claim GitHub or docs fidelity only after a fixture render on that host.

## HTML figures

Use the figure export to build inline T3 pages, standalone HTML and Publish articles.

```sh
bun ../axstack/scripts/mermaid-check.js --overview --width 860 --figure-out ./figures review.md
```

Set `--width` to the available content column in CSS pixels. Omit `--overview`
if the input has no system overview. In block order, insert each reported
`mermaid-<block>-<source-prefix>.html` snippet where the diagram belongs.
See `mermaid-check.js --help` for viewer thresholds and raw SVG export.
Smaller diagrams are static. The 12px browser label floor uses intrinsic width for viewers.

Inline [diagram-viewer.css](../assets/diagram-viewer.css) once in a `<style>`
element and use the [figure theme mapping](inline-pages.md#embed-mermaid).
When a snippet has `data-diagram-viewer`, inline
[diagram-viewer.js](../assets/diagram-viewer.js) once in a `<script>` element
after the figures for in-place enhancement. Preserve snippets and SVG bytes
for review. Follow [fallback controls](inline-pages.md#embed-mermaid) and
[exact-byte scans and browser verification](inline-pages.md#check-the-exact-bytes).

## Embeds

Follow [Inline pages](inline-pages.md#embed-mermaid) or
[Publish](../../axstack-publish/SKILL.md#2-prepare-the-final-artifact).
