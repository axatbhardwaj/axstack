import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';
import { DEFAULT_TIMEOUT_MS } from '../../skills/axstack/scripts/t3-review.js';
import { laneVote } from './lane-vote-fixture.js';
import { createFakeT3, reviewThread } from './t3-review-fixture.js';

const root = `${import.meta.dir}/../..`;
const prGateCli = `${root}/skills/axstack/scripts/pr-gate.js`;
const packetCli = `${root}/skills/axstack/scripts/review-packet.js`;
const owned = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/t3-review-`);
const repo = `${owned}/repo`;
const t3 = createFakeT3(owned);
const baseEnv = { ...gitEnv(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${owned}/gitconfig` };
const env = t3.env(baseEnv);
const url = 'https://github.com/example/repo/pull/42';
const waiver = 't3-thread://v2/env-1/thread-waiver';

let base, mid, head, otherHead, movedBaseSame, movedBaseChanged, digest, movedSameDigest;

function git(...args) {
  const run = Bun.spawnSync(gitArgv('-C', repo, '-c', 'user.name=Tester', '-c', 'user.email=test@example.test', ...args), { env: baseEnv });
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  return run.stdout.toString().trim();
}

function put(path, content) {
  mkdirSync(`${repo}/${path.slice(0, Math.max(0, path.lastIndexOf('/')))}`, { recursive: true });
  writeFileSync(`${repo}/${path}`, content);
}

function commit(message) {
  git('add', '-A');
  git('commit', '-qm', message);
  return git('rev-parse', 'HEAD');
}

function packetOf(from, to) {
  const run = Bun.spawnSync([process.execPath, '--no-env-file', packetCli, '--repo', repo, '--base', from, '--head', to, '--json'], { env: baseEnv });
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  return JSON.parse(run.stdout.toString());
}

beforeAll(() => {
  mkdirSync(repo, { recursive: true });
  git('init', '-q');
  put('app.test.js', 'test\n');
  base = commit('chore: init');
  put('first.js', 'export const first = 1;\n');
  mid = commit('feat: add first');
  put('app.js', 'export const ok = true;\n');
  head = commit('feat: add app');
  put('app.js', 'export const ok = 2;\n');
  otherHead = commit('feat: change app');

  git('checkout', '--detach', '-q', base);
  put('unrelated.js', 'export const u = 1;\n');
  movedBaseSame = commit('chore: unrelated base move');

  movedBaseChanged = git('commit-tree', `${mid}^{tree}`, '-m', 'merge first into base', '-p', base, '-p', mid);

  git('checkout', '--detach', '-q', head);
  digest = packetOf(base, head).digest;
  movedSameDigest = packetOf(movedBaseSame, head).digest;
});

afterAll(() => rmSync(owned, { recursive: true, force: true }));

function makeTicket(paths = ['first.js', 'app.js']) {
  return {
    id: 't3-review-check',
    revision: 'v1',
    source: 'spec',
    outcome: 'Read approvals from T3',
    owner: 'Tester',
    target: 'fixture',
    paths,
    testPaths: ['app.test.js'],
    dependencies: [],
    exclusions: [],
    requirementIds: ['approval'],
    proof: [{ requirement: 'approval', name: 'Approval check', kinds: ['bug-fix'], expected: 'Outside review passes' }],
    acceptanceChecks: ['Check approval'],
    falseSuccess: 'No approval',
    evidence: ['Test output'],
  };
}

function basePr({ from = base, to = head, ...overrides } = {}) {
  return {
    url,
    body: 'Problem and fix with proof.',
    baseRefOid: from,
    baseTipOid: from,
    headRefOid: to,
    authorLabs: ['openai'],
    unresolvedThreads: 0,
    comments: [],
    reviews: [],
    ciRuns: [{ workflow: 'ci', event: 'pull_request', id: 1, attempt: 1, headSha: to, testedBaseSha: from }],
    ciRunsTruncated: false,
    checks: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    ...overrides,
  };
}

function baseEvidence({ to = head, lanes = [], reviews, paths = ['first.js', 'app.js'], ...overrides } = {}) {
  return {
    ticket: makeTicket(paths),
    laneVote: laneVote(...lanes),
    entrypoints: [{
      subsystem: 'app',
      paths,
      entrypoint: { path: 'app.js', line: 1 },
      tests: [{ path: 'app.test.js', start: 1, end: 1 }],
      command: 'bun test',
      result: { head: to, exitCode: 0 },
    }],
    isolation: { groups: [] },
    ...(reviews !== undefined && { reviews }),
    ...overrides,
  };
}

function runFacts({ pr, evidence, from = base, to = head, extra = [], runEnv = env }) {
  const args = ['facts', '--repo', repo, '--base', from, '--head', to, '--effect', 'below-staging', '--json', ...extra];
  if (pr !== undefined) {
    const prFile = `${owned}/pr.json`;
    writeFileSync(prFile, JSON.stringify(pr));
    args.push('--pr-file', prFile);
  }
  if (evidence !== undefined) {
    const evFile = `${owned}/evidence.json`;
    writeFileSync(evFile, JSON.stringify(evidence));
    args.push('--evidence', evFile);
  }
  const result = Bun.spawnSync([process.execPath, '--no-env-file', prGateCli, ...args], { env: runEnv, cwd: owned });
  const stdout = result.stdout.toString();
  return {
    code: result.exitCode,
    stdout,
    stderr: result.stderr.toString(),
    data: stdout.startsWith('{') ? JSON.parse(stdout) : null,
  };
}

