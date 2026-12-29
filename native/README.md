# Four Markdown skills for T3 Code

Start with the phase that fits your request. For example, ask **Observe**
to “Compare the export ticket with the open PR and current code. What still
breaks for a name like Lee, Jo? Leave the files alone.”

| Skill | When to use it |
| --- | --- |
| [Observe](skills/axstack-observe/SKILL.md) | Check a fact or investigate conflicting evidence |
| [Orient](skills/axstack-orient/SKILL.md) | Work out which behavior the user needs |
| [Decide](skills/axstack-decide/SKILL.md) | Test a design, write a spec or plan the work |
| [Act](skills/axstack-act/SKILL.md) | Make and verify an authorized change |

A bounded request can go straight to **Act**. Try “Fix quoting in the CSV
exporter, keep the headers and verify a round trip with Lee, Jo.”

## Add the skills

Use a trusted checkout of this repository. The four folders under
`native/skills/` belong together because they share guidance in Observe.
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
   Copy the four folders side by side without overwriting or merging anything.
   For an authorized manual replacement, first stop use of the affected
   skills and move each conflicting folder intact to a fresh backup outside
   discovery. Preserve local edits, instructions and unrelated skills.
4. Compare the copies with the source. Each folder should contain just its
   matching `SKILL.md`. Start a fresh T3 session, check that all four names
   appear and ask for `axstack-observe` explicitly. Repeat for each provider.

If copying stops midway or you want to roll back, move only the copies you
added to a separate safe place, including partial files and any later edits.
Restore the saved folders under their original names and recheck each provider.
If you cannot tell which files changed, stop and compare them before moving
anything. Manual copies have no automatic integrity check or rollback.
