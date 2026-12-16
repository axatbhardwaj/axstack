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

describe('voa-send draft linter: round 1 review regressions', () => {
  test('rejects email addresses and group mentions as question owners while accepting Unicode names', () => {
    const email = lintDraft('Can anyone check ops@example.com?', { kind: 'chat' });
    expect(email.ok).toBe(false);
    expect(email.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
    );

    const groupAt = lintDraft('<p><at>QA Team</at>, can anyone review?</p>', { kind: 'chat' });
    expect(groupAt.ok).toBe(false);
    expect(groupAt.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
    );

    const groupHandle = lintDraft('@qa-team can you verify staging?', { kind: 'chat' });
    expect(groupHandle.ok).toBe(false);
    expect(groupHandle.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
    );

    const unicodeAt = lintDraft('<p><at>José García</at>, can you help?</p>', { kind: 'chat' });
    expect(unicodeAt.ok).toBe(true);
    expect(unicodeAt.errors).toEqual([]);

    const unicodePlain = lintDraft('José García: can you confirm staging?\nCan you also check, Zoë?', { kind: 'dm' });
    expect(unicodePlain.ok).toBe(true);
    expect(unicodePlain.errors).toEqual([]);

    const suffixOwner = lintDraft('Asha Jr.: can you sign off before 5pm?', { kind: 'dm' });
    expect(suffixOwner.ok).toBe(true);
    expect(suffixOwner.errors).toEqual([]);
  });

  test('flags common AI footers, AI signatures, and Unicode/suffix sign-offs', () => {
    const usingAi = lintDraft('Staging checks are green.\nGenerated using AI.', { kind: 'dm' });
    expect(usingAi.ok).toBe(false);
    expect(usingAi.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 2, rule: 'ai-attribution' })]),
    );

    const dashAi = lintDraft('Staging checks are green.\n— AI', { kind: 'dm' });
    expect(dashAi.ok).toBe(false);
    expect(dashAi.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 2, rule: 'ai-attribution' })]),
    );

    const unicodeSignoff = lintDraft('QA is complete.\nThanks, José García', { kind: 'dm' });
    expect(unicodeSignoff.ok).toBe(false);
    expect(unicodeSignoff.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 2, rule: 'signoff' })]),
    );

    const suffixSignoff = lintDraft('QA is complete.\nBest regards, Asha Jr.', { kind: 'dm' });
    expect(suffixSignoff.ok).toBe(false);
    expect(suffixSignoff.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 2, rule: 'signoff' })]),
    );
  });

  test('preserves whitespace and <br> line breaks in implicit HTML fragments', () => {
    const brUrl = lintDraft('<strong>Read</strong><br>https://example.com', { kind: 'chat' });
    expect(brUrl.ok).toBe(false);
    expect(brUrl.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'bare-url' })]),
    );

    const brHeading = lintDraft('<strong>QA:</strong> ready.<br># Heading', { kind: 'chat' });
    expect(brHeading.ok).toBe(false);
    expect(brHeading.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'raw-markdown' })]),
    );

    const brTooManyLines = lintDraft('<strong>QA:</strong> line 1<br>line 2<br>line 3<br>line 4', { kind: 'chat' });
    expect(brTooManyLines.ok).toBe(false);
    expect(brTooManyLines.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'paragraph-length' })]),
    );
  });

  test('decodes named HTML entities for visible checks and rejects unsupported entities', () => {
    const questEntity = lintDraft('<p>Ready to deploy&quest;</p>', { kind: 'chat' });
    expect(questEntity.ok).toBe(false);
    expect(questEntity.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
    );

    const astEntity = lintDraft('<p>&ast;&ast;QA&ast;&ast; deployed.</p>', { kind: 'chat' });
    expect(astEntity.ok).toBe(false);
    expect(astEntity.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'raw-markdown' })]),
    );

    const newlineEntity = lintDraft('<p>QA ready.&#10;# Heading</p>', { kind: 'chat' });
    expect(newlineEntity.ok).toBe(false);
    expect(newlineEntity.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'raw-markdown' })]),
    );

    const unsupported = lintDraft('<p>QA &unknownentity; deployed.</p>', { kind: 'chat' });
    expect(unsupported.ok).toBe(false);
    expect(unsupported.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unsupported-entity' })]),
    );

    const commonEntities = lintDraft('<p>Status&nbsp;is ready &mdash; tests &amp; checks passed.</p>', { kind: 'chat' });
    expect(commonEntities.ok).toBe(true);
    expect(commonEntities.errors).toEqual([]);
  });

  test('rejects punctuation-only Tech and stand-up area labels', () => {
    const colonArea = lintDraft('<p><strong>:</strong> Sign-in is fixed.</p>', { kind: 'tech' });
    expect(colonArea.ok).toBe(false);
    expect(colonArea.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'tech-opening-bold-area' })]),
    );

    const standupColonArea = lintDraft(
      [
        '<p><strong>Done</strong></p>',
        '<ul><li><strong>:</strong> Fixed login race.</li></ul>',
        '<p><strong>Next</strong></p>',
        '<ul><li><strong>CI:</strong> Verify staging.</li></ul>',
        '<p><strong>Blockers</strong></p>',
        '<ul><li>None.</li></ul>',
      ].join('\n'),
      { kind: 'standup' },
    );
    expect(standupColonArea.ok).toBe(false);
    expect(standupColonArea.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 2, rule: 'standup-area-label' })]),
    );
  });

  test('reports exact source line for tokens after multiline HTML tags', () => {
    const splitTag = [
      '<p>See <a',
      'href="https://example.com">#42</a> **today**</p>',
    ].join('\n');
    const res = lintDraft(splitTag, { kind: 'chat' });
    expect(res.ok).toBe(false);
    expect(res.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 2, rule: 'raw-markdown' })]),
    );
    expect(res.errors.some((e) => e.line === 1)).toBe(false);
  });
});

