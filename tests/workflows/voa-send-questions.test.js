import { describe, expect, test } from 'bun:test';
import { lintDraft } from '../../skills/voa-send/scripts/lint-draft.js';

describe('voa-send question ownership: parenthesized questions, abbreviations, and trailing owners', () => {
  test('never skips parenthesized questions after an owned question', () => {
    const cases = [
      ['Mina: can you check staging? (Can anyone check production?)', 'chat', 1],
      ['Mina: can you check staging?\n(Can anyone check production?)', 'chat', 2],
      ['<p><at>Mina</at>: can you check staging?\n(Can anyone check production?)</p>', 'chat', 2],
      ['Can you check staging? (Mina) (Can anyone check production?)', 'chat', 1],
      ['Can you check staging? (Mina) Can anyone check production?', 'chat', 1],
    ];
    for (const [draft, kind, line] of cases) {
      const res = lintDraft(draft, { kind });
      expect(res.ok, draft).toBe(false);
      expect(res.errors, draft).toEqual(
        expect.arrayContaining([expect.objectContaining({ line, rule: 'unowned-question' })]),
      );
    }

    for (const passing of [
      'Mina: can you check staging? (Asha: can you check production?)',
      '<p>Can you check? (<at>Mina</at>) <at>Asha</at>: can you verify?</p>',
      'Can you check, Asha? (Today)',
      '<p>Can you check, <at>Asha</at>? (Today)</p>',
      'Can you check, Asha?',
    ]) {
      const res = lintDraft(passing, { kind: 'chat' });
      expect(res.ok, passing).toBe(true);
      expect(res.errors, passing).toEqual([]);
    }
  });

  test('splits terminal p.m./a.m. before a new sentence while preserving in-question e.g. and time phrases', () => {
    const failures = [
      ['Mina: please send by 5 p.m. Can anyone review?', 1],
      ['<p><at>Mina</at>: it is due by 5 p.m. Can anyone review?</p>', 1],
      ['<p><at>Mina</at>: please send by 5 p.m.\nCan anyone review?</p>', 2],
      ['Mina: please send by 5 pm. Can anyone review?', 1],
      ['<p>Mina: can you help at 4 p.m.? Can anyone verify?</p>', 1],
    ];
    for (const [draft, line] of failures) {
      const res = lintDraft(draft, { kind: 'chat' });
      expect(res.ok, draft).toBe(false);
      expect(res.errors, draft).toEqual(
        expect.arrayContaining([expect.objectContaining({ line, rule: 'unowned-question' })]),
      );
    }

    for (const passing of [
      '<p><at>Mina</at>: can you check e.g. staging?</p>',
      '<p><at>Mina</at>: can you send before 4 p.m. today?</p>',
      '<p><at>Mina</at>: can you send by 5 p.m. <at>Asha</at>: can you verify?</p>',
    ]) {
      const res = lintDraft(passing, { kind: 'chat' });
      expect(res.ok, passing).toBe(true);
      expect(res.errors, passing).toEqual([]);
    }
  });

  test('rejects collective and area <at> mentions while accepting explicit Will and surname initials', () => {
    const rejectedMentions = [
      '<p><at>Guys</at>: can anyone check?</p>',
      '<p><at>Android</at>: can anyone check?</p>',
      '<p><at>iOS</at>: can anyone check?</p>',
      '<p><at>Web</at>: can anyone check?</p>',
      '<p><at>Channel</at>: can anyone check?</p>',
      '<p><at>All</at>: can anyone check?</p>',
      '<p><at>Core <span>Team</span></at>: can anyone check?</p>',
      '<p><at>Q</at>: can anyone check?</p>',
    ];
    for (const draft of rejectedMentions) {
      const res = lintDraft(draft, { kind: 'chat' });
      expect(res.ok, draft).toBe(false);
      expect(res.errors, draft).toEqual(
        expect.arrayContaining([expect.objectContaining({ line: 1, rule: 'unowned-question' })]),
      );
    }

    const acceptedMentions = [
      '<p><at>Will</at>: can you verify?</p>',
      '<p><at>Asha K</at>, can you confirm?</p>',
      '<p><at>Asha K.</at>, can you confirm?</p>',
      '<p><at>Asha K</at>: can you check?</p>',
      '<p><at>Asha K.</at>: can you check?</p>',
      '<p><at>Asha</at>: can you check?</p>',
      '<p><at>José G</at>, can you confirm?</p>',
      'Asha K: can you confirm?',
    ];
    for (const draft of acceptedMentions) {
      const res = lintDraft(draft, { kind: 'chat' });
      expect(res.ok, draft).toBe(true);
      expect(res.errors, draft).toEqual([]);
    }
  });
});
