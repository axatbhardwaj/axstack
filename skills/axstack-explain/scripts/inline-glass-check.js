#!/usr/bin/env bun
import { mkdtempSync, rmSync } from 'node:fs';
import { dumpChromiumPage, findChromium } from '../../axstack/scripts/mermaid-export.js';
import { glassFindings, readGlass } from '../assets/glass-rules.js';
import { observePaint } from '../assets/paint-activity.js';
import { inspectFrame, inspectPage } from '../assets/inline-glass-probe.js';

const help = `Usage: bun inline-glass-check.js [--json] [--browser PATH] [--browser-no-sandbox] FILE
  FILE                 Exact final UTF-8 HTML bytes for a T3 inline page.
  --json               Print {sha256, findings: [{rule, target, detail}]}.
  --browser PATH       Use this Chromium executable.
  --browser-no-sandbox Explicitly disable the Chromium process sandbox for trusted local pages.
  --help               Show usage and effects.
Requires Chromium, Chrome or T3 headless shell. Renders at 360px and 728px in
light and dark with two sentinel T3 palettes. Paint checks cover computed
background-color and background-image in the light DOM, including ::before,
::after and active ::backdrop. Use html_preview to assess other paint, shadow
DOM and nested frames. Palette-dependent nested mixes can contain literal colors.
Shell must be transparent. The 34% T3 tint limit for other backgrounds
excludes svg and .mark subtrees. Palette checks still cover these subtrees.
Links inherit text color by default. Other browser defaults, including
control colors and solid backgrounds, can trigger findings.
Finishes finite animations and checks for quiet over at least 200ms and
nine animation frames. Changes across ten sampling windows fail. Endless
custom property animations (including @property) can trigger a conservative
finding even without visible paint. This bounded check can miss delayed work
and CSSOM changes between frames. Sentinel colors cannot prove CSS provenance.
The 30s wall deadline includes startup. Use only trusted page scripts.
Use html_preview and the verifier for late changes and interaction states.
Effects: read-only for the input. Creates and removes a private temporary
browser profile and renders offline. Authored scripts run in sandboxed frames.
Exit: 0 pass, 1 usage/read error, 2 findings, 3 Chromium or probe unavailable.`;

const base = 'html{box-sizing:border-box;padding:8px;background:var(--background);color:var(--foreground);font-family:var(--font-sans);font-size:14px;line-height:1.5}body{margin:0}'
  + '@layer{:where(a:any-link){color:inherit}}';
const tokens = ('background foreground ring border input card card-foreground popover popover-foreground primary primary-foreground '
  + 'secondary secondary-foreground muted muted-foreground accent accent-foreground accent-surface accent-surface-foreground '
  + 'destructive destructive-foreground destructive-surface success success-foreground warning warning-foreground warning-surface '
  + 'info info-foreground code-background code-foreground chart-1 chart-2 chart-3 chart-4 chart-5 chart-6 sidebar sidebar-foreground sidebar-primary '
  + 'sidebar-primary-foreground sidebar-accent sidebar-accent-foreground sidebar-border sidebar-ring').split(' ');
const palettes = {
  A: ['#f8e6bf', '#ffecfa', '#f4ffa5', '#d2f6d8', '#e4e6f8'],
  B: ['#162850', '#0b3220', '#1d3163', '#1d160b', '#002a3a'],
};
const frames = [360, 728].flatMap((width) => ['light', 'dark'].flatMap((scheme) =>
  ['A', 'B'].map((palette) => ({ width, scheme, palette }))));
const sampleKeys = frames.map(({ width, scheme, palette }) => `${width}:${scheme}:${palette}`);
const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' data:; img-src data:; font-src data:; frame-src about:; base-uri 'none'; form-action 'none'";

function argumentsFor(args) {
  const options = { file: '', json: false, browser: '', browserNoSandbox: false };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--json' && !options.json) options.json = true;
    else if (arg === '--browser-no-sandbox' && !options.browserNoSandbox) options.browserNoSandbox = true;
    else if (arg === '--browser' && !options.browser && args[index + 1] && !args[index + 1].startsWith('-')) {
      options.browser = args[++index];
    } else if (!arg.startsWith('-') && !options.file) options.file = arg;
    else throw new Error('expected FILE and optional flags (see --help)');
  }
  if (!options.file) throw new Error('expected FILE (see --help)');
  return options;
}

async function findingsFor(chromium, html, sha256, browserNoSandbox) {
  // Chromium's SingletonSocket path needs a short, owned scratch directory.
  const scratch = mkdtempSync('/tmp/axstack-inline-glass-');
  try {
    const page = `${scratch}/probe.html`;
    const config = JSON.stringify({ html, sha256, frames, base, tokens, palettes }).replaceAll('<', '\\u003c');
    const script = `(${inspectPage})(${config},${inspectFrame},${readGlass},${observePaint},${glassFindings})`.replaceAll('</script>', '<\\/script>');
    await Bun.write(page, `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<pre id="result">pending</pre><script>${script}</script>`);
    // The host pauses virtual time while sandboxed frames settle. The wall
    // deadline also covers Chromium startup and a stalled authored script.
    const dom = await dumpChromiumPage(chromium, page, {
      browserNoSandbox, scratch, virtualBudgetMs: 60_000, wallTimeoutMs: 30_000,
    });
    const output = /<pre id="result" data-status="(ok|error)">([^<]+)<\/pre>/.exec(dom);
    if (!output) throw new Error('Chromium did not return a probe result');
    const result = JSON.parse(decodeURIComponent(output[2]));
    if (output[1] !== 'ok' || result.error) throw new Error(`Chromium probe failed: ${result.error}`);
    if (result.sha256 !== sha256 || !Array.isArray(result.samples) || result.samples.length !== sampleKeys.length
      || !sampleKeys.every((key) => result.samples.includes(key)) || !Array.isArray(result.findings)
      || !result.findings.every(item => ['rule', 'target', 'detail'].every(key => typeof item?.[key] === 'string' && item[key]))) {
      throw new Error('Chromium returned an incomplete probe result');
    }
    return result.findings;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

let errorStatus = 1;
try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') console.log(help);
  else {
    const { file, json, browser, browserNoSandbox } = argumentsFor(args);
    const bytes = await Bun.file(file).bytes();
    const html = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const sha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
    errorStatus = 3;
    const chromium = findChromium(browser);
    if (!chromium) throw new Error(`Chromium unavailable (${browser || 'chromium, google-chrome or T3 headless shell'})`);
    const findings = await findingsFor(chromium, html, sha256, browserNoSandbox);
    if (json) console.log(JSON.stringify({ sha256, findings }, null, 2));
    else for (const { rule, target, detail } of findings) console.log(`${rule}: ${target.replace(/\s+/g, ' ')}: ${detail}`);
    process.exitCode = findings.length ? 2 : 0;
  }
} catch (error) {
  console.error(`inline-glass-check: ${error.message}`);
  process.exitCode = errorStatus;
}
