import { afterAll, expect, test } from 'bun:test';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { chromiumWallTimeout, dumpChromiumPage, findChromium, mermaidExportVirtualBudget } from '../../skills/axstack/scripts/mermaid-export.js';

const checker = `${import.meta.dir}/../../skills/axstack/scripts/mermaid-check.js`;
const fixtures = `${import.meta.dir}/fixtures/mermaid`;
const guide = `${import.meta.dir}/../../skills/axstack-explain/references/mermaid.md`;
const scratch = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/axstack-mermaid-test-`);
afterAll(() => rmSync(scratch, { recursive: true }));

const flow = `---
config:
  layout: elk
  flowchart:
    nodeSpacing: 90
    rankSpacing: 110
    curve: step
---
flowchart TB
  accTitle: Review
  accDescr: The author sends PR #263 to the reviewer.
  classDef accent stroke:#5b7bd5,stroke-width:2px
  A["PR #263"] --> B[Review]:::accent
`;
const sequence = `---
config:
  sequence:
    actorMargin: 80
    messageMargin: 48
---
sequenceDiagram
  accTitle: Review request
  accDescr: The author requests a review.
  A->>B: Review PR #263
`;
const elkHeader = '---\nconfig:\n  layout: elk\n---\n';
const state = 'stateDiagram-v2\naccTitle: State\naccDescr: Starts.\n[*] --> Active: (planned)\n';
const er = 'erDiagram\naccTitle: Orders\naccDescr: Orders contain items.\nORDER ||--o{ ITEM : "contains (unknown)"\n';
const fallbackReason = 'target uses Mermaid 11 without the ELK plug-in';
const withoutElk = (source) => source.replace('  layout: elk\n', '');
const addFallback = (source) => source.replace(
  /^(flowchart[^\n]*|stateDiagram-v2|erDiagram)$/m, `$1\n%% layout-fallback: ${fallbackReason}`,
);
const tier = flow.replace('  A["PR #263"] --> B[Review]:::accent', [
  '  subgraph Review [Review tier]',
  '    A[Driver] --> B[Reviewer]:::accent',
  '  end',
].join('\n'));

const fenced = (source) => ['```mermaid', source.trimEnd(), '```', ''].join('\n');

const sha256 = (source) => new Bun.CryptoHasher('sha256').update(source).digest('hex');

function cli(...args) {
  const result = Bun.spawnSync([process.execPath, '--no-env-file', checker, ...args]);
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

test('checks all nine flowchart views and reports the dense overview limit', () => {
  const { code, out, err } = cli('--overview', `${fixtures}/ga-v10.md`);
  expect(code, err).toBe(0);
  expect(out.match(/block \d+.*flowchart/g)).toHaveLength(9);
  expect(out).toMatch(/block 1.*dense overview: needs zoom\/pan in chat/);
});

test('checks the guide examples with the overview policy', () => {
  const { code, err } = cli('--overview', guide);
  expect(code, err).toBe(0);
});

async function writeFixture(name, source) {
  const path = `${scratch}/${name}`;
  await Bun.write(path, source);
  return path;
}

async function check(name, source, ...args) {
  return cli(...args, await writeFixture(name, source));
}

test('checks Markdown fences and ignores a literal example inside a different fence', async () => {
  const nested = sequence.trimEnd().split('\n').map((line) => `   ${line}`).join('\n');
  const source = [
    '````text', '```mermaid', 'invalid fixture', '```', '````', '',
    '````mermaid', flow.trimEnd(), '````', '',
    '1. ~~~mermaid', nested, '   ~~~', '',
  ].join('\n');
  const { code, out, err } = await check('views.md', source);
  expect(err).toBe('');
  expect(code).toBe(0);
  expect(out).toMatch(/block 1.*line 7.*flowchart/);
  expect(out).toMatch(/block 2.*line 23.*sequenceDiagram/);
  expect(out).toContain(sha256(flow));
  expect(out).toContain(sha256(sequence));
});

test('accepts supported styles and frontmatter on every default diagram type', async () => {
  const examples = [
    ['flowchart', flow.replace('config:', 'title: Review\nconfig:')],
    ['sequence', sequence],
    ['stateDiagram-v2', elkHeader.replace('config:', 'title: State\nconfig:') + state],
    ['erDiagram', elkHeader + er],
    ['timeline', 'timeline\naccTitle: Dates\naccDescr: Release date.\n2026 : Release (planned)\n'],
  ];
  for (const [name, source] of examples) {
    const { code, out, err } = await check(`${name}.mmd`, source);
    expect(err, name).toBe('');
    expect(out, name).toMatch(new RegExp(`block 1.*${name}`, 'i'));
    expect(code, name).toBe(0);
  }
});

const breaches = [
  ['accTitle', flow.replace(/ {2}accTitle:.*\n/, ''), /accTitle/],
  ['accDescr', flow.replace(/ {2}accDescr:.*\n/, ''), /accDescr/],
  ['init', `%%{init: {}}%%\n${flow}`, /init directive/],
  ['initialize', `%%{initialize: {}}%%\n${flow}`, /initialize directive/],
  ['theme', flow.replace('  flowchart:', '  theme: dark\n  flowchart:'), /theme key/],
  ['node-spacing', flow.replace('nodeSpacing: 90', 'nodeSpacing: 30'), /nodeSpacing.*40.*150/],
  ['rank-spacing', flow.replace('rankSpacing: 110', 'rankSpacing: 200'), /rankSpacing.*40.*150/],
  ['sequence-spacing', sequence.replace('messageMargin: 48', 'messageMargin: 40.5'), /messageMargin.*integer/],
  ['missing-spacing', flow.replace('    rankSpacing: 110\n', ''), /required.*rankSpacing|rankSpacing.*required/],
  ['unknown-config', flow.replace('    curve: step', '    padding: 90'), /unknown.*config.flowchart.padding/],
  ['non-elk', flow.replace('layout: elk', 'layout: dagre'), /config.layout.*elk/],
  ['sequence-elk', sequence.replace('  sequence:', '  layout: elk\n  sequence:'), /config.layout.*sequenceDiagram/],
  ['curve', flow.replace('curve: step', 'curve: cardinal'), /curve.*step.*linear.*basis/],
  ['one-line-frontmatter', flow.replace(/config:[\s\S]*?\n---/, 'config: {flowchart: {nodeSpacing: 90, rankSpacing: 110, curve: step}}\n---'), /frontmatter.*multiline|multiline.*frontmatter/],
  ['misplaced-title', flow.replace('    nodeSpacing: 90', 'title: Review\n    nodeSpacing: 90'), /frontmatter/],
  ['missing-frontmatter', flow.slice(flow.indexOf('flowchart TB')), /frontmatter.*nodeSpacing|nodeSpacing.*frontmatter/],
  ['opaque-class-fill', flow.replace('stroke:#5b7bd5', 'fill:#abc,stroke:#5b7bd5'), /classDef.*fill.*transparent.*none/],
  ['opaque-node-fill', `${flow}style B fill:red\n`, /style.*fill.*transparent.*none/],
  ['class-property', flow.replace('stroke:#5b7bd5', 'color:#5b7bd5'), /classDef.*color.*forbidden/],
  ['inline-style-property', `${flow}A --> C; style C color:#abc\n`, /style.*color.*forbidden/],
  ['linkstyle', `${flow}linkStyle 0 stroke:red\n`, /linkStyle.*stroke.*forbidden/],
  ['accent', `${flow.replace('#5b7bd5', '#14b8a6')}style A stroke:orange\n`, /one accent hue/],
  ['accent-spread', `${flow.replace('#5b7bd5', '#ff0000')}style A stroke:#ff4c00\nstyle B stroke:#ff004c\n`, /one accent hue/],
  ['missing-status', `${flow.replace('B[Review]', 'B["Review (planned)"]')}classDef future stroke-dasharray:6 4\nclass A,B future\n`, /dashed class.*future.*A.*status word/],
  ['missing-default-status', `${flow}classDef default stroke-dasharray:6 4\n`, /dashed class.*default.*status word/],
  ['dashed-node-style', `${flow}style A stroke-dasharray:6 4\n`, /dashed style on A.*status word.*node label/],
  ['dashed-subgraph-style', `${tier}style Review stroke-dasharray:6 4\n`, /dashed style on Review.*status word.*subgraph label/],
  ['dashed-subgraph-class', `${tier}classDef future stroke-dasharray:6 4\nclass Review future\n`, /dashed class future on Review.*status word.*subgraph label/],
  ['dashed-er-entity-style', 'erDiagram\naccTitle: Orders\naccDescr: One entity owns another.\nA ||--o{ B : owns\nstyle A stroke-dasharray:6 4\n',
    /dashed style on A.*status word.*node label/],
  ['dashed-er-subgraph-style', 'erDiagram\naccTitle: Orders\naccDescr: One entity owns another.\nsubgraph G [Review]\nA ||--o{ B : owns\nend\nstyle G stroke-dasharray:6 4\n',
    /dashed style on G.*status word.*subgraph label/],
  ['rect', `${sequence}rect rgb(0, 20, 60)\nA->>B: secret\nend\n`, /rect statement/],
  ['colored-box', `${sequence}box Aqua Review\nparticipant C\nend\n`, /colou?red box/],
  ['state-class', 'stateDiagram-v2\naccTitle: Review\naccDescr: Starts.\nclassDef planned stroke-dasharray:6 4\n[*] --> Review\n', /classDef.*stateDiagram-v2/],
  ['state-arrow', 'stateDiagram-v2\naccTitle: Review\naccDescr: Starts.\nOpen -.-> Review\n', /stateDiagram-v2.*-\.->/],
  ['timeline-class', 'timeline\naccTitle: Years\naccDescr: Dates.\nclassDef unknown stroke-dasharray:2 3\n2025 : Review\n', /classDef.*timeline/],
  ['sequence-class', `${sequence}classDef planned stroke-dasharray:6 4\n`, /classDef.*sequenceDiagram/],
  ['legibility', `${flow.replace('flowchart TB', 'flowchart LR')}B --> C[Reporting service] --> D[Long downstream service] --> E[Another external service]\n`, /12px at 860px.*restructure/i],
  ['node-semicolon', flow.replace('["PR #263"]', '[Queued; ready]'), /semicolon in node label.*comma or dash/],
  ['metadata-semicolon', `${flow}C@{label: Queued; ready, shape: rect}\n`, /semicolon in node label.*comma or dash/],
  ['edge-semicolon', flow.replace(' --> ', ' -->|Review; queue| '), /semicolon in edge label.*comma or dash/],
  ['inline-edge-semicolon', flow.replace(' --> ', ' -- Review; style guide --> '), /semicolon in edge label.*comma or dash/],
  ['message-semicolon', sequence.replace('Review PR #263', 'Review; queue'), /semicolon in sequence message.*comma or dash/],
  ['quote-server-alias', sequence.replace('  A->>B:', '  participant A as Quote server (planned; key held here)\n  A->>B:'),
    /semicolon in participant alias.*move status to message text/],
  ['quoted-alias-semicolon', sequence.replace('  A->>B:', '  participant A as "Quote; participant B"\n  A->>B:'),
    /semicolon in participant alias.*move status to message text/],
  ['alias-parentheses', sequence.replace('  A->>B:', '  participant A as Quote server (planned)\n  A->>B:'),
    /brackets or parentheses in participant alias.*move status to message text/],
  ['alias-brackets', sequence.replace('  A->>B:', '  actor A as Quote server [unknown]\n  A->>B:'),
    /brackets or parentheses in participant alias.*move status to message text/],
  ['node-asterisk', flow.replace('["PR #263"]', '["Quote *"]'), /asterisk in flowchart node label.*✱/],
  ['edge-asterisk', flow.replace(' --> ', ' -->|cached *| '), /asterisk in flowchart edge label.*✱/],
  ['state-label-semicolon', 'stateDiagram-v2\naccTitle: Review\naccDescr: Starts.\nstate "Review; queue" as R\n[*] --> R\n',
    /semicolon in node label.*comma or dash/],
  ['state-transition-semicolon', 'stateDiagram-v2\naccTitle: Review\naccDescr: Starts.\n[*] --> R: Review; queue\n',
    /semicolon in edge label.*comma or dash/],
  ['er-label-semicolon', 'erDiagram\naccTitle: Review\naccDescr: Starts.\nA ||--o{ B : "Review; queue"\n',
    /semicolon in edge label.*comma or dash/],
  ['timeline-label-semicolon', 'timeline\naccTitle: Review\naccDescr: Starts.\n2026 : Review; queue\n',
    /semicolon in node label.*comma or dash/],
  ['type', 'gantt\naccTitle: Schedule\naccDescr: Dates.\n', /diagram type/],
];

