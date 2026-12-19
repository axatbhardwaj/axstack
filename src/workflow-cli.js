const HELP = `Usage:
  axstack workflow opt-in --name <workflow> --binding <private.json> --yes
  axstack workflow remove --name <workflow> --version <version> --yes
  axstack workflow health --input <observations.json|->
  axstack workflow observe --base-dir <base> [--registry-token-file <file>]

Opt-in copies the one bundled definition to ~/.t3/workflows and records its
binding and bundle digests in ~/.t3/.axstack-workflows.json. It confirms
registration through a load probe or registry readback. Remove checks for
active runs and deletes only the selected unchanged definition and its
ownership record. Drain or cancel active runs in T3 first. These commands
leave T3 settings untouched.

Health reads explicitly supplied fleet observations (use - for stdin).
It reports evidence to stdout without writing state or contacting T3.
Exit 0 for complete facts, 1 for input error, 2 for incomplete facts.

Observe runs T3 list/show for the specified base and exports selected SQLite
rows in read-only mode. An optional existing read-scoped token file enables
loopback loader diagnostics. It returns a JSON observation on stdout and
represents unavailable evidence with missing fields.`;

const options = {
  'opt-in': ['name', 'binding', 'yes'],
  remove: ['name', 'version', 'yes'],
  health: ['input'],
  observe: ['base-dir', 'registry-token-file'],
};

export async function workflowCli(args, packageRoot) {
  const [action, ...rest] = args;
  if (!action || action === '--help' || rest.includes('--help')) {
    console.log(HELP);
    return;
  }
  if (!Object.hasOwn(options, action)) throw new Error('unknown workflow operation; see axstack workflow --help');
  const flags = {};
  while (rest.length) {
    const raw = rest.shift();
    const key = raw.slice(2);
    if (!raw.startsWith('--') || !options[action].includes(key) || Object.hasOwn(flags, key)) {
      throw new Error('invalid workflow option; see axstack workflow --help');
    }
    const value = key === 'yes' ? true : rest.shift();
    if (!value || (typeof value === 'string' && value.startsWith('--'))) throw new Error(`missing value for --${key}`);
    flags[key] = value;
  }
  if (action === 'health') {
    const { runWorkflowHealth } = await import('../skills/axstack/workflows/health.mjs');
    await runWorkflowHealth(flags.input);
    return;
  }
  if (action === 'observe') {
    const { runWorkflowObservation } = await import('../skills/axstack/workflows/health-observe.mjs');
    await runWorkflowObservation(flags);
    return;
  }
  const home = Bun.env.HOME;
  if (!home?.startsWith('/')) throw new Error('workflow command requires an absolute HOME');
  if (!packageRoot) throw new Error('cannot locate Axstack package root from compiled binary');
  const { manageWorkflow } = await import('./workflow-opt-in.js');
  const result = await manageWorkflow({ action, flags, home, packageRoot });
  console.log(`${result.identity} ${result.action}`);
}
