import { readSkillFile } from './skill-source.js';
import { expect, test } from 'bun:test';
import { publicDocPaths } from './public-docs.js';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { checkRule, prohibits, requires, sentences } from './prose-contract.js';
import { assessRoleReadiness } from '../../src/roles.js';
import { validScope } from '../../skills/axstack/scripts/fleet-scope.js';

const root = import.meta.dir.slice(0, -'/tests/workflows'.length);
const readJson = (path) => JSON.parse(readFileSync(`${root}/${path}`, 'utf8'));
const presetDir = `${root}/profiles/presets`;
const presetNames = ['mixed', 'codex-only', 'claude-only'];
const roleIds = [
  'axstack-advisor-codex',
  'axstack-advisor-claude',
  'axstack-owner',
  'axstack-author',
  'axstack-reviewer-primary',
  'axstack-reviewer-secondary',
  'axstack-reviewer-peer',
  'axstack-diligence',
  'axstack-checker',
  'axstack-research-requirements',
  'axstack-research-code',
  'axstack-research-code-sol',
  'axstack-research-web',
  'axstack-research-web-sol',
  'axstack-explainer',
  'axstack-explainer-review',
  'axstack-ui-verifier',
  'axstack-ui-verifier-sonnet',
  'axstack-explore-codebase',
  'axstack-explore-codebase-luna',
  'axstack-explore-execution',
  'axstack-explore-execution-sol',
  'axstack-auditor',
  'axstack-auditor-sol',
  'axstack-debug-investigator-1',
  'axstack-debug-investigator-2',
  'axstack-debug-investigator-3',
  'axstack-debug-investigator-4',
  'axstack-arena-judge-astra',
  'axstack-escalation-fable',
];
const mixedOnlyIds = [
  'axstack-planner-opus',
  'axstack-arena-candidate-opus',
  'axstack-arena-candidate-neon',
  'axstack-research-code-neon',
  'axstack-research-code-neon-high',
  'axstack-research-web-neon',
  'axstack-research-web-neon-high',
  'axstack-explore-codebase-neon',
  'axstack-explore-codebase-neon-high',
  'axstack-advisor-neon',
  'axstack-arena-judge-neon',
  'axstack-stream-driver',
  'axstack-stream-driver-medium',
  'axstack-reviewer-peer-neon',
];

const c = (model, effort) => ['codex', model, 'full-access', effort];
const a = (model, effort) => ['claude', model, 'bypassPermissions', effort];
const n = (effort) => ['antigravity', 'gemini-4-neon', 'full-access', effort];
const g = (model, effort) => ['antigravity', `claude-${model}-5-5`, 'full-access', effort];
const expected = {
  mixed: [
    c('astra', 'high'),
    a('fable', 'high'),
    a('sonnet', 'high'), a('opus', 'medium'),
    c('sol', 'high'), a('opus', 'medium'), a('opus', 'medium'),
    a('sonnet', 'high'),
    a('sonnet', 'low'), g('sonnet', 'high'),
    g('sonnet', 'high'), c('sol', 'high'), g('sonnet', 'high'), c('sol', 'high'),
    g('opus', 'medium'), c('sol', 'high'),
    c('sol', 'high'), a('sonnet', 'high'),
    a('sonnet', 'high'), c('sol', 'high'),
    a('sonnet', 'high'), c('sol', 'high'),
    a('sonnet', 'high'), c('sol', 'high'),
    a('opus', 'medium'), c('sol', 'high'),
    a('sonnet', 'high'), c('sol', 'high'),
    c('astra', 'xhigh'), a('fable', 'high'),
    a('opus', 'high'), a('opus', 'high'), n('high'),
    n('medium'), n('high'), n('medium'), n('high'), n('medium'), n('high'),
    n('high'), n('high'),
    a('opus', 'high'), a('opus', 'medium'),
    n('medium'),
  ],
  'codex-only': [
    c('astra', 'high'),
    c(null, 'xhigh'),
    c('sol', 'high'), c('sol', 'xhigh'),
    c('sol', 'high'), c('terra', 'high'), c('luna', 'xhigh'),
    c('sol', 'high'),
    c('luna', 'low'), c('astra', 'medium'),
    c('sol', 'high'), c('sol', 'high'), c('sol', 'low'), c(null, 'high'),
    c('sol', 'high'), c('luna', 'xhigh'),
    c('sol', 'medium'), c(null, 'high'),
    c('sol', 'high'), c('luna', 'xhigh'),
    c('sol', 'high'), c('sol', 'high'),
    c('luna', 'xhigh'), c('sol', 'high'),
    c('sol', 'high'), c('sol', 'high'),
    c('sol', 'high'), c('sol', 'high'),
    c('astra', 'xhigh'), c(null, 'xhigh'),
  ],
  'claude-only': [
    a(null, 'high'),
    a('fable', 'high'),
    a('opus', 'medium'),
    a('opus', 'medium'),
    a('opus', 'medium'),
    a('sonnet', 'medium'),
    a('sonnet', 'medium'),
    a('sonnet', 'medium'),
    a('sonnet', 'medium'),
    a('sonnet', 'medium'),
    a('sonnet', 'medium'),
    a(null, 'high'),
    a('sonnet', 'medium'),
    a(null, 'high'),
    a('opus', 'medium'),
    a('sonnet', 'medium'),
    a('sonnet', 'medium'),
    a(null, 'high'),
    a('haiku', 'medium'),
    a(null, 'xhigh'),
    a('sonnet', 'medium'),
    a(null, 'high'),
    a('sonnet', 'medium'),
    a(null, 'high'),
    a('opus', 'medium'),
    a('sonnet', 'medium'),
    a('opus', 'medium'),
    a('sonnet', 'medium'),
    a(null, 'xhigh'),
    a('fable', 'high'),
  ],};

