import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { BUN_BIN, makeTempRoot } from '../installer/helpers.js';
import { checkRule, loadedReferences, requires } from './prose-contract.js';

const skills = `${import.meta.dir}/../../skills`;
const reference = '../axstack/references/axiomatic-design.md';
const guidePath = `${skills}/axstack/references/axiomatic-design.md`;
const guide = await Bun.file(guidePath).exists() ? readFileSync(guidePath, 'utf8') : '';
const [design, spec, tickets, implement, report] = [
  'Derive the design', 'Spec', 'Tickets', 'Implement', 'Report walkthrough',
].map((heading) => guide.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? '');

for (const phase of ['spec', 'tickets', 'implement']) {
  test(`${phase} loads the shipped design guidance at its handoff`, () => {
    const source = readFileSync(`${skills}/axstack-${phase}/SKILL.md`, 'utf8');
    const target = `${reference}#${phase}`;
    const loads = (text) => loadedReferences(text).includes(target);
    const reworded = `Consult [the design procedure](${target}) for the recorded split.`;
    expect(loads(source)).toBe(true);
    const targetLink = `(${target})`;
    expect(loads(source.replaceAll(targetLink, ''))).toBe(false);
    expect(loads(`Never follow [the design procedure]${targetLink} for the recorded split.`)).toBe(false);
    expect(loads(reworded)).toBe(true);
    expect(guide, target).toContain(`\n## ${phase[0].toUpperCase()}${phase.slice(1)}\n`);
  });
}

function rule(source, name, direction, concepts, rewording) {
  test(name, () => {
    checkRule(source, (text) => requires(text, direction, ...concepts), rewording, [[direction, 'never $&']]);
  });
}

rule(design, 'a meaningful choice binds a measurable requirement to a justified parameter',
  /record|state/i, [/meaningful/i, /FR|functional requirement/i, /acceptance range|pass condition/i, /DP|design parameter/i, /assumption|evidence/i],
  'State the functional requirement and pass condition at each meaningful decision, with the chosen design parameter and its rationale evidence.');
rule(design, 'derive children after choosing the parent DP and check sibling effects recursively',
  /derive/i, [/derive (?:child FRs|child requirements) after (?:choosing|selecting) the parent (?:DP|parameter)/i, /sibling (?:matrix|effects)/i, /repeat|recursiv/i],
  'Derive child requirements after selecting the parent parameter, choose their parameters, check the sibling effects and repeat at each split.');
rule(design, 'stop decomposition at bounded, testable owned leaves',
  /stop|end/i, [/leaf|leaves/i, /one (?:owner|writer)/i, /write|resource/i, /interface/i, /acceptance|observable check/i],
  'End decomposition when all leaves have one writer, bounded resources, defined interfaces and observable checks.');
rule(design, 'independence favors preserving another requirement and redesigning cycles',
  /prefer|favor/i, [/independence/i, /without (?:affecting|upsetting|breaking)/i, /cycle/i, /redesign/i],
  'For independence, favor meeting each requirement without breaking its peers and try a redesign for a cycle.');
rule(design, 'feasible residual coupling stays in normal approval with joint evidence',
  /include|show/i, [/normal (?:spec )?approval/i, /jointly (?:achievable|feasible)/i, /interaction|coupling/i, /redesign/i, /conditions/i, /evidence/i, /one (?:owner|writer)/i, /joint (?:acceptance )?check/i],
  'Show jointly feasible coupling at normal approval with the rejected redesign, operating conditions and evidence, one writer and a joint check.');
rule(design, 'only the user decides weakened guarantees',
  /refer|surface|take/i, [/weaken/i, /guarantee|threshold/i, /user/i, /decision/i],
  'Refer any need to weaken an accepted threshold to the user for a decision.');