for (const [name, source, rule] of breaches) {
  test(`fails with the named ${name} rule`, async () => {
    const input = /^(?:stateDiagram-v2|erDiagram)\b/.test(source) ? elkHeader + source : source;
    const { code, err } = await check(`${name}.mmd`, input);
    expect(err).toMatch(rule);
    expect(code).toBe(1);
  });
}

test('allows calm styles, different accents and optional curves', async () => {
  const teal = tier.replace('#5b7bd5', '#14b8a6').replace('    curve: step\n', '').replace('nodeSpacing: 90', 'nodeSpacing: 40')
    .replace('rankSpacing: 110', 'rankSpacing: 150')
    .replace('A[Driver]', 'A["Driver; ready"]:::accent')
    .replace('--> B[Reviewer]:::accent', '-->|"E1; review"| B["Reviewer (partial)"]:::accent')
    .replace('accTitle: Review', 'accTitle: Review; intake')
    .replace('accDescr: The author', 'accDescr: Review; the author');
  const source = `${teal}B -.->|E2| C[Summary]:::accent\nclassDef future fill:none,stroke-dasharray:8 3 2 3\nclass B future\n`
    + 'style Review fill:transparent,stroke:#8a909b,stroke-width:1.5px\n'
    + 'style C stroke:#15b7b0\nlinkStyle default stroke-width:2px\nlinkStyle 0,1 stroke-width:3px\n';
  const result = await check('calm-styles.mmd', source);
  expect(result.code, result.err).toBe(0);
  const blue = `${flow.replace('A["PR #263"]', 'A["PR #263"]:::accent')}B --> C:::accent\n`;
  const wrappedHue = `${flow.replace('#5b7bd5', '#ff001a')}style A stroke:#ff1a00\n`;
  for (const [name, chart] of [['blue', blue], ['red-across-zero', wrappedHue]]) {
    const accepted = await check(`${name}.mmd`, chart);
    expect(accepted.code, accepted.err).toBe(0);
  }
});

