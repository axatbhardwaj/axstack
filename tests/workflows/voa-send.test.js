import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { lintDraft } from '../../skills/voa-send/scripts/lint-draft.js';

const ROOT = `${import.meta.dir}/../..`;
const CLI = `${ROOT}/skills/voa-send/scripts/lint-draft.js`;
const STANDUP_EXAMPLE = `${ROOT}/skills/voa-send/examples/standup.html`;
const TECH_EXAMPLE = `${ROOT}/skills/voa-send/examples/tech.html`;

const scratch = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/voa-send-test-`);
chmodSync(scratch, 0o700);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function runLint(args, { stdin = null } = {}) {
  const result = Bun.spawnSync([process.execPath, CLI, ...args], {
    cwd: scratch,
    stdin: stdin === null ? 'ignore' : new TextEncoder().encode(stdin),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function writeDraft(name, content) {
  const path = `${scratch}/${name}`;
  writeFileSync(path, content);
  return path;
}

describe('voa-send draft linter: passing fixtures', () => {
  test('shipped stand-up HTML example passes with --kind standup', () => {
    const res = runLint(['--kind', 'standup', '--json', STANDUP_EXAMPLE]);
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.format).toBe('html');
    expect(parsed.errors).toEqual([]);
  });

  test('shipped Tech update HTML example passes with --kind tech', () => {
    const res = runLint(['--kind', 'tech', '--json', TECH_EXAMPLE]);
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.format).toBe('html');
    expect(parsed.errors).toEqual([]);
  });

  test('plain text DM with owner-labeled multiline question passes', () => {
    const draft = 'Hey Devon, the staging build is green.\nDevon: can you verify the callback flow\nbefore 4pm IST?';
    const res = runLint(['--kind', 'dm', '--json', '-'], { stdin: draft });
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.format).toBe('text');
  });

  test('rich HTML chat ignores query-string ? in href attributes and accepts #123 linked IDs', () => {
    const draft = [
      '<p>Merged the retry patch (<a',
      '  href="https://example.com/org/repo/pull/123?w=1&tab=files">#123</a>) to dev.</p>',
      '<p>Mina: can you check the staging logs',
      'after the next deploy?</p>',
    ].join('\n');
    const res = lintDraft(draft, { kind: 'chat' });
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
  });
});

describe('voa-send draft linter: raw markdown and link failures', () => {
  test('flags raw markdown **, headings, backticks, and [x](y) with exact lines while allowing #123 IDs', () => {
    const draft = [
      '<p>Merged (<a href="https://example.com/pr/123">#123</a>) cleanly.</p>',
      '<p>Please check **staging** status.</p>',
      '<p>## Raw Heading</p>',
      '<p>Run `bun test` locally.</p>',
      '<p>See [PR 42](https://example.com/pr/42) for details.</p>',
    ].join('\n');
    const res = lintDraft(draft, { kind: 'chat' });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.line === 1)).toBe(false);
    expect(res.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ line: 2, rule: 'raw-markdown' }),
        expect.objectContaining({ line: 3, rule: 'raw-markdown' }),
        expect.objectContaining({ line: 4, rule: 'raw-markdown' }),
        expect.objectContaining({ line: 5, rule: 'raw-markdown' }),
      ]),
    );
  });

  test('flags bare URLs in text and inside anchor labels, link dumps, and excessive links', () => {
    const barePlain = lintDraft('Check https://example.com/org/repo/pull/12 today.', { kind: 'dm' });
    expect(barePlain.ok).toBe(false);
    expect(barePlain.errors).toEqual(expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'bare-url' })]));

    const bareAnchor = lintDraft(
      '<p>See <a href="https://example.com/a">https://example.com/a</a> now.</p>',
      { kind: 'chat' },
    );
    expect(bareAnchor.ok).toBe(false);
    expect(bareAnchor.errors).toEqual(expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'bare-url' })]));

    const dump = [
      '<p><a href="https://example.com/1">PR #1</a></p>',
      '<p><a href="https://example.com/2">PR #2</a></p>',
    ].join('\n');
    const dumpRes = lintDraft(dump, { kind: 'chat' });
    expect(dumpRes.ok).toBe(false);
    expect(dumpRes.errors).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'link-dump' })]));

    const tooMany = [
      '<p>Updated (<a href="https://example.com/1">#1</a>, <a href="https://example.com/2">#2</a>, ',
      '<a href="https://example.com/3">#3</a>, <a href="https://example.com/4">#4</a>, ',
      '<a href="https://example.com/5">#5</a>).</p>',
    ].join('');
    const manyRes = lintDraft(tooMany, { kind: 'chat' });
    expect(manyRes.ok).toBe(false);
    expect(manyRes.errors).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'excessive-links' })]));
  });
});

describe('voa-send draft linter: AI attribution, sign-offs, jargon, and length limits', () => {
  test('flags AI/model names, AI footers, sign-offs, and internal jargon at exact lines', () => {
    const draft = [
      'Staging fix is ready for review.',
      'Drafted by Claude Opus after checking VOA subagent logs.',
      'Best regards,',
    ].join('\n');
    const res = lintDraft(draft, { kind: 'dm' });
    expect(res.ok).toBe(false);
    expect(res.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ line: 2, rule: 'ai-attribution' }),
        expect.objectContaining({ line: 2, rule: 'internal-jargon' }),
        expect.objectContaining({ line: 3, rule: 'signoff' }),
      ]),
    );

    const modelOnly = lintDraft('Verified with gpt-6.2-sol on staging.', { kind: 'dm' });
    expect(modelOnly.ok).toBe(false);
    expect(modelOnly.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'ai-attribution' })]),
    );

    const draftedNeon = lintDraft('Drafted by Neon for quick review.', { kind: 'dm' });
    expect(draftedNeon.ok).toBe(false);
    expect(draftedNeon.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'ai-attribution' })]),
    );

    const bestRegardsNamed = lintDraft('QA is complete.\nBest regards, Axat', { kind: 'dm' });
    expect(bestRegardsNamed.ok).toBe(false);
    expect(bestRegardsNamed.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 2, rule: 'signoff' })]),
    );

    const thanksNamed = lintDraft('Thanks, Axat', { kind: 'dm' });
    expect(thanksNamed.ok).toBe(false);
    expect(thanksNamed.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'signoff' })]),
    );
  });

  test('flags overlong paragraphs and overlong messages', () => {
    const longPara = `<p>${'word '.repeat(90).trim()}.</p>`;
    const paraRes = lintDraft(longPara, { kind: 'chat' });
    expect(paraRes.ok).toBe(false);
    expect(paraRes.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'paragraph-length' })]),
    );

    const longMsg = Array.from({ length: 5 }, (_, i) => `<p>Update ${i + 1}: ${'status '.repeat(30).trim()}.</p>`).join(
      '\n',
    );
    const msgRes = lintDraft(longMsg, { kind: 'dm' });
    expect(msgRes.ok).toBe(false);
    expect(msgRes.errors).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'message-length' })]));
  });
});

describe('voa-send draft linter: questions, Tech updates, and stand-ups', () => {
  test('flags questions without named owner including multiline questions and area-only labels', () => {
    const multilineUnowned = [
      '<p><strong>Auth:</strong> Fixed token refresh on staging.</p>',
      '<p>Can we merge the wallet fix',
      'before the staging cut?</p>',
    ].join('\n');
    const res = lintDraft(multilineUnowned, { kind: 'chat' });
    expect(res.ok).toBe(false);
    expect(res.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 3, rule: 'unowned-question' })]),
    );

    const teamQuestion = lintDraft('Hey team, can anyone review this today?', { kind: 'chat' });
    expect(teamQuestion.ok).toBe(false);
    expect(teamQuestion.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
    );

    const areaOnly = lintDraft('<p><strong>Auth:</strong> Should we enable this on staging?</p>', { kind: 'tech' });
    expect(areaOnly.ok).toBe(false);
    expect(areaOnly.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
    );
  });

  test('flags Tech updates missing opening native bold area label or using plain text', () => {
    const noBold = lintDraft(
      '<p>Fixed sign-in timeout on staging (<a href="https://example.com/pr/1">#1</a>).</p>',
      { kind: 'tech' },
    );
    expect(noBold.ok).toBe(false);
    expect(noBold.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'tech-opening-bold-area' })]),
    );

    const plainTech = lintDraft('Passkeys: fixed sign-in timeout on staging.', { kind: 'tech' });
    expect(plainTech.ok).toBe(false);
    expect(plainTech.errors).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'rich-html-required' })]));

    for (const emptyHtml of ['<p></p>', '<p> </p>']) {
      const emptyTech = lintDraft(emptyHtml, { kind: 'tech' });
      expect(emptyTech.ok).toBe(false);
      expect(emptyTech.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'empty-draft' })]),
      );
    }

    const questionArea = lintDraft('<p><strong>Should we merge?</strong> Today.</p>', { kind: 'tech' });
    expect(questionArea.ok).toBe(false);
    expect(questionArea.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ line: 1, rule: 'tech-opening-bold-area' }),
        expect.objectContaining({ line: 1, rule: 'unowned-question' }),
      ]),
    );
  });

  test('flags stand-ups with missing, unbolded, or out-of-order Done/Next/Blockers or missing area labels', () => {
    const wrongOrder = [
      '<p><strong>Next</strong></p>',
      '<ul><li><strong>CI:</strong> Fix flake.</li></ul>',
      '<p><strong>Done</strong></p>',
      '<ul><li><strong>CI:</strong> Merged fix.</li></ul>',
      '<p><strong>Blockers</strong></p>',
      '<ul><li><strong>CI:</strong> Waiting on review (Asha).</li></ul>',
    ].join('\n');
    const orderRes = lintDraft(wrongOrder, { kind: 'standup' });
    expect(orderRes.ok).toBe(false);
    expect(orderRes.errors).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'standup-sections' })]));

    const unboldedDone = [
      '<p>Done</p>',
      '<ul><li><strong>CI:</strong> Merged fix.</li></ul>',
      '<p><strong>Next</strong></p>',
      '<ul><li><strong>CI:</strong> Verify staging.</li></ul>',
      '<p><strong>Blockers</strong></p>',
      '<ul><li>None.</li></ul>',
    ].join('\n');
    const boldRes = lintDraft(unboldedDone, { kind: 'standup' });
    expect(boldRes.ok).toBe(false);
    expect(boldRes.errors).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'standup-sections' })]));

    const missingArea = [
      '<p><strong>Done</strong></p>',
      '<ul><li>Merged retry fix to dev.</li></ul>',
      '<p><strong>Next</strong></p>',
      '<ul><li><strong>Mobile:</strong> Verify staging.</li></ul>',
      '<p><strong>Blockers</strong></p>',
      '<ul><li>None.</li></ul>',
    ].join('\n');
    const areaRes = lintDraft(missingArea, { kind: 'standup' });
    expect(areaRes.ok).toBe(false);
    expect(areaRes.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 2, rule: 'standup-area-label' })]),
    );
  });
});

describe('voa-send CLI interface and skill contract', () => {
  test('--help documents flags, limits, format, exit codes, and side effects', () => {
    const res = runLint(['--help']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('--kind');
    expect(res.stdout).toContain('--format');
    expect(res.stdout).toContain('--json');
    expect(res.stdout).toContain('Side effects:');
    expect(res.stdout).toContain('no authority');
  });

  test('CLI exits nonzero with line-level text output on invalid file and exit 2 on oversized input', () => {
    const badPath = writeDraft('bad.html', '<p>Check **now** please.</p>\n');
    const bad = runLint(['--kind', 'chat', badPath]);
    expect(bad.exitCode).toBe(1);
    expect(bad.stdout).toContain('line 1:');

    const hugePath = writeDraft('huge.txt', 'a'.repeat(70000));
    const huge = runLint(['--kind', 'dm', hugePath]);
    expect(huge.exitCode).toBe(2);

    const missingKindVal = runLint(['--kind'], { stdin: 'Hello.' });
    expect(missingKindVal.exitCode).toBe(2);

    const missingKindFlag = runLint(['-'], { stdin: 'Hello.' });
    expect(missingKindFlag.exitCode).toBe(2);
  });

  test('voa-send SKILL.md and routing/contracts capture mandatory outbound rules', () => {
    const skill = readFileSync(`${ROOT}/skills/voa-send/SKILL.md`, 'utf8');
    expect(skill).toContain('bb239085-f3d0-4fef-810a-7bb408852333');
    expect(skill).toContain('iobook');
    expect(skill).toContain('t3_thread_send');
    expect(skill).toContain('examples/standup.html');
    expect(skill).toContain('examples/tech.html');
    expect(skill).toContain('lint-draft.js');
    expect(skill).toContain('mention picker');
    expect(skill).toContain('Teams drafts');

    const voaSkill = readFileSync(`${ROOT}/skills/voa/SKILL.md`, 'utf8');
    expect(voaSkill).toContain('../voa-send/SKILL.md');
    expect(voaSkill).toContain('read-only');

    const routing = readFileSync(`${ROOT}/skills/axstack/references/routing.md`, 'utf8');
    expect(routing).toContain('../../voa-send/SKILL.md');

    const contracts = readFileSync(`${ROOT}/skills/axstack/references/contracts.md`, 'utf8');
    expect(contracts).toContain('../../voa-send/SKILL.md');
  });
});
