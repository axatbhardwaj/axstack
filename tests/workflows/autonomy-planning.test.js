import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, reasonOf, requires, sentences } from './prose-contract.js';

const read = (name) => readFileSync(`${import.meta.dir}/../../skills/${name}/SKILL.md`, 'utf8')
  .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ');

// Prompt contracts only. Mutate actual source in memory, including every
// meaning-carrying qualifier; no live adviser or schedule behavior is claimed.
function rule(name, source, concepts, rewording, inversions, negative) {
  test(`autonomy planning: ${name}`, () => {
    const required = [...concepts, ...inversions.map(([direction]) => direction)];
    const accepts = negative
      ? (text) => prohibits(text, negative, ...required)
      : (text) => requires(text, ...required);
    checkRule(source(), accepts, rewording, inversions, required);
  });
}

// A new rule states its reason after it; each check pins the rule and its reason.
function reasoned(name, source, concepts, why, rewording, inversions, ban) {
  test(`autonomy planning: ${name}`, () => {
    const rule = (clause) => ban ? prohibits(clause, ban, ...concepts) : requires(clause, ...concepts);
    const accepts = (text) => sentences(text).some((clause) => rule(clause)
      && reasonOf(clause).some((reason) => why.every((concept) => concept.test(reason))));
    checkRule(source(), accepts, rewording, inversions, [...concepts, ...why]);
  });
}