// Structural data checks only. They do not execute agents or prove routing behavior.
test('presets: canonical assets replace the legacy profile', () => {
  const actual = existsSync(presetDir)
    ? readdirSync(presetDir).filter((name) => name.endsWith('.json')).sort()
    : [];
  expect(actual).toEqual(presetNames.map((name) => `${name}.json`).sort());
  expect(existsSync(`${root}/profiles/paseo.json`)).toBe(false);
});

test('presets: all canonical assets have the exact ordered role matrix', () => {
  for (const preset of presetNames) {
    const data = readJson(`profiles/presets/${preset}.json`);
    expect(data.version).toBe(1);
    expect(Object.keys(data)).toEqual(['version', 'roles']);
    const expectedIds = preset === 'mixed'
      ? [...roleIds.map((id) => id === 'axstack-explore-codebase-luna' ? 'axstack-explore-codebase-terra' : id),
        ...mixedOnlyIds]
      : roleIds;
    expect(data.roles.map(({ id }) => id)).toEqual(expectedIds);
    expect(data.roles.map(({ provider, model, modelClass, modeId, thinkingOptionId }) =>
      [provider, modelClass ?? model, modeId, thinkingOptionId])).toEqual(expected[preset]);
    for (const profile of data.roles) {
      expect(Object.keys(profile)).toEqual(profile.modelClass
        ? ['id', 'name', 'provider', 'modeId', 'thinkingOptionId', 'notes', 'modelClass',
          ...(Object.hasOwn(profile, 'model') ? ['model'] : []),
          ...(Object.hasOwn(profile, 'failover') ? ['failover'] : [])]
        : ['id', 'name', 'provider', 'model', 'modeId', 'thinkingOptionId', 'notes',
          ...(Object.hasOwn(profile, 'failover') ? ['failover'] : [])]);
      expect(profile.name).toBeTruthy();
      expect(profile.notes).toBeTruthy();
    }
  }
});

test('Claude class notes state saved capabilities resolution and rejection hold', () => {
  for (const preset of presetNames) {
    const roles = readJson(`profiles/presets/${preset}.json`).roles;
    for (const role of roles.filter(({ provider, modelClass }) => provider === 'claude' && modelClass)) {
      expect(role.notes, `${preset}: ${role.id}`).toMatch(/T3 (?:resolves Claude classes|uses the exact claude-(?:haiku-5-5|fable-5-2|opus-5-5) pin) from saved capabilities; a Claude rejection holds/);
      expect(role.notes).not.toContain('Codex rejection');
    }
  }
});