test('a PR with no comments and valid runs passes', () => {
  const id = t3.putThread({ id: 'thread-no-comments', base, head, digest, model: 'claude-opus-5-6', lane: 'normal' });
  const result = runFacts({
    pr: basePr({ comments: [], reviews: [] }),
    evidence: baseEvidence({ reviews: [id] }),
  });
  expect(result.code, result.stderr || result.stdout).toBe(0);
  expect(result.data.terms['outside-review'].status).toBe('pass');
  expect(result.data.terms.feedback.status).toBe('pass');
});

test('a reply larger than 200 KB passes without truncating stdout', () => {
  const padding = `${'Reviewed line by line with full notes.\n'.repeat(6000)}`;
  expect(padding.length).toBeGreaterThan(200 * 1024);
  const approve = `Axstack-Review: APPROVE lane=normal base=${base} head=${head} digest=${digest}`;
  const id = t3.putThread({
    id: 'thread-large-reply',
    base,
    head,
    digest,
    model: 'claude-opus-5-6',
    assistantText: `${approve}\n\n${padding}`,
  });
  const result = runFacts({
    pr: basePr(),
    evidence: baseEvidence({ reviews: [id] }),
  });
  expect(result.code, result.stderr || result.stdout).toBe(0);
  expect(result.data.terms['outside-review'].status).toBe('pass');
});

test('one run passes on normal and fast work; sensitive needs two or a waiver', () => {
  const claudeId = t3.putThread({ id: 'thread-claude-1', base, head, digest, model: 'claude-opus-5-6', lane: 'normal' });
  const googleId = t3.putThread({ id: 'thread-google-1', base, head, digest, model: 'gemini-4-neon', lane: 'normal' });
  const fastId = t3.putThread({ id: 'thread-fast-1', base, head, digest, model: 'claude-opus-5-6', lane: 'fast' });

  // Normal with one review passes.
  expect(runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: [claudeId] }) }).code).toBe(0);
  // Fast with one review passes.
  const fast = runFacts({ pr: basePr(), evidence: baseEvidence({ lanes: ['fast', 'fast', 'fast'], reviews: [fastId] }) });
  expect(fast.code).toBe(0);
  expect(fast.data.terms['outside-review'].evidence.lane).toBe('fast');

  // Sensitive with one review without waiver fails.
  const sensOne = runFacts({ pr: basePr(), evidence: baseEvidence({ lanes: ['sensitive', 'normal', 'normal'], reviews: [claudeId] }) });
  expect(sensOne.code).toBe(2);
  expect(sensOne.data.terms['outside-review'].status).toBe('fail');
  expect(sensOne.data.terms['outside-review'].evidence.errors.join(' ')).toContain('sensitive work needs two outside reviews');

  // Sensitive with one review and waiver passes.
  const sensWaived = runFacts({
    pr: basePr(),
    evidence: baseEvidence({ lanes: ['sensitive', 'normal', 'normal'], reviews: [claudeId] }),
    extra: ['--waiver', waiver],
  });
  expect(sensWaived.code, sensWaived.stderr).toBe(0);
  expect(sensWaived.data.terms['outside-review'].status).toBe('pass');

  // Sensitive with two reviews from distinct outside labs passes.
  const sensTwo = runFacts({
    pr: basePr(),
    evidence: baseEvidence({ lanes: ['sensitive', 'normal', 'normal'], reviews: [claudeId, googleId] }),
  });
  expect(sensTwo.code, sensTwo.stderr).toBe(0);
  expect(sensTwo.data.terms['outside-review'].status).toBe('pass');
});

test('a reviewer raising the lane requires two reviews unless waived', () => {
  const raised = t3.putThread({ id: 'thread-raise-lane', base, head, digest, model: 'claude-opus-5-6', lane: 'sensitive' });
  const second = t3.putThread({ id: 'thread-raise-lane-2', base, head, digest, model: 'gemini-4-neon', lane: 'normal' });

  const one = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: [raised] }) });
  expect(one.code).toBe(2);
  expect(one.data.terms['outside-review']).toMatchObject({ status: 'fail', evidence: { lane: 'sensitive' } });

  const waived = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: [raised] }), extra: ['--waiver', waiver] });
  expect(waived.code).toBe(0);

  const two = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: [raised, second] }) });
  expect(two.code).toBe(0);
  expect(two.data.terms['outside-review'].evidence.lane).toBe('sensitive');
});

test('wrong head, digest, or base fails; moved base passes only with identical patch', () => {
  const wrongHead = t3.putThread({ id: 'thread-wrong-head', base, head: otherHead, digest: packetOf(base, otherHead).digest });
  const wrongDigest = t3.putThread({ id: 'thread-wrong-digest', base, head, digest: 'a'.repeat(64) });
  const wrongBase = t3.putThread({ id: 'thread-wrong-base', base: movedBaseSame, head, digest: movedSameDigest });

  for (const id of [wrongHead, wrongDigest, wrongBase]) {
    const r = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: [id] }) });
    expect(r.code, id).toBe(2);
    expect(r.data.terms['outside-review'].status, id).toBe('fail');
    if (id === wrongHead) expect(r.data.terms['outside-review'].evidence.errors.join(' ')).toContain('head mismatch');
  }

  // Review done on original base carries over when base moves with identical patch.
  const origReview = t3.putThread({ id: 'thread-orig-base', base, head, digest, model: 'claude-opus-5-6' });
  const movedOk = runFacts({
    from: movedBaseSame,
    pr: basePr({ from: movedBaseSame }),
    evidence: baseEvidence({ from: movedBaseSame, d: movedSameDigest, reviews: [origReview] }),
  });
  expect(movedOk.code, movedOk.stderr).toBe(0);
  expect(movedOk.data.terms['outside-review'].status).toBe('pass');
  expect(movedOk.data.terms['outside-review'].evidence.reviews[0].patchEquivalent).toBe(true);

  // Moved base with a changed patch (part of the PR already landed in base) fails.
  const movedBad = runFacts({
    from: movedBaseChanged,
    pr: basePr({ from: movedBaseChanged }),
    evidence: baseEvidence({ paths: ['app.js'], reviews: [origReview] }),
  });
  expect(movedBad.code).toBe(2);
  expect(movedBad.data.terms['outside-review'].status).toBe('fail');
});

