# Glossary

Accepted Axstack terms. Each term is defined here once. Add a term only
when it resolves a real distinction. Sections link to the
[Axstack 3.0 spec](docs/specs/axstack-3.md) for the rules that use it.

| Term | Meaning | Spec |
| --- | --- | --- |
| Lab | Organization behind a model, independent of how it is served | [R1](docs/specs/axstack-3.md#r1--roles-and-subscription-pacing) |
| Provider | Runtime serving the model | [R1](docs/specs/axstack-3.md#r1--roles-and-subscription-pacing) |
| Headroom | Percentage of the quota window elapsed minus percentage used | [R1](docs/specs/axstack-3.md#r1--roles-and-subscription-pacing) |
| Council | One question answered independently by one seat per lab, then cross-judged | [R2](docs/specs/axstack-3.md#r2--one-council-process-with-mandatory-cross-judgment) |
| Cross-judgment | Anonymous forced ranking of proposals by judges from other labs | [R2](docs/specs/axstack-3.md#r2--one-council-process-with-mandatory-cross-judgment) |
| Candidate | One isolated proposed change at a pinned base | [R4](docs/specs/axstack-3.md#r4--competing-writers-verification-and-independent-review) |
| Writer | The agent responsible for one candidate's patch | [R4](docs/specs/axstack-3.md#r4--competing-writers-verification-and-independent-review) |
| Race | Competing writers building candidates for the same check from one base | [R4](docs/specs/axstack-3.md#r4--competing-writers-verification-and-independent-review) |
| Contributor | A lab whose edits, tests, integrations or repairs enter the candidate | [R4](docs/specs/axstack-3.md#r4--competing-writers-verification-and-independent-review) |
| Verification | Observed behavior on a specific artifact and target | [R4](docs/specs/axstack-3.md#r4--competing-writers-verification-and-independent-review) |
| Review | Independent challenge of scope, implementation and evidence | [R4](docs/specs/axstack-3.md#r4--competing-writers-verification-and-independent-review) |
| Target | A path a harness reads | [R5](docs/specs/axstack-3.md#r5--axstack-owns-harness-setup) |
| Destination | The underlying file to update | [R5](docs/specs/axstack-3.md#r5--axstack-owns-harness-setup) |
| Legacy writer | Any former entry point that still writes managed harness content | [R5](docs/specs/axstack-3.md#r5--axstack-owns-harness-setup) |
| Staged context | Installed Axstack context that is not yet active, beside a live legacy writer | [R6](docs/specs/axstack-3.md#r6--dogfood-and-release-sequence) |
