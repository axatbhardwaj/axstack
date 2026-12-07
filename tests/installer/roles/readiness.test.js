import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { MIXED_ONLY_ROLE_IDS, assessInstalledRoleSnapshot, assessRoleReadiness, assertBundleRoles, installedRoleBytes } from '../../../src/roles.js';

const role = (id, model = 'model') => ({
  id,
  name: id,
  provider: 'codex',
  model,
});

const root = import.meta.dir.slice(0, -'/tests/installer/roles'.length);

test('installed readiness compares role IDs with the selected bundle', () => {
  const expectedRoles = [
    role('axstack-author', 'gpt-6-sol'),
    role('axstack-reviewer-primary', 'gpt-6-sol'),
    role('axstack-reviewer-secondary', 'claude-opus-5-5'),
    { ...role('axstack-checker', null), provider: 'claude', modelClass: 'sonnet' },
  ];
  const installed = installedRoleBytes('mixed', [
    { ...role('axstack-checker', null), provider: 'claude', modelClass: 'sonnet' },
  ]);

  const result = assessInstalledRoleSnapshot(installed, 'mixed', expectedRoles);

  expect(result.ready).toBe(false);
  expect(result.gaps).toEqual([
    'missing selected bundle role: axstack-author',
    'missing selected bundle role: axstack-reviewer-primary',
    'missing selected bundle role: axstack-reviewer-secondary',
  ]);
});

test('single-provider readiness accepts only the intentionally unavailable adviser', () => {
  const roles = [
    { ...role('axstack-advisor-codex', 'gpt-6-astra'), thinkingOptionId: 'high' },
    { ...role('axstack-advisor-claude', null), thinkingOptionId: 'xhigh' },
    role('axstack-author', 'gpt-6-sol'),
    role('axstack-reviewer-primary', 'gpt-6-sol'),
    { ...role('axstack-reviewer-secondary', 'gpt-6.1-terra'), thinkingOptionId: 'high' },
  ];

  expect(assessRoleReadiness(roles, 'codex-only')).toEqual({ ready: true, gaps: [] });
  roles.find(({ id }) => id === 'axstack-author').model = null;
  expect(assessRoleReadiness(roles, 'codex-only').gaps).toContain(
    'axstack-author requires a configured model',
  );
});

test('independent UI seat absence is accepted only by single-provider presets', () => {
  for (const preset of ['mixed', 'codex-only', 'claude-only']) {
    const provider = preset === 'codex-only' ? 'codex' : 'claude';
    const second = { ...role('axstack-ui-verifier-sonnet', null), provider };
    const result = assessRoleReadiness([second], preset);
    expect(result).toEqual(preset === 'mixed'
      ? { ready: false, gaps: ['axstack-ui-verifier-sonnet requires a configured model'] }
      : { ready: true, gaps: [] });
    // The base verifier remains required in every preset.
    expect(assessRoleReadiness([{ ...second, id: 'axstack-ui-verifier' }], preset).ready).toBe(false);
  }
});

test('authored pairing accepts all four class routes and newer exact author IDs', () => {
  for (const [preset, author, primary, secondary] of [
    ['mixed', ['codex', 'sol', 'gpt-5.6-sol'], ['codex', 'sol', 'high'], ['claude', 'opus', 'high']],
    ['mixed', ['claude', 'opus', 'claude-opus-5-6'], ['codex', 'sol', 'high'], ['claude', 'opus', 'high']],
    ['codex-only', ['codex', 'sol', 'gpt-6.1-sol'], ['codex', 'sol', 'high'], ['codex', 'terra', 'high']],
    ['claude-only', ['claude', 'opus', 'claude-opus-5-6'], ['claude', 'opus', 'medium'], ['claude', 'sonnet', 'medium']],
  ]) {
    const rows = [
      { ...role('axstack-author', author[2]), provider: author[0] },
      { id: 'axstack-reviewer-primary', name: 'Primary', provider: primary[0], modelClass: primary[1], thinkingOptionId: primary[2] },
      { id: 'axstack-reviewer-secondary', name: 'Secondary', provider: secondary[0], modelClass: secondary[1], thinkingOptionId: secondary[2] },
    ];
    expect(assessRoleReadiness(rows, preset), `${preset}: ${author[2]}`).toEqual({ ready: true, gaps: [] });
    rows[0] = { ...rows[0], modelClass: author[1] };
    expect(assessRoleReadiness(rows, preset).ready).toBe(true);
    rows[0] = { id: 'axstack-author', name: 'Author', provider: author[0], modelClass: author[1] };
    expect(assessRoleReadiness(rows, preset)).toEqual({ ready: true, gaps: [] });
  }
});

