import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';

const checker = `${import.meta.dir}/../../skills/axstack-explain/scripts/inline-glass-check.js`;
const fixtures = `${import.meta.dir}/fixtures/inline-glass`;

function run(...args) {
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, checker, ...args]);
  return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
}

function findings(file) {
  const result = run('--json', file);
  expect(result.exitCode).toBe(2);
  return JSON.parse(result.stdout).findings.map(({ rule, target }) => [rule, target]);
}

function withDocument(html, check) {
  const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/inline-glass-`);
  const file = `${dir}/page.html`;
  try {
    writeFileSync(file, html);
    check(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function withPage(css, check, body = '<main><p>Sample</p></main>') {
  withDocument(`<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>`, check);
}

function expectPass(file) {
  const result = run(file);
  expect(result.exitCode, result.stdout || result.stderr).toBe(0);
}

test('the sanitized incident still fails shell and palette rules', () => {
  expect(findings(`${fixtures}/opaque-chart.html`)).toEqual(expect.arrayContaining([
    ['transparent-shell', 'html'],
    ['no-palette-switch', 'style'],
  ]));
});

test('accepts a transparent shell, 34% glass and explicit solid marks', () => {
  const result = run('--json', `${fixtures}/glass.html`);
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout).findings).toEqual([]);
});

test('finds the injected html background and opaque body and wrapper', () => {
  expect(findings(`${fixtures}/opaque-shell.html`)).toEqual([
    ['transparent-shell', 'html'],
    ['transparent-shell', 'body'],
    ['transparent-shell', 'main'],
  ]);
});

test('rejects a 40% theme tint', () => {
  expect(findings(`${fixtures}/over-tinted-card.html`)).toEqual([['glass-cards', '.card']]);
});

test('rejects an opaque inline theme background', () => {
  expect(findings(`${fixtures}/opaque-card.html`)).toEqual([['glass-cards', 'section.card']]);
});

test('finds palette queries in style rules and link media attributes', () => {
  expect(findings(`${fixtures}/palette-switch.html`)).toEqual([
    ['no-palette-switch', 'style'],
    ['no-palette-switch', 'link[media]'],
  ]);
});

test('checks styled wrappers selected by class and rejects conditional html resets', () => {
  withPage(`
    @media (max-width: 480px) { html { background-color: transparent; } }
    .outer { background: color-mix(in srgb, var(--card) 20%, transparent); }
    .card { background: color-mix(in oklab, var(--card, #fff) 20%, transparent); }
  `, (file) => expect(findings(file)).toEqual([
    ['transparent-shell', 'html'],
    ['transparent-shell', '.outer'],
  ]), '<div class="outer"><section class="card">Sample</section></div>');
});

test('recognizes a root reset and ignores CSS comments, strings and script markup', () => {
  withPage(`
    :root { background-color: transparent !important; }
    /* @media (prefers-color-scheme: dark) { p { background: red } } */
    p::before { content: "@media (prefers-color-scheme: dark) { background: red; }"; }
  `, (file) => expect(run(file).exitCode).toBe(0),
  '<main><script>const text = \'<div style="background:red">\';</script><p>Sample</p></main>');
});

test('requires a root reset from an active stylesheet', () => {
  withPage('', (file) => expect(findings(file)).toEqual([['transparent-shell', 'html']]), `
    <main>
      <template><style>html { background: transparent; }</style></template>
      <style type="text/plain">html { background: transparent; }</style>
    </main>
  `);
});

test('matches shell selectors with pseudo-element text in an attribute value', () => {
  withPage(`
    html { background: transparent; }
    main[data-label="::before"] { background: color-mix(in srgb, var(--card) 20%, transparent); }
  `, (file) => expect(findings(file)).toEqual([['transparent-shell', 'main[data-label="::before"]']]),
  '<main data-label="::before"><p>Sample</p></main>');
});

test('keeps shell and card checks for pseudo-class and nested selectors', () => {
  withPage(`
    html { background: transparent; }
    @media (min-width: 480px) { main:hover { background-color: red; } }
    main { .card { background-color: red; } }
  `, (file) => expect(findings(file)).toEqual([
    ['transparent-shell', 'main:hover'],
    ['glass-cards', 'main .card'],
  ]), '<main><section class="card">Sample</section></main>');
});

test('does not let the solid mark class bypass the shell rule', () => {
  withPage('html { background: transparent; } .mark { background: red; }',
    (file) => expect(findings(file)).toEqual([['transparent-shell', '.mark']]),
    '<main class="mark"><p>Sample</p></main>');
});

test('accepts a pinned Mermaid ELK figure with SVG label backgrounds', () => {
  expectPass(`${fixtures}/elk-figure.html`);
});

test('accepts markup inlining the current diagram viewer stylesheet', async () => {
  const page = await Bun.file(`${fixtures}/viewer.html`).text();
  const css = await Bun.file(`${import.meta.dir}/../../skills/axstack-explain/assets/diagram-viewer.css`).text();
  withDocument(page.replace('<!-- VIEWER_CSS -->', `<style>${css}</style>`), expectPass);
});

test.each([
  '.card:last-child', '.card:last-of-type', 'button:disabled', 'input:checked',
  'p:empty', ':is(button, input)', ':where(.card, input)', '.card:has(p)',
  'p + .card', 'p ~ .card',
])('accepts glass on an inner subject selected by %s', (selector) => {
  withPage(`html { background: transparent; } ${selector} {
    background: color-mix(in srgb, var(--card) 34%, transparent);
  }`, expectPass, '<main><p></p><section class="card"><p>Sample</p></section><button disabled>Open</button><input type="checkbox" checked></main>');
});

test('checks possible shell subjects and keeps unrelated selectors under the card rule', () => {
  withPage(`
    html { background: transparent; }
    :where(section, main):has(p) { background: color-mix(in srgb, var(--card) 20%, transparent); }
    body > script + main:last-of-type { background: red; }
    section:future-state { background: red; }
    main > section:empty { background: color-mix(in srgb, var(--card) 20%, transparent); }
  `, (file) => expect(findings(file)).toEqual([
    ['transparent-shell', ':where(section, main):has(p)'],
    ['transparent-shell', 'body > script + main:last-of-type'],
    ['glass-cards', 'section:future-state'],
  ]), '<script></script><main><p>Sample</p><section></section></main>');
});

test('keeps shell and palette checks for styles inside SVG', () => {
  withPage('html { background: transparent; }', (file) => expect(findings(file)).toEqual([
    ['no-palette-switch', 'style'],
    ['transparent-shell', 'body'],
  ]), '<main><svg><style>body{background:red}@media(prefers-color-scheme:dark){}</style></svg></main>');
});

test.each([
  '@layer base { html { background: transparent; } }',
  '@layer outer { @layer base { html { background: transparent; } } }',
  '@layer base { @media (max-width: 480px) { html { background: transparent !important; } } }',
  '* { background: transparent; }',
  ':where(html) { background: transparent; }',
])('requires a reset that can beat the injected html background for %s', (css) => {
  withPage(css, (file) => expect(findings(file)).toEqual([['transparent-shell', 'html']]));
});

test('accepts an unconditional important reset inside nested layers', () => {
  withPage('@layer a { @layer b { html { background-color: transparent !important; } } }', expectPass);
});

test('a stray closing parenthesis cannot hide later backgrounds or palette queries', () => {
  withPage(`
    html { background: transparent; }
    .foo { --x: ); }
    body { background: red; }
    @media (prefers-color-scheme: dark) { .foo { color: red; } }
  `, (file) => expect(findings(file)).toEqual([
    ['no-palette-switch', 'style'],
    ['transparent-shell', 'body'],
  ]));
});

test('reports an unclosed function that prevents inspection of later rules', () => {
  withPage('html { background: transparent; } .foo { --x: f(; } body { background: red; }',
    (file) => expect(findings(file)).toEqual([['invalid-css', 'style']]));
});

test('an unknown pseudo-class alone cannot turn a card finding into a shell finding', () => {
  withPage('html { background: transparent; } :future-state { background: red; }',
    (file) => expect(findings(file)).toEqual([['glass-cards', ':future-state']]));
});

test.each([
  'color-mix(in srgb, transparent 80%, var(--card, #fff)) image-set(url("data:image/svg+xml,%3Csvg%3E%3C/svg%3E"))',
  'color-mix(in srgb, transparent 80%, var(--card, #fff)) linear-gradient(white, white)',
  'color-mix(in srgb, transparent 80%, var(--card, #fff) image-set(url("white.svg")))',
  'color-mix(in srgb, var(--card) 20%, transparent), linear-gradient(white, white)',
])('rejects a background with additional paint or an invalid color function: %s', (value) => {
  withPage(`html { background: transparent; } .card { background: ${value}; }`,
    (file) => expect(findings(file)).toEqual([['glass-cards', '.card']]));
});

test.each([
  '<style>p { color: inherit; }</style>', '<script></script>', '<template><div></div></template>',
  '<link rel="icon" href="data:,">', '<meta name="sample" content="example">', '<noscript>Sample</noscript>',
])('checks the first block wrapper after metadata %s', (metadata) => {
  withPage('html { background: transparent; }', (file) => expect(findings(file)).toEqual([
    ['transparent-shell', 'main'],
  ]), `${metadata}<main style="background: red"><p>Sample</p></main>`);
});

test('accepts theme and transparent color percentages before or after their colors', () => {
  withPage(`
    html { background: transparent; }
    p { background: color-mix(in oklch, 20% var(--accent), transparent); }
    p { background: color-mix(in srgb, 66% transparent, var(--card, #fff) 34%); }
  `, expectPass);
});

test('accepts compound mark subjects and keeps the shell and descendants checked', () => {
  withPage(`
    html { background: transparent; }
    .mark.series-a, .legend .mark { background: red; }
    main.mark.shell { background: red; }
    .mark p { background: red; }
  `, (file) => expect(findings(file)).toEqual([
    ['transparent-shell', 'main.mark.shell'],
    ['glass-cards', '.mark p'],
  ]), '<main class="mark shell"><div class="legend"><i class="mark series-a"></i><p>Sample</p></div></main>');
});

test('prints one diagnostic line per finding and distinguishes input errors', () => {
  const result = run(`${fixtures}/palette-switch.html`);
  expect(result.exitCode).toBe(2);
  expect(result.stdout.trim().split('\n')).toEqual([
    expect.stringContaining('no-palette-switch: style'),
    expect.stringContaining('no-palette-switch: link[media]'),
  ]);
  expect(run('--help').stdout).toContain('--json');
  expect(run('--unknown').exitCode).toBe(1);
  expect(run().exitCode).toBe(1);
  expect(run(`${fixtures}/absent.html`).exitCode).toBe(1);
});
