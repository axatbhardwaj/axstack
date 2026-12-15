import { realpathSync } from 'node:fs';
import { isAbsolute } from './posixpath.js';
import { renderDashboard } from './voa-dashboard.js';
import { switchFrontend } from './voa-desktop.js';
import { verifyFrontend, voaRelease } from './voa-release.js';
import { dashboardData, readVoaData, readVoaReport } from './voa-report.js';

const help = `Usage:
  axstack voa status|list|week [--state-dir DIR] [--json]
  axstack voa dashboard [--state-dir DIR]
  axstack voa release --json
  axstack voa verify --frontend DIR
  axstack voa install --frontend DIR --settings FILE
  axstack voa enable --settings FILE --frontend DIR
  axstack voa disable --settings FILE

Use absolute paths. --state-dir overrides AXSTACK_VOA_DIR. No default directory.
Status reads snapshot.json feed counts, list reads feature checkpoints and
week reads week.json goals and blockers. --json emits machine-readable data.
Dashboard writes private offline HTML to stdout from snapshot.json and optional
week.json. Keep redirected output private.

Release prints the pinned Axstack Now frontend revision, digest and T3 Desktop
version. Verify checks a local frontend against that digest. Install verifies
it before updating desktop settings. Use canonical paths without symlinks.

Close T3 Desktop first. Enable sets customFrontend in an existing desktop
settings JSON file to a trusted local T3 build containing index.html. It saves
the prior binding beside FILE in FILE.voa.json. Disable restores the binding
and removes that receipt. No command starts or restarts T3.
No network requests, account setup, model calls or schedules.`;

const reports = ['status', 'list', 'week'];
/** @type {(settings: string, frontend: string, options: { managed: true }) => void} */
const installFrontend = switchFrontend;

export async function voaCli(argv) {
  const [action, ...args] = argv;
  if (!action || (action === '--help' && !args.length)) return console.log(help);
  const allowed = new Map([
    ['release', ['--json']],
    ['verify', ['--frontend']],
    ['install', ['--frontend', '--settings']],
    ['enable', ['--settings', '--frontend']],
    ['disable', ['--settings']],
    ['dashboard', ['--state-dir']],
    ...reports.map((name) => /** @type {[string, string[]]} */ ([name, ['--state-dir', '--json']])),
  ]).get(action);
  if (!allowed) throw new Error('Unknown VOA command. See axstack voa --help');
  if (args.length === 1 && args[0] === '--help') return console.log(help);
  const options = new Map();
  while (args.length) {
    const key = args.shift();
    if (!allowed.includes(key) || options.has(key)) throw new Error('Unknown or repeated VOA option');
    if (key === '--json') options.set(key, true);
    else {
      const value = args.shift();
      if (!isAbsolute(value)) throw new Error(`${key} requires an absolute path`);
      options.set(key, value);
    }
  }
  if (action !== 'dashboard' && !reports.includes(action)) {
    for (const key of allowed) if (!options.has(key)) throw new Error(`Missing ${key}`);
    if (action === 'release') return console.log(JSON.stringify(voaRelease));
    const frontend = options.get('--frontend');
    const settings = options.get('--settings');
    if (action === 'verify' || action === 'install') {
      verifyFrontend(frontend);
      if (action === 'verify') return console.log('VOA frontend verified.');
      if (realpathSync(settings) !== settings || settings.startsWith(`${frontend}/`)) {
        throw new Error('Expected a canonical settings path outside the frontend');
      }
      installFrontend(settings, frontend, { managed: true });
    } else {
      switchFrontend(settings, frontend);
    }
    return console.log('Desktop settings updated. Reopen T3 Desktop to apply.');
  }
  const state = options.get('--state-dir') ?? process.env.AXSTACK_VOA_DIR;
  if (!isAbsolute(state)) throw new Error('Set --state-dir or AXSTACK_VOA_DIR to an absolute path');
  if (action !== 'dashboard') return console.log(await readVoaReport(state, action, options.has('--json')));
  const snapshot = await readVoaData(state, 'status');
  const week = await readVoaData(state, 'week', true);
  try {
    console.log(renderDashboard(dashboardData(snapshot, week)));
  } catch {
    throw new Error('Invalid VOA dashboard input');
  }
}