test('authored pairing rejects unsupported author routes and wrong reviewer class or effort', () => {
  const rows = [
    { ...role('axstack-author', 'gpt-5.6-terra'), thinkingOptionId: 'high' },
    { ...role('axstack-reviewer-primary', null), modelClass: 'sol', thinkingOptionId: 'high' },
    { ...role('axstack-reviewer-secondary', null), provider: 'claude', modelClass: 'opus', thinkingOptionId: 'high' },
  ];
  for (const [model, route] of [['gpt-5.6-terra', 'terra'], ['unknown', 'unknown']]) {
    rows[0].model = model;
    expect(assessRoleReadiness(rows, 'mixed').gaps).toContain(`authored routing gap: unsupported axstack-author route codex/${route}`);
  }
  rows[0].model = 'gpt-5.6-sol';
  rows[2] = { ...rows[2], provider: 'codex', modelClass: 'luna' };
  expect(assessRoleReadiness(rows, 'mixed').gaps.some((gap) => gap.includes('axstack-reviewer-secondary must be claude/opus/high'))).toBe(true);
  rows[2] = { ...rows[2], provider: 'claude', modelClass: 'opus', thinkingOptionId: 'medium' };
  expect(assessRoleReadiness(rows, 'mixed').gaps.some((gap) => gap.includes('axstack-reviewer-secondary must be claude/opus/high'))).toBe(true);
});

test('reviewer distinctness compares resolved IDs or unresolved classes', () => {
  const rows = [
    { ...role('axstack-reviewer-primary', null), modelClass: 'sol' },
    { ...role('axstack-reviewer-secondary', null), modelClass: 'luna' },
  ];
  expect(assessRoleReadiness(rows, 'codex-only')).toEqual({ ready: true, gaps: [] });
  rows[1].modelClass = 'sol';
  expect(assessRoleReadiness(rows, 'codex-only').gaps).toContain('reviewer pair must use two distinct models');

  rows[0] = role('axstack-reviewer-primary', 'gpt-6-sol');
  rows[1] = role('axstack-reviewer-secondary', 'gpt-6.1-sol');
  expect(assessRoleReadiness(rows, 'codex-only')).toEqual({ ready: true, gaps: [] });
  rows[1].model = 'gpt-6-sol';
  expect(assessRoleReadiness(rows, 'codex-only').gaps).toContain('reviewer pair must use two distinct models');

  rows[0].model = null;
  rows[1].model = null;
  expect(assessRoleReadiness(rows, 'codex-only').gaps).not.toContain('reviewer pair must use two distinct models');
});

test('readiness flags retired Grok seats across every preset', () => {
  for (const preset of ['mixed', 'codex-only', 'claude-only']) {
    const provider = preset === 'mixed' ? 'grok' : preset === 'codex-only' ? 'codex' : 'claude';
    for (const id of ['axstack-research-x', 'axstack-arena-candidate-grok']) {
      expect(assessRoleReadiness([{ ...role(id, null), provider }], preset).gaps, `${preset}: ${id}`)
        .toEqual([`retired role remains: ${id}`]);
    }
  }
});

test('preset readiness accepts the configured research routes', () => {
  for (const preset of ['mixed', 'codex-only', 'claude-only']) {
    const { roles } = JSON.parse(readFileSync(`${root}/profiles/presets/${preset}.json`, 'utf8'));
    expect(assessRoleReadiness(roles, preset), preset).toEqual({ ready: true, gaps: [] });
  }
});

test('claude-only intentional-absence allowlist contains exactly the accepted IDs', () => {
  const source = readFileSync(`${root}/src/roles.js`, 'utf8');
  const clause = source.match(/\(preset === 'claude-only' && \[([^\]]+)\]\.includes\(role\.id\)\)/)?.[1];
  expect(clause).toBeTruthy();
  const ids = [...clause.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  expect(ids).toEqual([
    'axstack-advisor-codex', 'axstack-arena-judge-astra',
    'axstack-auditor-sol', 'axstack-research-code-sol', 'axstack-explore-execution-sol',
    'axstack-explore-codebase-luna', 'axstack-research-web-sol', 'axstack-ui-verifier-sonnet',
  ]);
  expect(assessRoleReadiness([
    { id: 'axstack-auditor', name: 'Auditor', provider: 'claude', model: null },
  ], 'claude-only').gaps).toContain('axstack-auditor requires a configured model');
});

