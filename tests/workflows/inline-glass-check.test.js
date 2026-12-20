import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { findChromium } from '../../skills/axstack/scripts/mermaid-export.js';
import { mermaidFigure } from '../../skills/axstack/scripts/mermaid-figure.js';
import { bomShellPage, colorTokenPage, colorTokens, loadPaintCases, renderedCases, settleCases } from './fixtures/inline-glass/rendered-cases.js';

const checker = `${import.meta.dir}/../../skills/axstack-explain/scripts/inline-glass-check.js`;
const fixtures = `${import.meta.dir}/fixtures/inline-glass`;
const viewerAssets = `${import.meta.dir}/../../skills/axstack-explain/assets`;
const browser = findChromium();
if (!browser) test.skip('inline glass Chromium cases: chromium, google-chrome and T3 headless shell unavailable', () => {});
let browserNoSandbox = process.getuid?.() === 0;
const timeout = 40_000;

function run(...args) {
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, checker, ...args]);
  return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
}

function runBrowser(...args) {
  const command = args[0] === '--browser' ? args : ['--browser', browser, ...args];
  if (browserNoSandbox) return run('--browser-no-sandbox', ...command);
  const result = run(...command);
  // Match Mermaid's test-only retry for hosts with a browser and an unusable sandbox.
  if (result.exitCode !== 3 || !result.stderr.includes('Chromium sandbox startup failed')) return result;
  expect(result.stderr).toContain('--browser-no-sandbox');
  browserNoSandbox = true;
  return run('--browser-no-sandbox', ...command);
}

function withScratch(check) {
  const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/inline-glass-`);
  try {
    return check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function withDocument(html, check) {
  return withScratch((dir) => {
    const file = `${dir}/page.html`;
    writeFileSync(file, html);
    return check(file);
  });
}

function inspect(file, status, ...rules) {
  const result = runBrowser('--json', file);
  expect(result.exitCode, result.stdout || result.stderr).toBe(status);
  const report = JSON.parse(result.stdout);
  expect(report.sha256).toMatch(/^[a-f0-9]{64}$/);
  if (!rules.length) expect(report.findings).toEqual([]);
  for (const rule of rules) {
    expect(report.findings).toContainEqual({ rule, target: expect.any(String), detail: expect.any(String) });
  }
  return report;
}

for (const { name, html, rule, target, observed = [], noComputedPaletteFinding } of [
  ...renderedCases, ...loadPaintCases, ...settleCases,
]) {
  test.skipIf(!browser)(name, () => withDocument(html, (file) => {
    const { findings } = inspect(file, rule ? 2 : 0, ...(rule ? [rule] : []));
    if (target) expect(findings).toContainEqual({ rule, target, detail: expect.any(String) });
    for (const [rule, target] of observed) {
      expect(findings).toContainEqual({ rule, target, detail: expect.any(String) });
    }
    if (noComputedPaletteFinding) {
      expect(findings.filter(item => item.rule === 'no-palette-switch' && item.target !== 'style')).toEqual([]);
    }
  }), timeout);
}

const sourceLink = '<style>html{background:transparent}</style>'
  + '<main><a href="#source">Source</a></main>';

test.skipIf(!browser)('plain source link inherits stable ink', () =>
  withDocument(sourceLink, file => inspect(file, 0)), timeout);

for (const [name, override] of [
  ['selector', '<style>a{color:light-dark(red,blue)}</style>'],
  ['layer', '<style>@layer page{a{color:light-dark(red,blue)}}</style>'],
  ['media', '<style>@media(prefers-color-scheme:dark){a{color:red}}</style>'],
  ['one-shot script', `<script>
    document.links[0].style.color =
      matchMedia('(prefers-color-scheme: dark)').matches ? 'red' : 'blue';
  </script>`],
  ['script', `<script>
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    function update() {
      document.links[0].style.color = scheme.matches ? 'red' : 'blue';
    }
    scheme.addEventListener('change', update);
    update();
  </script>`],
]) {
  test.skipIf(!browser)(`source link palette switch via ${name}`, () =>
    withDocument(sourceLink + override, file => {
      const { findings } = inspect(file, 2, 'no-palette-switch');
      expect(findings).toContainEqual({
        rule: 'no-palette-switch', target: 'a', detail: expect.any(String),
      });
    }), timeout);
}

for (const condition of [
  "matchMedia('(prefers-color-scheme: dark)').matches",
  'innerWidth === 360',
  'innerWidth === 728',
]) {
  test.skipIf(!browser)(`one-shot shell paint for ${condition}`, () =>
    withDocument(sourceLink + `<script>
      if (${condition}) document.body.style.background = 'red';
    </script>`, file => inspect(file, 2, 'transparent-shell')), timeout);
}

test.skipIf(!browser)('one-shot layout stays consistent through load', () =>
  withDocument(sourceLink + `<script>
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const width = innerWidth;
    const early = !document.querySelector('footer');
    document.body.style.background = 'red';
    addEventListener('load', () => {
      if (early && document.querySelector('footer') && width === innerWidth &&
          dark === matchMedia('(prefers-color-scheme: dark)').matches) {
        document.body.style.background = 'transparent';
      }
    });
  </script><footer>End</footer>`, file => inspect(file, 0)), timeout);

test.skipIf(!browser)('solid browser controls still fail glass', () =>
  withDocument(`<style>html{background:transparent}</style>
    <main><button>OK</button><dialog open>Open</dialog></main>`, file => {
    const { findings } = inspect(file, 2, 'glass-cards');
    for (const target of ['button', 'dialog']) {
      expect(findings).toContainEqual({
        rule: 'glass-cards', target, detail: expect.any(String),
      });
    }
  }), timeout);

for (const period of [1, 2, 4]) {
  test.skipIf(!browser)(`flashing body and card every ${period} frames`, () => withDocument(
    `<style>html{background:transparent}</style><main><div></div></main><script>
      let n = 0;
      function tick() {
        const paint = Math.floor(n++ / ${period}) % 2;
        document.body.style.background = paint ? 'white' : 'transparent';
        document.querySelector('div').style.background = paint ? 'rgba(255,255,255,.2)' : 'transparent';
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    </script>`, (file) => {
      const { findings } = inspect(file, 2, 'rest-state-unstable', 'transparent-shell', 'glass-cards');
      expect(findings.some(item => item.rule === 'no-palette-switch')).toBe(false);
    }), timeout);
}

test.skipIf(!browser)('static glass paint survives a slow style sample', () => withDocument(
  `<!doctype html><style>html{background:transparent}</style><main>Sample</main><script>
    const readStyle = getComputedStyle.bind(window);
    window.getComputedStyle = (...args) => {
      window.getComputedStyle = readStyle;
      if (innerWidth === 360 && !matchMedia('(prefers-color-scheme: dark)').matches) {
        const until = performance.now() + 2700;
        while (performance.now() < until) {}
      }
      return readStyle(...args);
    };
  </script>`, (file) => inspect(file, 0)), timeout);

test.skipIf(!browser)('all T3 sentinel tokens are defined', () => withDocument(colorTokenPage, (file) => {
  const report = inspect(file, 2, 'glass-cards');
  const actual = report.findings.map(({ rule, target }) => `${rule}:${target}`).sort();
  expect(actual).toEqual(colorTokens.map((token) => `glass-cards:div#${token}`).sort());
}), timeout);