describe('voa-send draft linter: round 2 normalized rendered-view regressions', () => {
  test('decodes uppercase/lowercase hex and semicolon-less numeric entities without double-decoding', () => {
    for (const ending of ['?', '&#x3f;', '&#X3F;', '&#63;', '&#63', '&quest;']) {
      const res = lintDraft(`<p>Should we merge${ending}</p>`, { kind: 'chat' });
      expect(res.ok).toBe(false);
      expect(res.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
      );
    }

    const hexBold = lintDraft('<p>&#X2A;&#X2A;QA&#X2A;&#X2A; ready.</p>', { kind: 'chat' });
    expect(hexBold.ok).toBe(false);
    expect(hexBold.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'raw-markdown' })]),
    );

    const noDoubleDecode = lintDraft('<p>R&amp;D checks &amp;quest; literal and query <a href="https://example.com/a?x=1&amp;y=2">#1</a>.</p>', { kind: 'chat' });
    expect(noDoubleDecode.ok).toBe(true);
    expect(noDoubleDecode.errors).toEqual([]);

    const badSurrogate = lintDraft('<p>Bad &#xD800; char.</p>', { kind: 'chat' });
    expect(badSurrogate.ok).toBe(false);
    expect(badSurrogate.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unsupported-entity' })]),
    );
  });

  test('normalizes HTML soft wrapping while preserving source lines and source-line Markdown starts', () => {
    for (const sep of [' ', '\n', '   ', '<span> </span>', '&nbsp;']) {
      const wrappedAi = lintDraft(`<p>Generated using${sep}AI.</p>`, { kind: 'chat' });
      expect(wrappedAi.ok).toBe(false);
      expect(wrappedAi.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'ai-attribution' })]),
      );

      const forMina = lintDraft(`<p>For${sep}Mina: can you check staging?</p>`, { kind: 'chat' });
      expect(forMina.ok).toBe(true);
      expect(forMina.errors).toEqual([]);

      const unownedWrap = lintDraft(`<p>Can we${sep}merge?</p>`, { kind: 'chat' });
      expect(unownedWrap.ok).toBe(false);
      expect(unownedWrap.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ line: sep === '\n' ? 2 : 1, rule: 'unowned-question' })]),
      );

      const unicodeSplit = lintDraft(`<p><at>José${sep}García</at>, can you confirm?</p>`, { kind: 'chat' });
      expect(unicodeSplit.ok).toBe(true);
      expect(unicodeSplit.errors).toEqual([]);
    }

    const sourceHeading = lintDraft('<p>Update ready.\n# Raw Heading</p>', { kind: 'chat' });
    expect(sourceHeading.ok).toBe(false);
    expect(sourceHeading.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 2, rule: 'raw-markdown' })]),
    );
  });

  test('enforces positional owner slots, assembled nested mentions, and hard-break boundaries', () => {
    const incidental = lintDraft('<p>Has anyone heard from <at>Mina</at>?</p>', { kind: 'chat' });
    expect(incidental.ok).toBe(false);
    expect(incidental.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
    );

    const nestedGroup = lintDraft('<at>Core <span>Team</span></at>, can anyone review?', { kind: 'chat' });
    expect(nestedGroup.ok).toBe(false);
    expect(nestedGroup.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
    );

    for (const sep of ['<br>', '<br/>', '</p><p>', '</p>\n<p>']) {
      const line = sep.includes('\n') ? 2 : 1;
      const crossBreak = lintDraft(`<p>Thanks <at>Mina</at>${sep}Can anyone take this?</p>`, { kind: 'chat' });
      expect(crossBreak.ok).toBe(false);
      expect(crossBreak.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ line, rule: 'unowned-question' })]),
      );
    }

    const capPrefix = lintDraft('For Mina: can you check staging?', { kind: 'dm' });
    expect(capPrefix.ok).toBe(true);
    expect(capPrefix.errors).toEqual([]);

    const lowerName = lintDraft('For mina: can you check staging?', { kind: 'dm' });
    expect(lowerName.ok).toBe(false);
    expect(lowerName.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
    );

    const trailingHandleMention = lintDraft('<p>Can we ship this? (<at>devon.smith</at>)</p>', { kind: 'chat' });
    expect(trailingHandleMention.ok).toBe(true);
    expect(trailingHandleMention.errors).toEqual([]);

    const trailingGroupMention = lintDraft('<p>Can we ship this? (<at>QA <span>Team</span></at>)</p>', { kind: 'chat' });
    expect(trailingGroupMention.ok).toBe(false);
    expect(trailingGroupMention.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
    );
  });

  test('detects <br> and paragraph link dumps at the first link-only line and catches signatures before empty tails', () => {
    const a = '<a href="https://example.com/a">PR #1</a>';
    const b = '<a href="https://example.com/b">PR #2</a>';
    for (const sep of ['<br>', '<br/>', '</p><p>', '</p>\n<p>']) {
      const line = sep.includes('\n') ? 2 : 1;
      const dump = lintDraft(`<p>Shipping today.${sep}${a}${sep}${b}</p>`, { kind: 'chat' });
      expect(dump.ok).toBe(false);
      expect(dump.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ line, rule: 'link-dump' })]),
      );
    }

    const dumpAfterInline = lintDraft(`<p>See ${a} for details.</p>\n<p>${a}</p>\n<p>${b}</p>`, { kind: 'chat' });
    expect(dumpAfterInline.ok).toBe(false);
    expect(dumpAfterInline.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 2, rule: 'link-dump' })]),
    );
    expect(dumpAfterInline.errors.some((e) => e.rule === 'link-dump' && e.line === 1)).toBe(false);

    for (const tail of ['<p></p>', '<p>&nbsp;</p>', '<p><br></p>']) {
      const trailingEmptySig = lintDraft(`<p>Staging looks good.</p><p>— Axat</p>${tail}`, { kind: 'dm' });
      expect(trailingEmptySig.ok).toBe(false);
      expect(trailingEmptySig.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'signoff' })]),
      );
    }
  });
});

