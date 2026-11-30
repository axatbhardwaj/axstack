import { test, expect } from 'bun:test';
import { checkRule, requires, sentences } from './prose-contract.js';
// Filesystem access uses the approved narrow exception: node:fs and
// node:fs/promises are Bun-implemented built-ins. No Node.js runtime is
// required. Path handling below is local (import.meta.dir), not node:.
import { readFileSync, existsSync } from 'node:fs';

function dirname(p) {
  const clean = p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p;
  const i = clean.lastIndexOf('/');
  if (i < 0) return '.';
  if (i === 0) return '/';
  return clean.slice(0, i);
}

function splitSegs(p) {
  return p.split('/').filter((s) => s !== '');
}

function normalizeSegs(segs) {
  const out = [];
  for (const s of segs) {
    if (s === '.' || s === '') continue;
    else if (s === '..') out.pop();
    else out.push(s);
  }
  return out;
}

function join(...parts) {
  const absolute = parts.length > 0 && parts[0].startsWith('/');
  return (absolute ? '/' : '') + normalizeSegs(parts.flatMap(splitSegs)).join('/');
}

const here = import.meta.dir;
const root = dirname(dirname(here));
const skillsDir = join(root, 'skills');

function skill(name) {
  const dir = join(skillsDir, name);
  const main = readFileSync(join(dir, 'SKILL.md'), 'utf8');
  // Conditional branch rules may live in files explicitly linked by this skill.
  const local = [...main.matchAll(/\]\((references\/[^)#]+)(?:#[^)]*)?\)/g)]
    .map((match) => match[1]);
  return [main, ...new Set(local)].map((value, index) =>
    index === 0 ? value : readFileSync(join(dir, value), 'utf8')).join('\n').replace(/\s+/g, ' ');
}

// NOTE: interface/invariant checks only. They verify packaging and stated
// contracts, not instruction-following behavior (same boundary as the
// structural checks; behavioral evidence comes from scenario evaluation).

test('owned-core: shared routing and lifecycle/receipt references exist and are loaded', () => {
  for (const ref of ['t3-runtime.md', 'contracts.md', 'routing.md', 'role-roster.md', 'lifecycle.md']) {
    expect(
      existsSync(join(skillsDir, 'axstack', 'references', ref)),
      `missing shared reference skills/axstack/references/${ref}`,
    ).toBeTruthy();
  }
  for (const name of ['axstack-review', 'axstack-watch']) {
    const text = skill(name);
    expect(
      text.includes('references/routing.md'),
      `${name}: must explicitly load shared routing reference`,
    ).toBeTruthy();
    expect(
      text.includes('references/lifecycle.md'),
      `${name}: must explicitly load shared lifecycle/receipt reference`,
    ).toBeTruthy();
  }
});

test('owned-core: review peer mode accepts linked intent without Axstack spec', () => {
  const text = skill('axstack-review');
  expect(/peer/i.test(text), 'review must name a peer (colleague PR) mode').toBeTruthy();
  expect(
    /linked issue/i.test(text),
    'peer mode must accept the linked issue as intent',
  ).toBeTruthy();
  expect(
    /no Axstack(-created)? approved\s+spec|without.*(new|Axstack) spec|does not demand.*spec/i.test(text),
    'peer mode must not demand an Axstack-created approved spec',
  ).toBeTruthy();
  expect(
    /missing|contradictory/i.test(text) && /coverage/i.test(text),
    'peer mode must report missing/contradictory intent as incomplete coverage',
  ).toBeTruthy();
});

test('owned-core: review authored mode keeps baseline; adopted scope needs no repeated approval', () => {
  const text = skill('axstack-review');
  expect(/authored/i.test(text), 'review must name an authored mode').toBeTruthy();
  expect(
    /adopt/i.test(text),
    'authored mode must cover adopting an existing PR',
  ).toBeTruthy();
  expect(
    /without repeated approval|accepted without.*approval|snapshot.*accepted/i.test(text),
    'adopted maintenance scope snapshot must be accepted without repeated approval',
  ).toBeTruthy();
});

test('owned-core: merge-ready requires a current independent approval receipt', () => {
  const text = skill('axstack-review');
  expect(text).toMatch(
    /mode is ready[^.]*independent review receipt[^.]*APPROVE[^.]*non-author[^.]*non-owner[^.]*exact current head/i,
  );
  expect(text).toMatch(
    /green CI[^.]*passing tests[^.]*older-head receipt[^.]*UNKNOWN[^.]*never merge-ready/i,
  );
  expect(text.match(/\[merge-ready declarations?\]\(#authored-mode-own-pr\)/gi)).toHaveLength(3);
});

test('owned-core: mode-specific independent review keeps exact rev, isolation, and owner validation', () => {
  const text = skill('axstack-review');
  expect(/peer[\s\S]*exactly two/i.test(text), 'peer mode must require exactly two final reviewers').toBeTruthy();
  expect(/authored[\s\S]*exactly one|authored[\s\S]*one independent/i.test(text), 'authored mode must require one independent cross-family reviewer').toBeTruthy();
  expect(/same.*six-angle|six-angle.*same|identical.*six-angle/i.test(text), 'peer reviewers must get the same six-angle brief').toBeTruthy();
  expect(/exact[\s\S]*revision|exact[\s\S]*sha/i.test(text), 'review must bind to the exact revision').toBeTruthy();
  expect(
    /no.*cross-read|without.*cross-read|neither reviewer reads the\s+other[’']s initial findings/is.test(text),
    'must forbid first-pass cross-reading between reviewers',
  ).toBeTruthy();
  expect(/without vot/i.test(text), 'owner must validate findings without voting').toBeTruthy();
});

test('owned-core: owner publishes and confirms the candidate before review', () => {
  const implement = skill('axstack-implement');
  const publication = readFileSync(join(skillsDir, 'axstack', 'references', 'candidate-publication.md'), 'utf8');
  const review = skill('axstack-review');

  expect(implement).toMatch(/owner[^.]*reconcil[^.]*receipt/i);
  expect(implement).toContain("candidate-publication");
  expect(publication).toMatch(/git push origin HEAD:refs\/heads\//);
  expect(publication).toMatch(/gh pr create[\s\S]*gh pr edit/);
  expect(implement).toMatch(/remote[^.]*readback[^.]*review/i);
  expect(publication).toMatch(/local[^.]*green[^.]*CI[^.]*pending/i);
  expect(publication).toMatch(/owner[^.]*does not edit[^.]*candidate/i);
  expect(publication).toMatch(/expected-old[^.]*remote[^.]*SHA/i);
  expect(publication).toMatch(/candidate[^.]*base[^.]*remote ref[^.]*confirmed remote SHA[^.]*CI/is);
  expect(review).toMatch(/remote[^.]*confirm[^.]*candidate SHA[^.]*before[^.]*dispatch/i);
});

test('owned-core: report-only writes nothing; authorized submit binds commit and verifies receipt', () => {
  const text = skill('axstack-review');
  expect(
    /report-only/i.test(text) && /no GitHub writes|no external|writes nothing/i.test(text),
    'report-only must state explicitly that no GitHub writes occur',
  ).toBeTruthy();
  expect(
    /submit/i.test(text) && /authoriz/i.test(text),
    'must gate consolidated peer review submission on authorization',
  ).toBeTruthy();
  expect(
    /bind.*commit|commit.*bind/i.test(text),
    'submission must bind the commit under review',
  ).toBeTruthy();
  expect(
    /verify.*receipt|receipt.*verif/i.test(text),
    'submission must verify the review receipt',
  ).toBeTruthy();
  expect(
    /ambiguous/i.test(text) && /lookup\s+before\s+retry|look\s+up\s+before\s+retry/i.test(text),
    'ambiguous submission must require lookup before retry',
  ).toBeTruthy();
  expect(
    /peer code[\s\S]*readonly|readonly[\s\S]*peer/i.test(text),
    'peer code must remain readonly',
  ).toBeTruthy();
});

test('owned-core: prompt-only escalation parks decisions in the driver thread', () => {
  const text = skill('axstack-review');
  expect(/prompt-only/i.test(text), 'escalation must stay prompt-only').toBeTruthy();
  expect(text).toMatch(/Raise the hold in the T3 driver thread[\s\S]*end the turn waiting on[\s\S]*user's decision/i);
});

test('owned-core: watch adopts existing PR; observation-only dispatches nothing writable', () => {
  const text = skill('axstack-watch');
  expect(/adopt/i.test(text), 'watch must adopt an existing PR').toBeTruthy();
  expect(
    /observation-only|monitoring-only/i.test(text),
    'watch must name an observation-only mode',
  ).toBeTruthy();
  expect(
    /no author|without.*author|never.*author/i.test(text),
    'observation-only dispatch must launch no author',
  ).toBeTruthy();
  expect(
    /no reply|without.*reply|never.*repl/i.test(text),
    'observation-only dispatch must send no reply',
  ).toBeTruthy();
});

test('owned-core: authorized repairs use original author with reviewed code and exact text', () => {
  const text = skill('axstack-watch');
  checkRule(sentences(text).join('. '), (source) => requires(source,
    /reuse each session/i, /only/i, /run itself launched it/i, /evidence allows/i),
  'Reuse each session only when the run itself launched it and evidence allows.',
  [[/only when/i, 'whether or not']]);
  expect(/actual provenance of its repair author/i.test(text)).toBeTruthy();
  expect(
    /exact[\s\S]*(reply|response|public)[\s\S]*(text|bodies)|exact text/i.test(text),
    'authorized publication requires the exact public reply text reviewed',
  ).toBeTruthy();
  expect(
    /fresh/i.test(text) && /remote head|head.*base|base.*head/i.test(text),
    'must confirm fresh remote head/base before publication',
  ).toBeTruthy();
  expect(
    /feedback/i.test(text),
    'must confirm fresh review feedback before publication',
  ).toBeTruthy();
  expect(
    /gh stack/i.test(text) && /no overwrite|scoped|without.*overwrit|adopted PR only, preserving unrelated stack entries/i.test(text) && /expected-old SHA[^.]*mismatch holds publication/i.test(text),
    'delivery must be gh stack scoped with no overwrite',
  ).toBeTruthy();
  expect(
    /receipt/i.test(text),
    'publication must verify the review receipt',
  ).toBeTruthy();
});

test('owned-core: one persistent owner and standalone watch remain explicit', () => {
  const text = skill('axstack-watch');
  expect(
    /one (persistent )?owner/i.test(text),
    'must keep one persistent owner per PR',
  ).toBeTruthy();
  expect(/T3 runtime/i.test(text), 'watch must name the T3 runtime boundary').toBeTruthy();
  expect(/dedup/i.test(text), 'must deduplicate event IDs').toBeTruthy();
  expect(/reconcil/i.test(text), 'uncertain state must be reconciled').toBeTruthy();
});

test('owned-core: shared 24h deadline covers open PRs; merge-ready distinct from merged', () => {
  const text = skill('axstack-watch');
  expect(/24h|24-hour|24 hour/i.test(text), 'must state the 24h default deadline').toBeTruthy();
  expect(/open PR/i.test(text), 'deadline must explicitly cover open PRs').toBeTruthy();
  expect(
    /no silent renewal|never.*renew/i.test(text),
    'must forbid silent renewals',
  ).toBeTruthy();
  expect(
    /merge-ready.*(distinct|not|observed)|observed state/i.test(text),
    'merge-ready must be distinct from merged',
  ).toBeTruthy();
  expect(
    /human.*merg|merg.*human/i.test(text),
    'user-merge exclusions must be stated',
  ).toBeTruthy();
});

test('owned-core: watch updates report milestones and the next actionable wake', () => {
  const text = skill('axstack-watch');
  expect(text).toMatch(/user-facing update[^.]*current milestone/i);
  expect(text).toMatch(/next wake or condition/i);
  expect(text).toMatch(/ETA[^.]*forge/i);
  expect(text).toMatch(/healthy unchanged observation[^.]*no (?:user-facing )?(?:update|message)/i);
  expect(text).toMatch(/never poll/i);
});

test('owned-core: owned skills stay compact references, no daemon or programmatic gate', () => {
  for (const name of ['axstack-review', 'axstack-watch']) {
    const text = skill(name);
    expect(
      /(?:create|build|introduce|ship|run)\s+(?:a\s+|new\s+)?daemon/i.test(text),
      `${name}: must not introduce a daemon`,
    ).toBe(false);
    expect(/state machine/i.test(text), `${name}: must not introduce a state machine`).toBe(false);
    expect(
      /programmatic gate|decision engine/i.test(text),
      `${name}: must not introduce a programmatic gate/engine`,
    ).toBe(false);
  }
  const autopilot = readFileSync(join(skillsDir, 'axstack', 'references', 'autopilot.md'), 'utf8');
  expect(/(?:create|build|introduce|ship|run)\s+(?:a\s+|new\s+)?daemon/i.test(autopilot)).toBe(false);
  expect(/state machine|programmatic gate|decision engine/i.test(autopilot)).toBe(false);
});

test('owned-core: no preset exposes retired reviewer role IDs', () => {
  for (const preset of ['mixed', 'codex-only', 'claude-only']) {
    const data = JSON.parse(readFileSync(join(root, `profiles/presets/${preset}.json`), 'utf8'));
    expect(data.roles.some(({ id }) => /reviewer-(?:opus|sol)/.test(id))).toBe(false);
  }
});

test('owned-core: review separates mode-specific completeness from verdict; binds commit parameter', () => {
  const text = skill('axstack-review');
  expect(
    /complete[\s\S]*evidence/i.test(text) && /REQUEST_CHANGES/i.test(text),
    'complete mode-required evidence with validated defects must permit REQUEST_CHANGES',
  ).toBeTruthy();
  expect(
    /INCOMPLETE/i.test(text) && /never.*fabricat|no.*fabricat/i.test(text),
    'incomplete/stale review must never fabricate a verdict',
  ).toBeTruthy();
  expect(
    /urgent hold[\s\S]{0,400}not.*block.*report|report[\s\S]{0,200}validated risk/i.test(text),
    'urgent holds must not block reporting validated risk',
  ).toBeTruthy();
  expect(
    /commit parameter|commitSha/i.test(text),
    'submission must bind the actual GitHub commit parameter, not SHA text alone',
  ).toBeTruthy();
  expect(
    /internal verdict/i.test(text),
    'report-only must permit an internal verdict with no external writes',
  ).toBeTruthy();
});

test('owned-core: standalone review/watch materialize axstack-owner; workers never recurse', () => {
  const lifecycle = readFileSync(join(skillsDir, 'axstack/references/lifecycle.md'), 'utf8').replace(/\s+/g, ' ');
  checkRule(sentences(lifecycle).join('. '), (text) => requires(text,
    /dispatch/i, /useful independent ready work/i, /before waiting/i),
  'Dispatch useful independent ready work before waiting.',
  [[/before waiting/i, 'after waiting'], [/dispatch/i, 'skip']]);
  expect(requires(lifecycle, /fanout/i, /dependency- and capacity-driven/i, /host\/spending limits/i)).toBe(true);
  expect(lifecycle).toMatch(/(?:no|without) redundant workers/i);
  for (const name of ['axstack-review', 'axstack-watch']) {
    const text = skill(name);
    expect(text.includes('axstack-owner'), `${name}: must name axstack-owner materialization`).toBeTruthy();
    expect(
      /only[\s\S]*owner[\s\S]*launch/i.test(text),
      `${name}: only the owner launches writer/reviewers`,
    ).toBeTruthy();
    expect(
      /no.*recursive|never.*recursive/is.test(text),
      `${name}: workers must launch no recursive teams`,
    ).toBeTruthy();
  }
  const watch = skill('axstack-watch');
  expect(
    /watcher.*never.*writ|never.*writer/i.test(watch),
    'adoption watcher itself must never be the writer',
  ).toBeTruthy();
  expect(
    /competing coordinator|no.*compet/i.test(watch),
    'current chat must avoid a competing coordinator',
  ).toBeTruthy();
});

test('owned-core: observation-only dominates every repair path; adoption verifies authority', () => {
  const text = skill('axstack-watch');
  expect(
    /dominat|every repair path/i.test(text),
    'observation-only restriction must dominate every repair path',
  ).toBeTruthy();
  expect(
    /writable ownership|maintenance authority/i.test(text),
    'adoption must verify writable ownership and user maintenance authority',
  ).toBeTruthy();
  expect(
    /peer mode[\s\S]{0,200}never/i.test(text),
    'peer mode must never repair',
  ).toBeTruthy();
});

test('owned-core: publication keys reply bodies to feedback IDs with freshness checks', () => {
  const text = skill('axstack-watch');
  expect(/feedback IDs/i.test(text), 'reply bodies must key to feedback IDs').toBeTruthy();
  expect(/expected-old/i.test(text), 'history rewrite needs expected-old SHA').toBeTruthy();
  expect(
    /body identity/i.test(text),
    'publication must verify reply body identity',
  ).toBeTruthy();
  expect(
    /remain blocked|stays blocked|stay blocked/i.test(text),
    'ambiguous send outcome must remain blocked',
  ).toBeTruthy();
});

test('owned-core: lifecycle carries roster, idle-complete protocol, and audit hook', () => {
  const text = readFileSync(join(skillsDir, 'axstack', 'references', 'lifecycle.md'), 'utf8');
  expect(/roster/i.test(text), 'lifecycle must include a compact roster').toBeTruthy();
  expect(/archive|retain/i.test(text), 'lifecycle must define idle-complete archive/retain').toBeTruthy();
  expect(/audit/i.test(text), 'lifecycle must define the end-of-run audit hook').toBeTruthy();
});

test('owned-core: driver waits, status routing, and close-out order are explicit', () => {
  const routing = readFileSync(join(skillsDir, 'axstack', 'references', 'routing.md'), 'utf8');
  const lifecycle = readFileSync(join(skillsDir, 'axstack', 'references', 'lifecycle.md'), 'utf8').replace(/\s+/g, ' ');
  const watch = skill('axstack-watch');

  expect(
    /End a driver turn[^.]*unsettled launched thread[^.]*bound run watch is armed/i.test(lifecycle),
    'an unsettled launched thread must keep its bound run watch armed',
  ).toBeTruthy();
  expect(lifecycle).toMatch(/Healthy unchanged passes are silent/i);
  expect(routing).toMatch(/status question[^.]*own open PR or stack[^.]*axstack-watch[^.]*observation-only/i);
  expect(routing).toMatch(/user request[^.]*watch[^.]*babysit[^.]*maintain[^.]*address[^.]*patch[^.]*fix[^.]*authorized maintenance[^.]*by default/i);
  expect(watch).toMatch(/one accountable owner/i);
  expect(watch).toMatch(/Start no automation for a read-only check/i);
  expect(lifecycle).toMatch(/explicitly invoked phase[^.]*configured roles through T3[^.]*lifecycle close-out/i);
  checkRule(lifecycle.replace(/`/g, ''), (text) => requires(text,
    /merge-ready requires/i, /applicable review receipt/i, /current diligence evidence/i,
    /exact head and base/i, /Scope: PASS/i, /eligible small non-risk-path/i,
    /otherwise separate diligence PASS/i),
  'Merge-ready requires applicable review receipts and current diligence evidence at the exact head and base: Scope: PASS for eligible small non-risk-path work, otherwise separate diligence PASS.',
  [[/otherwise separate diligence PASS/i, 'otherwise no diligence']]);

  const closeOut = lifecycle.slice(lifecycle.indexOf('## Close-out'));
  const closeOutOrder = [
    'forge state',
    'settle every T3 worker run and archive eligible threads',
    'user interventions',
    'deviations from plan',
    'repairs',
    'axstack-auditor',
    'release merged run worktrees and branches',
    'close selected external-tracker tickets',
    '`Archived`',
  ].map((phrase) => closeOut.indexOf(phrase));
  expect(closeOutOrder.every((position) => position >= 0), 'close-out must contain every ordered step').toBeTruthy();
  expect(
    closeOutOrder.every((position, index) => index === 0 || closeOutOrder[index - 1] < position),
    'close-out steps must follow forge state, settlement, counts, conditional audit, cleanup, then archive',
  ).toBeTruthy();
});

test('owned-core: align and spec use both configured advisers; auditor role exists', () => {
  for (const name of ['axstack-align', 'axstack-spec']) {
    const text = skill(name);
    for (const adviser of ['axstack-advisor-codex', 'axstack-advisor-claude']) {
      expect(text.includes(adviser), `${name}: must involve ${adviser}`).toBeTruthy();
    }
    expect(text).toMatch(/same bounded (?:evidence and question|question and evidence)/i);
    expect(text).toMatch(/independent/i);
    expect(text).toMatch(/disagree/i);
    expect(text).toMatch(/unchanged[^.]*receipt|receipt[^.]*unchanged/i);
  }
  for (const preset of ['mixed', 'codex-only', 'claude-only']) {
    const data = JSON.parse(readFileSync(join(root, `profiles/presets/${preset}.json`), 'utf8'));
    const auditor = data.roles.find(({ id }) => id === 'axstack-auditor');
    expect(auditor, `${preset}: missing axstack-auditor`).toBeTruthy();
    expect(auditor.notes).toMatch(/readonly|read-only/i);
  }
});

test('owned-core: docs cover owned skills and role presets without upstream claims', () => {
  const workflows = readFileSync(join(root, 'docs', 'workflows.md'), 'utf8');
  for (const name of ['axstack-review', 'axstack-watch', 'axstack-research', 'axstack-explain', 'axstack-improve', 't3-runtime.md']) {
    expect(workflows.includes(name), `docs/workflows.md must reference ${name}`).toBeTruthy();
  }
  expect(/retir/i.test(workflows), 'workflows doc must note retiring skills reimplements nothing').toBeTruthy();
  for (const preset of ['mixed', 'codex-only', 'claude-only']) {
    expect(workflows.includes(preset), `docs/workflows.md must name ${preset}`).toBeTruthy();
  }
  expect(workflows).toMatch(/axstack-reviewer-primary/);
  expect(workflows).toMatch(/axstack-reviewer-peer/);
  expect(workflows).toMatch(/active runs?[^.]*snapshot/i);
  expect(workflows).toMatch(/structural checks[^.]*not[^.]*agent behavior/i);
  const install = readFileSync(join(root, 'docs', 'installation.md'), 'utf8');
  expect(/Model presets|role presets/i.test(install), 'installation doc must document role presets').toBeTruthy();
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  expect(readme.includes('axstack-review'), 'README must reference axstack-review').toBeTruthy();
  expect(readme.includes('axstack-watch'), 'README must reference axstack-watch').toBeTruthy();
  expect(readme).toMatch(/profiles\/presets\/mixed\.json/);
  expect(readme).not.toMatch(/profiles\/paseo\.json/);
  expect(readme).toContain('docs/workflows.md');
  expect(readme).toContain('docs/installation.md');
  const spec = readFileSync(join(root, 'docs', 'specs', 'v1.md'), 'utf8');
  expect(spec).toMatch(/axstack-explain/);
  expect(spec).toMatch(/project documentation/i);
});

test('owned-core: docs and readme document harnesses and T3 dispatch', () => {
  const install = readFileSync(join(root, 'docs', 'installation.md'), 'utf8');
  expect(install).toMatch(/\|\s*Antigravity IDE \/ `agy` CLI\s*\|\s*`~\/\.gemini\/config\/skills`\s*\|\s*documented upstream\s*\|/);
  expect(install).toMatch(/\|\s*OpenCode\s*\|\s*`~\/\.config\/opencode\/skills`\s*\|\s*documented upstream\s*\|/);
  expect(install.replace(/\s+/g, ' ')).toContain('It forbids harness-native subagent tools.');

  const workflows = readFileSync(join(root, 'docs', 'workflows.md'), 'utf8').replace(/\s+/g, ' ');
  expect(workflows).toContain('All subagent, delegated-worker, reviewer, and cross-harness work uses T3 orchestration through the `t3-code` MCP.');
  expect(workflows).toContain('Do not use harness-native subagent tools.');

  const readme = readFileSync(join(root, 'README.md'), 'utf8').replace(/\s+/g, ' ');
  expect(readme).toContain('Delegation uses visible T3 orchestration via the `t3-code` MCP; harness-native subagent tools are forbidden.');
});

// D12: the checkpoint is a revision-bound approval surface, not a new store.
// Each rule swaps its owning checkpoint sentence or passage in
// memory for removal, counterexamples and differently worded equivalents.
// Link text never counts as a format mention; each link becomes its target token.
const tokens = (text) => text.replace(/\[[^\]]+\]\(([^)]+)\)/g, '<$1>');
const checkpoint = () => tokens(skill('axstack-spec').split('4. **')[1]?.split('5. **')[0] ?? '').replace(/\s+/g, ' ').trim();
const rawSentences = (text) => text.split(/(?<=[.!?;])\s+/);
const links = (text) => text.replace('[Explain]', '[Explain](../axstack-explain/SKILL.md)')
  .replace('[Inline pages]', '[Inline pages](../axstack-explain/references/inline-pages.md)');

function probeRule(owns, inversions, equivalents) {
  const text = checkpoint();
  const owners = (source) => rawSentences(source).filter((sentence) => owns(sentence));
  const [target] = owners(text);
  expect(target, 'missing instruction').toBeDefined();
  const swap = (replacement) => text.replace(target, () => replacement);
  expect(owners(swap('')), 'removal').toHaveLength(0);
  for (const inversion of inversions) expect(owners(swap(inversion)), `inversion: ${inversion}`).toHaveLength(0);
  for (const equivalent of equivalents) expect(owners(swap(equivalent)).length, `equivalent: ${equivalent}`).toBeGreaterThan(0);
}

// Outcome model: each format claim in the owning passage applies always, only
// on a request, or only without one. "if/when/on/only on" gate it on the
// request; "unless/except/without" (or a negated condition) apply it without
// the request; "Otherwise F" takes the opposite of the prior sentence's
// condition. A condition opening a clause binds forward, any other binds
// backward. "that page" refers back and makes no new claim.
const denied = /\b(?:no|not|never|skip|avoid\w*|optional(?:ly)?|may)\b/i;
const formats = [['chat', /\bchat\b|\bMarkdown\b|\bMermaid\b/gi], ['page', /\b(?:inline|visual) (?:T3 )?pages?\b/gi]];
const anaphora = /\b(?:that|this) (?:T3 )?pages?\b/gi;
const keys = 'only (?:on|if|when)|except (?:on|if|when)|if|when|on|by|upon|unless|without';
// A condition starts at the keyword nearest its request word and ends at the request's object.
const condition = new RegExp(String.raw`\b(?:${keys})\b(?:(?!\b(?:${keys})\b)[^,;.])*?\b(?:requests?|requested|asks?|asked)\b`
  + String.raw`(?:\s+(?:for\s+)?(?:an?\s+)?(?:visual|it)\b)?`, 'gi');
const negative = /^(?:unless|except|without)\b/i;
const complement = /^(?:otherwise|else|in (?:all )?other cases)\b/i;
// Only the user may make the explicit visual request that opens a page.
const userRequest = (text) => /\bexplicit(?:ly)?\b/i.test(text) && /\bvisual\b/i.test(text)
  && !/\b(?:driver|agent|author|reviewer|worker|assistant|model|system)\b/i.test(text);
const marksIn = (unit, patterns) => patterns.flatMap(([kind, pattern]) => [...unit.matchAll(pattern)]
  .map((m) => ({ kind, at: m.index, end: m.index + m[0].length }))).sort((a, b) => a.at - b.at);
function outcomes(units) {
  const status = [];
  let previous = [];
  for (const unit of units) {
    const conditions = [...unit.matchAll(condition)];
    const inside = (at) => conditions.some((c) => at >= c.index && at < c.index + c[0].length);
    const marks = marksIn(unit, formats).filter((m) => !inside(m.at));
    const before = (at) => marks.filter((m) => m.at < at).at(-1)?.kind;
    const after = (at) => marks.find((m) => m.at > at)?.kind;
    const opens = (at) => /(?:^|[,;:]|\band)\s*$/i.test(unit.slice(0, at)) && after(at);
    const own = conditions.map((c) => ({ kind: opens(c.index) ? after(c.index) : before(c.index), text: c[0],
      when: negative.test(c[0]) !== denied.test(c[0].replace(negative, '')) ? 'without' : 'request' }));
    for (const m of unit.matchAll(/\bby default\b|\bdefaults? to\b/gi)) {
      own.push({ kind: /^by/i.test(m[0]) ? before(m.index) ?? after(m.index) : after(m.index) ?? before(m.index), when: 'always' });
    }
    const prior = previous.at(-1);
    if (complement.test(unit.trim()) && marks[0]) {
      own.push({ kind: marks[0].kind, text: prior?.text ?? '', when: prior?.when === 'request' ? 'without' : 'request' });
    }
    for (const { kind } of marks) if (!own.some((claim) => claim.kind === kind)) own.push({ kind, when: 'always' });
    status.push(...own);
    previous = own.filter(({ when }) => when !== 'always');
  }
  const kinds = (when) => new Set(status.filter((claim) => when.includes(claim.when)).map(({ kind }) => kind));
  const requested = kinds(['request']);
  return { status, requested, without: kinds(['always', 'without']), with: requested.size ? requested : kinds(['always']) };
}
// Closed vocabulary: after removing the declared phrases, no content word may
// remain, so an undeclared word (image, whenever, any) fails closed.
const functionWords = /\b(?:a|an|the|as|in|to|of|for|with|under|on|by|if|when|is|are|do|does|and|that|this|its|their|it)\b/gi;
const specVocabulary = [/\bT3\b|\bthread\b|\bwithin\b|\bdriver\b/gi, /\b(?:spec )?readback\b/gi,
  /\b(?:deliver|answer|present|give|put|render|show|use|get|receive|create|make|produce|add|follow|see|stay|switch)\w*\b/gi,
  /\bchat\b|\bMarkdown\b|\bprose\b/gi, /\b(?:native )?Mermaid(?: (?:fences?|diagrams?|blocks?))?/gi,
  /\b(?:when|if|where) (?:helpful|useful)\b/gi, /\b(?:inline|that|this) (?:T3 )?pages?\b/gi,
  /\bonly\b|\bexplicit(?:ly)?\b|\bvisual\b|\brequests?\b|\basks?\b|\buser\b|\botherwise\b|\bunless\b/gi];
const closedSpec = (text) => !/\w/.test(specVocabulary
  .reduce((rest, phrase) => rest.replace(phrase, ' '), text.replace(/<[^>]+>/g, ' ')).replace(functionWords, ' '));
// Each page-check link sits in a sentence whose nearest format mention is the page.
const linksOnPage = (units) => ['../axstack-explain/SKILL.md', '../axstack-explain/references/inline-pages.md']
  .every((target) => units.some((sentence) => {
    const at = sentence.indexOf(`<${target}>`);
    const end = at + target.length + 2;
    const marks = marksIn(sentence, [...formats, ['page', anaphora]]);
    const gap = (m) => (m.end <= at ? at - m.end : m.at - end);
    return at >= 0 && marks.length > 0 && marks.reduce((best, m) => (gap(m) < gap(best) ? m : best)).kind === 'page';
  }));
// Ownership: the readback passage is its first spec-readback format sentence
// plus every following sentence that names the readback or attaches as a
// continuation (a fallback, or a conditional or imperative format claim). The
// whole passage is judged, so a contradicting fallback cannot be left out.
const claimsFormat = (unit) => formats.some(([, pattern]) => new RegExp(pattern.source, 'i').test(unit)) || /<[^>]+>/.test(unit);
const readbackSentence = (unit) => /spec readback/i.test(unit) && claimsFormat(unit);
const continues = (unit) => complement.test(unit.trim())
  || (/^(?:use|render|follow|see|present|show|give|switch|stay|add|put|get|if|when|unless|only)\b/i.test(unit.trim())
    && !/\b(?:readback|revision|approval)\b/i.test(unit) && claimsFormat(unit));
function readbackPassage(text) {
  const units = rawSentences(text);
  const first = units.findIndex(readbackSentence);
  if (first < 0) return null;
  let end = first + 1;
  while (end < units.length && (readbackSentence(units[end]) || continues(units[end]))) end += 1;
  return units.slice(end).some(readbackSentence) ? null : units.slice(first, end);
}
function probePassage(owns, inversions, equivalents) {
  const accepts = (source) => {
    const passage = readbackPassage(source);
    return Boolean(passage) && owns(passage);
  };
  const text = checkpoint();
  const passage = readbackPassage(text);
  expect(passage, 'one passage owns the readback').not.toBeNull();
  expect(owns(passage), 'missing instruction').toBe(true);
  const swap = (replacement) => text.replace(passage.join(' '), () => tokens(replacement));
  expect(accepts(swap('')), 'removal').toBe(false);
  for (const inversion of inversions) expect(accepts(swap(inversion)), `inversion: ${inversion}`).toBe(false);
  for (const equivalent of equivalents) expect(accepts(swap(equivalent)), `equivalent: ${equivalent}`).toBe(true);
}

// Reviewer probes from PR #789 reviews r1-r4 and the step-back advice.
const specSentence = links('In a T3 thread, the driver presents the spec readback as Markdown in chat, adding native Mermaid fences when helpful, and uses an inline page under [Explain] and [Inline pages] only on explicit visual request.');
const chatFirst = links('In T3, the driver puts the spec readback in chat as Markdown and adds a Mermaid diagram when useful. Use an inline page only if the user explicitly asks for a visual, following [Explain] and [Inline pages].');
const pageFirst = links('In a T3 thread, the driver presents the spec readback as an inline page under [Explain] and [Inline pages] by default, using Markdown with Mermaid in chat only on explicit visual request.');
const nextSentenceLinks = links('In T3, the driver presents the spec readback as Markdown in chat and adds native Mermaid fences when helpful. If the user explicitly requests a visual, use an inline page for the spec readback. Follow [Explain] and [Inline pages] for that page.');
const gateFirst = links('In a T3 thread, if the user explicitly requests a visual, the driver renders the spec readback as an inline page under [Explain] and [Inline pages]. Otherwise the readback stays in chat as Markdown with Mermaid when helpful.');
const chatUnlessVisual = links('In a T3 thread, the driver presents the spec readback as Markdown in chat with native Mermaid fences when helpful unless the user explicitly asks for a visual. Use an inline page under [Explain] and [Inline pages] only on that explicit visual request.');
const chatOpening = 'In a T3 thread, the driver presents the spec readback as Markdown in chat, adding native Mermaid fences when helpful.';
// A valid page branch followed by a fallback that also uses the page.
const pageFallback = links('If the user explicitly requests a visual, use an inline page under [Explain] and [Inline pages] for the spec readback. Otherwise use an inline page.');

test('owned-core: T3 spec checkpoint presents the readback in chat as Markdown and Mermaid', () => {
  const anchors = [/\bT3\b/, /driver/i, /spec readback/i, /\bchat\b/i, /Markdown/i, /Mermaid/i, /\b(?:when|if|where) (?:helpful|useful)\b/i];
  probePassage((passage) => {
    const text = passage.join(' ');
    const outcome = outcomes(passage);
    return !denied.test(text) && anchors.every((anchor) => anchor.test(text)) && outcome.without.has('chat')
      && !outcome.without.has('page') && !outcome.requested.has('chat') && closedSpec(text);
  },
    [pageFirst, specSentence.replace('adding native Mermaid fences', 'adding an embedded Mermaid image'),
      specSentence.replace('adding native Mermaid fences', 'adding an image of the Mermaid diagram'),
      'In a T3 thread, the driver never presents the spec readback in chat as Markdown with Mermaid when helpful.',
      'In a T3 thread, the driver presents the spec readback in chat as Markdown with Mermaid when helpful only on request, otherwise as an inline page by default.',
      `${chatOpening} ${pageFallback}`],
    [chatFirst, nextSentenceLinks, gateFirst, chatUnlessVisual,
      'Within a T3 thread the driver gives the spec readback as Markdown in chat and adds native Mermaid fences if helpful.']);
});

test('owned-core: T3 spec readback uses an Explain inline page only on an explicit visual request', () => {
  // With the user's explicit visual request: the page only. Without it: never the page.
  // The page branch, or its follow-on about "that page", owns both page-check links.
  probePassage((passage) => {
    const text = passage.join(' ');
    const outcome = outcomes(passage);
    return !denied.test(text) && outcome.with.size === 1 && outcome.with.has('page') && !outcome.without.has('page')
      && outcome.status.filter(({ when }) => when === 'request').every(({ text: gate }) => userRequest(gate))
      && linksOnPage(passage) && closedSpec(text);
  },
    [pageFirst, specSentence.replace('only on explicit visual request.', 'only on explicit visual request or whenever the driver prefers.'),
      specSentence.replace('only on explicit visual request.', 'on any visual request.'),
      specSentence.replace('only on explicit visual request.', 'only if the driver explicitly requests a visual.'),
      `${chatOpening} ${pageFallback}`,
      links('In a T3 thread, the driver presents the spec readback as Markdown in chat under [Explain] and [Inline pages], adding native Mermaid fences when helpful, and uses an inline page only on explicit visual request.'),
      links('In a T3 thread, the driver presents the spec readback in chat as Markdown with Mermaid when helpful, using an inline page only on explicit visual request. See [Explain] and [Inline pages].'),
      links('In a T3 thread, the driver presents the spec readback in chat as Markdown with Mermaid when helpful, using an inline page under [Explain] and [Inline pages] by default.'),
      `${chatOpening} ${links('Unless the user explicitly requests a visual, use an inline page under [Explain] and [Inline pages] for the spec readback.')}`,
      `${chatOpening} ${links('If the user does not explicitly request a visual, use an inline page under [Explain] and [Inline pages].')}`,
      links('In a T3 thread, the driver presents the spec readback as Markdown in chat, adding native Mermaid fences when helpful, and uses an inline page under [Explain] and [Inline pages] except when the user explicitly requests a visual.'),
      nextSentenceLinks.replace('../axstack-explain/references/inline-pages.md', '../axstack-explain/references/visual-qa.md'),
      nextSentenceLinks.replace(links('Follow [Explain] and [Inline pages]'), links('Follow [Explain]'))],
    [chatFirst, nextSentenceLinks, gateFirst, chatUnlessVisual]);
});

test('owned-core: spec readback displays the exact authoritative revision identity', () => {
  const concepts = [/readback/i, /\b(?:show|display|include|list|present)/i, /revision ID/i, /SHA-256/i, /store path/i];
  const hidden = /\b(?:private|hid(?:e|es|den|ing)|omit\w*|withh[eo]ld\w*|redact\w*|conceal\w*|internal)\b/i;
  probeRule((sentence) => !denied.test(sentence) && !hidden.test(sentence) && concepts.every((concept) => concept.test(sentence)),
    ['The readback shows the revision ID and SHA-256, with the store path kept private.',
      'The readback hides the revision ID, SHA-256, and store path.'],
    ['Include the revision ID, SHA-256, and store path in the readback.',
      'Display the revision ID, the SHA-256 and the store path in the readback.']);
});

test('owned-core: spec approval binds to the revision rather than the readback', () => {
  // Approval names the revision alone; a qualified "not to the readback alone" fails.
  const revision = '(?:that|the (?:identified|presented|exact|named)) revision';
  const binds = new RegExp(String.raw`\bapprov\w* binds? (?:only )?to ${revision},? not to the readback[.;]?$`, 'i');
  const only = /\bonly (?:the |that )?(?:(?:identified|presented|exact|named) )?revision (?:can|may|is to) be approved\b/i;
  probeRule((sentence) => binds.test(sentence) || (only.test(sentence) && !/readback/i.test(sentence)),
    ['Approval binds to that revision, not to the readback alone.', 'Approval binds to that revision and to the readback.',
      'Approval binds to the readback, not to that revision.'],
    ['Only the identified revision can be approved. The readback is for presentation.',
      'Approval binds to the presented revision, not to the readback.']);
});