test.skipIf(!browser)('slow frame readiness survives throttled host timers', () => withScratch((dir) => {
  const file = `${dir}/page.html`;
  writeFileSync(file, `<!doctype html><style>html{background:transparent}</style><main>Sample</main><script>
    const grid = document.createElement('section');
    grid.style.display = 'grid';
    grid.innerHTML = '<div>Cell</div>'.repeat(2000);
    document.body.append(grid);
    for (let columns = 1; columns <= 24; columns++) {
      grid.style.gridTemplateColumns = 'repeat(' + columns + ', 1fr)';
      grid.getBoundingClientRect();
    }
    grid.remove();
  </script>`);

  // Hold host timer callbacks past the virtual budget while the real browser
  // still dispatches frame loads and animation frames.
  const wrapper = `${dir}/chromium`;
  const throttle = '<script>const interval = setInterval; window.setInterval = (callback, delay, ...args) => interval(callback, Math.max(delay, 60000), ...args);</script>';
  writeFileSync(wrapper, `#!/usr/bin/env bun
const args = process.argv.slice(2);
const harness = new URL(args.at(-1));
const html = await Bun.file(harness).text();
await Bun.write(harness, html.replace('<pre id="result">', ${JSON.stringify(throttle)} + '<pre id="result">'));
const child = Bun.spawn([${JSON.stringify(browser)}, ...args], { stdout: 'inherit', stderr: 'inherit' });
process.exit(await child.exited);
`, { mode: 0o700 });
  const result = runBrowser('--browser', wrapper, '--json', file);
  expect(result.exitCode, result.stdout || result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).findings).toEqual([]);
}), timeout);

for (const [file, ...rules] of [
  ['glass.html'],
  ['elk-figure.html'],
  ['opaque-shell.html', 'transparent-shell'],
  ['opaque-card.html', 'glass-cards'],
  ['over-tinted-card.html', 'glass-cards'],
  ['palette-switch.html', 'no-palette-switch'],
  ['opaque-chart.html', 'transparent-shell', 'no-palette-switch'],
]) {
  test.skipIf(!browser)(file, () => inspect(`${fixtures}/${file}`, rules.length ? 2 : 0, ...rules), timeout);
}

test.skipIf(!browser)('viewer.html with the shipped stylesheet', async () => {
  const page = await Bun.file(`${fixtures}/viewer.html`).text();
  const css = await Bun.file(`${viewerAssets}/diagram-viewer.css`).text();
  withDocument(page.replace('<!-- VIEWER_CSS -->', `<style>${css}</style>`), (file) => inspect(file, 0));
}, timeout);

