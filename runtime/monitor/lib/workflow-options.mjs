// Adapted from Axstack v12 src/workflow-cli.js. Only the two observation entry points use this parser.
export async function workflowOptions(keys, help, run) {
  const args = process.argv.slice(2);
  if (args.includes('--help')) return console.log(help);
  try {
    const flags = {};
    for (let i = 0; i < args.length; i += 2) {
      const raw = args[i];
      const key = raw.slice(2);
      if (!raw.startsWith('--') || !keys.includes(key) || Object.hasOwn(flags, key)) {
        throw new Error('invalid workflow option; see --help');
      }
      const value = args[i + 1];
      if (!value || value.startsWith('--')) throw new Error('missing value for ' + raw);
      flags[key] = value;
    }
    await run(flags);
  } catch (error) {
    console.error('workflow: ' + error.message);
    process.exitCode = 1;
  }
}
