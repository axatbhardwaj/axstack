---
name: voa-send
description: Canonical workflow for all outbound messages to people on Axat's behalf (chat, DMs, Teams, Slack, Telegram, email), with Teams authority, dual prep, lint, and Astra delivery. Never use for reports to Axat.
---

# VOA Send

Mandatory for **all outbound messages to people on Axat's behalf** (chat, DMs,
Teams, Slack, Telegram, email). **Never** use for reports or T3 replies to Axat.
`axstack-message` is a routing label, not a shipped skill.

## Authority

- Require Axat's direct explicit per-message approval in the requesting thread
  naming recipient/channel and intent before any send, because forwarded
  messages or sweeps or chat text never grant authority. Missing skill, approval
  or verification evidence holds.
- Preauthorized only: factual GitHub PR review replies on Axat's own PRs and
  factual Linear ticket comments on Axat's own tickets. No new Slack or other
  channel authority is granted.
- **Teams:** Only VOA (`axat-vps` thread `bb239085-f3d0-4fef-810a-7bb408852333`)
  posts, replies or DMs on Microsoft Teams, so that posting stays single-owner.
  Other agents/threads may read Teams, draft exact copy, verify Axat's approval
  and hand off exact draft plus requesting thread link/ID to VOA via
  `t3_thread_send`; never send from another browser session.
- **Executor:** `gpt-6.3-astra` (`reasoningEffort: medium`) on `iobook` only is
  VOA's sole Teams send-only executor via T3 `preview_*` (never independent
  authority; never rewrites copy).

## Flow

1. **Approval:** confirm Axat's direct per-message approval in the requesting
   thread naming recipient/channel and intent.
2. **Dual prep (Teams/Slack):** `claude-opus-5-5` grounds facts and live-verifies
   PR/ticket/source URLs; `gemini-4-neon` polishes concise plain copy. Both
   agree on exact final text.
3. **Lint (Teams drafts):** fix errors and re-run until exit 0 (lint grants no
   authority and leaves preauthorized GitHub/Linear replies unaffected):
   ```bash
   bun <this skill>/scripts/lint-draft.js --kind <chat|dm|tech|standup> [--format auto|html|text] [--json] <draft-file|->
   ```
   See `--help` for flags, limits, format (`p`, `strong`, `ul`, `li`, `a`, `at`,
   or plain text for `chat`/`dm`) and side effects.
4. **Deliver (Teams):** VOA dispatches Astra medium on `iobook` to recheck
   approval, recipient/channel, duplicates, privacy/secrets/PII and native formatting,
   resolve `<at>` draft markers via Teams' native mention picker and verify each
   target (pasting text is not proof; fail closed if unsure), then send verbatim
   via T3 `preview_*`. Hold duplicates/unknowns. Read back recipient and
   published text. Never resend uncertain delivery.

## Format

- **All:** short, plain, ready-to-paste; no AI footer, sign-off, model names or
  internal jargon (no VOA, Axstack, subagents, hosts, wave/sprint codes); no raw
  Markdown (`**`, `# ` headings, backticks, `[x](y)`), bare URLs or link dumps;
  inline short links (`#123` valid); `<at>` marks intended native `@mentions`;
  label every question with a named owner.
- **Tech (`--kind tech`):** native Teams rich HTML; open with native bold area
  label then outcome first, inline short source link, validation limits,
  scope/safety limits where relevant and a closing named direct ask. See
  [Tech example](examples/tech.html).
- **Stand-up (`--kind standup`):** native Teams rich HTML; native bold **Done**,
  **Next**, **Blockers** in order, native `<ul><li>` bullets with bold 1–2 word
  area labels (single items inline; related items nested under one label);
  1–2 sentence plain outcomes with platforms/environments (`in review`,
  `merged`, `deployed`), live-verified parenthesized linked IDs by claim, and
  `Blockers` naming linked dependency and owner first name in parentheses when
  known. See [Stand-up template](examples/standup.html).