test('moved-base approval counts only with whole history and holds on shallow, grafted or replaced clones', () => {
  const origReview = t3.putThread({ id: 'thread-whole-hist', base, head, digest, model: 'claude-opus-5-6' });
  const moved = () => runFacts({
    from: movedBaseSame,
    pr: basePr({ from: movedBaseSame }),
    evidence: baseEvidence({ reviews: [origReview] }),
  });
  const unmoved = () => runFacts({
    from: base,
    pr: basePr({ from: base }),
    evidence: baseEvidence({ reviews: [origReview] }),
  });

  // Full history carries the approval over to the moved base.
  expect(moved().code).toBe(0);

  // Shallow and grafted histories hold on a moved base, while the exact base still passes.
  for (const file of ['shallow', 'info/grafts']) {
    mkdirSync(`${repo}/.git/info`, { recursive: true });
    writeFileSync(`${repo}/.git/${file}`, `${base}\n`);
    try {
      const m = moved();
      expect(m.code, file).toBe(2);
      expect(m.data.terms['outside-review'].status, file).toBe('fail');
      expect(unmoved().code, `${file} unmoved`).toBe(0);
    } finally {
      rmSync(`${repo}/.git/${file}`, { force: true });
    }
  }

  // Replace refs also hold on a moved base, while the exact base still passes.
  git('replace', '--graft', head, movedBaseSame);
  try {
    const m = moved();
    expect(m.code, 'replace').toBe(2);
    expect(m.data.terms['outside-review'].status, 'replace').toBe('fail');
    expect(unmoved().code, 'replace unmoved').toBe(0);
  } finally {
    git('replace', '-d', head);
  }

  // Once clean again, full history passes.
  expect(moved().code).toBe(0);
});

test('both reviews judge the same review packet', () => {
  expect(movedSameDigest).not.toBe(digest);
  const oldClaude = t3.putThread({ id: 'thread-same-pkt-old-c', base, head, digest, model: 'claude-opus-5-6' });
  const oldGoogle = t3.putThread({ id: 'thread-same-pkt-old-g', base, head, digest, model: 'gemini-4-neon' });
  const newClaude = t3.putThread({ id: 'thread-same-pkt-new-c', base: movedBaseSame, head, digest: movedSameDigest, model: 'claude-opus-5-6' });
  const newGoogle = t3.putThread({ id: 'thread-same-pkt-new-g', base: movedBaseSame, head, digest: movedSameDigest, model: 'gemini-4-neon' });
  const checkPair = (reviews) => runFacts({
    from: movedBaseSame,
    pr: basePr({ from: movedBaseSame }),
    evidence: baseEvidence({ lanes: ['sensitive', 'normal', 'normal'], reviews }),
    extra: ['--ready'],
  });

  expect(checkPair([oldClaude, oldGoogle])).toMatchObject({ code: 0, data: { ready: 'pass' } });
  expect(checkPair([newClaude, newGoogle])).toMatchObject({ code: 0, data: { ready: 'pass' } });
  for (const pair of [[oldClaude, newGoogle], [newClaude, oldGoogle]]) {
    const res = checkPair(pair);
    expect(res.code, pair.join(',')).toBe(2);
    expect(res.data.ready).toBe('hold');
    expect(res.data.terms['outside-review'].status).toBe('fail');
    expect(res.data.terms['outside-review'].evidence.errors).toContain('reviews need the same digest');
  }
});

test('unfinished, re-asked, non-subagent, or errored runs fail', () => {
  const cases = [
    ['unfinished-status', { thread: { status: 'running' } }],
    ['active-run', { thread: { activeRunId: 'run:active' } }],
    ['pending-request', { thread: { pendingRequestCount: 1 } }],
    ['thread-error', { error: 'provider failed' }],
    ['run-count-0', { thread: { runCount: 0 } }],
    ['stale-last-run-id', {
      thread: { runCount: 2, latestRunId: 'run:2' },
      messages: [
        { role: 'user', runId: 'run:1', text: `Axstack-Review: base=${base} head=${head} digest=${digest}` },
        { role: 'assistant', runId: 'run:1', text: `Axstack-Review: APPROVE lane=normal base=${base} head=${head} digest=${digest}` },
      ],
    }],
    ['missing-last-run-id', {
      messages: [
        { role: 'user', runId: 'run:1', text: `Axstack-Review: base=${base} head=${head} digest=${digest}` },
        { role: 'assistant', text: `Axstack-Review: APPROVE lane=normal base=${base} head=${head} digest=${digest}` },
      ],
    }],
    ['missing-latest-run-id', { thread: { latestRunId: null } }],
    ['not-subagent', { thread: { relationshipToParent: 'sibling' } }],
    ['not-agent-created', { thread: { createdBy: 'user' } }],
    ['second-user-message', {
      thread: { latestRunId: 'r1' },
      messages: [
        { role: 'user', runId: 'r1', text: `Axstack-Review: base=${base} head=${head} digest=${digest}` },
        { role: 'assistant', runId: 'r1', text: 'Need changes' },
        { role: 'user', runId: 'r1', text: 'Please reconsider' },
        { role: 'assistant', runId: 'r1', text: `Axstack-Review: APPROVE lane=normal base=${base} head=${head} digest=${digest}` },
      ],
    }],
  ];
  for (const [id, opts] of cases) {
    t3.putThread({ id, base, head, digest, ...opts });
    const r = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: [id] }) });
    expect(r.code, id).toBe(2);
    expect(r.data.terms['outside-review'].status, id).toBe('fail');
  }
});