describe('voa-send draft linter: round 3 review regressions', () => {
  test('flags single-line multi-link dumps independently of link-only line counting', () => {
    const draft = '<p>We merged.</p>\n<p><a href="https://example.com/a">#1</a>, <a href="https://example.com/b">#2</a></p>';
    const res = lintDraft(draft, { kind: 'chat' });
    expect(res.ok).toBe(false);
    expect(res.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 2, rule: 'link-dump' })]),
    );
  });

  test('handles quoted sentence boundaries, abbreviations, consumed trailing owners, time words, and <at>Will</at>', () => {
    const quoted = lintDraft('Mina: please mark it “Ready.” Can anyone take this?', { kind: 'chat' });
    expect(quoted.ok).toBe(false);
    expect(quoted.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
    );

    for (const passing of [
      'Can you check? (Mina)\nAsha: can you verify?',
      'Can you check? (Mina) Asha: can you verify?',
      '<p>Can you check? (<at>Mina</at>) <at>Asha</at>: can you verify?</p>',
      '<p><at>Mina</at>: can you check e.g. staging?</p>',
      '<p><at>Will</at>: can you check this?</p>',
    ]) {
      const res = lintDraft(passing, { kind: 'chat' });
      expect(res.ok, passing).toBe(true);
      expect(res.errors, passing).toEqual([]);
    }

    for (const timeNonOwner of ['<p>Ship it? (Today)</p>', '<p>Ship it? (Tomorrow)</p>', '<p>Ship it? (ASAP)</p>']) {
      const res = lintDraft(timeNonOwner, { kind: 'chat' });
      expect(res.ok, timeNonOwner).toBe(false);
      expect(res.errors, timeNonOwner).toEqual(
        expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
      );
    }
  });

  test('flags o4-mini, GPT 4o, help-of-AI attribution, and legacy semicolonless &nbsp', () => {
    for (const [draft, line] of [
      ['QA is complete.\nGenerated by o4-mini.', 2],
      ['QA is complete.\nGenerated with the help of AI.', 2],
      ['Reviewed with GPT 4o.', 1],
      ['<p>Generated using&nbsp AI.</p>', 1],
    ]) {
      const res = lintDraft(draft, { kind: 'dm' });
      expect(res.ok, draft).toBe(false);
      expect(res.errors, draft).toEqual(
        expect.arrayContaining([expect.objectContaining({ line, rule: 'ai-attribution' })]),
      );
    }

    const rdPlain = lintDraft('<p>R&D staging checks passed.</p>', { kind: 'chat' });
    expect(rdPlain.ok).toBe(true);
    expect(rdPlain.errors).toEqual([]);
  });

  test('reports repeated violations on every offending source line and preserves source-wrapped closing signatures', () => {
    const repeatedMd = lintDraft('<p>**QA**\n**Done**</p>', { kind: 'chat' });
    expect(repeatedMd.ok).toBe(false);
    expect(repeatedMd.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ line: 1, rule: 'raw-markdown' }),
        expect.objectContaining({ line: 2, rule: 'raw-markdown' }),
      ]),
    );

    const repeatedUrl = lintDraft('<p>One https://example.com\nTwo https://example.org</p>', { kind: 'chat' });
    expect(repeatedUrl.ok).toBe(false);
    expect(repeatedUrl.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ line: 1, rule: 'bare-url' }),
        expect.objectContaining({ line: 2, rule: 'bare-url' }),
      ]),
    );

    for (const [draft, line] of [
      ['<p>Hi.\nThanks, Axat</p>', 2],
      ['<p>Hi.\n— Axat</p>', 2],
      ['<p>Hi.<br>Thanks, Axat</p>', 1],
    ]) {
      const res = lintDraft(draft, { kind: 'dm' });
      expect(res.ok, draft).toBe(false);
      expect(res.errors, draft).toEqual(
        expect.arrayContaining([expect.objectContaining({ line, rule: 'signoff' })]),
      );
    }

    const inlineThanks = lintDraft('<p>Hi. Thanks, Axat</p>', { kind: 'dm' });
    expect(inlineThanks.ok).toBe(true);
    expect(inlineThanks.errors).toEqual([]);
  });
});