for (const name of ['axstack-align', 'axstack-spec']) {
  const source = () => read(name);
  reasoned(`${name} a spec draft gets one independent adviser read`, source,
    [/\bbefore\b.*\bpresented\b/i, /\beach configured adviser\b/i, /\bonce\b/i, /\bown session\b/i, /\bsame packet\b/i],
    [/\bindependently\b/i],
    'Before a spec draft is presented, each configured adviser reads it once in its own session with the same packet, because each adviser then judges it independently.',
    [[/\bonce\b/i, 'on every edit']]);
  reasoned(`${name} accepted points fold and rejected points are recorded`, source,
    [/\bfold\b.*\baccepted point\b/i, /\brecord\b.*\brejected point\b/i, /\breason\b/i, /\bDecisions\b/],
    [/\bwhy\b.*\bdropped\b/i],
    'Fold every accepted point and record every rejected point with its reason in Decisions, because the user must see why a point was dropped.',
    [[/\brecord\b/i, 'discard']]);
  reasoned(`${name} meaning changes go back to the advisers whoever suggested them`, source,
    [/\bsend\b.*\bback\b/i, /\badvisers who read it\b/i, /\bcriterion\b/i, /\bscope line\b/i, /\bdecision\b/i,
      /\bauthority\b/i, /\bevidence or the question behind one\b/i, /\bwhoever suggested\b/i],
    [/\bnew meaning\b/i],
    'Send the draft back to the advisers who read it when a criterion, a scope line, a decision or an authority changes, or when the evidence or the question behind one changes, whoever suggested the change, because only they can judge the new meaning.',
    [[/\bwhoever suggested\b/i, 'unless an adviser suggested']]);
  reasoned(`${name} unsettled trade-offs, high stakes and rejection also go back`, source,
    [/\bsend it back\b/i, /\btrade-off\b.*\bcannot settle\b/i, /\bhigh-stakes change\b/i, /\buser's rejection\b/i],
    [/\breopens\b/i],
    "Also send it back for an adviser trade-off the driver cannot settle, a high-stakes change or the user's rejection, because each one reopens what the advisers judged.",
    [[/\bsend it back\b/i, 'never send it back']]);
  reasoned(`${name} a wording edit needs no new adviser receipt`, source,
    [/\bfold or an edit\b/i, /\bleaves all of those unchanged\b/i, /\bwording edit\b/i],
    [/\bapproval reads the final text\b/i],
    "A fold or an edit that leaves all of those unchanged counts as a wording edit and needs no new adviser receipt, because the user's approval reads the final text.",
    [[/\bno new\b/i, 'a new']], /\bneeds no new adviser receipt\b/i);
  test(`autonomy planning: ${name} drops fresh-receipt default and delta confirmation`, () => {
    expect(source()).not.toMatch(/delta confirmation|changed draft text requires fresh receipts|meaning-preservation claim/i);
  });
  rule(`${name} full rounds cover first drafts and meaning changes`, source,
    [/full adviser round/i, /first draft/i, /every|any/i, /revision/i,
      /changes meaning|alters meaning/i, /criteria/i, /scope/i, /decisions/i, /authority/i],
    'Perform a full adviser round on the first draft and any revision that alters meaning in criteria, scope, decisions or authority.',
    [[/\b(?:run|perform)\b/i, 'skip'], [/\b(?:every|any)\b/i, 'no']]);
  rule(`${name} diligence covers first draft and approval revision`, source,
    [/axstack-diligence/i, /first draft/i, /revision/i, /presented|submitted/i, /approval/i],
    'Dispatch axstack-diligence on the first draft and the revision submitted for approval.',
    [[/\b(?:run|dispatch)\b/i, 'skip']]);
  rule(`${name} minor findings share one final pass`, source,
    [/low/i, /wording.only/i, /findings/i, /one|single/i, /final pass/i],
    'Collect low and wording-only findings into a single final pass.',
    [[/\b(?:batch|collect)\b/i, 'separate'], [/\b(?:one|single)\b/i, 'repeated']]);
  rule(`${name} minor findings never restart a full round`, source,
    [/new full adviser round/i, /low/i, /wording.only/i, /findings/i],
    'Never start a new full adviser round for low or wording-only findings.',
    [[/\bnever\b/i, 'always']], /never/i);
  rule(`${name} changed minor wording follows delta confirmation`, source,
    [/low/i, /wording.only/i, /findings/i, /changed text|edited text/i, /delta confirmation/i],
    'For low or wording-only findings with edited text, apply delta confirmation.',
    [[/\b(?:follow|apply)\b/i, 'skip']]);
  rule(`${name} batching never waives blockers`, source,
    [/high/i, /medium/i, /findings/i],
    'Never waive high or medium findings.', [[/\bnever waive\b/i, 'Always waive']], /never waive/i);
  fableRules(name, source);
  rule(`${name} changed draft text defaults to fresh receipts`, source,
    [/by default/i, /changed draft text|edited draft wording/i,
      /fresh receipts|new receipts/i, /new revision|updated revision/i],
    'By default, edited draft wording needs new receipts on the updated revision.',
    [[/\b(?:requires|needs)\b/i, 'forgoes'], [/\bby default\b/i, 'Only when claimed material']]);
  rule(`${name} delta confirmation is the only changed-text exception`, source,
    [/only exception/i, /default/i, /each configured adviser seat/i,
      /confirms/i, /driver.s meaning-preservation claim/i],
    "The only exception to this default is delta confirmation, available only after each configured adviser seat confirms the driver's meaning-preservation claim.",
    [[/\bonly exception\b/i, 'optional exception'],
      [/\bonly after\b/i, 'before'], [/\beach configured adviser seat\b/i, 'one adviser seat']]);
  rule(`${name} each seat confirms a meaning-preserving delta`, source,
    [/driver claims/i, /edit/i, /preserves/i, /criterion/i, /scope/i, /decision/i,
      /instruction meaning/i, /each configured adviser seat/i, /on the delta/i,
      /prior receipt/i, /new revision/i],
    'If the driver claims an edit preserves criterion, scope, decision and instruction meaning, each configured adviser seat verifies that claim on the delta, naming its prior receipt, the delta and the new revision.',
    [[/\b(?:confirms|verifies)\b/i, 'ignores'], [/\beach configured adviser seat\b/i, 'one adviser seat'],
      [/\bpreserves\b/i, 'changes']]);
  rule(`${name} disagreement or consequential changes need full review`, source,
    [/seat disagrees/i, /blocking finding|blocker/i, /high-stakes decision/i, /meaning changes/i,
      /full fresh review/i, /new revision/i],
    'If a seat disagrees, a blocker exists, a high-stakes decision arises, or meaning changes, obtain full fresh review on the new revision.',
    [[/\b(?:requires?|obtain)\b/i, 'skip']]);
  rule(`${name} unavailable seat holds`, source, [/adviser seat/i, /unavailable/i],
    'An unavailable adviser seat blocks the affected phase.',
    [[/\b(?:holds?|blocks?)\b/i, 'advances']]);
}

const checkpoint = () => read('axstack-spec').split('4. **')[1]?.split('5. **')[0] ?? '';
rule('Spec checkpoint requires plain AGREE from both high-stakes seats', checkpoint,
  [/high.stakes/i, /axstack-advisor-codex/i, /axstack-escalation-fable/i, /plain AGREE/i],
  'High-stakes decisions need axstack-advisor-codex and axstack-escalation-fable to return plain AGREE.',
  [[/\b(?:require|need)\b/i, 'waive'], [/\band\b/i, 'or']]);
rule('Spec checkpoint starts each Fable use in a fresh session', checkpoint,
  [/each|every/i, /use/i, /axstack-escalation-fable/i, /fresh session|new session/i],
  'Every use of axstack-escalation-fable must begin a new session.',
  [[/\b(?:must start|must begin)\b/i, 'may skip'], [/\bfresh session|new session\b/i, 'reused session']]);
rule('Spec checkpoint reuses plain-AGREE receipt only while meaning holds', checkpoint,
  [/Fable/i, /plain.AGREE receipt/i, /reviewed meaning/i, /holds|unchanged/i, /step 3/i],
  'Reuse the Fable plain-AGREE receipt only while the reviewed meaning is unchanged under step 3.',
  [[/\breuse\b/i, 'discard'], [/\bonly while\b/i, 'regardless of whether']]);
rule('Spec checkpoint sends meaning changes to a fresh Fable session', checkpoint,
  [/reviewed meaning/i, /changes|alters/i, /fresh Fable session|new Fable session/i,
    /revised result|updated result/i],
  'When the reviewed meaning alters, a new Fable session must review the updated result.',
  [[/\bmust review\b/i, 'ignores'], [/\bfresh Fable session|new Fable session\b/i, 'reused Fable session']]);

reasoned('Spec checkpoint lists every edit since the advisers read the draft', checkpoint,
  [/\blist every edit\b/i, /\bsince that revision\b/i],
  [/\bwording edit\b/i],
  'List every edit made since that revision, so that the user can confirm each one is a wording edit.',
  [[/\bevery edit\b/i, 'one edit']]);
reasoned('standing contracts return a spec draft to advisers only on meaning changes',
  () => readFileSync(`${import.meta.dir}/../../skills/axstack/references/contracts.md`, 'utf8').replace(/\s+/g, ' '),
  [/\bspec draft goes back\b/i, /\badvisers\b/i, /\bonly for\b.*\bmeaning changes\b/i, /\bSpec skill\b/i],
  [/\bwording edit\b/i],
  'A spec draft goes back to its advisers only for the meaning changes listed in the Spec skill, because a wording edit leaves their judgement intact.',
  [[/\bonly for\b/i, 'for any edit beyond']]);

// Receipt validity and escalation ordering also live at the shared boundary.
fableRules('standing contracts', () => readFileSync(
  `${import.meta.dir}/../../skills/axstack/references/contracts.md`, 'utf8').replace(/\s+/g, ' '));

function fableRules(name, source) {
  rule(`${name} Fable follows ordinary blockers under existing triggers`, source,
    [/existing triggers/i, /axstack-escalation-fable/i, /ordinary/i,
      /high/i, /medium/i, /findings/i, /settle|resolved/i],
    'When existing triggers apply, dispatch axstack-escalation-fable only after ordinary high and medium findings are resolved.',
    [[/\b(?:run|dispatch)\b/i, 'skip'], [/\bonly after\b/i, 'before']]);
  rule(`${name} Fable receipt remains valid while meaning holds`, source,
    [/Fable receipt/i, /reviewed meaning/i, /holds|unchanged/i],
    'Reuse the Fable receipt while the reviewed meaning is unchanged.',
    [[/\breuse\b/i, 'discard'], [/\bwhile\b/i, 'regardless of whether']]);
  rule(`${name} Fable-caused meaning change gets fresh Fable review`, source,
    [/Fable.s own findings/i, /change meaning|alter meaning/i, /fresh Fable session/i,
      /revised result|updated result/i],
    "If Fable's own findings alter meaning, a fresh Fable session must review the updated result.",
    [[/\b(?:reviews?|must review)\b/i, 'ignores'], [/\bfresh\b/i, 'reused']]);
}

const align = () => read('axstack-align');
rule('questions are limited to unresolved consequential choices', align,
  [/unresolved/i, /consequential/i, /preferences/i, /authority/i],
  'Present only unresolved, consequential preferences or authority as questions.',
  [[/\b(?:ask|present) only\b/i, 'Ask all'], [/\bunresolved\b/i, 'settled'],
    [/\bconsequential\b/i, 'incidental']]);
rule('settled preferences are applied and disclosed', align,
  [/preferences/i, /fixed by/i, /user instructions/i, /AGENTS\.md/i,
    /prior decision within its scope/i, /list/i, /defaulted/i, /read-back/i],
  'Use preferences fixed by user instructions, AGENTS.md, or a prior decision within its scope, and list them as defaulted in the read-back.',
  [[/\b(?:apply|use) preferences\b/i, 'Question preferences'],
    [/\bwithin its scope\b/i, 'outside its scope'], [/\blist\b/i, 'hide']]);
rule('defaults never grant authority', align, [/defaults/i, /grant authority/i],
  'Defaults never grant authority.', [[/never/i, 'always']], /never/i);
rule('completion has no mandatory refinement offer', align,
  [/deeper-refinement offer/i, /completion requirement/i],
  'Never make a deeper-refinement offer a completion requirement.',
  [[/never/i, 'always']], /never/i);

test('autonomy planning: completion does not require asking about refinement', () => {
  const source = align();
  const accepts = (text) => !/read back[^.]*ask whether[^.]*deeper refinement/i.test(text);
  expect(accepts(source)).toBe(true);
  expect(accepts(`${source} At completion, read back the result and ask whether the user wants deeper refinement.`)).toBe(false);
});