test('UI verification routes rendered checks to the read-only verifier', () => {
  const rule = readFileSync(`${root}/skills/axstack/references/ui-verification.md`, 'utf8');
  // The shared routing boundary retains delegation outside the three named exceptions.
  const concepts = [/every Playwright, browser, or rendered-UI check/i,
    /outside.*three named (?:author|browser) exceptions/i,
    /async.*delegate_task/i, /configured UI verifier role/i];
  for (const terminology of ['author', 'browser']) {
    const source = sentences(rule).join('. ')
      .replace(/three named (?:author|browser) exceptions/gi, `three named ${terminology} exceptions`);
    checkRule(source, (text) => requires(text, ...concepts),
      `Outside the three named ${terminology} exceptions, every Playwright, browser, or rendered-UI check uses async delegate_task to a configured UI verifier role.`,
      [[/outside/i, 'including'], [/three named (?:author|browser) exceptions/i, 'all browser checks'],
        [/three/i, 'two'], [/named/i, 'unnamed'], [/async/i, 'synchronous'],
        [/delegate_task/i, 't3_thread_launch'], [/configured UI verifier role/i, 'driver']], concepts);
  }
  expect(rule).toMatch(/read-only/i);
  expect(rule).toMatch(/dispatch.s evidence folder/i);
  expect(rule).toMatch(/desktop[\s\S]*mobile[\s\S]*reduced-motion/i);
  for (const path of [
    'skills/axstack-implement/SKILL.md',
    'skills/axstack-review/SKILL.md',
    'skills/axstack-explain/references/visual-qa.md',
    'skills/axstack-debug/SKILL.md',
  ]) {
    expect(readSkillFile(`${root}/${path}`, 'utf8'), path).toContain('ui-verification.md');
  }
  const cases = readJson('tests/workflows/routing-scenarios.json').cases;
  const ui = cases.find(({ id }) => id === 'ui-change-rendered-check');
  expect(ui?.expected?.role).toBe('axstack-ui-verifier');
  expect(ui?.expected?.forbidden).toContain('PR writer performs rendered check');
});

for (const preset of presetNames) {
  test(`UI verification: ${preset} explainer reviewer keeps text and fidelity`, () => {
    const roles = readJson(`profiles/presets/${preset}.json`).roles;
    const notes = roles.find(({ id }) => id === 'axstack-explainer-review')?.notes;
    expect(notes).toMatch(/checks the exact artifact for text and source fidelity/i);
    expect(notes).toMatch(/browser interaction pass belongs to axstack-ui-verifier/i);
    expect(notes).not.toMatch(/rendered behavior where warranted/i);
  });
}

test('UI verification: visual QA keeps explainer text and fidelity review', () => {
  const qa = readFileSync(`${root}/skills/axstack-explain/references/visual-qa.md`, 'utf8');
  expect(qa).toMatch(/The explainer reviewer checks text and source fidelity/i);
});

test('UI verification: package and integration candidates retain exclusive writers; verifiers remain read-only', () => {
  const source = sentences(readFileSync(`${root}/skills/axstack/references/ui-verification.md`, 'utf8')).join('. ');
  const ownership = [/each/i, /package/i, /integration/i, /candidate/i, /exclusive writer/i, /retain/i];
  checkRule(source, (text) => requires(text, ...ownership),
    'Each package or integration candidate must retain its exclusive writer.',
    [[/exclusive writer/i, 'shared writers'], [/retain/i, 'abandon']], ownership);
  checkRule(source, (text) => prohibits(text, /never edit/i, /verifiers/i, /candidate source/i),
    'Verifiers never edit candidate source.', [[/never edit/i, 'always edit']]);
});

test('UI verification: debug delegates both L0 and L1 browser reproductions', () => {
  const debug = readFileSync(`${root}/skills/axstack-debug/SKILL.md`, 'utf8');
  expect(debug).toMatch(/L0 or L1 headless-browser reproduction through\s+\[UI verification\]\(\.\.\/axstack\/references\/ui-verification\.md\)/i);
});

test('UI verification: shared routing lists the verifier role', () => {
  const roster = readFileSync(`${root}/skills/axstack/references/role-roster.md`, 'utf8');
  expect(roster).toMatch(/^- `axstack-ui-verifier`:.*\(ui-verification\.md\)/m);
});

test('presets: codex-only Sol author runs at xhigh and primary reviewer runs at high', () => {
  const roles = readJson('profiles/presets/codex-only.json').roles;
  const byId = Object.fromEntries(roles.map((role) => [role.id, role]));
  expect(byId['axstack-author']).toMatchObject({
    provider: 'codex', modelClass: 'sol', thinkingOptionId: 'xhigh',
  });
  expect(byId['axstack-reviewer-primary'].thinkingOptionId).toBe('high');
});