describe('voa-send draft linter: round 4 visible formatting and attribution regressions', () => {
  test('decodes legacy text entities adjacent to letters in a single pass without affecting escaped text or R&D', () => {
    for (const [draft, rule] of [
      ['<p>Generated using&nbspAI.</p>', 'ai-attribution'],
      ['<p>Generated using&nbsp;AI.</p>', 'ai-attribution'],
      ['<p>Generated using&nbsp AI.</p>', 'ai-attribution'],
      ['<p>Generated using&nbsp<strong>AI.</strong></p>', 'ai-attribution'],
      ['<p>See&nbsphttps://example.com.</p>', 'bare-url'],
      ['<p>See&nbsp;https://example.com.</p>', 'bare-url'],
    ]) {
      const res = lintDraft(draft, { kind: 'chat' });
      expect(res.ok, draft).toBe(false);
      expect(res.errors, draft).toEqual(expect.arrayContaining([expect.objectContaining({ line: 1, rule })]));
    }

    for (const valid of [
      '<p>See&amp;nbsphttps://example.com.</p>',
      '<p>R&D checks passed with <a href="https://example.com/a?x=1&amp;nbsp=2">#1</a>.</p>',
    ]) {
      const res = lintDraft(valid, { kind: 'chat' });
      expect(res.ok, valid).toBe(true);
      expect(res.errors, valid).toEqual([]);
    }
  });

  test('reports per-source-line errors for repeated model names in any order and footers split across paragraphs', () => {
    const gem = ['Gem', 'ini'].join('');
    const modelOrders = [
      [`<p>QA is complete.\nClaude\n${gem}</p>`, [2, 3]],
      ['<p>QA is complete.\nClaude\nGPT-4o</p>', [2, 3]],
      ['<p>QA is complete.\nGPT-4o\nClaude</p>', [2, 3]],
      ['<p>Claude\nClaude</p>', [1, 2]],
    ];
    for (const [draft, lines] of modelOrders) {
      const res = lintDraft(draft, { kind: 'dm' });
      expect(res.ok, draft).toBe(false);
      for (const line of lines) {
        expect(res.errors, `${draft} line ${line}`).toEqual(
          expect.arrayContaining([expect.objectContaining({ line, rule: 'ai-attribution' })]),
        );
      }
    }

    for (const splitFooter of [
      '<p>We shipped.</p>\n<p>Generated by AI.</p>',
      '<p>We shipped.</p>\n<p>Generated by</p>\n<p>AI.</p>',
      '<p>We shipped.</p>\n<p>Generated by<br>AI.</p>',
      '<p>We shipped.</p>\n<p>Generated by\nAI.</p>',
    ]) {
      const res = lintDraft(splitFooter, { kind: 'dm' });
      expect(res.ok, splitFooter).toBe(false);
      expect(res.errors, splitFooter).toEqual(
        expect.arrayContaining([expect.objectContaining({ line: 2, rule: 'ai-attribution' })]),
      );
    }

    const separateSentence = lintDraft('<p>We generated the build.</p>\n<p>AI search is live on staging.</p>', { kind: 'chat' });
    expect(separateSentence.ok).toBe(true);
    expect(separateSentence.errors).toEqual([]);
  });
});
