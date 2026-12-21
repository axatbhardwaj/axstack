---
name: axstack-publish
description: Explicitly request publication of an Explain article.
---

# Publish

Apply [contracts](../axstack/references/contracts.md). Only the owning driver
publishes. Use [T3 dispatch](../axstack/references/t3-runtime.md) for all
children. Keep evidence private. Agents never handle reader passwords, run
`notes reader show` or allocate a TTY. Require secret-free output.

## 1. Bind consent

Require explicit authority for one article, one slug and one mode, private
or public. Creation and past publication grant no further access. Promotion,
unpublishing, reader changes and grants each need their own request.
Clarify ambiguous scope before publication.

Read `~/.config/axstack/publish.json`. Validate `sshHost` with
`^[A-Za-z0-9][A-Za-z0-9.-]*$` and slug with `^[a-z0-9][a-z0-9-]{0,63}$`.
Require `publicOrigin` and `docsOrigin` to be HTTPS origins without
credentials, path, query or fragment. Never guess missing values. Run
`notes` on that host over non-TTY SSH and quote remote arguments safely.
Never interpolate unchecked input.

Read `notes status --slug <slug>`. State article, mode, slug, existing audience
and target. Public uses `<publicOrigin>/<slug>/`. Private uses the returned
SlashDocs URL at `docsOrigin`. For new documents give origin and slug, then
the allocated URL. Warn before making shared content world-readable.
Never ask for or apply an audience in public mode.

### Private sharing

Before publishing run `notes audience list`. Require one JSON line with
`audiences` entries containing name, title, reader, folder, disabled and
pending. On failure check `notes --help`. If the command is absent ask
nothing. Other errors hold sharing and must be reported. Separately authorized
publication can proceed.

Ask once only for a demonstrably unshared slug with complete enabled
audiences (`disabled: false`, `pending: null`). A new slug has `private: null`.
For an existing slug require both `private.audience` and `private.share`
explicitly null. Unreadable, ambiguous or pending status holds sharing.

Offer eligible titles and “none”. Warn that sharing existing documents exposes
earlier versions. Only an explicit selection authorizes that slug and audience.
Never infer membership. Declining does not revoke access. Silence grants nothing.

## 2. Prepare the final artifact

Before assigning the author, plan both [review dispatches](../axstack/references/t3-runtime.md#paired-review)
with the proposed writing lab and actual coordinator model, because the
author assignment must leave both reviewers eligible.

Give one `axstack-author` the [article brief](references/review-briefs.md),
sources, [article design and theme](../axstack-explain/references/design.md)
and [Neon](../axstack-explain/references/neon.md). Use standalone HTML. No word cap.
Show reading time near the headline. [Redact](../axstack-explain/SKILL.md#3-verify-and-deliver)
in public mode.

Apply [page rules and exact-byte resource checks](../axstack-explain/references/inline-pages.md).
Embed only [checked SVG with inline viewer assets](../axstack-explain/references/mermaid.md#html-figures).
Use the narrowest fitted width for the label gate. Map figure ground, ink,
muted lines, surface and accent to the article palette. Never include a
Mermaid or Pele runtime.

Save `final.html`, byte count and SHA-256. Follow [visual QA](../axstack-explain/references/visual-qa.md)
and [delivery gates](../axstack-explain/references/delivery.md). Give both
blind reviewers the same final bytes and require both verified approvals
before publishing, because the two verdicts must cover the artifact sent.
Missing evidence or failed checks hold publication.

## 3. Publish and verify

Send at most 5,000,000 verified bytes on stdin. Use the validated host, slug
and literal mode.

```sh
ssh -T "$HOST" notes publish --mode "$MODE" --slug "$SLUG" < final.html
```

Require exit zero and one JSON line with `url`, `doc`, `version` and `sha256`.
Match origin, target and digest. Resolve ambiguity with `notes status --slug <slug>`
before retry. Hold success claims on mismatch. If `overwrote_external_edit`
is true report it and the preserved version.

Verify in a real anonymous Playwright MCP browser.

- **Public** — require the exact target and matching SHA-256 of response body
  bytes before DOM processing.
- **Private** — confirm SlashDocs redirects to sign-in leading to Dex. Require
  status published, matching live version and SHA-256, with no pending state.
  Only a separately authorized reader test proves reader access.

Only after verified private publication and affirmative selection run
`notes grant add --slug <slug> --audience <name>` with the exact selected
name safely quoted. Require exit zero and one secret-free JSON line matching
slug, audience, published doc and selected folder. Report publication and
sharing separately. Failed grants leave sharing incomplete. Return URL, version,
digest, live proof and unresolved limits. The owner shares reader credentials separately.