test('accepts runCount 3 with one user message and latestRunId reply, running t3 from cwd "/"', () => {
  const id = 'thread-multi-run-wake';
  t3.putThread({
    id,
    base,
    head,
    digest,
    model: 'claude-opus-5-6',
    thread: { runCount: 3, latestRunId: 'run:wake:3' },
    messages: [
      { role: 'user', runId: 'run:wake:1', text: `Axstack-Review: base=${base} head=${head} digest=${digest}` },
      { role: 'assistant', runId: 'run:wake:1', text: 'Started background check.' },
      { role: 'assistant', runId: 'run:wake:2', text: 'Background check finished, inspecting results.' },
      { role: 'assistant', runId: 'run:wake:3', text: `Axstack-Review: APPROVE lane=normal base=${base} head=${head} digest=${digest}\n\nAll verified.` },
    ],
  });
  const r = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: [id] }) });
  expect(r.code, r.stderr || r.stdout).toBe(0);
  expect(r.data.terms['outside-review'].status).toBe('pass');
  const calls = readFileSync(t3.callsPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  expect(calls.at(-1).cwd).toBe('/');
});

test('request and reply line parsing requires first-line bare reply and single tag', () => {
  const req = `Axstack-Review: base=${base} head=${head} digest=${digest}`;
  const approve = `Axstack-Review: APPROVE lane=normal base=${base} head=${head} digest=${digest}`;
  const reject = `Axstack-Review: REQUEST_CHANGES lane=normal base=${base} head=${head} digest=${digest}`;
  const incomplete = `Axstack-Review: INCOMPLETE lane=normal base=${base} head=${head} digest=${digest}`;

  const failCases = [
    ['missing-request', { userText: 'Please review this PR.' }],
    ['doubled-request', { userText: `${req}\n${req}` }],
    ['doubled-request-indented', { userText: `${req}\n  ${req}` }],
    ['missing-reply', { assistantText: 'Looks good to me!' }],
    ['verdict-request-changes', { assistantText: `${reject}\n\nFound a bug.` }],
    ['verdict-incomplete', { assistantText: `${incomplete}\n\nCould not run tests.` }],
    ['text-before-line', { assistantText: `All checks verified.\n\n${approve}` }],
    ['lazy-quote-continuation', { assistantText: `> Rejecting this PR:\n${approve}` }],
    ['quoted-blockquote-approve', { assistantText: `> ${approve}` }],
    ['html-comment-approve-end', { assistantText: `<!-- do not emit:\n${approve}` }],
    ['html-comment-approve-middle', { assistantText: `<!--\n${approve}\n-->\nRejected.` }],
    ['indented-approve-end', { assistantText: `Rejected. Do not expect:\n    ${approve}` }],
    ['indented-approve-first-line', { assistantText: ` ${approve}\n\nAll good.` }],
    ['tab-indented-approve-first-line', { assistantText: `\t${approve}\n\nAll good.` }],
    ['fenced-approve-end', { assistantText: `Rejected. Example:\n\`\`\`\n${approve}\n\`\`\`` }],
    ['open-fence-approve-end', { assistantText: `Rejected. Example:\n\`\`\`\n${approve}` }],
    ['cr-only-fence-approve', { assistantText: `\`\`\`\r${approve}` }],
    ['cr-only-text-before-approve', { assistantText: `Rejected.\r${approve}` }],
    ['u2028-before-approve', { assistantText: `Rejected.\u2028${approve}` }],
    ['u2028-after-approve', { assistantText: `${approve}\u2028More text` }],
    ['u2028-leading', { assistantText: `\u2028${approve}` }],
    ['bom-before-approve', { assistantText: `\uFEFF${approve}` }],
    ['bold-approve', { assistantText: `**${approve}**\n\nAll good.` }],
    ['backtick-approve', { assistantText: `\`${approve}\`\n\nAll good.` }],
    ['heading-approve', { assistantText: `# ${approve}\n\nAll good.` }],
    ['quoted-approve-in-middle-of-reject', { assistantText: `Not returning:\n${approve}\nbecause a test failed.` }],
    ['two-tags-with-cr', { assistantText: `${approve}\r${reject}` }],
    ['two-tags-inline-prose', { assistantText: `${approve}\n\nNote: never repeat Axstack-Review: in prose.` }],
    ['two-tags-fenced-second', { assistantText: `${approve}\n\n\`\`\`\n${reject}\n\`\`\`` }],
    ['mismatched-reply-head', { assistantText: `Axstack-Review: APPROVE lane=normal base=${base} head=${otherHead} digest=${digest}` }],
    ['last-message-user', {
      messages: [
        { role: 'user', runId: 'r1', text: req },
      ],
    }],
    ['last-message-system-approve', {
      thread: { latestRunId: 'r1' },
      messages: [
        { role: 'user', runId: 'r1', text: req },
        { role: 'system', runId: 'r1', text: `${approve}\n\nSystem text.` },
      ],
    }],
  ];
  for (const [id, opts] of failCases) {
    t3.putThread({ id, base, head, digest, ...opts });
    const r = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: [id] }) });
    expect(r.code, id).toBe(2);
    expect(r.data.terms['outside-review'].status, id).toBe('fail');
  }

  // Accepts bare first line (optional leading CR/LF and trailing spaces/tabs) with no second tag anywhere.
  for (const [id, assistantText] of [
    ['bare-first-line', `${approve}\n\nAll checks verified.`],
    ['bare-leading-crlf-trailing-space-tab', `\r\n\n${approve} \t \r\nChecked:\n\`\`\`js\nconst ok = true;\n\`\`\``],
    ['bare-single-line-only', `${approve}   `],
  ]) {
    t3.putThread({
      id,
      base,
      head,
      digest,
      thread: { latestRunId: 'r1' },
      messages: [
        { role: 'user', runId: 'r1', text: `${req}\nStart with:\nAxstack-Review: <APPROVE|REQUEST_CHANGES|INCOMPLETE> lane=<fast|normal|sensitive> base=${base} head=${head} digest=${digest}` },
        { role: 'assistant', runId: 'r1', text: 'Inspecting the diff...' },
        { role: 'assistant', runId: 'r1', text: assistantText },
      ],
    });
    const r = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: [id] }) });
    expect(r.code, id).toBe(0);
    expect(r.data.terms['outside-review'].status, id).toBe('pass');
  }
});

