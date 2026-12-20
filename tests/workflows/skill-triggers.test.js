import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { makeTempRoot, runCli } from '../installer/helpers.js';
import { account, agy, catalogs, hub, iso, NOW, scoped, settings, weekly } from './quota-fixtures.js';

const repo = `${import.meta.dir}/../..`;
const scratch = makeTempRoot('axstack-skill-triggers-');
const installed = `${scratch}/skills`;
const local = 'verify-axstack';

function catalog(root) {
  const entries = readdirSync(root)
    .map((name) => `${root}/${name}/SKILL.md`)
    .filter((path) => existsSync(path));
  return new Map(entries.map((path) => {
    const header = readFileSync(path, 'utf8').split(/^---\s*$/m)[1];
    const { name, description } = Bun.YAML.parse(header);
    return [name, description];
  }));
}

beforeAll(() => {
  runCli(`${repo}/bin/axstack.js`, [
    'install', '--preset', 'mixed', '--bundle', repo, '--skills-dir', installed,
    '--no-claude-settings',
  ]);
});

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

test('install exposes every packaged trigger and the verifier stays repo-local', () => {
  const shipped = catalog(installed);
  expect(shipped.size).toBe(14);
  expect(shipped).toEqual(catalog(`${repo}/skills`));
  expect(shipped.has(local)).toBe(false);
  const verifier = catalog(`${repo}/.agents/skills`);
  expect(verifier.has(local)).toBe(true);
  expect(catalog(`${repo}/.claude/skills`)).toEqual(verifier);
});

test('installed Research retains its discovery trigger', () => {
  const shipped = catalog(installed);
  expect(shipped.get('axstack-research')).toBe(
    'When you want to research or find something unknown.',
  );
});

// Model selection is tested separately.
test('installed Council exposes a comparison trigger', () => {
  const council = catalog(installed).get('axstack-council');
  expect(council).toMatch(
    /\b(?:compare|comparing|comparisons?|contrast|weigh)\b/i,
  );
});

test('installed Council points file discovery to Scout', () => {
  const shipped = catalog(installed);
  expect(shipped.has('axstack-scout')).toBe(false);
  const scouting = shipped.get('axstack-council').split(/[.!?;]/)
    .find((clause) => /\baxstack-scout\b/.test(clause)) ?? '';
  expect(scouting.replace('axstack-scout', '')).toMatch(
    /\b(?:scout|read|search|map)\b.*\b(?:files|codebase|code)\b/i,
  );
});

test('installed Council requires Research before brainstorming', () => {
  const council = catalog(installed).get('axstack-council');
  const first =
    /\bresearch\s+(?:first|then|before)\b[^.!?;]*brainstorm/;
  const after = /\bbrainstorm\w*\b[^.!?;]*\bafter\s+research\b/;
  expect(council).toMatch(new RegExp(
    first.source + '|' + after.source, 'i',
  ));
});

test.each(['anatomy', 'teach', 'publish'])(
  'installed %s metadata requires a direct request', (skill) => {
    const trigger = catalog(installed).get('axstack-' + skill);
    const request =
      /\b(?:explicit\w*|only (?:when|if))\b.*\b(?:ask|request)/i;
    expect(trigger).toMatch(request);
  },
);

function routing() {
  const root = installed + '/axstack/references';
  return readFileSync(root + '/routing.md', 'utf8');
}

function entryFor(intent) {
  return routing().split('\n').filter((line) => line.startsWith('|'))
    .map((row) => row.split('|').slice(1, 3))
    .find(([need]) => intent.test(need))?.[1] ?? '';
}

test('the installed route uses the read-only Scout role', () => {
  const { roles } = JSON.parse(
    readFileSync(installed + '/axstack/roles.json', 'utf8'),
  );
  expect(roles.some(({ id }) => id === 'axstack-scout')).toBe(true);
  const scouting = entryFor(/\b(?:scout|search|read)\b.*\bfiles\b/i);
  expect(scouting).toMatch(/\bread[ -]only\b/i);
  expect(scouting).toContain('`axstack-scout`');
});