const neon = (id, effort = 'medium') => ({
  id, name: id, provider: 'antigravity', model: 'gemini-4-neon', modeId: 'full-access', thinkingOptionId: effort,
});

test('mixed readiness admits only the exact plain Neon Antigravity binding', () => {
  for (const effort of ['medium', 'high']) {
    expect(assessRoleReadiness([neon('axstack-research-web-neon', effort)], 'mixed'))
      .toEqual({ ready: true, gaps: [] });
  }
  for (const [change, reason] of [
    [{ model: 'gemini-pro-orchestrator-neon' }, /gemini-4-neon/],
    [{ model: null }, /gemini-4-neon/],
    [{ thinkingOptionId: 'low' }, /medium or high/],
    [{ thinkingOptionId: 'xhigh' }, /medium or high/],
    [{ thinkingOptionId: undefined }, /medium or high/],
    [{ modelClass: 'sol' }, /modelClass|model class/],
    [{ modeId: 'bypassPermissions' }, /full-access/],
    [{ modeId: undefined }, /full-access/],
    [{ failover: 'claude' }, /failover/],
  ]) {
    expect(() => assertBundleRoles([{ ...neon('axstack-research-web-neon'), ...change }]),
      JSON.stringify(change)).toThrow(reason);
  }
  for (const preset of ['codex-only', 'claude-only']) {
    expect(assessRoleReadiness([neon('axstack-research-web-neon')], preset).gaps.join(' '))
      .toMatch(new RegExp(`outside ${preset} bounds`));
  }
});

test('mixed-only Neon and Opus seats are gaps in single-provider presets', () => {
  const planner = { id: 'axstack-planner-opus', name: 'Planner', provider: 'claude',
    modelClass: 'opus', model: 'claude-opus-5-5', thinkingOptionId: 'high' };
  expect(assessRoleReadiness([planner], 'mixed')).toEqual({ ready: true, gaps: [] });
  expect(assessRoleReadiness([planner], 'claude-only').gaps)
    .toEqual(['mixed-only role in claude-only: axstack-planner-opus']);
  expect(MIXED_ONLY_ROLE_IDS).toEqual([
    'axstack-planner-opus', 'axstack-arena-candidate-opus', 'axstack-arena-candidate-neon',
    'axstack-research-code-neon', 'axstack-research-code-neon-high',
    'axstack-research-web-neon', 'axstack-research-web-neon-high',
    'axstack-explore-codebase-neon', 'axstack-explore-codebase-neon-high',
    'axstack-advisor-neon', 'axstack-arena-judge-neon',
    'axstack-stream-driver', 'axstack-stream-driver-medium',
    'axstack-reviewer-peer-neon',
  ]);
});

test('claude-only readiness permits the unavailable Astra slot', () => {
  const roles = [
    { ...role('axstack-advisor-codex', null), provider: 'claude', thinkingOptionId: 'high' },
    { ...role('axstack-advisor-claude', 'claude-opus-5-5'), provider: 'claude', thinkingOptionId: 'xhigh' },
    { ...role('axstack-author', 'claude-opus-5-5'), provider: 'claude' },
    { ...role('axstack-reviewer-primary', 'claude-opus-5-5'), provider: 'claude' },
    {
      ...role('axstack-reviewer-secondary', 'claude-sonnet-5-5'),
      provider: 'claude', thinkingOptionId: 'medium',
    },
  ];

  expect(assessRoleReadiness(roles, 'claude-only')).toEqual({ ready: true, gaps: [] });
});