test('presets: mixed ordinary author is the exact Opus 5.5 medium pin reviewed by Sol high', () => {
  const roles = readJson('profiles/presets/mixed.json').roles;
  const byId = Object.fromEntries(roles.map((role) => [role.id, role]));
  const opus = { provider: 'claude', modeId: 'bypassPermissions', modelClass: 'opus',
    model: 'claude-opus-5-5' };
  expect(byId['axstack-author'], 'axstack-author').toMatchObject({ ...opus, thinkingOptionId: 'medium' });
  for (const id of ['axstack-planner-opus', 'axstack-arena-candidate-opus']) {
    expect(byId[id], id).toMatchObject({ ...opus, thinkingOptionId: 'high' });
  }
  expect(byId['axstack-reviewer-primary']).toMatchObject({ provider: 'codex', modelClass: 'sol', thinkingOptionId: 'high' });
  expect(assessRoleReadiness(roles, 'mixed')).toEqual({ ready: true, gaps: [] });
  expect(byId['axstack-planner-opus'].notes).toMatch(/report-only/i);
  expect(byId['axstack-owner']).toMatchObject({ provider: 'claude', modelClass: 'sonnet', thinkingOptionId: 'high' });
  expect(byId['axstack-reviewer-peer-neon']).toMatchObject({ provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'medium' });
  expect(byId['axstack-reviewer-peer']).toMatchObject({ provider: 'claude', modelClass: 'opus', thinkingOptionId: 'medium' });
});

test('presets: mixed Stream Drivers are exact Opus 5.5 rows outside artifact scope, with no Coordinator row', () => {
  const roles = readJson('profiles/presets/mixed.json').roles;
  const byId = Object.fromEntries(roles.map((role) => [role.id, role]));
  for (const [id, effort] of [['axstack-stream-driver', 'high'], ['axstack-stream-driver-medium', 'medium']]) {
    expect(byId[id], id).toMatchObject({ provider: 'claude', modelClass: 'opus', model: 'claude-opus-5-5',
      thinkingOptionId: effort, modeId: 'bypassPermissions' });
    expect(Object.hasOwn(byId[id], 'failover'), id).toBe(false);
    expect(byId[id].notes, id).toMatch(/Stream Driver/);
  }
  expect(roles.some(({ id }) => id === 'axstack-coordinator')).toBe(false);
  const scope = { kind: 'local-artifact', workflow: 'research', roleId: 'axstack-research-code',
    environmentId: 'env', projectId: 'proj', workspaceRoot: '/w', artifactRoot: '/w/a', evidenceRoot: '/w/e', reservedRoots: [] };
  const request = (roleId) => ({ repositoryId: null, role: 'reader', scope: { ...scope, roleId } });
  expect(validScope(request(scope.roleId))).toBe(true);
  for (const workflow of ['research', 'explain', 'publish', 'brainstorm', 'align', 'improve', 'audit', 'advice']) {
    for (const id of ['axstack-stream-driver', 'axstack-stream-driver-medium']) {
      expect(validScope({ ...request(id), scope: { ...request(id).scope, workflow } }), `${workflow}: ${id}`).toBe(false);
    }
  }
});

test('presets: mixed Neon seats bind plain Neon with medium base readers and high hard variants', () => {
  const roles = readJson('profiles/presets/mixed.json').roles;
  const google = roles.filter(({ provider, model }) => provider === 'antigravity' && model === 'gemini-4-neon');
  expect(google.map(({ id }) => id)).toEqual(mixedOnlyIds.filter((id) => id.includes('-neon')));
  expect(roles.filter(({ provider, model }) => provider === 'antigravity' && model !== 'gemini-4-neon')
    .map(({ id, model, thinkingOptionId, failover }) => [id, model, thinkingOptionId, failover])).toEqual([
    ['axstack-research-requirements', 'claude-sonnet-5-5', 'high', 'claude'],
    ['axstack-research-code', 'claude-sonnet-5-5', 'high', 'claude'],
    ['axstack-research-web', 'claude-sonnet-5-5', 'high', 'claude'],
    ['axstack-explainer', 'claude-opus-5-5', 'medium', 'claude']]);
  for (const role of google) {
    const effort = role.id.endsWith('-high')
      || ['axstack-arena-candidate-neon', 'axstack-advisor-neon', 'axstack-arena-judge-neon'].includes(role.id)
      ? 'high'
      : 'medium';
    expect(role, role.id).toMatchObject({ model: 'gemini-4-neon', modeId: 'full-access', thinkingOptionId: effort });
    expect(role.notes, role.id).toMatch(/plain gemini-4-neon/i);
    expect(role.notes, role.id).toMatch(/hold/i);
  }
});