test('accepts status in the visible labels of styled nodes and subgraphs', async () => {
  const source = tier.replace('A[Driver]', 'A["Driver (retiring)"]')
    .replace('Review [Review tier]', 'Review ["Review tier (partial)"]');
  const result = await check('dashed-labels.mmd',
    `${source}style A stroke-dasharray:6 4\nstyle Review stroke-dasharray:2 3\n`);
  expect(result.code, result.err).toBe(0);
});

test('uses the punctuation rules for quoted metadata labels and multiline accessibility text', async () => {
  const source = flow.replace(/ {2}accDescr:.*\n/, '  accDescr {Review; grouped\n    style B color:red\n  }\n')
    + 'C@{label: "Queued; ready", shape: rect}\n';
  const accepted = await check('accessibility.mmd', source);
  expect(accepted.code, accepted.err).toBe(0);
  const rejected = await check('accessibility-style.mmd', source.replace('  }\n', '  }; style B color:red\n'));
  expect(rejected.err).toMatch(/style.*color.*forbidden/);
  expect(rejected.code).toBe(1);
});

test('keeps timeline direction for longer diagrams', async () => {
  const timeline = 'timeline\naccTitle: Years\naccDescr: Dates.\n'
    + Array.from({ length: 5 }, (_, index) => `${2020 + index} : Stage ${index}`).join('\n') + '\n';
  const horizontal = await check('horizontal.mmd', timeline);
  expect(horizontal.err).toMatch(/timeline TD.*more than 4 periods/);
  expect(horizontal.code).toBe(1);
  const vertical = await check('vertical.mmd', timeline.replace('timeline', 'timeline TD'));
  expect(vertical.err).toBe('');
  expect(vertical.code).toBe(0);
});

test('accepts only the explicitly allowed extra diagram type', async () => {
  const pie = 'pie\naccTitle: Mix\naccDescr: Group totals.\n"One" : 1\n"Two" : 2\n';
  const allowed = await check('pie.mmd', pie, '--allow-type', 'pie');
  expect(allowed.code).toBe(0);
  expect(allowed.out).toMatch(/block 1.*pie/);
  const other = await check('pie.mmd', pie, '--allow-type', 'gantt');
  expect(other.err).toMatch(/unsupported diagram type: pie/);
  expect(other.code).toBe(1);
});

test('keeps styling words and hex-like tokens in labels', async () => {
  const source = flow.replace('["PR #263"]', '[PR #263, style guide]');
  const result = await check('label.mmd', source);
  expect(result.code).toBe(0);
  expect(result.err).toBe('');
});

test('keeps punctuation used by shapes, statement separators and sequence message status', async () => {
  const flowSource = `${flow.replace('["PR #263"]', '["Quote ✱"]').replace('B[Review]', 'B[(Review)]')}A --> B; C[Label #42;] --> D{{Route}}\n`;
  const sequenceSource = sequence.replace('  A->>B:', '  participant A as Quote server; actor B as Reviewer\n  A->>B:')
    .replace('Review PR #263', 'Review (planned) [pending]; B-->>A: Confirmed');
  for (const [name, source] of [['shapes', flowSource], ['statements', sequenceSource]]) {
    const result = await check(`${name}.mmd`, source);
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
  }
});

test('reports the Markdown source line on a parse failure', async () => {
  const source = ['# Review', '', '```mermaid', flow.trimEnd(), 'A[unclosed --> C', '```', ''].join('\n');
  const { code, err } = await check('parse.md', source);
  expect(err).toMatch(/block 1 \(line 3\).*parse.*line 17/i);
  expect(code).toBe(1);
});

const invisibleChain = ['B', ...Array.from({ length: 20 }, (_, i) => `Spacer${i}`)].join(' ~~~ ');

test('invisible links do not make a legible overview dense', async () => {
  const source = `${tier}B --> C --> D --> E --> F --> G --> H --> I --> J --> K\n${invisibleChain}\n`;
  const { code, out, err } = await check('fits.mmd', source, '--overview');
  expect(code, err).toBe(0);
  expect(out).not.toContain('dense overview');
});

test('invisible links do not exempt a wide overview from the label size check', async () => {
  const branches = Array.from({ length: 9 }, (_, i) => `B --> Task${i}[Review task ${i}]`).join('\n');
  const { code, err } = await check('wide.mmd', `${tier}${branches}\n${invisibleChain}\n`, '--overview');
  expect(code).toBe(1);
  expect(err).toMatch(/label size .*px is below 12px at 860px/);
});