test('arena judge seats follow the adviser absence rule per provider preset', () => {
  const codex = [
    { ...role('axstack-advisor-codex', 'gpt-6-astra'), thinkingOptionId: 'high' },
    { ...role('axstack-advisor-claude', null), thinkingOptionId: 'xhigh' },
    role('axstack-author', 'gpt-6-sol'),
    role('axstack-reviewer-primary', 'gpt-6-sol'),
    { ...role('axstack-reviewer-secondary', 'gpt-6.1-terra'), thinkingOptionId: 'high' },
    { ...role('axstack-arena-judge-astra', 'gpt-6-astra'), thinkingOptionId: 'xhigh' },
    { ...role('axstack-escalation-fable', null), thinkingOptionId: 'xhigh' },
  ];
  expect(assessRoleReadiness(codex, 'codex-only')).toEqual({ ready: true, gaps: [] });
  codex.find(({ id }) => id === 'axstack-arena-judge-astra').model = null;
  expect(assessRoleReadiness(codex, 'codex-only').gaps).toEqual([
    'axstack-arena-judge-astra requires a configured model',
  ]);

  const mixed = [
    { ...role('axstack-advisor-codex', 'gpt-6-astra'), thinkingOptionId: 'high' },
    { ...role('axstack-advisor-claude', 'claude-opus-5-5'), provider: 'claude', thinkingOptionId: 'xhigh' },
    role('axstack-author', 'gpt-6-sol'),
    role('axstack-reviewer-primary', 'gpt-6-sol'),
    { ...role('axstack-reviewer-secondary', 'claude-opus-5-5'), provider: 'claude', thinkingOptionId: 'high' },
    { ...role('axstack-escalation-fable', null), provider: 'claude', thinkingOptionId: 'xhigh' },
  ];
  expect(assessRoleReadiness(mixed, 'mixed').gaps).toEqual([
    'axstack-escalation-fable requires a configured model',
  ]);
});

test('Opus judge is retired across all presets', () => {
  const opus = { ...role('axstack-arena-judge-opus', 'claude-opus-5-5'), provider: 'claude', thinkingOptionId: 'xhigh' };
  for (const preset of ['mixed', 'claude-only', 'codex-only']) {
    expect(assessRoleReadiness([opus], preset).gaps).toContain(
      'retired role remains: axstack-arena-judge-opus',
    );
  }
});

test('readiness rejects a null model on a non-intentional row such as an investigator seat', () => {
  const roles = [
    { ...role('axstack-advisor-codex', 'gpt-6-astra'), thinkingOptionId: 'high' },
    { ...role('axstack-advisor-claude', null), thinkingOptionId: 'xhigh' },
    role('axstack-author', 'gpt-6-sol'),
    role('axstack-reviewer-primary', 'gpt-6-sol'),
    { ...role('axstack-reviewer-secondary', 'gpt-6.1-terra'), thinkingOptionId: 'high' },
    role('axstack-debug-investigator-1', null),
  ];
  expect(assessRoleReadiness(roles, 'codex-only').gaps).toEqual([
    'axstack-debug-investigator-1 requires a configured model',
  ]);
});

test('mixed checker needs a configured model or class', () => {
  expect(assessRoleReadiness([{ ...role('axstack-checker', null), provider: 'claude' }], 'mixed').gaps)
    .toContain('axstack-checker requires a configured model');
});

test('codex-only authored route holds a Luna reviewer', () => {
  const rows = [
    role('axstack-author', 'gpt-6.1-sol'),
    { ...role('axstack-reviewer-secondary', 'gpt-6.1-terra'), thinkingOptionId: 'high' },
  ];
  expect(assessRoleReadiness(rows, 'codex-only')).toEqual({ ready: true, gaps: [] });
  rows[1] = { ...rows[1], model: 'gpt-6-luna', thinkingOptionId: 'xhigh' };
  expect(assessRoleReadiness(rows, 'codex-only').gaps).toContain(
    'authored routing gap: axstack-reviewer-secondary must be codex/terra/high for author codex/sol',
  );
});


test('installed snapshot readiness holds tampered Terra effort', () => {
  const expected = [{ ...role('axstack-custom', 'gpt-6.1-terra'), thinkingOptionId: 'high' }];
  for (const effort of [undefined, 'medium', 'xhigh']) {
    const bytes = installedRoleBytes('mixed', [{ ...expected[0], thinkingOptionId: effort }]);
    const readback = assessInstalledRoleSnapshot(bytes, 'mixed', expected);
    expect(readback.ready).toBe(false);
    expect(readback.gaps.join(' ')).toMatch(/Terra.*high/i);
  }
});

