import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { publicDocPaths, docLinkIssues } from './public-docs.js';
import { checkRule, requires, sentences } from './prose-contract.js';

const guardedDriverLaunches = (text) => sentences(text)
  .filter((sentence) => /top.level drivers?/i.test(sentence))
  .every((sentence) => requires(sentence, /explicit user request/i, /only|requires?/i)
    && !/without|unless|even without/i.test(sentence));

const root = `${import.meta.dir}/../..`;

function fixture(check) {
  const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/docs-links-`);
  const put = (path, text) => {
    mkdirSync(new URL('.', `file://${dir}/${path}`).pathname, { recursive: true });
    writeFileSync(`${dir}/${path}`, text);
  };
  try { check(dir, put); } finally { rmSync(dir, { recursive: true }); }
}

test('public documentation relative links and heading anchors resolve', () => {
  expect(docLinkIssues(root)).toEqual([]);
});

test('maintainer verification runs both CI gates and holds either failure', () => {
  const recipe = readFileSync(`${root}/.agents/skills/verify-axstack/SKILL.md`, 'utf8');
  const block = recipe.match(/### CI lint and typecheck\n[\s\S]*?```bash\n([\s\S]*?)```/)?.[1] ?? '';
  fixture((dir, put) => {
    put('node_modules/.bin/biome', '');
    chmodSync(`${dir}/node_modules/.bin/biome`, 0o700);
    put('node_modules/typescript/bin/tsc', '');
    put('bin/bun', '#!/bin/sh\ncase "$*" in\n"run lint") echo lint; exit "$LINT_EXIT";;\n' +
      '"run typecheck") echo typecheck; exit "$TYPECHECK_EXIT";;\n*) exit 97;;\nesac\n');
    chmodSync(`${dir}/bin/bun`, 0o700);
    for (const [lint, typecheck] of [[0, 0], [5, 0], [0, 6]]) {
      put('ci-lint.log', '');
      put('ci-typecheck.log', '');
      const result = Bun.spawnSync(['/bin/bash', '-e', '-c', `doctor() { :; }\n${block}`], {
        cwd: dir, stdout: 'pipe', stderr: 'pipe',
        env: { PATH: `${dir}/bin:/usr/bin:/bin`, REPO: dir, EVIDENCE: dir,
          LINT_EXIT: String(lint), TYPECHECK_EXIT: String(typecheck) },
      });
      expect(result.exitCode).toBe(lint || typecheck ? 1 : 0);
      expect(readFileSync(`${dir}/ci-lint.log`, 'utf8')).toBe('lint\n');
      expect(readFileSync(`${dir}/ci-typecheck.log`, 'utf8')).toBe('typecheck\n');
    }
  });
});

test('public doc discovery includes new pages and excludes historical baselines', () => {
  fixture((dir, put) => {
    put('README.md', '# Start');
    put('docs/new-page.md', '# Guide');
    put('docs/specs/old.md', '[broken](gone.md)');
    put('docs/plans/old.md', '[broken](gone.md)');
    put('docs/notes.txt', '[broken](gone.md)');
    expect(publicDocPaths(dir)).toEqual(['README.md', 'docs/new-page.md']);
    expect(docLinkIssues(dir)).toEqual([]);
  });
});

test('link guard catches broken files and anchors on newly discovered pages', () => {
  fixture((dir, put) => {
    put('README.md', '[guide](docs/new-page.md#first-task)');
    put('docs/new-page.md', '# First task\n[home](../README.md#start)\n[missing](gone.md)');
    expect(docLinkIssues(dir)).toEqual([
      'docs/new-page.md: missing ../README.md#start',
      'docs/new-page.md: missing gone.md',
    ]);
    put('README.md', '# Start\n[guide](docs/new-page.md#gone)');
    put('docs/new-page.md', '# First task');
    expect(docLinkIssues(dir)).toEqual(['README.md: missing docs/new-page.md#gone']);
    put('README.md', '# Start\n[guide](docs/new-page.md#first-task)');
    expect(docLinkIssues(dir)).toEqual([]);
  });
});

test('link guard resolves references, encoded paths, duplicate headings, and explicit anchors', () => {
  fixture((dir, put) => {
    put('README.md', `# Start
[guide][task]
[second](docs/guide%20page.md#first-task-1 "Next")
[section](docs/guide%20page.md#details)
[explicit](docs/guide%20page.md#custom)
[task]: <docs/guide%20page.md#first-task>
`);
    put('docs/guide page.md', '# First `task`\n# First task\nDetails\n-------\n<a id="custom"></a>');
    expect(docLinkIssues(dir)).toEqual([]);
    put('docs/guide page.md', '# Changed\n');
    expect(docLinkIssues(dir)).toHaveLength(4);
  });
});

test('link guard ignores examples in code and external URLs', () => {
  fixture((dir, put) => {
    put('README.md', '# Start\n```md\n[example](gone.md)\n```\n`[example](gone.md)`\n[web](https://example.invalid/page#missing)\n[mail](mailto:user@example.invalid)');
    expect(docLinkIssues(dir)).toEqual([]);
  });
});

test('workflow editing surfaces include all public documentation pages', () => {
  const concepts = [/keep/i, /workflow surfaces/i, /docs\/\*\.md/i];
  checkRule(readFileSync(`${root}/AGENTS.md`, 'utf8').replace(/\s+/g, ' '), (text) => requires(text, ...concepts),
    'Keep workflow surfaces in skills, profiles, tests/workflows, docs/*.md, and README.md.',
    [[/Keep/i, 'Exclude']], concepts);
});


test('an unmatched inline-code delimiter cannot hide later document links', () => {
  fixture((dir, put) => {
    put('README.md', '# Start\nAn unmatched ` delimiter\n[missing](gone.md)\n`valid example`');
    expect(docLinkIssues(dir)).toEqual(['README.md: missing gone.md']);
    put('README.md', '# Start\n``[example](gone.md)``\n[missing](gone.md)');
    expect(docLinkIssues(dir)).toEqual(['README.md: missing gone.md']);
  });
});


test('package recipe requires every entry point and both current publication references', () => {
  const recipe = readFileSync(`${root}/.agents/skills/verify-axstack/features/package.md`, 'utf8');
  const assertions = recipe.match(/cmp "\$EVIDENCE\/archives-before.txt" "\$EVIDENCE\/archives-after.txt"\n([\s\S]*?)\nif (?:rg|grep)/)?.[1];
  expect(assertions).toBeTruthy();
  const members = ['skills/axstack-align/SKILL.md',
    'skills/axstack-audit/SKILL.md',
    'skills/axstack-audit/references/record.md',
    'skills/axstack-improve/SKILL.md',
    'skills/axstack/references/contracts.md',
    'skills/axstack/references/parallel-first.md',
    'skills/axstack/references/lifecycle.md',
    'skills/axstack/references/role-roster.md',
    'skills/axstack/references/t3-runtime.md',
    'skills/axstack/references/ui-verification.md',
    'skills/axstack-brainstorm/SKILL.md',
    'skills/axstack-brainstorm/references/arena.md', 'bin/axstack.js', 'skills/axstack/scripts/dispatch-plan.js',
    'skills/axstack/scripts/dispatch.js',
    'skills/axstack/scripts/hooks-check.js',
    'skills/axstack/scripts/mermaid-check.js', 'skills/axstack/scripts/mermaid-export.js',
    'skills/axstack/scripts/mermaid-figure.js', 'skills/axstack-explain/assets/diagram-viewer.css',
    'skills/axstack-explain/assets/diagram-viewer.js',
    'skills/axstack/assets/mermaid-export.js', 'skills/axstack/vendor/mermaid/mermaid.min.js',
    'skills/axstack/vendor/mermaid/LICENSE', 'skills/axstack/vendor/mermaid/ELK-LICENSE',
    'skills/axstack/vendor/mermaid/THIRD-PARTY-NOTICES', 'skills/axstack/vendor/mermaid/PROVENANCE.md',
    'skills/axstack/scripts/fleet-route.js', 'skills/axstack/scripts/fleet-config.js',
    'skills/axstack/scripts/fleet-facts.js', 'skills/axstack/scripts/fleet-scope.js',
    'skills/axstack/references/local-artifacts.md', 'skills/axstack/references/fleet-route-schema.md',
    'skills/axstack/scripts/fleet-route-cli.js', 'skills/axstack/scripts/fleet-dispatch.js',
    'skills/axstack/scripts/fleet-proc.js', 'skills/axstack/scripts/fleet-sample.js',
    'skills/axstack/scripts/fleet-sample-cli.js', 'skills/axstack/scripts/fleet-sample-io.js',
    'skills/axstack/scripts/fleet-sample-manifest.js',
    'skills/axstack/scripts/fleet-inventory.js', 'skills/axstack/scripts/fleet-destination.js',
    'skills/axstack/scripts/fleet-receipt.js', 'skills/axstack/references/fleet-dispatch.md',
    'skills/axstack/references/fleet-verification.md',
    'skills/axstack-spec/references/format.md',
    'skills/axstack/scripts/design-matrix.js', 'skills/axstack/references/axiomatic-design.md',
    'skills/axstack-spec/SKILL.md', 'skills/axstack-tickets/SKILL.md', 'skills/axstack-implement/SKILL.md',
    'profiles/presets/mixed.json', 'skills/axstack/references/candidate-publication.md',
    'skills/axstack/references/preview.md', 'skills/axstack/references/pr-chain.md',
    'skills/axstack/scripts/single-server.js',
    'skills/axstack/scripts/sync-default.js', 'skills/axstack/scripts/hub-usage.js',
    'skills/axstack/scripts/quota.js', 'skills/axstack/scripts/quota-pace.js',
    'skills/axstack/scripts/quota-pick.js', 'skills/axstack/scripts/quota-cache.js',
    'skills/axstack/scripts/agy-usage.js', 'skills/axstack/scripts/quota-rebalance.js',
    'skills/axstack/scripts/quota-sources.js', 'bin/axstack-quota.js',
    'skills/axstack/scripts/default-settings.js', 'skills/axstack/scripts/hub-secret.js',
    'skills/axstack/references/thread-title-instructions.txt',
    'skills/axstack/systemd/axstack-default-sync.service', 'skills/axstack/systemd/axstack-default-sync.timer',
    'skills/axstack/systemd/axstack-single-server.service', 'skills/axstack/systemd/axstack-single-server.timer',
    'skills/axstack-publish/SKILL.md',
    'skills/axstack-publish/references/review-briefs.md', 'skills/axstack/scripts/ledger-reconcile.js',
    'skills/axstack/scripts/wait-record.js',
    'skills/axstack-explain/references/design.md',
    'skills/axstack-explain/references/neon.md',
    'skills/axstack-explain/references/frontend-design/FRONTEND-DESIGN.md',
    'skills/axstack-explain/references/frontend-design/LICENSE.txt',
    'skills/axstack-explain/references/frontend-design/PROVENANCE.md',
    'skills/axstack-teach/SKILL.md',
    'skills/axstack-teach/SOCRATIC-TUTOR.md',
    'skills/axstack-teach/LICENSE.md',
    'skills/axstack-teach/PROVENANCE.md',
    'skills/axstack-watch/references/repair-publication.md'];
  fixture((dir, put) => {
    // The automated recipe boundary needs only Linux/POSIX shell tools.
    put('bin/rg', '#!/bin/sh\nexit 73\n');
    chmodSync(`${dir}/bin/rg`, 0o755);
    const env = { ...Bun.env, PATH: `${dir}/bin:${Bun.env.PATH ?? ''}`, EVIDENCE: dir };
    expect(Bun.spawnSync([`${dir}/bin/rg`], { env }).exitCode).toBe(73);
    const check = (listing) => {
      put('pack.log', listing.map((path) => `packed 100B ${path}`).join('\n'));
      return Bun.spawnSync(['/bin/bash', '-e', '-c', assertions],
        { env, stdout: 'pipe', stderr: 'pipe' }).exitCode;
    };
    expect(check(members)).toBe(0);
    expect(check(members.map((path) => path === 'bin/axstack.js' ? path + '.bak' : path))).toBe(1);
    for (const missing of members) {
      expect(check(members.filter((path) => path !== missing)), missing).toBe(1);
    }
  });
});

const otherLaunch = /(?:every other|all (?:other|remaining)) top-level launch(?:es)?\b/i;
const userRequest = /explicit user request/i;
const requiresRequest = /requires?|must have/i;
const universalLaunch = [otherLaunch, /includ(?:es?|ing)/i, /author fallback/i, requiresRequest, userRequest];

for (const path of ['docs/installation.md', 'docs/concepts.md', 'docs/workflows.md']) {
  test(`${path}: driver launch and author fallback require an explicit user request`, () => {
    const text = readFileSync(`${root}/${path}`, 'utf8').replaceAll('`', '');
    checkRule(text, (value) => requires(value, ...universalLaunch),
      'All remaining top-level launches, including an author fallback, must have an explicit user request.',
      [[otherLaunch, 'some top-level launches'], [userRequest, 'implicit consent']], universalLaunch);
    const restriction = /only|requires?/i;
    for (const [actor, rewording] of [
      [/top-level drivers/i, 'Top-level drivers require an explicit user request to use t3_thread_launch.'],
      [/author fallback/i, 'Using t3_thread_launch for an author fallback requires an explicit user request.'],
    ]) {
      const concepts = [actor, /t3_thread_launch/, restriction, userRequest];
      checkRule(text, (value) => requires(value, ...concepts),
        rewording, [[userRequest, 'implicit consent']], concepts);
    }
  });
}

for (const path of ['docs/installation.md', 'docs/concepts.md', 'docs/workflows.md']) {
  test(`${path}: additional blanket driver grants are rejected`, () => {
    const accepts = (text) => guardedDriverLaunches(text) && requires(text, ...universalLaunch);
    const text = readFileSync(`${root}/${path}`, 'utf8').replace(/`/g, '');
    expect(accepts(text)).toBe(true);
    for (const extra of [
      'The standing block authorizes top-level driver threads.',
      'Top-level drivers use t3_thread_launch.',
      'Top-level drivers use t3_thread_launch without an explicit user request.',
    ]) expect(accepts(`${text}\n${extra}`), extra).toBe(false);
  });
}

test('driver launch guard accepts equivalent restrictions and rejects inversions', () => {
  const equivalent = 'Only after an explicit user request, top-level drivers launch through t3_thread_launch.';
  expect(guardedDriverLaunches(equivalent)).toBe(true);
  expect(guardedDriverLaunches('Top-level drivers require an explicit user request before launching.')).toBe(true);
  for (const changed of [equivalent.replace('Only after', 'Without'),
    equivalent.replace('explicit user request', 'implicit consent'),
    'Top-level drivers do not require an explicit user request.']) {
    expect(guardedDriverLaunches(changed), changed).toBe(false);
  }
});

test('package recipe rejects repository-only verification assets without ripgrep', () => {
  const recipe = readFileSync(`${root}/.agents/skills/verify-axstack/features/package.md`, 'utf8');
  const exclusion = recipe.match(/(if (?:rg|grep)[\s\S]*?\nfi)/)?.[1];
  expect(exclusion).toBeTruthy();
  fixture((dir, put) => {
    put('bin/rg', '#!/bin/sh\nexit 127\n');
    chmodSync(`${dir}/bin/rg`, 0o755);
    const env = { ...Bun.env, PATH: `${dir}/bin:${Bun.env.PATH ?? ''}`, EVIDENCE: dir };
    const check = (member) => {
      put('pack.log', `packed 100B ${member}\n`);
      return Bun.spawnSync(['/bin/bash', '-e', '-c', exclusion],
        { env, stdout: 'pipe', stderr: 'pipe' }).exitCode;
    };
    expect(check('skills/axstack-brainstorm/SKILL.md')).toBe(0);
    expect(check('.agents/skills/verify-axstack/SKILL.md')).toBe(1);
    expect(check('.claude/skills/verify-axstack')).toBe(1);
    expect(check('tests/workflows/fixtures/mermaid/ga-v10.md')).toBe(1);
  });
});