test('26 real edges including open, dotted and thick links make an overview dense', async () => {
  const chain = Array.from({ length: 22 }, (_, i) => ` --> Step${i}`).join('');
  const { code, out, err } = await check('real.mmd', `${tier}B --- C -.-> D ==> E${chain}\n`, '--overview');
  expect(code, err).toBe(0);
  expect(out).toContain('dense overview: needs zoom/pan in chat; natural-size labels 16px');
});

test('density warnings are advisory when the view fits', async () => {
  const nodes = Array.from({ length: 9 }, (_, index) => `n${index} --> n${index + 1}`).join('\n');
  const { code, err } = await check('dense.mmd', `${flow}${nodes}\n`);
  expect(err).toMatch(/warning.*nodes.*split/i);
  expect(code).toBe(0);
});

test('allows a diagram wider than the old 960px cap if labels stay at least 12px', async () => {
  const mid = flow.replace('flowchart TB', 'flowchart LR').replace('A["PR #263"] --> B[Review]:::accent',
    'A[Component number 0] --> B[Component number 1]:::accent --> C[Component number 2] --> D[Component number 3]');
  const result = await check('legible.mmd', mid);
  expect(result.code).toBe(0);
  expect(result.out).toMatch(/flowchart (?:10\d{2}|11[0-3]\d|114[0-6])(?:\.\d+)?px/);
});

test('requires a TB flowchart with a subgraph as the first overview block', async () => {
  const options = ['--overview'];
  const valid = await check('overview.md', fenced(tier) + fenced(sequence), ...options);
  expect(valid.code).toBe(0);
  expect(valid.out).toMatch(/block 2.*sequenceDiagram/);
  const candidates = [
    ['missing', '# No diagrams', /overview.*block 1/i],
    ['zoom-first', fenced(sequence) + fenced(tier), /overview.*flowchart TB/],
    ['lr', fenced(addFallback(withoutElk(tier.replace('flowchart TB', 'flowchart LR')))), /overview.*flowchart TB/],
    ['lr-elk', fenced(tier.replace('flowchart TB', 'flowchart LR')), /overview.*flowchart TB/],
    ['no-tier', fenced(flow), /overview.*subgraph/],
  ];
  for (const [name, source, rule] of candidates) {
    const result = await check(`${name}.md`, source, ...options);
    expect(result.err, name).toMatch(rule);
    expect(result.code, name).toBe(1);
  }
});

test('applies legibility to zoom-ins too', async () => {
  const zoom = `${flow.replace('flowchart TB', 'flowchart LR')}B --> C[Reporting service] --> D[Long downstream service] --> E[Another external service]\n`;
  for (const [name, chart] of [['wide-fallback', addFallback(withoutElk(zoom))], ['wide-elk', zoom]]) {
    const result = await check(`${name}-zoom.md`, fenced(tier) + fenced(chart), '--overview');
    expect(result.err).toMatch(/block 2.*12px at 860px.*restructure/i);
    expect(result.code).toBe(1);
  }
});

test('warns about crowded overview tiers and long overview names without the detail density prompts', async () => {
  const dense = tier.replace('  end\n', [
    '    B --> C["Review service regional queue"] --> D --> E --> F',
    '  end',
    '  subgraph Outcomes',
    '    G --> H --> I --> J',
    '  end',
    '  F --> G',
    '  A --> B',
    '  B --> C',
    '  C --> D',
    '  D --> E',
    '',
  ].join('\n'));
  const result = await check('crowded.mmd', dense, '--overview');
  expect(result.code).toBe(0);
  expect(result.err).toMatch(/warning:.*Review.*6 direct nodes/);
  expect(result.err).toMatch(/warning:.*overview label.*Review service regional queue/);
  expect(result.err).not.toMatch(/(?:10 nodes|1[3-9] edges) exceeds/);
  const idealTier = dense.replace(' --> F', '').replace('  F --> G', '  E --> G')
    .replace('Review service regional queue', 'Review queue (planned)');
  const ideal = await check('ideal.mmd', idealTier, '--overview');
  expect(ideal.code, ideal.err).toBe(0);
  expect(ideal.err).toBe('');
});

test('expects a diagram by default and permits explicitly optional Markdown', async () => {
  const { code, err } = await check('plain.md', '# No diagram\n');
  expect(err).toMatch(/no Mermaid fences/i);
  expect(code).toBe(1);
  expect((await check('optional.md', '# No diagram\n', '--no-expect')).code).toBe(0);
});

test('rejects an override with the wrong bytes before import', async () => {
  const wrong = `${scratch}/untrusted.js`;
  await Bun.write(wrong, 'console.log("override executed"); throw Error("override executed");');
  const { code, out, err } = await check('override.mmd', flow, '--pele', wrong);
  expect(err).toMatch(/renderer.*hash mismatch/i);
  expect(err + out).not.toContain('override executed');
  expect(code).toBe(3);
  const missing = await check('missing.mmd', flow, '--pele', `${scratch}/absent.js`);
  expect(missing.err).toMatch(/renderer.*missing/i);
  expect(missing.code).toBe(3);
});

test('exports deterministic Pele SVGs with scoped accessibility ids and a theme accent token', async () => {
  const view = ['```mermaid', sequence.trimEnd(), '```'].join('\n');
  const input = `${view}\n\n${view}\n`;
  const dir = `${scratch}/svg`;
  const path = `${scratch}/repeat.md`;
  const result = await check('repeat.md', input, '--svg-out', dir);
  expect(result.err).toBe('');
  expect(result.code).toBe(0);
  const names = readdirSync(dir).sort();
  expect(names).toHaveLength(2);
  const svgs = await Promise.all(names.map((name) => Bun.file(`${dir}/${name}`).text()));
  const ids = svgs.flatMap((svg) => {
    expect(svg).toContain('var(--pele-accent,#5b7bd5)');
    expect(result.out).toContain(sha256(svg));
    const refs = [...svg.matchAll(/aria-(?:labelledby|describedby)="([^"]+)"/g)].map((match) => match[1]);
    expect(refs).toHaveLength(2);
    for (const id of refs) expect(svg).toContain(`id="${id}"`);
    return refs;
  });
  expect(new Set(ids).size).toBe(4);
  expect(cli('--svg-out', dir, path)).toEqual(result);
});

