import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { publicDocPaths, docLinkIssues } from './public-docs.js';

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

test('an unmatched inline-code delimiter cannot hide later document links', () => {
  fixture((dir, put) => {
    put('README.md', '# Start\nAn unmatched ` delimiter\n[missing](gone.md)\n`valid example`');
    expect(docLinkIssues(dir)).toEqual(['README.md: missing gone.md']);
    put('README.md', '# Start\n``[example](gone.md)``\n[missing](gone.md)');
    expect(docLinkIssues(dir)).toEqual(['README.md: missing gone.md']);
  });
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
    expect(check('skills/axstack-implement/SKILL.md')).toBe(0);
    expect(check('.agents/skills/verify-axstack/SKILL.md')).toBe(1);
    expect(check('.claude/skills/verify-axstack')).toBe(1);
    expect(check('tests/workflows/fixtures/mermaid/ga-v10.md')).toBe(1);
  });
});