rule(design, 'unknown feasibility calls for available evidence, an owner and a joint check',
  /collect|gather/i, [/unknown|uncertain/i, /feasibility/i, /evidence/i, /authoriz/i, /condition/i, /owner/i, /joint (?:acceptance )?check/i],
  'Gather authorized evidence if feasibility is uncertain, then name the unverified condition, owner and joint acceptance check.');
rule(design, 'information compares grounded joint success under common conditions',
  /prefer|favor/i, [/among independent|meet independence/i, /greatest|highest/i, /joint/i, /probabilit/i, /same requirements/i, /operating conditions/i],
  'Among designs that meet independence, favor the highest joint probability of success and compare the same requirements and operating conditions.');
rule(design, 'information content uses a supported joint probability',
  /use|compute/i, [/−log₂/, /joint success/i, /evidence|grounded/i, /probabilit/i],
  'Compute −log₂ P(joint success) when the probability is grounded.');
rule(design, 'marginal probabilities need evidence of statistical independence',
  /multiply|product/i, [/marginal/i, /only (?:with|when)/i, /evidence|support/i, /statistical independence/i],
  'Multiply the marginals only when evidence supports statistical independence.');
rule(design, 'record a discriminating measurement when estimates are unavailable',
  /record|state/i, [/estimates (?:are unavailable|are missing)|probabilities are unavailable/i, /qualitative|uncertainty/i, /decision|choice/i, /measurement|measure/i],
  'When estimates are missing, state uncertainty or a grounded qualitative comparison and the measurement that could change the choice.');

rule(spec, 'Spec carries the selected design and substantive decision evidence into approval',
  /carry|bring/i, [/authoritative spec/i, /selected design/i, /substantive findings/i, /alternative/i, /evidence/i, /unresolved/i, /approval/i],
  'Bring the selected design, substantive findings, alternative and evidence into the authoritative spec and disclose unresolved claims at approval.');
rule(spec, 'Spec checks new and changed matrices with the helper',
  /check|run/i, [/first (?:written|authored) in Spec/i, /changed matri/i, /design-matrix\.js/i, /--input/],
  'Check changed matrices and a split first written in Spec by running `bun "$checker" --input spec.md` with the installed [design-matrix.js](../scripts/design-matrix.js) path.');

test('the Spec checker invocation works from a consumer project', () => {
  const href = spec.match(/\[[^\]]+\]\(([^)\s]+\/design-matrix\.js)\)/)?.[1];
  const command = spec.match(/`bun ("\$\w+"|\S+) (--input) ([\w.-]+\.md)`/);
  expect(command, 'Spec must document the Bun checker invocation').not.toBeNull();
  const [, documentedPath, flag, input] = command;
  const checker = href && documentedPath.startsWith('"$')
    ? Bun.fileURLToPath(new URL(href, Bun.pathToFileURL(guidePath)))
    : documentedPath;
  const cwd = makeTempRoot('axstack-spec-consumer-');
  writeFileSync(`${cwd}/${input}`, guide);
  const result = Bun.spawnSync([BUN_BIN, '--no-env-file', checker, flag, input], { cwd, timeout: 10_000 });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(href).toMatch(/^\.\.?\//);
  const facts = JSON.parse(result.stdout.toString());
  expect(facts.documentSha256).toBe(new Bun.CryptoHasher('sha256').update(guide).digest('hex'));
  expect(facts.terms).toContainEqual(expect.objectContaining({ split: 'report', id: 'claim', status: 'pass' }));
});

rule(spec, 'receipt reuse requires exact bytes and same helper version',
  /reuse/i, [/only (?:when|with)/i, /(?:exact (?:document |input )?bytes|byte.identical input) and (?:the same|an identical) helper version/i],
  'Reuse the receipt only with byte-identical input and an identical helper version.');
rule(spec, 'either byte drift or version drift produces a fresh external receipt',
  /generate|create/i, [/fresh external receipt/i, /(?:document|input) bytes (?:change |differ )?or (?:the )?helper version/i, /change|differ/i],
  'Create a fresh external receipt if input bytes differ or the helper version changes.');
