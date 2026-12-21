# Article review and repair briefs

Fill from the exact Explain or Publish artifact and research record. Apply
[design](../../axstack-explain/references/design.md),
[QA](../../axstack-explain/references/visual-qa.md) and [delivery](../../axstack-explain/references/delivery.md).
Give both reviewers this same brief and round and collect their receipts
privately before sharing findings, because each judgment needs the same
evidence and independence from the other seat.

## Review brief template

```text
Article: <final.html path, byte count, SHA-256>
Research: <source record path, revision/hash, claim IDs and research labels>
Round: <shared review round>
Review: check each claim against its source and label, including headings and tables.
Return: <digest, round, model, lab, verdict and checks; findings with ID, severity,
         claim ID, label, exact location, quote, evidence and correction>
```

Include this rubric and wording rules in every review and repair brief.

- High means making a reader believe something false, a privacy leak, or a broken page.
- Medium means a specific overstated label, misquote, or wrong number.
- Phrasing preferences are low severity, never above low.
- Headings must never be stronger than the body.
- Bound absence claims with “we found no…” to the searched sources and timeframe.
- Never place context or comparators as evidence for or against a hypothesis.

## Repair brief template

For every repair finding, require a claim ID, research label, and allowed
location (heading, body or table column).
Require a before→after line for every finding in the author receipt.

```text
Input: <exact artifact path, byte count, SHA-256; research record revision/hash>
Finding: <finding ID and accepted correction>
Claim ID: <research claim ID>
Research label: <label from the research record>
Allowed location: <heading | body | named table column; exact section/cell>
Repair: <bounded wording or move/delete instruction preserving the label>
Author receipt: <finding ID, claim ID, research label, location, before→after line>
Output: <new artifact path, byte count, SHA-256>
```

Repeat the block for every accepted finding. Return changed bytes for exact-byte checks.
