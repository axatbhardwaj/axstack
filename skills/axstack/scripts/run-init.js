import { gitArgv, gitEnv } from './git-argv.js';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';

const help = `Usage: bun scripts/run-init.js --slug <slug> --repo <path> [--date YYYYMMDD]
Example: bun scripts/run-init.js --slug cli-lessons --date 20261008 --repo /path/to/repo

--repo  Required Git checkout path; run the installed helper from a trusted cwd
--slug  Required run slug: lowercase letters, digits and hyphens only
--date  Valid calendar date in YYYYMMDD; defaults to today's UTC date
--help  Show flags, side effects and exit codes without writing

Writes: creates <git-common-dir>/axstack/runs/<date>-<slug>[-n]/ and any
missing parent directories, then progress.md and empty evidence/ inside it.
Sets the run directory to 0700 and progress.md to 0600 whatever the umask.
Reads the Compact template in the adjacent references/run-record.md.
Creates an owned 0700 scratch directory named axstack-<run-id>-<random>
under the system temp directory (TMPDIR, otherwise /tmp), never under $HOME.
Leaves these paths for the caller to manage; never selects an existing run.
If scratch creation fails, the new empty run directory remains for caller cleanup.
Prints paths and revision/inputs as JSON, with per-term status and evidence.
Exit codes: 0 ok, 1 input, Git or filesystem error; see --help to correct inputs.
`;

function optionsFrom(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    if (!['--slug', '--date', '--repo'].includes(flag)) throw new Error(`unexpected argument ${flag}; use --help`);
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new Error(`missing value; pass ${flag} <value>`);
    if (flag in options) throw new Error(`duplicate ${flag}; pass it once`);
    options[flag] = value;
  }
  if (!options['--slug'] || !/^[a-z0-9-]+$/.test(options['--slug'])) {
    throw new Error('pass --slug <slug> using only lowercase letters, digits and hyphens');
  }
  if (!options['--repo']) throw new Error('pass --repo <Git-checkout-path>');
  const date = options['--date'] ?? new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  if (!/^\d{8}$/.test(date) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== iso) {
    throw new Error('pass --date YYYYMMDD with a valid calendar date');
  }
  return { repo: options['--repo'], slug: options['--slug'], date };
}

function git(repo, ...args) {
  const result = Bun.spawnSync(gitArgv('-C', repo, ...args), { env: gitEnv(), stdout: 'pipe', stderr: 'pipe' });
  return result.exitCode === 0 ? result.stdout.toString().trim() : null;
}

export function main(argv, io = { stdout: (text) => process.stdout.write(text), stderr: (text) => process.stderr.write(text) }) {
  try {
    if (argv.includes('--help')) {
      io.stdout(help);
      return 0;
    }
    const { repo, slug, date } = optionsFrom(argv);
    const gitCommonDir = git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    if (!gitCommonDir) throw new Error('not a Git repository; run with --repo <Git-checkout-path>');
    const head = git(repo, 'rev-parse', '--verify', 'HEAD');
    const source = realpathSync(`${import.meta.dir}/../references/run-record.md`);
    const template = readFileSync(source, 'utf8').match(/^## Compact template\r?\n[\s\S]*?^```text\r?\n([\s\S]*?)^```/m)?.[1];
    if (!template) throw new Error('compact template missing; restore references/run-record.md');
    if (!process.env.HOME) throw new Error('HOME is unset; set HOME to your home directory before running run-init');
    const temp = realpathSync(process.env.TMPDIR || '/tmp');
    const home = realpathSync(process.env.HOME);
    if (temp === home || temp.startsWith(`${home === '/' ? '' : home}/`)) {
      throw new Error('set TMPDIR to a system temp directory outside $HOME');
    }
    const runs = `${gitCommonDir}/axstack/runs`;
    mkdirSync(runs, { recursive: true });
    let runId, runDir;
    for (let suffix = 0; ; suffix += 1) {
      runId = `${date}-${slug}${suffix ? `-${suffix}` : ''}`;
      runDir = `${runs}/${runId}`;
      try {
        // Restrictive at creation and normalized after, so that no umask leaves the run record group or world writable.
        mkdirSync(runDir, { mode: 0o700 });
        chmodSync(runDir, 0o700);
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    const recordPath = `${runDir}/progress.md`;
    const evidenceDir = `${runDir}/evidence`;
    const scratchDir = mkdtempSync(`${temp}/axstack-${runId}-`);
    chmodSync(scratchDir, 0o700);
    const scratch = statSync(scratchDir);
    if (scratch.uid !== process.getuid() || (scratch.mode & 0o777) !== 0o700) {
      throw new Error('scratch ownership or permissions invalid; inspect the new scratch directory');
    }
    mkdirSync(evidenceDir);
    writeFileSync(recordPath, template.replace(/^Run: .*$/m, `Run: ${runId}`), { flag: 'wx', mode: 0o600 });
    chmodSync(recordPath, 0o600);
    io.stdout(`${JSON.stringify({ runId, runDir, recordPath, evidenceDir, scratchDir,
      inputs: { head, gitCommonDir, template: source, slug, date },
      terms: [
        { id: 'revision', status: head ? 'pass' : 'unknown', evidence: head ?? 'HEAD unavailable (unborn or unreadable)' },
        { id: 'run', status: 'pass', evidence: { runDir, recordPath, evidenceDir, template: source } },
        { id: 'scratch', status: 'pass', evidence: { scratchDir, uid: scratch.uid, mode: '0700' } },
      ],
    })}\n`);
    return 0;
  } catch (error) {
    io.stderr(`run-init error: ${error.message}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
