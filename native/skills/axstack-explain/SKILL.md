---
name: axstack-explain
description: Explain, show me how something works, draw a diagram or compare options. Teach, quiz or drill me only on request.
---

# Explain

Apply [Shared rules](../axstack-observe/SKILL.md#shared-rules). Start directly
from the user's question. By default, lead with a short answer and show the
visual inline in chat. Keep explanations in chat and use `axstack-publish`
only on a separate explicit request to publish an article.

If one lookup settles a routine low-risk fact, check a current authoritative
source yourself, cite it and answer. Skip the worker, verifier and visual.
“When does the library open today?” is one lookup. “How does a returned
book reach the next reader?” requires tracing a path.

## Check the answer and visual

For a path, a comparison or behavior involving several claims, coordinate
the work from the main thread. For every check and recheck, choose a verifier
outside every lab that wrote, added or changed any part of the facts, answer
or visual. Exclude the main thread's lab too if it contributed.

1. Delegate fact finding to one worker following Observe. Give it the
   question and relevant sources. Have it gather facts from code, Git
   history, docs and live state, pin each to a source and revision, and
   record when it observed live state. Ask it to return the cited facts
   and a draft visual together.
2. Send the verifier the original question, the pinned facts and the complete
   answer as the user will see it. Include every sentence, every citation
   and the visual. Have the verifier check each claim, citation, number,
   diagram node and edge against the original sources and try to disprove
   each one. Ask for evidence or a counterexample.
3. Return any failed claim and counterexample to the worker. Get a fresh
   check of the corrected draft. Mark anything still unproven as **unknown**.
4. Send every later addition or change back to a verifier for a recheck.
   Omit anything still unchecked. Only then render inline from the main thread.

If no independent lab is available, say so. Use “verified” only for what
the verifier confirmed.

## Choose the visual

| Mermaid with ELK | Inline HTML |
| --- | --- |
| Boundaries, flows, states | Charts, trends, comparisons of several measures |
| Sequences, data models, ticket order | Annotated code, walkthroughs |
| Split above about 15 nodes | Needs color, hierarchy or side-by-side layout |
| Keep it readable in an issue or pull request too | Show it in chat only |

Where the diagram type supports ELK, set `layout: elk` under `config` in
the diagram's YAML frontmatter. Keep the sequence diagram's own layout.
Keep labels short and omit semicolons because Mermaid breaks lines there.
Before sharing, check that the rendered image shows exactly the verified
nodes and full labels. If no renderer is available, say it was not rendered.

Build HTML as one self-contained page with no outside loads. Override the
embed's base background so `html`, `body` and the outer wrapper stay
transparent. Tint cards with the host's theme variables at up to 33%
background opacity. Keep text and data marks opaque. Preview at
narrow and wide widths in both light and dark modes. Render once and give
a text alternative.

## Teach only on request

Start teaching, quizzing or drilling only when the user explicitly asks.
Base each question on checked facts. Ask one question and end the message
there. Wait for the reply without adding hints or answers.

After a wrong answer, ask a narrower question. Explain directly only after
two or three failed attempts or when the user says “just tell me”. Raise
the level only after repeated unprompted success. Revisit earlier material
as you go.

Adapted from [socratic-tutor](https://github.com/janestreet/agent_skills) ([MIT notice](https://github.com/axatbhardwaj/axstack/blob/main/notices/socratic-tutor/LICENSE.md)).