rule(spec, 'Spec verifies approved bytes against the external digest',
  /verify|match/i, [/approved (?:bytes|document)/i, /receipt/i, /sha-?256|digest/i, /outside|external/i],
  'Match the approved document to the digest in its external receipt.');
rule(spec, 'historical specs and trivial changes retain ordinary acceptance',
  /keep|use/i, [/ordinary acceptance/i, /simple|trivial/i, /historical|older/i, /without (?:retrofit|adding|a retroactive matrix)/i],
  'Keep ordinary acceptance for trivial unsplit changes and older specs without adding a retroactive matrix.');

rule(tickets, 'map accepted leaves subject to ownership, capacity and exact prerequisite evidence',
  /assign|map/i, [/accepted leaves/i, /interfaces/i, /constraints/i, /interactions/i, /exclusive (?:writes|write ownership)/i, /capacity/i, /exact prerequisite/i],
  'Map accepted leaves, interfaces, constraints and interactions to packages subject to exclusive write ownership, capacity and exact prerequisite evidence.');
rule(tickets, 'ordered consumers use the earliest sufficient milestone',
  /name|record/i, [/earliest sufficient/i, /interface|code/i, /milestone/i, /one.way|ordered/i],
  'Record the earliest sufficient code or interface milestone for an ordered dependency.');
rule(tickets, 'accepted coupled groups share one writer and one joint check',
  /group|assign/i, [/approved|accepted/i, /coupled/i, /one (?:writer|owner)/i, /one joint (?:acceptance )?check/i],
  'Assign an accepted coupled region to one writer and one joint acceptance check.');
rule(tickets, 'resolve cross-branch dependencies and shared write conflicts',
  /record|map/i, [/cross.branch/i, /dependenc/i, /shared (?:resources|files|writes)/i, /serialize|one writer/i],
  'Record cross-branch dependencies and shared files, then serialize conflicting writes or give them one writer.');

rule(implement, 'reconcile actual effects and ownership before dispatch',
  /reconcile|verify/i, [/before dispatch/i, /ownership/i, /actual inputs/i, /cross.branch/i],
  'Verify ownership, actual inputs and cross-branch dependencies before dispatch.');
rule(implement, 'run candidate and decision-sensitive checks and revisit contradicted assumptions',
  /run|execute/i, [/candidate/i, /leaf/i, /operating.condition/i, /integration/i, /decision.sensitive/i, /revisit|reopen/i, /contradict/i],
  'Execute leaf, operating-condition, integration and decision-sensitive checks on the candidate and reopen the choice when results contradict an assumption.');
rule(implement, 'material commitment changes hold affected work pending checked approval',
  /hold|pause/i, [/only (?:the )?affected/i, /scope/i, /guarantee/i, /selected design/i, /ownership/i, /boundar/i, /independence|independent/i, /coupl/i, /check/i, /approval/i, /before (?:use|consumption|consuming)/i],
  'Hold only affected work when scope, guarantees, selected design, package ownership or boundaries, or independent versus coupled commitments change, and check the revision and obtain approval before use.');
rule(implement, 'keep the baseline immutable and record nonmaterial evidence externally',
  /record|keep/i, [/nonmaterial|commitments still hold/i, /external execution record/i, /corrected marks/i, /references/i, /approved Markdown/i, /immutable|unchanged/i],
  'Record nonmaterial corrected marks and references in the external execution record and keep approved Markdown immutable.');
rule(implement, 'a helper upgrade refreshes the receipt and tests findings for materiality',
  /refresh|create/i, [/receipt/i, /new helper version|helper upgrade/i, /exact input/i, /materiality/i, /version (?:alone|itself)/i, /needs no|requires no|without/i, /approval/i],
  'Refresh the receipt on the exact input for a helper upgrade, apply the materiality test to its findings and proceed without approval for the version alone.');
