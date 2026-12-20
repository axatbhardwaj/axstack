import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { isVendored } from './vendored-paths.js';

const root = `${import.meta.dir}/../..`;
const skills = `${root}/skills`;
const reportTest = 'reports packaged guidance size';

function reportSize(label, actual, target) {
  if (!Number.isSafeInteger(actual) || actual < 0) throw new Error(`Invalid measurement for ${label}`);
  if (!Number.isSafeInteger(target) || target <= 0) throw new Error(`Invalid target for ${label}`);
  console.log(`${label}: ${actual} bytes (target ${target} bytes)`);
  const excess = actual - target;
  if (excess > 0) {
    const unit = excess === 1 ? 'byte' : 'bytes';
    console.warn(`Warning: ${label} exceeds its target by ${excess} ${unit}.`);
  }
}

test(reportTest, () => {
  const markdown = readdirSync(skills, { recursive: true }).filter((path) => path.endsWith('.md') && !isVendored(`skills/${path}`));
  const bytes = (path) => readFileSync(`${skills}/${path}`).byteLength;
  const total = markdown.reduce((sum, path) => sum + bytes(path), 0);
  const alwaysLoaded = ['contracts.md', 'lifecycle.md', 'routing.md']
    .reduce((sum, path) => sum + bytes(`axstack/references/${path}`), 0);

  // Contract text is never trimmed to fit.
  const budget = JSON.parse(readFileSync(`${import.meta.dir}/prose-budget.json`, 'utf8'));
  reportSize('Aggregate guidance', total, budget?.aggregateBytes);
  reportSize('Always-loaded guidance', alwaysLoaded, budget?.alwaysLoadedBytes);
});

test.each([
  ['below target', 134999, 44999, []],
  ['equal to target', 135000, 45000, []],
  ['above aggregate target', 135001, 45000, ['Warning: Aggregate guidance exceeds its target by 1 byte.']],
  ['above always-loaded target', 135000, 45002, ['Warning: Always-loaded guidance exceeds its target by 2 bytes.']],
  ['above both targets', 135003, 45002, [
    'Warning: Aggregate guidance exceeds its target by 3 bytes.',
    'Warning: Always-loaded guidance exceeds its target by 2 bytes.',
  ]],
])('reports guidance %s without failing', (_case, aggregate, alwaysLoaded, warnings) => {
  const fixture = mkdtempSync(`${Bun.env.TMPDIR ?? '/tmp'}/axstack-prose-size-`);
  try {
    const workflows = `${fixture}/tests/workflows`;
    mkdirSync(workflows, { recursive: true });
    for (const file of ['prose-size.test.js', 'prose-budget.json', 'vendored-paths.js']) {
      copyFileSync(`${import.meta.dir}/${file}`, `${workflows}/${file}`);
    }

    const references = `${fixture}/skills/axstack/references`;
    mkdirSync(references, { recursive: true });
    writeFileSync(`${references}/contracts.md`, `é${'x'.repeat(alwaysLoaded - 2)}`);
    writeFileSync(`${references}/lifecycle.md`, '');
    writeFileSync(`${references}/routing.md`, '');
    writeFileSync(`${fixture}/skills/extra.md`, 'x'.repeat(aggregate - alwaysLoaded));

    const result = Bun.spawnSync([
      process.execPath, 'test', '--test-name-pattern', `^${reportTest}$`, './tests/workflows/prose-size.test.js',
    ], { cwd: fixture });
    expect(result.exitCode).toBe(0);
    const output = result.stdout.toString();
    expect(output).toContain(`Aggregate guidance: ${aggregate} bytes (target 135000 bytes)\n`);
    expect(output).toContain(`Always-loaded guidance: ${alwaysLoaded} bytes (target 45000 bytes)\n`);
    expect(result.stderr.toString().split('\n').filter((line) => line.startsWith('Warning:'))).toEqual(warnings);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