function installedCouncil() {
  return readFileSync(installed + '/axstack-council/SKILL.md', 'utf8');
}

test('the installed Scout command plans a read-only judged panel', () => {
  const council = installedCouncil();
  const step = council.match(/^2\. ([\s\S]+?)^3\. /m)?.[1] ?? '';
  const command = step.match(/`axstack (dispatch [^`]+)`/)?.[1] ?? '';
  expect(command).not.toBe('');
  // Follow any separate role flag the skill supplies for step 2.
  const role = council.split(/^3\. /m)[0].match(/`(--role [^`]+)`/)?.[1];
  const caps = `${scratch}/capabilities.json`;
  const settingsFile = `${scratch}/settings.json`;
  const usage = `${scratch}/usage.json`;
  const providers = catalogs().map(({ instanceId, driver, models }) => ({
    providerInstanceId: instanceId,
    driverKind: driver,
    canRunChildTask: true,
    canRunCrossProviderChildTask: true,
    models: models.map(({ slug, capabilities }) => ({
      id: slug,
      options: capabilities.optionDescriptors.map(({ id, options }) => ({
        id, values: options.map((option) => option.id),
      })),
    })),
  }));
  writeFileSync(caps, JSON.stringify({ providers }));
  writeFileSync(settingsFile, JSON.stringify(settings()));
  writeFileSync(usage, JSON.stringify([
    hub([
      account('claude', 'claudeAgent', [weekly(30), scoped('Fable', 20)]),
      account('openai', 'codex', [weekly(20, 84, 'primary')]),
    ]),
    agy({ neonWeekly: 0.7 }),
  ]));
  const placeholders = { P: 'scout', N: '80000', '"$CAPS"': caps };
  const args = [command, role].filter(Boolean).join(' ').split(/\s+/)
    .map((word) => placeholders[word] ?? word);
  const { out } = runCli(`${repo}/bin/axstack-entry.js`, [
    ...args, '--settings', settingsFile, '--usage-file', usage, '--now', iso(NOW),
  ]);
  expect(args).not.toContain('--role');
  const plan = JSON.parse(out);
  expect(plan).toMatchObject({ action: 'pick', phase: 'scout', mode: 'judged' });
  expect(plan.proposals.map(({ target }) => target.model).sort())
    .toEqual(['claude-haiku-5-5', 'gemini-helium', 'gpt-6-luna']);
  expect(plan.proposals.map(({ delegateArgs }) => [delegateArgs.role, delegateArgs.isolation]))
    .toEqual(Array(3).fill(['research', 'shared']));
  expect(plan.judges).toHaveLength(3);
});

test('installed brainstorm routing starts with Research', () => {
  const brainstorm = entryFor(/\bbrainstorm\w*\b/i);
  const research = brainstorm.indexOf('axstack-research/SKILL.md');
  expect(research).toBeGreaterThanOrEqual(0);
  const council = brainstorm.indexOf('axstack-council/SKILL.md');
  expect(council).toBeGreaterThan(research);
});

test('the installed Council body scopes Research to brainstorming', () => {
  const route = installedCouncil().split(/\n\n/)
    .find((paragraph) => paragraph.includes('routing.md#brainstorm')) ?? '';
  expect(route).toMatch(/\b(?:for|when) brainstorm\w*\b/i);
});

test('installed routing covers comparison and recovery', () => {
  const comparison = entryFor(/\bcompar\w*\b/i);
  const recovery = entryFor(/\b(?:recover\w*|stalls?)\b/i);
  expect(comparison).toContain('axstack-council/SKILL.md');
  expect(recovery).toContain('axstack-council/SKILL.md');
});

test('the installed brainstorm guide keeps separate authority', () => {
  const guide = routing().split(/^## Brainstorm\s*$/m)[1];
  expect(guide).toMatch(/\bplan\b.*\bonly\b.*\brequest\b/i);
  expect(guide).toMatch(
    /\bbuilding\b.*\bpublishing\b.*\bsending\b.*\bauthority\b/i,
  );
});
