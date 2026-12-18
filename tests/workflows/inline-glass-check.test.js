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

function withPage(css, check, body = '<main><p>Sample</p></main>') {
  const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/inline-glass-`);
  const file = `${dir}/page.html`;
  try {
    writeFileSync(file, `<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>`);
    check(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
