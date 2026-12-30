# Six Markdown skills for T3 Code

Start with the skill that fits your request. A bounded change can go
straight to **Act**.

| Skill | Example request |
| --- | --- |
| [Observe](skills/axstack-observe/SKILL.md) | Why does the export sometimes split one name into two fields? |
| [Orient](skills/axstack-orient/SKILL.md) | Help me decide how the export should handle commas in names. |
| [Decide](skills/axstack-decide/SKILL.md) | Compare quoting strategies and plan a round-trip test. |
| [Act](skills/axstack-act/SKILL.md) | Fix CSV quoting and verify that “Lee, Jo” stays in one field. |
| [Explain](skills/axstack-explain/SKILL.md) | Draw a diagram in chat showing how the parser handles quoted commas. |
| [Publish](skills/axstack-publish/SKILL.md) | Publish the export guide privately at `https://example.org/export`. |

**Explain** uses visuals in chat and teaches or quizzes only when asked.
**Publish** requires an explicit request naming one article, one address
and its audience (private or public).

## Add the skills

Use a trusted checkout of this repository. Keep the six folders under
`native/skills/` together because the other skills link to Observe's shared rules.
They need no build, installer or Axstack command. They are separate from v12.

1. Choose the skills folder for the provider used by your T3 session.
   Codex uses `~/.agents/skills/` and Claude Code uses `~/.claude/skills/`.
   Antigravity lists `~/.gemini/config/skills/` as its location. Discovery
   there still needs verification in a signed-in profile.
2. Show hidden files and inspect both paths, including parent folders.
   Some providers share a managed directory through links. Use its owner's
   update procedure once at the shared source. Leave those links in place.
   Stop on unknown links, uncertain ownership or concurrent edits.
3. For a fresh install, create missing folders under a trusted location.
   Copy the six folders side by side without overwriting or merging anything.
   For an authorized manual replacement, first stop use of the affected
   skills and move each conflicting folder intact to a fresh backup outside
   discovery. Preserve local edits, instructions and unrelated skills.
4. Compare the copies with the source. Each folder should contain just its
   matching `SKILL.md`. Start a fresh T3 session, check that all six names
   appear and ask for `axstack-observe` explicitly. Repeat for each provider.

If copying stops midway or you want to roll back, move only the copies you
added to a separate safe place, including partial files and any later edits.
Restore the saved folders under their original names and recheck each provider.
If you cannot tell which files changed, stop and compare them before moving
anything. Manual copies have no automatic integrity check or rollback.