test('documents CLI switches and signals usage errors', () => {
  const { code, out } = cli('--help');
  expect(code).toBe(0);
  for (const term of ['Usage:', '--expect', '--no-expect', '--svg-out', '--browser', '--browser-no-sandbox', '--width', '--pele', '--overview', '.mmd', 'Exit']) {
    expect(out).toContain(term);
  }
  expect(cli().code).toBe(2);
  expect(cli('--unknown').code).toBe(2);
});

for (const [type, source] of [['flowchart', withoutElk(flow)], ['stateDiagram-v2', state], ['erDiagram', er]]) {
  test(`${type} requires ELK or one adjacent target fallback`, async () => {
    const fallback = addFallback(source);
    const controls = [
      source,
      fallback.replace(fallbackReason, '   '),
      fallback.replace('accTitle:', `%% layout-fallback: ${fallbackReason}\naccTitle:`),
      fallback.replace('\n%% layout-fallback:', '\n\n%% layout-fallback:'),
      source.replace(/^(flowchart[^\n]*|stateDiagram-v2|erDiagram)$/m, `%% layout-fallback: ${fallbackReason}\n$1`),
    ];
    for (const chart of controls) {
      const result = await check(`${type}-invalid.mmd`, chart);
      expect(result.code, result.out).toBe(1);
      expect(result.err).toMatch(/layout-fallback/);
    }
    const accepted = await check(`${type}-fallback.mmd`, fallback);
    expect(accepted.code, accepted.err).toBe(0);
    expect(accepted.out).toContain(fallbackReason);
    const elkWithFallback = type === 'flowchart'
      ? fallback.replace('config:', 'config:\n  layout: elk')
      : elkHeader + fallback;
    const contradictory = await check(`${type}-contradictory.mmd`, elkWithFallback);
    expect(contradictory.code, contradictory.out).toBe(1);
    expect(contradictory.err).toMatch(/layout-fallback/);
  });
}

test('rejects fallback before frontmatter', async () => {
  const result = await check('before-frontmatter.mmd', `%% layout-fallback: ${fallbackReason}\n${withoutElk(flow)}`);
  expect(result.code).toBe(1);
});

test('applies the dense overview exception to a valid fallback', async () => {
  const source = await Bun.file(`${fixtures}/ga-v10.md`).text();
  const first = source.split('```')[1].replace(/^mermaid\n/, '');
  const result = await check('dense-fallback.mmd', addFallback(withoutElk(first)), '--overview');
  expect(result.code, result.err).toBe(0);
  expect(result.out).toMatch(/dense overview.*zoom\/pan/);
});

test('holds ELK-applicable SVG export when the explicit browser is missing', async () => {
  const dir = `${scratch}/no-browser`;
  const result = await check('no-browser.mmd', flow, '--svg-out', dir, '--browser', `${scratch}/absent-browser`);
  expect(result.code, result.err).toBe(3);
  expect(result.err).toMatch(/Chromium.*(?:missing|unavailable)/);

  const home = `${scratch}/unusable-browser-home`;
  mkdirSync(`${home}/.t3/tools`, { recursive: true });
  await Bun.write(`${home}/.t3/tools/chrome-headless-shell`, 'This file is not a browser executable.');
  const automatic = Bun.spawnSync([process.execPath, '--no-env-file', checker,
    '--svg-out', dir, `${scratch}/no-browser.mmd`], { env: { HOME: home, PATH: `${home}/absent-path` } });
  expect(automatic.exitCode, automatic.stderr.toString()).toBe(3);
  expect(automatic.stderr.toString()).toMatch(/Chromium unavailable/);
});

test('holds on a Chromium sandbox startup abort and forwards only an explicit sandbox opt-in', async () => {
  const fake = `${scratch}/zygote-browser`;
  await Bun.write(fake, `#!/bin/sh
printf '%s\\n' "$@" > "$0.args"
for arg do
  if [ "$arg" = --no-sandbox ]; then
    printf '%s\\n' '<html></html>'
    printf '%s\\n' 'fixture stopped after receiving explicit opt-in' >&2
    exit 42
  fi
done
printf '%s\\n' 'FATAL:zygote_host_impl_linux.cc:207] Check failed: Permission denied (13)' 'content::ZygoteHostImpl::Init()' >&2
# Model Chromium's abort status without signaling this fixture.
exit 134
`);
  chmodSync(fake, 0o700);
  const output = `${scratch}/zygote-svg`;
  const args = ['--svg-out', output, '--browser', fake];
  const blocked = await check('zygote.mmd', flow, ...args);
  expect(blocked.code, blocked.err).toBe(3);
  expect(blocked.err).toMatch(/Chromium sandbox startup failed \(134\)/);
  expect(blocked.err).toContain('--browser-no-sandbox');
  expect(await Bun.file(`${fake}.args`).text()).not.toContain('--no-sandbox');
  expect(existsSync(output)).toBe(false);

  const optIn = cli(...args, '--browser-no-sandbox', `${scratch}/zygote.mmd`);
  expect(optIn.code, optIn.err).toBe(1);
  expect(optIn.err).toContain('fixture stopped after receiving explicit opt-in');
  expect((await Bun.file(`${fake}.args`).text()).split('\n')).toContain('--no-sandbox');
  expect(existsSync(output)).toBe(false);

  const late = `${scratch}/late-browser`;
  await Bun.write(late, '#!/bin/sh\nprintf "%s\\n" "<html></html>"\nprintf "%s\\n" "No usable sandbox" >&2\nexit 1\n');
  chmodSync(late, 0o700);
  const lateFailure = cli('--svg-out', output, '--browser', late, `${scratch}/zygote.mmd`);
  expect(lateFailure.code, lateFailure.err).toBe(1);
  expect(lateFailure.err).toMatch(/Chromium export failed/);
});

