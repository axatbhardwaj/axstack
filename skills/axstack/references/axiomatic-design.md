# Axiomatic design

## Derive the design

Record each meaningful choice's measurable functional requirement (FR), acceptance
range or observable pass condition, chosen design parameter (DP), and assumption
or evidence. Derive child FRs after choosing the parent DP, choose their DPs,
check the sibling matrix, and repeat where the design needs another split.
Stop at leaves with one writer, bounded writes and resources, defined interfaces,
and observable acceptance checks. Assess effects across branches as well as
among siblings. A meaningful unsplit choice can give its rationale in prose.

**Independence Axiom.** Prefer meeting each FR without upsetting another and
try a redesign for a cycle. Include jointly achievable residual coupling in
normal spec approval with the interaction, rejected redesign, evidence across
agreed conditions, one owner and a joint acceptance check. Refer any need to
weaken an agreed guarantee to the user for a decision. Collect available
authorized evidence when feasibility is unknown, then name the unverified
condition, its owner and the joint check still needed.

**Information Axiom.** Among designs that meet independence, prefer the greatest
probability of joint success and compare the same requirements and operating
conditions. Use information content `−log₂ P(joint success)` when evidence
supports a probability. Multiply marginal probabilities only with evidence of
statistical independence. When estimates are unavailable, record a defensible
qualitative comparison or uncertainty and the measurement that could change
the decision.

## Spec

Follow [Derive the design](#derive-the-design). Keep the authoritative matrix
in the Markdown, one `axstack-matrix` fence per split with UTF-8 JSON version 1
as shown below. Use unique split IDs and root `parent: null` or a parent
`{split, fr}` naming the row being decomposed. Identify each FR's primary DP
and mark every named cell `X` (effect), `0` (assessed no effect), or `?` (unknown).
Declare `uncoupled`, `ordered`, `coupled`, or `unknown`, with evidence for the
marks, including material zeroes. Use proposed contracts and planned checks
where evidence is still needed.

Check changed matrices and matrices first authored in Spec with
`bun skills/axstack/scripts/design-matrix.js --input spec.md`. For a fixture,
pass this reference as the input.
Read the terms even on exit 0. Correct contradictions or identify missing
evidence. Mechanical facts cover recorded relationships. Inspect the evidence
and omitted effects. An unknown or abstained claim leaves independence unproven.
Apply the coupled-design disposition even when the cycle's label is correct.
Carry the selected design, substantive findings, alternative and evidence into
the authoritative spec and disclose affected unresolved claims at approval.

Reuse a receipt only when exact document bytes and the same helper version match.
Generate a fresh external receipt when document bytes or helper version changes.
Verify the approved bytes against the receipt's SHA-256 digest and keep the
receipt outside the hashed document. Keep ordinary acceptance for simple unsplit
changes and historical specs without a retroactive matrix.

## Tickets

Follow [Independent delivery](independent-delivery.md) and
[Parallel-first](parallel-first.md). Map accepted leaves, interfaces,
constraints and interactions to independent packages when exclusive writes,
capacity and exact prerequisite evidence allow. Record cross-branch dependencies
and shared resources, then serialize conflicting writes or assign them to one
writer. For a one-way relationship, name the earliest sufficient interface or
code milestone. Group an approved coupled region under one writer with one
joint acceptance check.

## Implement

Before dispatch, reconcile ownership, actual inputs and cross-branch effects.
Run candidate leaf, operating-condition, integration and decision-sensitive
checks, and revisit the design when evidence contradicts its assumptions.
Invalidate affected consumer evidence when a producer leaf changes while
unaffected work continues.

Compare results with what the user approved. For changes to scope, guarantees,
selected design, package ownership or boundaries, or an independent versus
coupled commitment, hold only affected work, propose and check the revised
design, and obtain
[material-revision approval](../../axstack-spec/SKILL.md#material-revisions)
before consuming it.
Record nonmaterial evidence, including corrected marks and references, in the
external execution record and keep approved Markdown immutable.
For a new helper version, refresh the receipt on the exact input, apply the
same materiality test to its findings and proceed without approval for the
version alone.

## Report walkthrough

The report preserves the exact sum of inputs in thousandths for raw totals from
0 to 9.999. It displays the supplied sum rounded to two or three requested places
in a fixed-width export.

```axstack-matrix
{"version":1,"split":"report","parent":null,"claim":"uncoupled","columns":["accumulate","format"],"rows":[
  {"fr":"total","dp":"accumulate","cells":{"accumulate":"X","format":"0"}},
  {"fr":"precision","dp":"format","cells":{"accumulate":"0","format":"X"}}
],"evidence":"The formatter accepts a supplied exact sum and cannot write it. Test that the same supplied sum formats independently of the calculator implementation."}
```

```axstack-matrix
{"version":1,"split":"calculation","parent":{"split":"report","fr":"total"},"claim":"ordered","columns":["parse","add"],"rows":[
  {"fr":"amount","dp":"parse","cells":{"parse":"X","add":"0"}},
  {"fr":"sum","dp":"add","cells":{"parse":"X","add":"X"}}
],"evidence":"Parsing publishes exact thousandths before summation. A parser round-trip can run without the adder. The sum check consumes parsed values."}
```

```axstack-matrix
{"version":1,"split":"display","parent":{"split":"report","fr":"precision"},"claim":"coupled","columns":["places","slot"],"rows":[
  {"fr":"digits","dp":"places","cells":{"places":"X","slot":"X"}},
  {"fr":"fit","dp":"slot","cells":{"places":"X","slot":"X"}}
],"evidence":"More places use more space and a narrow slot reduces the displayed places. Paired slots fit the requested places across the supported range, including rounding to 10.00."}
```

- **Spec.** Compare bounded integer units and exact decimal on the same
  single-user replay. Both pass all raw-total and display checks. The
  illustrative replay requires at least 95 of 100 cases to also finish within
  200 ms. The joint counts of 98/100 and 95/100 give about 0.029 and 0.074 bits
  and favor integer units under those conditions. Concurrency could reverse
  the choice. Include the coupled
  display exception in ordinary approval. Auto-width conflicts with the
  fixed export. The display owner runs one joint check for the 5- and
  6-character slots at two and three places respectively, including rounding
  at 9.995 and the upper bound 9.999. A smaller supported range needs the
  user's decision. If template width is unverified, the display owner checks it
  and reruns the width and precision check before claiming feasibility.
- **Tickets.** Give the parser owner a thousandths round-trip and the adder
  owner an exact sum check. Start the adder at the verified parse-contract
  milestone. Start the formatter at the verified exact-sum interface milestone
  for its cross-branch input. Give the coupled display leaves and their joint
  check to the display owner. If adder and display edits share an export file,
  assign that file to one writer while the disjoint work continues.
- **Implement.** Verify that 0.004 + 0.004 produces raw total 0.008 at two
  and three places, displaying 0.01 and 0.008. Measure joint success under
  the decision-sensitive concurrent workload in Implement and revisit the
  choice if the ranking reverses. A changed parse contract invalidates affected
  sum and integration evidence. If an approved variant marked the format effect
  on the raw total `?`, record the effect measured as zero against the
  original cell in the external record and continue if commitments still hold.
  If a shared cache creates two-way interference between a previously
  independent pair, hold only the proposed coupled package for revised
  approval and let unaffected parser work continue. A label-only change in a
  separate one-writer report is checked with its ordinary acceptance check.
