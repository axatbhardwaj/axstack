// Stateless R4 race evidence check: a ready race plan plus recorded runs -> facts and gaps.
// It never selects, approves or stores anything, because only the owner decides from evidence.

const VERIFY_FIELDS = ['artifactDigest', 'environment', 'observed'];
const present = (value) => typeof value === 'string' && value.length > 0;
const list = (value) => (Array.isArray(value) ? value : []);

// Gaps shared by every recorded run, so that each role is held to the planned binding and inputs.
function runGaps(planned, rec, e) {
  const gaps = [];
  if (!present(rec.runId)) gaps.push('run missing');
  if (rec.lab !== planned?.lab) gaps.push(`lab ${rec.lab} is not ${planned?.lab}`);
  if (rec.model !== planned?.model) gaps.push(`model ${rec.model} is not ${planned?.model}`);
  if (rec.base !== e.base) gaps.push(`base ${rec.base} is not ${e.base}`);
  if (rec.brief !== e.brief) gaps.push('brief changed');
  return gaps;
}

// Head of the named candidate, so that judgments and verification must cover the exact candidate bytes.
function headGap(rec, heads, subject = rec.subject) {
  if (!Object.hasOwn(heads, subject)) return `subject ${subject} is not a candidate`;
  return rec.head === heads[subject] ? null : `head ${rec.head} is not ${subject} head ${heads[subject]}`;
}

/**
 * Check race evidence against a ready plan from writer-race.js.
 * @param {{ action: string, mode?: string, reviewLab?: string, slots: any[] }} plan
 * @param {any} e recorded base, brief digest, contributors, candidates, challenges, verification and optional review
 * @returns {{ facts: any, gaps: string[] }}
 */
export function checkRaceEvidence(plan, e) {
  if (plan?.action !== 'plan' || !Array.isArray(plan.slots)) return { facts: {}, gaps: ['plan: not a ready race plan'] };
  const gaps = [];
  const add = (who, items) => { for (const g of items) if (g) gaps.push(`${who}: ${g}`); };
  const slots = Object.fromEntries(plan.slots.map((s) => [s.slot, s]));
  if (!present(e?.base)) add('evidence', ['base missing']);
  if (!present(e?.brief)) add('evidence', ['brief missing']);

  // Candidates: one isolated worktree per planned author, with distinct workspaces and heads.
  const authors = plan.slots.filter((s) => s.isolation === 'worktree');
  const heads = {};
  for (const s of authors) {
    const recs = list(e?.candidates).filter((c) => c?.slot === s.slot);
    if (recs.length !== 1) { add(s.slot, [recs.length ? 'duplicate' : 'missing']); continue; }
    const c = recs[0];
    heads[s.slot] = c.head;
    add(s.slot, [...runGaps(s, c, e), present(c.head) ? null : 'head missing',
      c.isolation === 'worktree' ? null : `isolation ${c.isolation} is not worktree`,
      present(c.workspace) ? null : 'workspace missing']);
  }
  const cands = list(e?.candidates);
  const same = (field) => cands.length > 1 && present(cands[0]?.[field]) && cands.every((c) => c?.[field] === cands[0][field]);
  if (same('workspace')) add('candidates', ['identical workspace']);
  if (same('head')) add('candidates', ['identical head']);

  // Challenges: exactly one fresh judgment per planned subject, at that subject's head.
  for (const c of list(e?.challenges)) if (!slots[c?.slot]?.subject) add(c?.slot, ['unplanned']);
  for (const s of plan.slots.filter((x) => x.subject)) {
    const recs = list(e?.challenges).filter((c) => c?.slot === s.slot);
    if (recs.length !== 1) { add(s.slot, [recs.length ? 'duplicate' : 'missing']); continue; }
    const c = recs[0];
    add(s.slot, [...runGaps(s, c, e), c.subject === s.subject ? null : `subject ${c.subject} is not ${s.subject}`,
      c.subject === s.subject ? headGap(c, heads) : null, ['pass', 'fail'].includes(c.verdict) ? null : 'verdict missing']);
  }

  // Verification: the planned verifier observed one candidate's exact head with complete evidence.
  const v = e?.verification;
  if (!v) add('verifier', ['missing']);
  else {
    add('verifier', [...runGaps(slots.verifier, v, e), headGap(v, heads),
      ...VERIFY_FIELDS.map((f) => (present(v[f]) ? null : `${f} missing`)),
      list(v.commands).length ? null : 'commands missing']);
  }

  // Review stays with the reserved lab, so that no contributing lab reviews its own race.
  const contributors = e?.contributors;
  if (!Array.isArray(contributors)) add('contributors', ['missing']);
  else if (contributors.includes(plan.reviewLab)) {
    add('contributors', [`reserved review lab ${plan.reviewLab} contributed`]);
  }
  const r = e?.review;
  if (r) {
    add('formal-review', [...runGaps(slots['formal-review'], r, e),
      r.head === v?.head ? null : `head ${r.head} is not verified head ${v?.head}`]);
  }

  // Every run is fresh, so that no author, judge, verifier or reviewer run counts twice.
  const ids = [...cands, ...list(e?.challenges), v, r].map((x) => x?.runId).filter(present);
  for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) add('runs', [`run ${id} reused`]);

  // Facts carry no workspace paths or account data, so that output stays free of private details.
  const facts = { mode: plan.mode, base: e?.base, brief: e?.brief, contributors: list(contributors),
    candidates: cands.map((c) => ({ slot: c?.slot, lab: c?.lab, head: c?.head })),
    challenges: list(e?.challenges).map((c) => ({ slot: c?.slot, subject: c?.subject, verdict: c?.verdict })),
    verification: v ? { subject: v.subject, head: v.head, artifactDigest: v.artifactDigest } : null,
    review: r ? { lab: r.lab, head: r.head } : 'not recorded' };
  return { facts, gaps };
}
