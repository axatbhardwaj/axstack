import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { findChromium } from '../../skills/axstack/scripts/mermaid-export.js';
import { renderedCases } from './fixtures/inline-glass/rendered-cases.js';

const checker = `${import.meta.dir}/../../skills/axstack-explain/scripts/inline-glass-check.js`;
const fixtures = `${import.meta.dir}/fixtures/inline-glass`;
const chromium = findChromium();
const sandbox = process.getuid?.() === 0 ? ['--browser-no-sandbox'] : [];
const browserTest = test.skipIf(!chromium);
const timeout = 40_000;

function run(...args) {
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, checker, ...args]);
  return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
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
  const result = run('--json', ...sandbox, file);
  expect(result.exitCode, result.stdout || result.stderr).toBe(status);
  const report = JSON.parse(result.stdout);
  expect(report.sha256).toMatch(/^[a-f0-9]{64}$/);
  if (!rules.length) expect(report.findings).toEqual([]);
  for (const rule of rules) {
    expect(report.findings).toContainEqual({ rule, target: expect.any(String), detail: expect.any(String) });
  }
  return report;
}

for (const { name, html, rule } of renderedCases) {
  browserTest(name, () => withDocument(html, (file) => inspect(file, rule ? 2 : 0, ...rule ? [rule] : [])), timeout);
}

for (const [file, ...rules] of [
  ['glass.html'],
  ['elk-figure.html'],
  ['opaque-shell.html', 'transparent-shell'],
  ['opaque-card.html', 'glass-cards'],
  ['over-tinted-card.html', 'glass-cards'],
  ['palette-switch.html', 'no-palette-switch'],
  ['opaque-chart.html', 'transparent-shell', 'no-palette-switch'],
]) {
  browserTest(file, () => inspect(`${fixtures}/${file}`, rules.length ? 2 : 0, ...rules), timeout);
}

browserTest('viewer.html with the shipped stylesheet', async () => {
  const page = await Bun.file(`${fixtures}/viewer.html`).text();
  const css = await Bun.file(`${import.meta.dir}/../../skills/axstack-explain/assets/diagram-viewer.css`).text();
  withDocument(page.replace('<!-- VIEWER_CSS -->', `<style>${css}</style>`), (file) => inspect(file, 0));
}, timeout);

browserTest('the result digest binds to the original bytes', async () => {
  const file = `${fixtures}/glass.html`;
  const bytes = await Bun.file(file).bytes();
  const actual = inspect(file, 0);
  expect(actual.sha256).toBe(new Bun.CryptoHasher('sha256').update(bytes).digest('hex'));
}, timeout);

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
  expect(run('--unknown').exitCode).toBe(1);
  expect(run().exitCode).toBe(1);
  expect(run(`${fixtures}/absent.html`).exitCode).toBe(1);
});

browserTest('plain output gives one diagnostic line per finding', () => {
  const result = run(...sandbox, `${fixtures}/palette-switch.html`);
  expect(result.exitCode).toBe(2);
  const parsed = inspect(`${fixtures}/palette-switch.html`, 2, 'no-palette-switch');
  expect(result.stdout.trim().split('\n')).toHaveLength(parsed.findings.length);
}, timeout);
