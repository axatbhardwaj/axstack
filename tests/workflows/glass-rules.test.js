import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { dumpChromiumPage, findChromium } from '../../skills/axstack/scripts/mermaid-export.js';
import { mermaidFigure } from '../../skills/axstack/scripts/mermaid-figure.js';
import { renderedCases } from './fixtures/inline-glass/rendered-cases.js';
import { glassFindings, readGlass } from '../../skills/axstack-explain/assets/glass-rules.js';

const frames = [360, 728].flatMap(width => ['light', 'dark'].flatMap(scheme =>
  ['A', 'B'].map(palette => ({ width, scheme, palette }))));
const assets = `${import.meta.dir}/../../skills/axstack-explain/assets`;
const fixture = name => Bun.file(`${import.meta.dir}/fixtures/inline-glass/${name}.html`).text();
const browser = findChromium();

function collect(frames, html, read, classify) {
  const samples = [];
  for (const { width, scheme, palette } of frames) {
    const frame = document.createElement('iframe');
    frame.width = width;
    frame.style.colorScheme = scheme;
    const token = palette === 'A' ? '#fff' : '#123';
    frame.srcdoc = `<!doctype html><style>:root{color-scheme:${scheme};--secondary:${token};
      --card:${token};--muted:${token};--foreground:${token}}
      html{background:${token};color:${token}}</style><script>window.read = ${read}</script>` + html;
    frame.onload = () => {
      const sample = frame.contentWindow.read();
      if (sample.width !== width || sample.dark !== (scheme === 'dark')) return requestAnimationFrame(frame.onload);
      samples.push({ ...sample, scheme, palette });
      if (samples.length === frames.length) {
        document.querySelector('pre').textContent = encodeURIComponent(JSON.stringify(classify(samples)));
      }
    };
    document.body.append(frame);
  }
}

async function inspect(html) {
  const scratch = mkdtempSync('/tmp/glass-rules-');
  try {
    const file = `${scratch}/check.html`;
    const source = JSON.stringify(html).replaceAll('<', '\\u003c');
    await Bun.write(file, `<!doctype html><pre></pre><script>
      (${collect.toString().replaceAll('</script>', '<\\/script>')})(${JSON.stringify(frames)},${source},${readGlass},${glassFindings})</script>`);
    const dom = await dumpChromiumPage(browser, file, { scratch }).catch(error => {
      if (!error.message.includes('Chromium sandbox startup failed')) throw error;
      return dumpChromiumPage(browser, file, { scratch, browserNoSandbox: true });
    });
    return JSON.parse(decodeURIComponent(/<pre>([^<]+)<\/pre>/.exec(dom)[1]));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const chromium = test.skipIf(!browser);
chromium('the anonymized chart exposes the embed base and switches palette', async () => {
  const findings = await inspect(await fixture('opaque-chart'));
  expect(findings).toContainEqual(expect.objectContaining({ rule: 'transparent-shell', target: 'html' }));
  expect(findings.map(f => f.rule)).toContain('no-palette-switch');
}, 30000);

for (const enhanced of [false, true]) {
  chromium(`Mermaid viewer with enhancement ${enhanced}`, async () => {
    const css = await Bun.file(`${assets}/diagram-viewer.css`).text();
    const figure = mermaidFigure({ id: 'glass', viewer: true,
      svg: '<svg width="240" height="120" viewBox="0 0 240 120"><rect width="240" height="120"/></svg>' });
    const script = enhanced ? `<script>${await Bun.file(`${assets}/diagram-viewer.js`).text()}</script>` : '';
    const unexpected = enhanced ? ':not([data-diagram-ready])' : '[data-diagram-ready]';
    expect(await inspect(`<style>html{background:transparent}${css}figure${unexpected}{background:red}</style>
      <main>${figure}</main>${script}`)).toEqual([]);
  }, 30000);
}

chromium('theme tints through 34%, data marks and SVG backgrounds are allowed', async () => {
  const html = await fixture('glass');
  expect(await inspect(html.replace('<svg ', '<svg style="background:red" '))).toEqual([]);
}, 30000);

chromium('the wrapper and generated paint are checked in their own roles', async () => {
  const findings = await inspect(`<style>html{background:transparent}
    main{background:rgba(0,0,0,.01)}
    body::before{content:"";background:red}
    section::after{content:"";background:rgba(255,255,255,.34)}
    article{background:color-mix(in oklab,var(--card) 34.1%,transparent)}
    p{color:light-dark(red,blue)}
    </style><main><section></section><article></article><p>Text</p></main>`);
  expect(findings.map(f => [f.rule, f.target])).toEqual(expect.arrayContaining([
    ['transparent-shell', 'main'], ['transparent-shell', 'body::before'],
    ['glass-cards', 'section::after'], ['glass-cards', 'article'], ['no-palette-switch', 'p'],
  ]));
}, 30000);

for (const { name, html, rule, target } of renderedCases.filter(c => /backdrop|normalized picture/.test(c.name))) {
  chromium(name, async () => {
    const findings = await inspect(html);
    if (rule) expect(findings).toContainEqual(expect.objectContaining({ rule, target }));
    else expect(findings).toEqual([]);
  }, 30000);
}

function samples() {
  return frames.map(frame => ({ ...frame, findings: [], elements: [
    ['/html:0', 'html'], ['/html:0/body:1', 'body'], ['/html:0/body:1/main:0', 'main'],
  ].map(([path, target]) => ({ path, target, shell: true, mark: false, color: 'black',
    background: 'transparent', image: 'none', alpha: 0 })) }));
}

test('rejects partial, repeated or malformed observations', () => {
  const input = samples();
  expect(() => glassFindings(input.slice(1))).toThrow();
  for (const patch of [{ palette: 'B' }, { elements: [] }, { elements: input[0].elements.slice(0, 1) },
    { unstable: true }, { findings: [{}] }, { unstable: true, painted: [{}] }]) {
    expect(() => glassFindings([{ ...input[0], ...patch }, ...input.slice(1)])).toThrow();
  }
  expect(() => glassFindings([{ ...input[0], dark: true }, ...input.slice(1)])).toThrow();
  input[0].elements[0].alpha = NaN;
  expect(() => glassFindings(input)).toThrow();
});

test('keeps unstable observed violations without inferring a scheme switch', () => {
  const input = samples();
  const body = input[0].elements[1];
  body.color = 'red';
  const flash = { ...body, background: 'red', alpha: 1 };
  const literal = { path: body.path + '/article:0', target: 'article', shell: false,
    image: 'none', background: 'rgba(0,0,0,0.2)', alpha: 0.2 };
  for (const sample of input.slice(0, 2)) Object.assign(sample, { unstable: true, painted: [flash, flash, literal],
    findings: [{ rule: 'rest-state-unstable', target: 'body', detail: 'changing' }] });
  expect(glassFindings(input).map(f => f.rule).sort()).toEqual(['glass-cards', 'rest-state-unstable', 'transparent-shell']);
});