const agClaude = (id, model = 'claude-sonnet-5-5', effort = 'high') => ({
  id, name: id, provider: 'antigravity', model, failover: 'claude', modeId: 'full-access', thinkingOptionId: effort,
});

test('Antigravity Claude pins bind only allowlisted seats with Claude failover after the model', () => {
  for (const id of ['axstack-research-requirements', 'axstack-research-code', 'axstack-research-web', 'axstack-explainer']) {
    for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5']) {
      for (const effort of ['low', 'medium', 'high']) {
        expect(assessRoleReadiness([agClaude(id, model, effort)], 'mixed'), `${id} ${model} ${effort}`)
          .toEqual({ ready: true, gaps: [] });
      }
    }
  }
  const { failover: _, ...noFailover } = agClaude('axstack-research-web');
  const { model, ...beforeModel } = agClaude('axstack-research-web');
  for (const [row, reason] of [
    [agClaude('axstack-author'), /axstack-author.*Antigravity Claude/],
    [agClaude('axstack-research-web-neon'), /Antigravity Claude/],
    [noFailover, /failover/],
    [{ ...agClaude('axstack-research-web'), failover: 'codex' }, /failover/],
    [{ ...beforeModel, model }, /failover.*after model|failover must follow model/],
    [agClaude('axstack-research-web', 'claude-haiku-5-5'), /Antigravity.*pin/],
    [agClaude('axstack-research-web', 'claude-sonnet-5-5', 'xhigh'), /low or medium or high/],
    [{ ...agClaude('axstack-research-web'), modeId: 'bypassPermissions' }, /full-access/],
    [{ ...agClaude('axstack-research-web'), modelClass: 'sonnet' }, /modelClass|model class/],
    [{ ...role('axstack-research-web', 'claude-sonnet-5-5'), provider: 'claude', failover: 'claude' }, /failover/],
  ]) {
    expect(() => assertBundleRoles([row]), JSON.stringify(row)).toThrow(reason);
  }
});

const streamDriver = (id, effort) => ({
  id, name: id, provider: 'claude', modelClass: 'opus', model: 'claude-opus-5-5',
  modeId: 'bypassPermissions', thinkingOptionId: effort,
});

test('Stream Driver seats bind exactly Claude Opus 5.5 with their effort and bypass mode', () => {
  const rows = [streamDriver('axstack-stream-driver', 'high'), streamDriver('axstack-stream-driver-medium', 'medium')];
  expect(assessRoleReadiness(rows, 'mixed')).toEqual({ ready: true, gaps: [] });
  expect(assessRoleReadiness(rows, 'claude-only').gaps).toEqual([
    'mixed-only role in claude-only: axstack-stream-driver',
    'mixed-only role in claude-only: axstack-stream-driver-medium',
  ]);
  for (const [index, change] of [
    [0, { thinkingOptionId: 'medium' }], [1, { thinkingOptionId: 'high' }],
    [0, { modeId: 'full-access' }], [1, { modeId: undefined }],
    [0, { model: 'claude-opus-5-6' }], [1, { model: null }],
    [0, { provider: 'codex', modelClass: 'sol', model: 'gpt-6.2-sol' }],
    [1, { provider: 'antigravity', modelClass: undefined }],
  ]) {
    const row = { ...rows[index], ...change };
    expect(() => assertBundleRoles([row]), JSON.stringify(row)).toThrow(/Stream Driver/);
  }
  const { modelClass: _, ...pinOnly } = rows[0];
  expect(() => assertBundleRoles([pinOnly])).toThrow(/Stream Driver/);
});