rule(implement, 'producer changes invalidate affected consumers while independent work continues',
  /invalidate|expire/i, [/affected consumer/i, /producer|leaf/i, /continues?|proceeds?/i, /unaffected|unrelated/i],
  'Expire affected consumer evidence after a leaf changes while unaffected work proceeds.');

test('the shipped report example is usable AD-2 input from root to two nested splits', () => {
  const matrices = [...report.matchAll(/^```axstack-matrix\n([\s\S]+?)\n```$/gm)].map(([, block]) => JSON.parse(block));
  expect(matrices.map(({ split, parent, claim }) => ({ split, parent, claim }))).toEqual([
    { split: 'report', parent: null, claim: 'uncoupled' },
    { split: 'calculation', parent: { split: 'report', fr: 'total' }, claim: 'ordered' },
    { split: 'display', parent: { split: 'report', fr: 'precision' }, claim: 'coupled' },
  ]);
  for (const { version, columns, rows, evidence } of matrices) {
    expect(version).toBe(1);
    expect(columns).toHaveLength(2);
    expect(rows).toHaveLength(2);
    for (const { fr, dp, cells } of rows) {
      expect(fr).toBeTruthy();
      expect(Object.keys(cells).sort()).toEqual([...columns].sort());
      expect(cells[dp]).toBe('X');
    }
    expect(evidence).toBeTruthy();
  }
  const [root, calculation, display] = matrices;
  expect(root.rows.find(({ fr }) => fr === 'total').cells.format).toBe('0');
  expect(root.rows.find(({ fr }) => fr === 'precision').cells.accumulate).toBe('0');
  expect(calculation.rows.find(({ fr }) => fr === 'sum').cells.parse).toBe('X');
  expect(calculation.rows.find(({ fr }) => fr === 'amount').cells.add).toBe('0');
  expect(display.rows.find(({ fr }) => fr === 'digits').cells.slot).toBe('X');
  expect(display.rows.find(({ fr }) => fr === 'fit').cells.places).toBe('X');
});

rule(report, 'report fixture preserves the same raw sum across display precisions',
  /verify|check/i, [/0\.004.*0\.004/, /raw total.*0\.008/i, /0\.01.*0\.008/, /two.*three|2 and 3/i],
  'Check that 0.004 plus 0.004 has raw total 0.008 at two and three places, displayed as 0.01 and 0.008.');
rule(report, 'report records a cross-branch input and its sufficient milestone',
  /start|begin/i, [/formatter/i, /exact.sum interface/i, /milestone/i, /verified|immutable/i, /cross.branch/i],
  'Start the formatter at the verified exact-sum interface milestone for its cross-branch input.');
rule(report, 'report gives a shared export file to one writer while disjoint work continues',
  /assign|give/i, [/share.*export file/i, /one writer|one owner/i, /disjoint.*continue/i],
  'If adder and formatter share the export file, give it to one owner and let disjoint work continue.');
rule(report, 'report refreshes a measured zero against the same approved cell',
  /record|log/i, [/measured (?:as )?zero/i, /original cell/i, /external/i, /commitments (?:still hold|unchanged)/i, /continue/i],
  'Log an effect measured as zero against the original cell in the external record and continue while approved commitments still hold.');
rule(report, 'report holds a newly coupled package while unaffected work continues',
  /hold|pause/i, [/previously independent/i, /coupled/i, /only/i, /approval/i, /unaffected.*continue/i],
  'Pause only the previously independent pair that now needs a coupled package pending approval, and let unaffected work continue.');
rule(report, 'report Implement measures the decision-sensitive uncertainty',
  /measure|run/i, [/Implement/i, /decision.sensitive/i, /concurren/i, /joint success/i, /revisit/i],
  'In Implement, measure joint success under the decision-sensitive concurrency condition and revisit the choice if the ranking reverses.');