test('retains root and fatal startup diagnostics through an arbitrarily long stack dump', async () => {
  const fake = `${scratch}/root-browser`;
  await Bun.write(fake, `#!/bin/sh
printf '%s\\n' 'first startup line' '[ERROR:zygote_host_impl_linux.cc(101)] Running as root without --no-sandbox is not supported' '[FATAL:gpu_init.cc] Secondary startup diagnostic' >&2
printf '%02200d\\n' 0 >&2
printf '%s\\n' 'last startup line' >&2
exit 1
`);
  chmodSync(fake, 0o700);
  const output = `${scratch}/root-svg`;
  const result = await check('root-browser.mmd', flow, '--svg-out', output, '--browser', fake);
  expect(result.code, result.err).toBe(3);
  expect(result.err).toMatch(/Chromium sandbox startup failed/);
  expect(result.err).toContain('--browser-no-sandbox');
  for (const diagnostic of ['first startup line', 'Running as root without --no-sandbox', 'Secondary startup diagnostic', 'last startup line']) {
    expect(result.err).toContain(diagnostic);
  }
  expect(existsSync(output)).toBe(false);
});

test('holds on missing Chromium shared libraries and keeps sandbox guidance out of loader errors', async () => {
  const fake = `${scratch}/aborting-browser`;
  const diagnostic = 'error while loading shared libraries: libfixture.so: cannot open shared object file';
  await Bun.write(fake, `#!/bin/sh
printf '%s\\n' '${diagnostic}' >&2
exit 127
`);
  chmodSync(fake, 0o700);
  const output = `${scratch}/abort-svg`;
  const args = ['--svg-out', output, '--browser', fake];
  for (const flag of [[], ['--browser-no-sandbox']]) {
    const result = await check('aborting-browser.mmd', flow, ...args, ...flag);
    expect(result.code, result.err).toBe(3);
    expect(result.err).toContain(diagnostic);
    expect(result.err).toMatch(/check.*Chromium installation.*shared libraries/i);
    expect(result.err).not.toContain('--browser-no-sandbox');
    expect(existsSync(output)).toBe(false);
  }
});

test('holds on a Chromium spawn failure with executable guidance', async () => {
  const fake = `${scratch}/bad-interpreter-browser`;
  await Bun.write(fake, `#!${scratch}/absent-interpreter\n`);
  chmodSync(fake, 0o700);
  const output = `${scratch}/launch-svg`;
  const result = await check('bad-interpreter.mmd', flow, '--svg-out', output, '--browser', fake);
  expect(result.code, result.err).toBe(3);
  expect(result.err).toMatch(/Could not launch Chromium.*executable.*interpreter/);
  expect(result.err).not.toContain('--browser-no-sandbox');
  expect(existsSync(output)).toBe(false);
});

test('shares one Chromium capture for raw SVGs and viewer figures with a bounded per-block budget', async () => {
  const fake = `${scratch}/batch-browser`;
  const launches = `${fake}.jsonl`;
  await Bun.write(fake, `#!${process.execPath}
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const page = new URL(args.at(-1));
const source = await Bun.file(new URL('views.js', page)).text();
const { jobs } = JSON.parse(source.trim().slice('globalThis.mermaidExport = '.length, -1));
appendFileSync(${JSON.stringify(launches)}, JSON.stringify({
  dump: args.includes('--dump-dom'),
  budget: args.find((arg) => arg.startsWith('--virtual-time-budget=')),
  jobs: jobs.map(({ id, figureExport }) => ({ id, figureExport })),
}) + '\\n');
const renders = jobs.map(({ id }, index) => ({
  id, svg: '<svg id="' + id + '"></svg>', naturalSize: index === 0, minLabelPx: 16,
}));
console.log('<pre id="result" data-status="ok">' + encodeURIComponent(JSON.stringify(renders)) + '</pre>');
`);
  chmodSync(fake, 0o700);
  for (const [blockCount, expectedBudgetMs] of [[1, 30_000], [3, 42_000], [25, 120_000]]) {
    const budgetMs = mermaidExportVirtualBudget(blockCount);
    expect(budgetMs).toBe(expectedBudgetMs);
    await Bun.write(launches, '');
    const raw = `${scratch}/batch-svg-${blockCount}`;
    const figures = `${scratch}/batch-figures-${blockCount}`;
    const input = fenced(flow).repeat(blockCount) + fenced(sequence);
    const result = await check(`batch-${blockCount}.md`, input,
      '--svg-out', raw, '--figure-out', figures, '--browser', fake);
    expect(result.code, result.err).toBe(0);
    const calls = (await Bun.file(launches).text()).trim().split('\n').map((line) => JSON.parse(line));
    expect(calls).toHaveLength(1);
    expect(calls[0].dump).toBe(true);
    expect(calls[0].jobs).toHaveLength(blockCount);
    expect(calls[0].jobs.every(({ figureExport }) => figureExport)).toBe(true);
    expect(readdirSync(raw)).toHaveLength(blockCount + 1);
    expect(readdirSync(figures)).toHaveLength(blockCount + 1);
    const [{ id }] = calls[0].jobs;
    const svg = await Bun.file(`${raw}/${id}.svg`).text();
    const figure = await Bun.file(`${figures}/${id}.html`).text();
    expect(figure).toContain(svg);
    expect(figure).toContain('data-diagram-viewer');
    expect(calls[0].budget).toBe(`--virtual-time-budget=${budgetMs}`);
  }
});

const hungViewCount = 2;
const hungWallTimeoutMs = chromiumWallTimeout(mermaidExportVirtualBudget(hungViewCount));

test('Chromium accepts a wall deadline independent of virtual time', async () => {
  const fake = `${scratch}/late-chromium`;
  await Bun.write(fake, '#!/bin/sh\nsleep 2\nprintf "%s\\n" "<html></html>"\n');
  chmodSync(fake, 0o700);
  await expect(dumpChromiumPage(fake, `${scratch}/page.html`, {
    virtualBudgetMs: 60_000, wallTimeoutMs: 1_000,
  })).rejects.toThrow('Chromium did not finish (startup or render) within 1s.');
});