test('mixed reviewer independence compares two known model families, not providers', () => {
  const gap = 'mixed reviewer pair must use two distinct model families';
  const pair = (primary, secondary) => assessRoleReadiness([
    { id: 'axstack-reviewer-primary', name: 'P', ...primary },
    { id: 'axstack-reviewer-secondary', name: 'S', ...secondary },
  ], 'mixed').gaps;
  // Class-only rows resolve their family from the class.
  expect(pair({ provider: 'codex', modelClass: 'sol' }, { provider: 'claude', modelClass: 'opus' })).not.toContain(gap);
  expect(pair({ provider: 'codex', modelClass: 'sol' }, { provider: 'codex', modelClass: 'luna' })).toContain(gap);
  // Same family on pinned models.
  expect(pair({ provider: 'codex', model: 'gpt-6.2-sol' }, { provider: 'codex', model: 'gpt-6.1-terra', thinkingOptionId: 'high' }))
    .toContain(gap);
  expect(pair({ provider: 'codex', model: 'gpt-6.2-sol' }, { provider: 'claude', model: 'claude-opus-5-5' })).not.toContain(gap);
  // A null family on either side cannot prove independence.
  expect(pair({ provider: 'codex', model: 'gpt-6.2-sol' }, { provider: 'claude', model: 'unknown' })).toContain(gap);
  expect(pair({ provider: 'codex', model: null }, { provider: 'claude', model: null })).toContain(gap);
  expect(pair({ provider: 'codex', model: null }, { provider: 'claude', model: null }))
    .not.toContain('mixed reviewer pair must use different providers');
  expect(assessRoleReadiness([
    { id: 'axstack-reviewer-primary', name: 'P', provider: 'codex', modelClass: 'sol' },
    { id: 'axstack-reviewer-secondary', name: 'S', provider: 'codex', modelClass: 'luna' },
  ], 'codex-only').gaps).not.toContain(gap);
});

test('mixed peer pair (Neon seat + peer seat) must use two distinct model families', () => {
  const gap = 'mixed peer pair must use two distinct model families';
  const neon = { id: 'axstack-reviewer-peer-neon', name: 'N', provider: 'antigravity', model: 'gemini-4-neon',
    modeId: 'full-access', thinkingOptionId: 'medium' };
  const peer = (row) => ({ id: 'axstack-reviewer-peer', name: 'P', ...row });
  expect(assessRoleReadiness([neon, peer({ provider: 'claude', modelClass: 'opus' })], 'mixed')).toEqual({ ready: true, gaps: [] });
  expect(assessRoleReadiness([neon, peer({ provider: 'antigravity', model: 'gemini-4-neon', modeId: 'full-access',
    thinkingOptionId: 'high' })], 'mixed').gaps).toEqual([gap]);
  // A null family on the peer seat cannot prove independence.
  expect(assessRoleReadiness([neon, peer({ provider: 'claude', model: null })], 'mixed').gaps).toContain(gap);
  // Either seat alone is not a pair.
  expect(assessRoleReadiness([neon], 'mixed')).toEqual({ ready: true, gaps: [] });
  expect(assessRoleReadiness([neon], 'codex-only').gaps).toContain('mixed-only role in codex-only: axstack-reviewer-peer-neon');
});

test('readiness validates the Claude failover image of each Antigravity Claude seat', () => {
  const seat = agClaude('axstack-research-web');
  // The image drops failover; a projected row that kept it would fail validation.
  expect(assessRoleReadiness([seat], 'mixed')).toEqual({ ready: true, gaps: [] });
  expect(assessRoleReadiness([seat], 'codex-only').gaps).toEqual([
    'axstack-research-web provider "antigravity" is outside codex-only bounds (codex)',
    'failover image: axstack-research-web provider "claude" is outside codex-only bounds (codex)',
  ]);
  expect(assessRoleReadiness([seat], 'claude-only').gaps).toEqual([
    'axstack-research-web provider "antigravity" is outside claude-only bounds (claude)',
  ]);
  // A thrown image validation error becomes a prefixed gap instead of escaping.
  const hidden = { id: 'axstack-research-code', name: 'code', provider: 'antigravity' };
  Object.defineProperty(hidden, 'model', { value: 'claude-sonnet-5-5', enumerable: false });
  Object.assign(hidden, { failover: 'claude', modeId: 'full-access', thinkingOptionId: 'high' });
  expect(assessRoleReadiness([hidden], 'mixed')).toEqual({
    ready: false,
    gaps: ['failover image: invalid bundle roles: model must be a non-empty string or explicit null'],
  });
});

test('failover image reports a gap it shares with primary readiness', () => {
  const gap = 'mixed reviewer pair must use two distinct model families';
  const result = assessRoleReadiness([
    agClaude('axstack-research-web'),
    { id: 'axstack-reviewer-primary', name: 'P', provider: 'codex', modelClass: 'sol' },
    { id: 'axstack-reviewer-secondary', name: 'S', provider: 'codex', modelClass: 'luna' },
  ], 'mixed');
  expect(result.ready).toBe(false);
  expect(result.gaps).toContain(gap);
  expect(result.gaps).toContain(`failover image: ${gap}`);
});
