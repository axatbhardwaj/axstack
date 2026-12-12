---
name: axstack-publish
description: Use on an explicit request to publish one Explain HTML article privately or publicly through the configured notes host.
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

Read `~/.config/axstack/publish.json`. Validate `sshHost` against
`^[A-Za-z0-9][A-Za-z0-9.-]*$` and `publicOrigin` and `docsOrigin` as HTTPS
origins without credentials, path, query or fragment. Never guess missing
values. Validate slug against `^[a-z0-9][a-z0-9-]{0,63}$`. Run notes commands
over non-TTY SSH on that host with safe remote argument quoting. Never
interpolate unchecked input.

Read `notes status --slug <slug>`. State the article, mode, slug, existing
audience and target. Public goes to `<publicOrigin>/<slug>/`. Private uses the
returned SlashDocs URL at `docsOrigin`. For a new document give the origin
and slug first, then the allocated URL. Warn before making shared content
world-readable. Never ask for or apply an audience in public mode.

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

Offer the single title or the list of eligible titles and “none”. For existing
documents mention that earlier versions will also be visible. Only an explicit
selection authorizes that slug and audience. Never infer membership. Declining
does not revoke access. Unanswered questions grant nothing.

## 2. Prepare the final artifact

Give one `axstack-author` the [article brief](references/review-briefs.md),
source material, [design](../axstack-explain/references/design.md) and
[Neon](../axstack-explain/references/neon.md) guidance. Use standalone HTML,
dark only with `color-scheme: dark` unless explicitly overridden. No word cap.
Show reading time near the headline. For public mode apply
[redaction](../axstack-explain/SKILL.md#3-verify-and-deliver).

Apply the [self-contained page rules](../axstack-explain/references/inline-pages.md#page-rules)
and resource checks. Embed only [checked SVG](../axstack-explain/references/mermaid.md#html-figures)
with inline viewer assets. Use the narrowest fitted width for the label gate.
Map figure ground, ink, muted lines, surface and accent to the article palette.
Never include a Mermaid or Pele runtime.

Save `final.html`, byte count and SHA-256. Require `axstack-verifier` captures
and interaction checks at 360, 390, 728 and 1440px under
[visual QA](../axstack-explain/references/visual-qa.md). Give one cross-lab
`axstack-reviewer` the final bytes, sources and bound PNGs. Follow
[delivery](../axstack-explain/references/delivery.md). Recheck every changed
artifact. Missing evidence or failed checks hold publication. Disclose any
cosmetic findings remaining after round two.

## 3. Publish and verify

Send at most 5,000,000 verified bytes on stdin. Use the validated host, slug
and literal mode.

```sh
ssh -T "$HOST" notes publish --mode "$MODE" --slug "$SLUG" < final.html
```

Require exit zero and one JSON line with `url`, `doc`, `version` and `sha256`.
Match origin, target and digest. Resolve ambiguous results with
`notes status --slug <slug>` before any retry. Hold success claims on mismatch.
Report `overwrote_external_edit` when true and mention the preserved version.

Verify in a real anonymous browser through Playwright MCP.

- **Public** — require the exact target and matching SHA-256 of response body
  bytes before DOM processing.
- **Private** — confirm SlashDocs redirects to sign-in leading to Dex. Require
  status published, matching live version and SHA-256, with no pending state.
  Only a separately authorized reader test proves reader access.

Only after verified private publication and affirmative selection run
`notes grant add --slug <slug> --audience <name>` with the exact selected
name safely quoted. Require exit zero and one secret-free JSON line matching
slug, audience, published doc and selected folder. Report publication and
sharing separately. A failed grant leaves sharing incomplete. Return the URL,
version, digest, live proof and unresolved limits. The owner shares reader
credentials separately.