test('author lab, same lab twice, same thread twice, bare labs and non-reviewer models fail', () => {
  const openaiId = t3.putThread({ id: 'thread-openai', base, head, digest, model: 'gpt-6.3-astra' });
  const claude1 = t3.putThread({ id: 'thread-claude-a', base, head, digest, model: 'claude-opus-5-6' });
  const claude2 = t3.putThread({ id: 'thread-claude-b', base, head, digest, model: 'claude-fable-5-2' });
  const googleId = t3.putThread({ id: 'thread-google-ok', base, head, digest, model: 'gemini-4-neon' });
  const unknownModel = t3.putThread({ id: 'thread-mystery', base, head, digest, model: 'mystery-model-9' });

  // All four exact permitted reviewer models pass when outside the author lab.
  for (const [id, authorLabs] of [
    [googleId, ['openai']],
    [claude1, ['openai']],
    [claude2, ['openai']],
    [openaiId, ['google']],
  ]) {
    const ok = runFacts({ pr: basePr({ authorLabs }), evidence: baseEvidence({ reviews: [id] }) });
    expect(ok.code, id).toBe(0);
    expect(ok.data.terms['outside-review'].status, id).toBe('pass');
  }

  for (const [label, reviews] of [
    ['author lab', [openaiId]],
    ['same lab twice', [claude1, claude2]],
    ['same thread twice', [claude1, claude1]],
    ['unknown model', [unknownModel]],
  ]) {
    const r = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews }) });
    expect(r.code, label).toBe(2);
    expect(r.data.terms['outside-review'].status, label).toBe('fail');
    if (label === 'same thread twice') {
      expect(r.data.terms['outside-review'].evidence.errors).toContain('reviews need distinct threads');
    }
  }

  // Two distinct threads from distinct labs sharing one latestRunId fail.
  const sharedRun = 'run:thread:shared:ordinal:1';
  const sameRunClaude = t3.putThread({
    id: 'thread-same-run-c',
    base,
    head,
    digest,
    model: 'claude-opus-5-6',
    thread: { latestRunId: sharedRun },
    messages: [
      { role: 'user', runId: sharedRun, text: `Axstack-Review: base=${base} head=${head} digest=${digest}` },
      { role: 'assistant', runId: sharedRun, text: `Axstack-Review: APPROVE lane=normal base=${base} head=${head} digest=${digest}\n\nVerified.` },
    ],
  });
  const sameRunGoogle = t3.putThread({
    id: 'thread-same-run-g',
    base,
    head,
    digest,
    model: 'gemini-4-neon',
    thread: { latestRunId: sharedRun },
    messages: [
      { role: 'user', runId: sharedRun, text: `Axstack-Review: base=${base} head=${head} digest=${digest}` },
      { role: 'assistant', runId: sharedRun, text: `Axstack-Review: APPROVE lane=normal base=${base} head=${head} digest=${digest}\n\nVerified.` },
    ],
  });
  const sameRunRes = runFacts({
    pr: basePr(),
    evidence: baseEvidence({ lanes: ['sensitive', 'normal', 'normal'], reviews: [sameRunClaude, sameRunGoogle] }),
    extra: ['--ready'],
  });
  expect(sameRunRes.code).toBe(2);
  expect(sameRunRes.data.ready).toBe('hold');
  expect(sameRunRes.data.terms['outside-review'].status).toBe('fail');
  expect(sameRunRes.data.terms['outside-review'].evidence.errors).toContain('reviews need distinct runs');

  // A malformed model object without a callable toString returns fail instead of throwing.
  const badModelObj = t3.putThread({ id: 'thread-bad-model-obj', base, head, digest, model: { toString: 1 } });
  const badModelRes = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: [badModelObj] }) });
  expect(badModelRes.code).toBe(2);
  expect(badModelRes.data.terms['outside-review'].status).toBe('fail');

  // Bare lab names, small/scoped models, retired models and padded names never count as reviewers.
  for (const badModel of [
    'google', 'claude', 'openai', 'gemini-helium', 'gemini-4-hydrogen',
    'gpt-6.2-sol', 'claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-5', ' gemini-4-neon ',
  ]) {
    const id = t3.putThread({ id: `thread-bad-model-${badModel.trim()}`, base, head, digest, model: badModel });
    const r = runFacts({ pr: basePr({ authorLabs: ['openai'] }), evidence: baseEvidence({ reviews: [id] }) });
    expect(r.code, badModel).toBe(2);
    expect(r.data.terms['outside-review'].status, badModel).toBe('fail');
  }
});