test('presets: single-provider presets carry no mixed-only seat and no retired placeholder', () => {
  for (const preset of presetNames) {
    const roles = readJson(`profiles/presets/${preset}.json`).roles;
    expect(assessRoleReadiness(roles, preset), preset).toEqual({ ready: true, gaps: [] });
    for (const id of ['axstack-research-x', 'axstack-arena-candidate-grok', 'axstack-arena-judge-opus']) {
      expect(roles.some((role) => role.id === id), `${preset}: ${id}`).toBe(false);
    }
    expect(roles.some(({ provider }) => provider === 'grok'), preset).toBe(false);
    if (preset !== 'mixed') {
      expect(roles.filter(({ id }) => mixedOnlyIds.includes(id)), preset).toEqual([]);
    }
  }
});

for (const id of ['axstack-owner', 'axstack-debug-investigator-3']) {
  test(`presets: claude-only lowers ${id} to medium`, () => {
    const role = readJson('profiles/presets/claude-only.json').roles
      .find((entry) => entry.id === id);
    expect(role).toMatchObject({
      provider: 'claude', modelClass: 'opus', thinkingOptionId: 'medium',
    });
  });
}

test('presets: auditor route agrees with audit skill and workflow table', () => {
  const audit = readFileSync(`${root}/skills/axstack-audit/SKILL.md`, 'utf8');
  const workflows = readFileSync(`${root}/docs/workflows.md`, 'utf8');
  for (const preset of presetNames) {
    const roles = readJson(`profiles/presets/${preset}.json`).roles;
    const auditor = roles.find(({ id }) => id === 'axstack-auditor');
    expect(auditor).toMatchObject(preset === 'mixed'
      ? { provider: 'claude', modelClass: 'sonnet', thinkingOptionId: 'high' }
      : preset === 'claude-only'
        ? { provider: 'claude', modelClass: 'sonnet', thinkingOptionId: 'medium' }
        : { provider: 'codex', modelClass: 'luna', thinkingOptionId: 'xhigh' });
    expect(workflows).toContain(`| \`${preset}\` |`);
    expect(workflows.split('\n').find((line) => line.startsWith(`| \`${preset}\` |`)))
      .toEndWith(preset === 'mixed' ? '| Sonnet high + Sol high |'
        : preset === 'claude-only' ? '| Sonnet medium (Sol absent) |' : '| Luna xhigh + Sol high |');
  }
  checkRule(sentences(audit).join('. '), (text) => requires(text,
    /axstack-auditor.*profile/i, /claude\/sonnet high in mixed/i,
    /claude\/sonnet medium in claude-only/i, /codex\/luna xhigh in codex-only/i),
  'The axstack-auditor profile uses claude/sonnet high in mixed, claude/sonnet medium in claude-only, and codex/luna xhigh in codex-only.',
  [[/sonnet high/i, 'sonnet medium'], [/sonnet/i, 'haiku']]);
});

test('presets: Codex explainer reviewer uses the selected class and effort', () => {
  for (const [preset, modelClass, effort] of [['mixed', 'sol', 'high'], ['codex-only', 'luna', 'xhigh']]) {
    const roles = readJson(`profiles/presets/${preset}.json`).roles;
    const reviewer = roles.find(({ id }) => id === 'axstack-explainer-review');
    expect(reviewer).toMatchObject({
      provider: 'codex', modelClass, thinkingOptionId: effort,
    });
  }
});

test('presets: provider boundaries, intentional adviser absence, and reviewer identities are explicit', () => {
  for (const preset of ['codex-only', 'claude-only']) {
    const profiles = readJson(`profiles/presets/${preset}.json`).roles;
    const providerBoundRoles = profiles;
    expect(new Set(providerBoundRoles.map(({ provider }) => provider))).toEqual(
      new Set([preset === 'codex-only' ? 'codex' : 'claude']),
    );
    const unavailableId = preset === 'codex-only'
      ? 'axstack-advisor-claude'
      : 'axstack-advisor-codex';
    expect(profiles.find(({ id }) => id === unavailableId)?.model).toBeNull();
  }
  for (const preset of presetNames) {
    const profiles = readJson(`profiles/presets/${preset}.json`).roles;
    expect(profiles.some(({ id }) => ['axstack-reviewer-opus', 'axstack-reviewer-sol'].includes(id))).toBe(false);
  }
  const checker = readJson('profiles/presets/mixed.json').roles
    .find(({ id }) => id === 'axstack-checker');
  expect(checker.modelClass).toBe('sonnet');
});