test('holds an endless multi-block Chromium render loop at its deadline and cleans up the process group', async () => {
  const fake = `${scratch}/hung-browser`;
  await Bun.write(fake, `#!/bin/sh
trap '' TERM
if [ "$1" = hold ]; then
  while true; do sleep 1; done
fi
for arg do
  case "$arg" in
    --virtual-time-budget=*) printf '%s\\n' "$arg" >&2 ;;
  esac
done
"$0" hold &
printf '%s\\n' "$$" "$!" > "$0.pids"
printf '%s\\n' 'entered the fixture render loop' >&2
wait
`);
  chmodSync(fake, 0o700);
  const source = `${scratch}/hung-browser.md`;
  await Bun.write(source, fenced(flow).repeat(hungViewCount));
  const output = `${scratch}/hung-svg`;
  const start = performance.now();
  const checkerProc = Bun.spawn([process.execPath, '--no-env-file', checker, '--svg-out', output, '--browser', fake, source], {
    stdout: 'ignore', stderr: 'pipe', timeout: hungWallTimeoutMs + 8_000, killSignal: 'SIGKILL',
  });
  const isLive = (pid) => {
    try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  };
  try {
    const code = await checkerProc.exited;
    const stderr = await new Response(checkerProc.stderr).text();
    const elapsed = Math.round(performance.now() - start);
    expect(elapsed, `exit=${code} stderr=${stderr}`).toBeLessThan(hungWallTimeoutMs + 6_000);
    expect(code, stderr).toBe(3);
    const reportedWallMs = Number(stderr.match(/Chromium did not finish \(startup or render\) within (\d+)s\./)?.[1]) * 1_000;
    const virtualBudgetMs = Number(stderr.match(/^--virtual-time-budget=(\d+)$/m)?.[1]);
    expect(virtualBudgetMs, stderr).toBe(mermaidExportVirtualBudget(hungViewCount));
    expect(reportedWallMs - virtualBudgetMs, stderr).toBeGreaterThanOrEqual(30_000);
    expect(reportedWallMs).toBe(hungWallTimeoutMs);
    expect(elapsed).toBeGreaterThanOrEqual(hungWallTimeoutMs - 500);
    expect(stderr).toContain('entered the fixture render loop');
    expect(stderr).not.toContain('--browser-no-sandbox');
    const pids = readFileSync(`${fake}.pids`, 'utf8').trim().split('\n').map(Number);
    expect(pids).toHaveLength(2);
    // Give the OS a short window to report the killed processes as gone or zombies.
    for (let attempt = 0; attempt < 10 && pids.some(isLive); attempt++) await Bun.sleep(20);
    expect(pids.filter(isLive)).toEqual([]);
    expect(existsSync(output)).toBe(false);
  } finally {
    if (existsSync(`${fake}.pids`)) {
      for (const pid of readFileSync(`${fake}.pids`, 'utf8').trim().split('\n').map(Number)) {
        if (!Number.isInteger(pid) || pid <= 1 || !isLive(pid)) continue;
        try {
          if (readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').includes(fake)) process.kill(pid, 'SIGKILL');
        } catch (error) { if (!['ENOENT', 'ESRCH'].includes(error.code)) console.error(error.message); }
      }
    }
  }
}, hungWallTimeoutMs + 12_000);

const browser = findChromium();
if (!browser) test.skip('Chromium SVG acceptance: chromium, google-chrome and T3 headless shell unavailable', () => {});
const browserTest = test.skipIf(!browser);

const checkerArgs = ['--browser', browser];
const XML_VALIDATION_TIMEOUT_MS = 15_000;
let checkedBrowserSandbox = false;

function browserCli(...args) {
  const result = cli(...checkerArgs, ...args);
  if (checkedBrowserSandbox) return result;
  checkedBrowserSandbox = true;
  // Use the first actual export to check startup. Only retry a sandbox hold.
  if (result.code !== 3 || !result.err.includes('Chromium sandbox startup failed')) return result;
  expect(result.err).toContain('--browser-no-sandbox');
  console.warn('Chromium sandbox startup held. Retrying the export with explicit --browser-no-sandbox.');
  checkerArgs.push('--browser-no-sandbox');
  return cli(...checkerArgs, ...args);
}

function browserTestTimeout(blockCounts, validationMs = 0) {
  const budgets = blockCounts.map((count) => chromiumWallTimeout(mermaidExportVirtualBudget(count)));
  // Allow one sandbox retry, optional XML validation, and 15s of runner headroom.
  return budgets.reduce((total, budget) => total + budget, Math.max(...budgets) + validationMs + 15_000);
}

browserTest('exports and XML-parses all nine GA SVGs offline with disjoint IDs and a dense scroller', async () => {
  const dir = `${scratch}/ga-svg`;
  const result = browserCli('--overview', '--svg-out', dir, `${fixtures}/ga-v10.md`);
  expect(result.code, result.err).toBe(0);
  expect(result.out.match(/Mermaid 12\.3\.0 ELK/g)).toHaveLength(9);
  expect(result.out).toMatch(/block 1.*SVG.*zoom\/pan/i);
  const files = readdirSync(dir).sort();
  expect(files).toHaveLength(9);
  const svgs = await Promise.all(files.map((file) => Bun.file(`${dir}/${file}`).text()));
  for (const svg of svgs) {
    expect(result.out).toContain(sha256(svg));
    expect(svg).not.toMatch(/#0[1-6]a[1-6][\da-f]{2}\b/i);
  }

  const page = `${scratch}/validate.html`;
  await Bun.write(`${scratch}/validate.js`, `
    const svgs = ${JSON.stringify(svgs).replaceAll('<', '\\u003c')};
    const ids = new Set();
    for (const [index, svg] of svgs.entries()) {
      const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
      if (root.localName !== 'svg' || root.querySelector('parsererror')) throw new Error('invalid XML');
      if (index === 0 && Number(root.getAttribute('width')) <= 860) throw new Error('overview lacks intrinsic width');
      for (const element of [root, ...root.querySelectorAll('[id]')]) {
        if (!element.id || ids.has(element.id)) throw new Error('duplicate or missing ID: ' + element.id);
        ids.add(element.id);
      }
      for (const attr of ['aria-labelledby', 'aria-describedby']) {
        if (!root.getElementById(root.getAttribute(attr))) throw new Error('broken accessibility reference');
      }
    }
    document.body.dataset.valid = 'yes';
  `);
  await Bun.write(page, '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; connect-src \'none\'"><body><script src="validate.js"></script>');
  const chromiumArgs = checkerArgs.includes('--browser-no-sandbox') ? ['--no-sandbox'] : [];
  const profile = mkdtempSync('/tmp/axstack-mermaid-xml-');
  try {
    const validate = Bun.spawnSync([
      browser, '--headless', ...chromiumArgs, '--disable-gpu', '--disable-background-networking', '--disable-component-update',
      '--host-resolver-rules=MAP * ~NOTFOUND', '--no-first-run', '--disable-crash-reporter',
      `--user-data-dir=${profile}/profile`, '--dump-dom', Bun.pathToFileURL(page).href,
    ], {
      env: { PATH: process.env.PATH, HOME: profile, TMPDIR: profile, XDG_CONFIG_HOME: profile, XDG_CACHE_HOME: profile },
      timeout: XML_VALIDATION_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    });
    expect(validate.exitCode, validate.stderr.toString()).toBe(0);
    expect(validate.stdout.toString()).toContain('data-valid="yes"');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}, browserTestTimeout([9], XML_VALIDATION_TIMEOUT_MS));

browserTest('selects ELK geometry over Dagre in the same browser asset and keeps other types on Pele', async () => {
  const branch = `${tier}    B --> C --> E\n    A --> D --> E\n`;
  const input = fenced(branch) + fenced(addFallback(withoutElk(branch))) + fenced(branch)
    + fenced(elkHeader + state) + fenced(elkHeader + er) + fenced(sequence);
  const path = await writeFixture('engines.md', input);
  const dir = `${scratch}/engines`;
  const result = browserCli('--svg-out', dir, path);
  expect(result.code, result.err).toBe(0);
  expect(result.out).toMatch(/block 1.*Mermaid 12\.3\.0 ELK/);
  expect(result.out).toMatch(/block 2.*Mermaid 12\.3\.0 Dagre/);
  expect(result.out).toMatch(/block 4.*stateDiagram-v2.*Mermaid 12\.3\.0 ELK/);
  expect(result.out).toMatch(/block 5.*erDiagram.*Mermaid 12\.3\.0 ELK/);
  expect(result.out).toMatch(/block 6.*sequenceDiagram.*SVG renderer: Pele/);
  const outputs = await Promise.all(readdirSync(dir).sort().map((file) => Bun.file(`${dir}/${file}`).text()));
  const paths = (svg) => Array.from(svg.matchAll(/<path\b[^>]*?\sd="([^"]+)"/g), (match) => match[1]);
  expect(paths(outputs[0]).length).toBeGreaterThan(0);
  expect(paths(outputs[0])).not.toEqual(paths(outputs[1]));
  expect(paths(outputs[0])).toEqual(paths(outputs[2]));
  const ids = (svg) => [...svg.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  expect(ids(outputs[0]).filter((id) => ids(outputs[2]).includes(id))).toEqual([]);
  expect(outputs[0]).toContain('stroke:var(--_c');
  expect(outputs[0]).toContain('var(--pele-fg');
  expect(outputs[0]).toContain('var(--pele-surface');
  expect(browserCli('--svg-out', dir, path)).toEqual(result);
}, browserTestTimeout([5, 5]));

browserTest('rejects an ELK export whose actual labels fall below 12px at the target width', async () => {
  const wide = flow.replace('flowchart TB', 'flowchart LR').replace('A["PR #263"] --> B[Review]:::accent',
    'A[A] -->|"Intake to Review"| B[B] -->|"Review to Routing"| C[C] -->|"Route to Result"| D[D]');
  const path = await writeFixture('wide-elk-export.mmd', wide);
  const chat = cli(path);
  expect(chat.code, chat.err).toBe(0);
  const dir = `${scratch}/wide-elk`;
  const atDefault = browserCli('--svg-out', dir, path);
  expect(atDefault.code, atDefault.out).toBe(1);
  expect(atDefault.err).toMatch(/ELK label size.*below 12px at 860px/);
  expect(existsSync(dir)).toBe(false);
  const wideFigure = browserCli('--svg-out', dir, '--width', '1250', path);
  expect(wideFigure.code, wideFigure.err).toBe(0);
  expect(wideFigure.out).toMatch(/minimum label at 1250px/);
  const figures = `${scratch}/wide-figures`;
  const withViewer = browserCli('--figure-out', figures, path);
  expect(withViewer.code, withViewer.err).toBe(0);
  expect(withViewer.out).toMatch(/minimum label at intrinsic width/);
  const [filename] = readdirSync(figures);
  expect(await Bun.file(`${figures}/${filename}`).text()).toContain('data-diagram-viewer');
}, browserTestTimeout([1, 1, 1]));

browserTest('exports teal strokes with the theme accent while preserving neutral strokes and label text', async () => {
  const chart = tier.replace('#5b7bd5', '#14B8A6').replace('A[Driver]', 'A["Driver #14B8A6"]');
  const source = `${chart}style A stroke:teal\nstyle Review stroke:#8a909b\n`;
  const path = await writeFixture('teal.mmd', source);
  const dir = `${scratch}/teal-svg`;
  const result = browserCli('--svg-out', dir, path);
  expect(result.code, result.err).toBe(0);
  const [name] = readdirSync(dir);
  const svg = await Bun.file(`${dir}/${name}`).text();
  expect(svg.match(/<rect[^>]*stroke:\s*var\(--_c/g)).toHaveLength(2);
  expect(svg).not.toMatch(/stroke:\s*(?:#14b8a6|teal|rgb\(20, *184, *166\)|rgb\(0, *128, *128\))\s*(?=[;"}!])/i);
  expect(svg).toMatch(/stroke:\s*#8a909b/);
  expect(svg).toContain('Driver #14B8A6');
  expect(result.out).toContain(sha256(svg));
}, browserTestTimeout([1]));

test('holds SVG export on a changed bundle before Chromium can load it', async () => {
  const isolated = `${scratch}/changed-bundle`;
  const axstack = `${import.meta.dir}/../../skills/axstack`;
  cpSync(`${axstack}/scripts`, `${isolated}/scripts`, { recursive: true });
  cpSync(`${axstack}/assets`, `${isolated}/assets`, { recursive: true });
  cpSync(`${axstack}/vendor/pele`, `${isolated}/vendor/pele`, { recursive: true });
  mkdirSync(`${isolated}/vendor/mermaid`, { recursive: true });
  const changed = `${isolated}/vendor/mermaid/mermaid.min.js`;
  await Bun.write(changed, 'throw new Error("unverified bundle ran")');
  const input = `${scratch}/changed-bundle.mmd`;
  await Bun.write(input, flow);
  const result = Bun.spawnSync([process.execPath, '--no-env-file', `${isolated}/scripts/mermaid-check.js`,
    '--svg-out', `${scratch}/changed-svg`, input]);
  expect(result.exitCode, result.stderr.toString()).toBe(3);
  expect(result.stderr.toString()).toMatch(/Mermaid.*hash mismatch/);
  expect(result.stderr.toString()).not.toContain('unverified bundle ran');
});