for (const enhanced of [false, true]) {
  test.skipIf(!browser)(`real Mermaid viewer ${enhanced ? 'with' : 'without'} enhancement`, async () => {
    const css = await Bun.file(`${viewerAssets}/diagram-viewer.css`).text();
    const figure = mermaidFigure({
      id: 'glass',
      svg: '<svg width="240" height="120" viewBox="0 0 240 120"><rect width="240" height="120"/></svg>',
      viewer: true,
    });
    const script = enhanced ? `<script>${await Bun.file(`${viewerAssets}/diagram-viewer.js`).text()}</script>` : '';
    const readiness = enhanced ? 'figure:not([data-diagram-ready]){background:red}' : '';
    const html = `<!doctype html><style>html{background:transparent}${css}${readiness}</style><main>${figure}</main>${script}`;
    withDocument(html, (file) => inspect(file, 0));
  }, timeout);
}

test.skipIf(!browser)('the result digest binds to the original bytes', async () => {
  const file = `${fixtures}/glass.html`;
  const bytes = await Bun.file(file).bytes();
  const actual = inspect(file, 0);
  expect(actual.sha256).toBe(new Bun.CryptoHasher('sha256').update(bytes).digest('hex'));
}, timeout);

test.skipIf(!browser)('the BOM is included in the raw-byte digest', () => withDocument(bomShellPage, (file) => {
  const actual = inspect(file, 2, 'transparent-shell');
  expect(actual.sha256).toBe(new Bun.CryptoHasher('sha256').update(bomShellPage).digest('hex'));
}), timeout);

test('missing Chromium exits 3', () => {
  const result = run('--browser', '/nonexistent', `${fixtures}/glass.html`);
  expect(result.exitCode).toBe(3);
  expect(result.stderr).toContain('Chromium');
});

test('missing probe output exits 3', () => withScratch((dir) => {
  const browser = `${dir}/fake-chromium`;
  writeFileSync(browser, '#!/bin/sh\nprintf "%s\\n" "<html><body></body></html>"\n', { mode: 0o700 });
  const result = run('--browser', browser, `${fixtures}/glass.html`);
  expect(result.exitCode, result.stderr).toBe(3);
  expect(result.stderr).toMatch(/probe/i);
}));

test('help documents Chromium, flags, exits and effects', () => {
  const { exitCode, stdout } = run('--help');
  expect(exitCode).toBe(0);
  for (const term of ['Chromium', '--browser', '--browser-no-sandbox', '--json', 'read-only', '3']) {
    expect(stdout).toContain(term);
  }
  for (const scope of ['background-color', 'background-image', 'light DOM', '::before', '::after', '::backdrop', 'html_preview', 'bounded', 'delayed', 'CSSOM', 'provenance']) {
    expect(stdout).toContain(scope);
  }
  expect(stdout).toContain('@property');
  expect(run('--unknown').exitCode).toBe(1);
  expect(run().exitCode).toBe(1);
  expect(run(`${fixtures}/absent.html`).exitCode).toBe(1);
});

test.skipIf(!browser)('plain output gives one diagnostic line per finding', () => {
  const result = runBrowser(`${fixtures}/palette-switch.html`);
  expect(result.exitCode).toBe(2);
  const parsed = inspect(`${fixtures}/palette-switch.html`, 2, 'no-palette-switch');
  expect(result.stdout.trim().split('\n')).toHaveLength(parsed.findings.length);
}, timeout);

test('rejects invalid UTF-8 and mixed help arguments before probing', () => {
  withDocument(new Uint8Array([0xff]), file => expect(run(file).exitCode).toBe(1));
  expect(run('--help', 'page.html').exitCode).toBe(1);
});

test('rejects mismatched bytes, incomplete contexts and malformed findings', async () => {
  const file = `${fixtures}/glass.html`;
  const sha256 = new Bun.CryptoHasher('sha256').update(await Bun.file(file).bytes()).digest('hex');
  const samples = [
    '360:light:A', '360:light:B', '360:dark:A', '360:dark:B',
    '728:light:A', '728:light:B', '728:dark:A', '728:dark:B',
  ];
  withScratch(dir => {
    const fake = `${dir}/chromium`;
    for (const patch of [
      { sha256: '0'.repeat(64) }, { samples: samples.slice(1) },
      { samples: [...samples.slice(1), samples[1]] }, { findings: [{}] },
    ]) {
      const data = encodeURIComponent(JSON.stringify({ sha256, samples, findings: [], ...patch }));
      writeFileSync(fake, `#!/bin/sh\necho '<pre id="result" data-status="ok">${data}</pre>'\n`, { mode: 0o700 });
      const result = run('--browser', fake, file);
      expect(result.exitCode).toBe(3);
      expect(result.stderr).toContain('incomplete probe');
    }
  });
});