test('presets: all packaged Markdown pointers resolve', () => {
  const skills = `${root}/skills`;
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    return entry.isDirectory() ? walk(path) : entry.name.endsWith('.md') ? [path] : [];
  });
  for (const file of walk(skills)) {
    const text = readFileSync(file, 'utf8');
    for (const [, link] of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      if (/^(?:https?:|mailto:|#)/.test(link)) continue;
      const target = new URL(link, `file://${file}`);
      expect(target.pathname.startsWith(`${skills}/`), `${file}: outside bundle: ${link}`).toBe(true);
      expect(existsSync(target.pathname), `${file}: missing ${link}`).toBe(true);
    }
  }
});

test('presets: active guidance and tests contain no literal role count', () => {
  const files = [
    ...publicDocPaths(root),
    ...readdirSync(`${root}/skills`, { recursive: true })
      .filter((path) => path.endsWith('.md')).map((path) => `skills/${path}`),
    ...readdirSync(`${root}/tests/workflows`)
      .filter((path) => /\.(?:js|json)$/.test(path)).map((path) => `tests/workflows/${path}`),
    ...readdirSync(`${root}/tests/installer`)
      .filter((path) => path.endsWith('.js')).map((path) => `tests/installer/${path}`),
  ];
  for (const file of files) {
    expect(readFileSync(`${root}/${file}`, 'utf8'), file)
      .not.toMatch(/\b\d+[ -](?:[a-z]+[ -])?(?:role(?:s| rows| IDs)?|IDs|row)\b/i);
  }
});

test('presets: public docs and shared references describe all role IDs', () => {
  const files = [
    'README.md', 'docs/installation.md', 'docs/workflows.md',
    'skills/axstack/references/routing.md', 'skills/axstack/references/t3-runtime.md',
  ];
  for (const file of files) {
    const text = readFileSync(`${root}/${file}`, 'utf8');
    expect(text.replace(/\s+/g, ' '), file).toMatch(file.endsWith('/t3-runtime.md') ? /stable role IDs/i : /all role IDs/i);
  }
  const install = readFileSync(`${root}/docs/installation.md`, 'utf8').replace(/\s+/g, ' ');
  expect(install).toMatch(/unavailable adviser and round-2 seat explicitly permit `model: null`/);
});

test('presets: public workflow table names the current codex-only peer model families', () => {
  const workflows = readFileSync(`${root}/docs/workflows.md`, 'utf8');
  expect(workflows).toContain(
    '| `codex-only` | Sol xhigh | Sol high; Luna xhigh | Astra high / unavailable | Luna xhigh + Sol high |',
  );
});

test('presets: retired monitor is absent from bundled roles and watch guidance', () => {
  for (const preset of presetNames) {
    const roles = readJson(`profiles/presets/${preset}.json`).roles;
    expect(roles.some(({ id }) => id === 'axstack-monitor'), preset).toBe(false);
  }
  for (const path of [
    'skills/axstack/references/role-roster.md',
    'skills/axstack/references/lifecycle.md',
    'skills/axstack/references/t3-runtime.md',
    'skills/axstack-watch/SKILL.md',
    'skills/axstack-watch/references/watch-runtime.md',
    'docs/workflows.md',
    'docs/installation.md',
  ]) {
    const text = readFileSync(`${root}/${path}`, 'utf8');
    expect(text, path).not.toContain('axstack-monitor');
    expect(text, path).not.toMatch(/\bchat-run\s+(?:read-only\s+)?observer\b/i);
  }
  const runtime = readFileSync(`${root}/skills/axstack/references/t3-runtime.md`, 'utf8');
  expect(runtime, 'dispatch table must omit the retired role').not.toMatch(/^\|[^\n]*\bmonitor\b[^\n]*\|$/im);
});

test('presets expose no retired workflow seats and Antigravity only in mixed', () => {
  for (const preset of presetNames) {
    const { roles } = readJson(`profiles/presets/${preset}.json`);
    expect(roles.some(({ provider }) => provider === 'antigravity')).toBe(preset === 'mixed');
    for (const id of ['axstack-research-web-google', 'axstack-explore-codebase-flash',
      'axstack-arena-candidate-antigravity']) {
      expect(roles.some((role) => role.id === id)).toBe(false);
    }
  }
});
