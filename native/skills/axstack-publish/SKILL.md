---
name: axstack-publish
description: Use for “publish this article” to a private or public document URL. Exclude npm, packages, releases and pull requests.
---

# Publish

Apply [Shared rules](../axstack-observe/SKILL.md#shared-rules). Only the owning
thread publishes. Workers never publish. Keep evidence private. Require
secret-free output. Never handle reader passwords, run `notes reader show`
or allocate a TTY. The owner shares reader credentials separately.

Require an explicit request for one article, one slug and one mode, private
or public. Creation (including via axstack-explain) and past publication grant
nothing more. Promotion, unpublishing, reader changes and grants each need
their own request. If any part is missing or unclear, ask and wait before sending.
Never assume a mode. If the slug fails `^[a-z0-9][a-z0-9-]{0,63}$`, suggest
a valid one and wait for approval. Never change it yourself.

Read `~/.config/axstack/publish.json`. Validate `sshHost` with
`^[A-Za-z0-9][A-Za-z0-9.-]*$`. Require `publicOrigin` and `docsOrigin` to be
HTTPS origins without credentials, path, query or fragment. Stop on invalid
or missing values. Never guess. Run `notes` on that host over non-TTY SSH.
Quote remote arguments safely. Never interpolate unchecked input.

Run `notes status --slug <slug>` first. State the article, mode, slug,
existing audience and target. Public uses `<publicOrigin>/<slug>/`. Warn
before making shared content world-readable. In public mode never ask for
or grant an audience. Private uses the returned document URL at `docsOrigin`.
For new documents give origin and slug, then the allocated URL.

## Check private sharing

Before private publication run `notes audience list`. Require one JSON line
with `audiences` entries containing `name`, `title`, `reader`, `folder`,
`disabled` and `pending`. On failure hold sharing and check `notes --help`.
If the command is absent, ask nothing. Report other errors. Separately
authorized publication can proceed.
Unreadable, ambiguous or pending status blocks questions and sharing.
Offer or accept only complete entries with `disabled: false` and `pending: null`.
Unshared means `private: null` if new, otherwise both `private.audience` and
`private.share` explicitly null.

Accept a named audience only if exactly one eligible entry matches. For an
unshared slug with eligible entries and no valid choice, ask once. Offer
eligible titles and “none”. If sharing exposes earlier versions, warn and wait
for confirmation before sending, even for a named audience. Skip this pause for
new documents or updates without sharing. End the turn when asking. Send nothing
until answered. “None” counts. Only explicit choice authorizes that slug and audience.
Never infer membership. Silence grants nothing. Declining revokes nothing.

## Check the final article

Plan the writing lab and required outside reviews together before
assigning one author (both outside labs by default, or one under
[Observe's fallback](../axstack-observe/SKILL.md#evidence-and-council)).
Give the author the brief and sources. Use standalone HTML with reading time
near the headline and no word cap. In public mode strip private IDs, paths,
messages, prompts, credentials and internal records from content, data and metadata.
Save UTF-8 `final.html`, byte count and SHA-256. Limit it to 5,000,000 bytes.
Embed CSS and scripts. Use data URI images and system fonts. Allow source
links. Exclude local paths, storage, cookies, modals and popups. Check
attributes, srcset, CSS imports and URLs, requests, sockets and meta refresh.
Embed diagrams as inline SVG with text alternatives. Check each rendering
against its source. Embed viewer code in the page. Omit diagram runtimes.

Before review have a verifier test these bytes in Playwright MCP at 360, 390,
728 and 1440px. Check layout, focus, accessible names, reduced motion, 4.5:1
text contrast and 12px labels at the narrowest fit. Test controls, keyboard,
scrolling, zoom and fallback. Check all images load and decode, including
lazy, CSS and dynamic images. Reject outside loads and console errors.
Save PNGs and results with hashes. The owning thread must open the saved
browser results itself. Stop before sending if they are missing, show a failed
check or do not match the final SHA-256. A reviewer's verdict cannot replace them.

Recheck reviewer eligibility, excluding every lab that wrote or repaired
the article (even discarded drafts). Give two fresh high-effort blind
reviewers from distinct labs outside all writing labs (or one under
Observe's verified quota fallback) the same round, brief, bytes, path,
size, SHA-256, source paths and revisions, claim IDs, labels, limits and
browser proof. Report the real block if no independent seat remains.
In every review and repair check each claim against its source and label,
including numbers, headings, tables, captions, branches and prior findings.
Keep headings no stronger than the body. Bound absence claims by source and
time searched. Never count context or comparators as evidence either way.

Collect all required verdicts privately before sharing findings. Verify
each [record](../axstack-observe/SKILL.md#evidence-and-council)
yourself. Match digest, round, model, lab, verdict and checks to actual
runs. Require both approvals by default, or one under the verified quota
fallback (a missing lab never erases dissent), of the same final bytes.
Missing proof or failed checks stop delivery. Return agreed fixes to the
same author with finding ID, claim ID, label, exact location, quote and
evidence. Require before and after for each fix. Preserve labels and
edit only those locations. Recheck and get fresh outside approval on
changes.

## Publish and verify

Use the validated host, literal mode and approved slug. Just before sending,
recheck the size and recompute SHA-256. Stop if the file exceeds
5,000,000 bytes or the digest differs from any required approval.
```sh
ssh -T "$HOST" notes publish --mode "$MODE" --slug "$SLUG" < final.html
```

Require exit zero and one JSON line with `url`, `doc`, `version` and `sha256`.
Match origin, target and digest. Resolve ambiguity with `notes status --slug <slug>`
before any retry. Hold success claims on mismatch. If `overwrote_external_edit`
is true report it and the preserved version.

Verify in a real anonymous Playwright MCP browser. For public, match the
exact target and SHA-256 of response body bytes before DOM processing.
For private, confirm a redirect to sign-in leading to Dex. Require status
published, matching live version and SHA-256, with nothing pending.
Only a separately authorized reader test proves reader access.

Only after verified private publication and affirmative selection run
`notes grant add --slug <slug> --audience <name>` with the exact selected
name safely quoted. Require exit zero and one secret-free JSON line matching
slug, audience, published doc and selected folder. Report publication and
sharing separately. Failed grants leave sharing incomplete. Return URL,
version, digest, live proof and unresolved limits.