test('missing t3, garbage output, thread not found, and wrong threadId give unknown', () => {
  const goodId = t3.putThread({ id: 'thread-good-t3', base, head, digest, model: 'claude-opus-5-6' });

  // t3 missing on PATH
  const noT3 = runFacts({
    pr: basePr(),
    evidence: baseEvidence({ reviews: [goodId] }),
    runEnv: { ...baseEnv, PATH: '/usr/bin:/bin' },
  });
  expect(noT3.code).toBe(2);
  expect(noT3.data.terms['outside-review'].status).toBe('unknown');

  // t3 printing garbage, non-object JSON, missing error field, malformed messages, or non-zero exit with valid JSON
  t3.put('thread-garbage', { raw: 'not json at all\n' });
  t3.put('thread-null-json', { json: null });
  const { error: _, ...noErrorPayload } = reviewThread({ id: 'thread-no-error', base, head, digest });
  t3.put('thread-no-error', { json: noErrorPayload });
  t3.put('thread-bad-msg', {
    json: {
      ...reviewThread({ id: 'thread-bad-msg', base, head, digest, thread: { latestRunId: 'r1' } }),
      messages: [
        { role: 'user', runId: 'r1', text: `Axstack-Review: base=${base} head=${head} digest=${digest}` },
        { role: 'assistant', runId: 'r1', text: 123 },
        { role: 'assistant', runId: 'r1', text: `Axstack-Review: APPROVE lane=normal base=${base} head=${head} digest=${digest}` },
      ],
    },
  });
  t3.put('thread-nonzero-json', { exitCode: 1, json: reviewThread({ id: 'thread-nonzero-json', base, head, digest }) });
  for (const id of ['thread-garbage', 'thread-null-json', 'thread-no-error', 'thread-bad-msg', 'thread-nonzero-json']) {
    const r = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: [id] }) });
    expect(r.code, id).toBe(2);
    expect(r.data.terms['outside-review'].status, id).toBe('unknown');
  }

  // invalid UTF-8 bytes in t3 stdout give unknown even inside otherwise valid JSON
  const badUtf8Bin = `${owned}/bad-utf8-bin`;
  mkdirSync(badUtf8Bin, { recursive: true });
  const validPayload = JSON.stringify(reviewThread({ id: 'thread-bad-utf8', base, head, digest, assistantText: `Axstack-Review: APPROVE lane=normal base=${base} head=${head} digest=${digest}\n\nMARKER` }));
  const [beforeMarker, afterMarker] = validPayload.split('MARKER');
  const badUtf8Script = `${badUtf8Bin}/emit.mjs`;
  writeFileSync(
    badUtf8Script,
    `await Bun.write(Bun.stdout, Buffer.concat([Buffer.from(${JSON.stringify(beforeMarker)}), Buffer.from([0xff]), Buffer.from(${JSON.stringify(afterMarker)})]));\n`,
  );
  writeFileSync(
    `${badUtf8Bin}/t3`,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} --no-env-file ${JSON.stringify(badUtf8Script)}\n`,
    { mode: 0o755 },
  );
  const badUtf8 = runFacts({
    pr: basePr(),
    evidence: baseEvidence({ reviews: ['thread-bad-utf8'] }),
    runEnv: { ...baseEnv, PATH: `${badUtf8Bin}:/usr/bin:/bin` },
  });
  expect(badUtf8.code).toBe(2);
  expect(badUtf8.data.terms['outside-review'].status).toBe('unknown');

  // invalid authorLabs and invalid reviews list give unknown; unrecognized lab names fail
  for (const authorLabs of ['openai', [' ']]) {
    const r = runFacts({ pr: basePr({ authorLabs }), evidence: baseEvidence({ reviews: [goodId] }) });
    expect(r.code, JSON.stringify(authorLabs)).toBe(2);
    expect(r.data.terms['outside-review'].status, JSON.stringify(authorLabs)).toBe('unknown');
  }
  const badLab = runFacts({ pr: basePr({ authorLabs: ['openai', 'mystery'] }), evidence: baseEvidence({ reviews: [goodId] }) });
  expect(badLab.code).toBe(2);
  expect(badLab.data.terms['outside-review'].status).toBe('fail');
  expect(badLab.data.terms['outside-review'].evidence.errors).toContain('invalid lab mystery');
  for (const reviews of ['none', {}]) {
    const r = runFacts({ pr: basePr({ reviews }), evidence: baseEvidence({ reviews: [goodId] }) });
    expect(r.code, JSON.stringify(reviews)).toBe(2);
    expect(r.data.terms.feedback.status, JSON.stringify(reviews)).toBe('unknown');
  }

  // ambiguous merge-base holds outside-review as unknown even when reviews are supplied
  const sibling = git('commit-tree', `${head}^{tree}`, '-m', 'sibling', '-p', base);
  const crissA = git('commit-tree', `${head}^{tree}`, '-m', 'merge a', '-p', head, '-p', sibling);
  const crissB = git('commit-tree', `${head}^{tree}`, '-m', 'merge b', '-p', sibling, '-p', head);
  const crissRes = runFacts({
    from: crissA,
    to: crissB,
    pr: basePr({ from: crissA, to: crissB }),
    evidence: baseEvidence({ to: crissB, reviews: [goodId] }),
  });
  expect(crissRes.code).toBe(2);
  expect(crissRes.data.terms['outside-review'].status).toBe('unknown');

  // t3 returning wrong threadId
  t3.put('thread-wrong-id', reviewThread({ id: 'thread-different', base, head, digest }));
  const wrongId = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: ['thread-wrong-id'] }) });
  expect(wrongId.code).toBe(2);
  expect(wrongId.data.terms['outside-review'].status).toBe('unknown');

  // t3 too old (missing newer thread fields)
  t3.put('thread-old-t3', { json: { thread: { threadId: 'thread-old-t3', status: 'completed' }, messages: [], error: null } });
  const oldT3 = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: ['thread-old-t3'] }) });
  expect(oldT3.code).toBe(2);
  expect(oldT3.data.terms['outside-review'].status).toBe('unknown');

  // thread not found
  const missing = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: ['thread-does-not-exist'] }) });
  expect(missing.code).toBe(2);
  expect(missing.data.terms['outside-review'].status).toBe('unknown');

  // thread at the 1,000-message limit gives unknown
  const req = `Axstack-Review: base=${base} head=${head} digest=${digest}`;
  const approve = `Axstack-Review: APPROVE lane=normal base=${base} head=${head} digest=${digest}`;
  t3.putThread({
    id: 'thread-1000-msgs',
    base,
    head,
    digest,
    thread: { latestRunId: 'r1' },
    messages: [
      { role: 'user', runId: 'r1', text: req },
      ...Array.from({ length: 998 }, () => ({ role: 'assistant', runId: 'r1', text: 'Working...' })),
      { role: 'assistant', runId: 'r1', text: `${approve}\n\nAll good.` },
    ],
  });
  const capped = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: ['thread-1000-msgs'] }) });
  expect(capped.code).toBe(2);
  expect(capped.data.terms['outside-review'].status).toBe('unknown');

  // system messages are allowed, while any other message role gives unknown.
  t3.putThread({
    id: 'thread-system-msg',
    base,
    head,
    digest,
    thread: { latestRunId: 'r1' },
    messages: [
      { role: 'user', runId: 'r1', text: req },
      { role: 'system', runId: 'r1', text: 'System notice' },
      { role: 'assistant', runId: 'r1', text: `${approve}\n\nAll good.` },
    ],
  });
  expect(runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: ['thread-system-msg'] }) }).code).toBe(0);

  for (const role of ['tool', 'developer', 'steering']) {
    const id = `thread-role-${role}`;
    t3.putThread({
      id,
      base,
      head,
      digest,
      thread: { latestRunId: 'r1' },
      messages: [
        { role: 'user', runId: 'r1', text: req },
        { role, runId: 'r1', text: 'Extra message' },
        { role: 'assistant', runId: 'r1', text: `${approve}\n\nAll good.` },
      ],
    });
    const r = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: [id] }) });
    expect(r.code, role).toBe(2);
    expect(r.data.terms['outside-review'].status, role).toBe('unknown');
  }
});

test('requested changes, unresolved threads still hold, and old marker comments are ignored', () => {
  const id = t3.putThread({ id: 'thread-valid-fb', base, head, digest, model: 'claude-opus-5-6' });

  // Requested changes still hold.
  const reqChanges = runFacts({
    pr: basePr({ reviews: [{ id: 1, state: 'CHANGES_REQUESTED', author: 'alice', commit_id: head }] }),
    evidence: baseEvidence({ reviews: [id] }),
  });
  expect(reqChanges.code).toBe(2);
  expect(reqChanges.data.terms.feedback.status).toBe('fail');
  expect(reqChanges.data.terms['outside-review'].status).toBe('pass');

  // Unresolved threads still hold.
  const unresolved = runFacts({
    pr: basePr({ unresolvedThreads: 1 }),
    evidence: baseEvidence({ reviews: [id] }),
  });
  expect(unresolved.code).toBe(2);
  expect(unresolved.data.terms.feedback.status).toBe('fail');

  // Old marker comments never grant approval and axstack-author comment is ignored.
  const markerOnly = runFacts({
    pr: basePr({
      comments: [{ body: `<!-- axstack-review r=1 sha=${head} lab=claude base=${base} scope=full digest=${digest} -->` }],
    }),
    evidence: baseEvidence(),
  });
  expect(markerOnly.code).toBe(2);
  expect(markerOnly.data.terms['outside-review'].status).toBe('unknown');

  const authorCommentOnly = runFacts({
    pr: basePr({
      authorLabs: [],
      body: '<!-- axstack-author labs=openai -->',
    }),
    evidence: baseEvidence({ reviews: [id] }),
  });
  expect(authorCommentOnly.code).toBe(2);
  expect(authorCommentOnly.data.terms['outside-review'].status).toBe('unknown');
});

test('a thread ID starting with "-" cannot become a flag to t3', () => {
  const beforeCalls = existsSync(t3.callsPath) ? readFileSync(t3.callsPath, 'utf8') : '';
  const r = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: ['--help'] }) });
  expect(r.code).toBe(2);
  expect(r.data.terms['outside-review'].status).toBe('fail');
  const afterCalls = existsSync(t3.callsPath) ? readFileSync(t3.callsPath, 'utf8') : '';
  expect(afterCalls).toBe(beforeCalls);
});

test('pr review prints the exact requestLine and replyLine for reviewers', () => {
  const p = packetOf(base, head);
  expect(p.requestLine).toBe(`Axstack-Review: base=${base} head=${head} digest=${digest}`);
  expect(p.replyLine).toBe(`Axstack-Review: <APPROVE|REQUEST_CHANGES|INCOMPLETE> lane=<fast|normal|sensitive> base=${base} head=${head} digest=${digest}`);
});

test('t3 timing out gives unknown with a 15 second default timeout', () => {
  expect(DEFAULT_TIMEOUT_MS).toBe(15_000);
  t3.put('thread-slow', { sleepMs: 1500, json: reviewThread({ id: 'thread-slow', base, head, digest }) });
  const modulePath = `${root}/skills/axstack/scripts/t3-review.js`;
  const run = Bun.spawnSync(
    [process.execPath, '--no-env-file', '-e', `import { readReview } from ${JSON.stringify(modulePath)}; console.log(JSON.stringify(readReview('thread-slow', { timeoutMs: 100 })));`],
    { env, cwd: owned },
  );
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  const result = JSON.parse(run.stdout.toString());
  expect(result.status).toBe('unknown');
  expect(result.reason).toContain('timed out');
});

test('pr facts rejects removed --after-council flag and enforces --ready, waivers, migrations and malformed reviews', () => {
  const id = t3.putThread({ id: 'thread-ready-check', base, head, digest, model: 'claude-opus-5-6', lane: 'fast' });

  expect(runFacts({ pr: basePr(), evidence: baseEvidence(), extra: ['--after-council'] }).code).toBe(1);
  // --ready passes only when outside-review and every other term pass.
  expect(runFacts({ pr: basePr(), evidence: baseEvidence({ reviews: [id] }), extra: ['--ready'] }).data.ready).toBe('pass');
  expect(runFacts({ pr: basePr(), evidence: baseEvidence(), extra: ['--ready'] }).data.ready).toBe('hold');
  for (const [label, opts] of [
    ['no pr-file or evidence', {}],
    ['evidence only', { evidence: baseEvidence({ reviews: [id] }) }],
  ]) {
    const r = runFacts({ ...opts, extra: ['--ready'] });
    expect(r.code, label).toBe(2);
    expect(r.data.ready, label).toBe('hold');
    expect(r.data.terms['outside-review'].status, label).toBe('unknown');
  }
  expect(runFacts({
    pr: basePr({ checks: [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }] }),
    evidence: baseEvidence({ reviews: [id] }),
    extra: ['--ready'],
  }).data.ready).toBe('hold');
  // A ticket without proof holds pr facts so a missing proof plan cannot hide a planned migration.
  const { proof: _, ...ticketWithoutProof } = makeTicket();
  const noProof = runFacts({
    pr: basePr(),
    evidence: baseEvidence({ ticket: ticketWithoutProof, reviews: [id] }),
    extra: ['--ready'],
  });
  expect(noProof.code).toBe(2);
  expect(noProof.data.ready).toBe('hold');
  expect(noProof.data.terms.lane.status).toBe('unknown');
  expect(noProof.data.terms.lane.evidence.reason).toContain('proof must be a nonempty array');

  // A planned migration raises the lane to sensitive; nothing the author writes lowers it.
  const migrationTicket = {
    ...makeTicket(),
    proof: [{ requirement: 'approval', name: 'Migrate', kinds: ['migration'], expected: 'Schema applied' }],
  };
  const migrated = runFacts({
    pr: basePr({ body: 'Lane: fast\n<!-- axstack-lane: fast -->' }),
    evidence: baseEvidence({ ticket: migrationTicket, lane: 'fast', reviews: [id] }),
    extra: ['--ready'],
  });
  expect(migrated.data.ready).toBe('hold');
  expect(migrated.data.terms.lane.evidence).toMatchObject({ lane: 'sensitive', raisedBy: ['planned migration'] });
  // A waiver requires the verified PR url and never waives a rejecting reviewer.
  const noUrl = runFacts({
    pr: basePr({ url: undefined }),
    evidence: baseEvidence({ reviews: [id] }),
    extra: ['--security', '--waiver', waiver, '--ready'],
  });
  expect(noUrl.data.ready).toBe('hold');
  expect(noUrl.data.terms['outside-review'].evidence.errors).toContain('a waiver needs the verified PR url');
  const rejectedId = t3.putThread({ id: 'thread-waived-reject', base, head, digest, model: 'claude-opus-5-6', verdict: 'REQUEST_CHANGES' });
  const waivedReject = runFacts({
    pr: basePr(),
    evidence: baseEvidence({ reviews: [rejectedId] }),
    extra: ['--security', '--waiver', waiver, '--ready'],
  });
  expect(waivedReject.code).toBe(2);
  expect(waivedReject.data.ready).toBe('hold');
  expect(waivedReject.data.terms['outside-review'].status).toBe('fail');
  // Malformed reviews field holds instead of crashing.
  for (const reviews of [null, 1, 'x', {}, [], [id, id, id], [1, 'x']]) {
    const r = runFacts({ pr: basePr(), evidence: baseEvidence({ reviews }), extra: ['--ready'] });
    expect(r.code, JSON.stringify(reviews)).toBe(2);
    expect(r.data.ready).toBe('hold');
    expect(r.data.terms['outside-review'].status).toBe('fail');
  }
});

test('pr-body holds missing, blank or comment-only bodies only with --ready', () => {
  const id = t3.putThread({ id: 'thread-pr-body-ready', base, head, digest, model: 'claude-opus-5-6', lane: 'fast' });
  const checkBody = (body, extra = []) => runFacts({
    pr: basePr({ body }),
    evidence: baseEvidence({ reviews: [id] }),
    extra,
  });

  // Without --ready, omitted, empty, blank and comment-only bodies keep existing behaviour.
  const omittedLocal = checkBody(undefined);
  expect(omittedLocal.code).toBe(0);
  expect(omittedLocal.data.terms['pr-body'].status).toBe('n/a');
  for (const body of ['', '   \n\t ', '<!-- hidden -->']) {
    const res = checkBody(body);
    expect(res.code, JSON.stringify(body)).toBe(0);
    expect(res.data.terms['pr-body'].status, JSON.stringify(body)).toBe('pass');
  }

  // With --ready, missing body is unknown and empty/blank/comment-only bodies fail.
  const omittedReady = checkBody(undefined, ['--ready']);
  expect(omittedReady.code).toBe(2);
  expect(omittedReady.data.ready).toBe('hold');
  expect(omittedReady.data.terms['pr-body'].status).toBe('unknown');

  for (const body of ['', '   \n\t ', '<!-- only comment -->', '<!-- a -->\n  <!-- b -->', '<!-- unclosed comment']) {
    const res = checkBody(body, ['--ready']);
    expect(res.code, JSON.stringify(body)).toBe(2);
    expect(res.data.ready, JSON.stringify(body)).toBe('hold');
    expect(res.data.terms['pr-body'].status, JSON.stringify(body)).toBe('fail');
  }

  // Visible content beside an HTML comment passes with --ready.
  const visible = checkBody('<!-- scope -->\nProblem, fix and proof.', ['--ready']);
  expect(visible.code).toBe(0);
  expect(visible.data.ready).toBe('pass');
  expect(visible.data.terms['pr-body'].status).toBe('pass');
});
