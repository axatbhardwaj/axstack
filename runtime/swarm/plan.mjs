// Observe planning only. Dispatch owns the read-only settings, quota cache, probes and capability catalogs.
import { instantOf, readInputs } from '../allocation/dispatch.mjs';
import { bindPinned, BLOCKED, MAINTENANCE_TOKENS, measuredPool } from '../allocation/quota-pick.mjs';
import { rank } from '../allocation/quota-pace.mjs';

const help = `Usage: node runtime/swarm/plan.mjs --slices N --tokens MAX --capabilities FILE [--wave-size W]
  [--settings FILE] [--usage-file FILE] [--cache-file FILE] [--now ISO] [--json]
Plan 1..30 Observe slices in waves of 1..12 (default 6). Use --now only with offline usage.
Exit 0 plan, 1 invalid input, 2 held. No launches, writes or authority.`;

function parse(argv) {
  const values = ['--slices', '--tokens', '--capabilities', '--wave-size', '--settings',
    '--usage-file', '--cache-file', '--now'];
  const f = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (Object.hasOwn(f, k)) throw Error('duplicate flag');
    if (k === '--json') f[k] = true;
    else if (values.includes(k) && argv[i + 1] && !argv[i + 1].startsWith('--')) f[k] = argv[++i];
    else throw Error('unknown flag or missing value');
  }
  if (!f['--capabilities']) throw Error('missing --capabilities');
  if (f['--now'] && (!instantOf(f['--now']) || !f['--usage-file'])) throw Error('invalid offline --now');
  function number(key, min, max) {
    const n = Number(f[key]);
    if (!/^\d+$/.test(f[key]) || !Number.isSafeInteger(n) || n < min || n > max) throw Error('invalid ' + key);
    return n;
  }
  return { f, slices: number('--slices', 1, 30), tokens: number('--tokens', 0, Number.MAX_SAFE_INTEGER),
    waveSize: f['--wave-size'] ? number('--wave-size', 1, 12) : 6 };
}

const held = reason => ({ action: 'held', grantsAuthority: false, reason });
const boardProtocol = {
  scouts: 'Share leads, questions, replies and source-checked findings or corrections on one private board.',
  freeze: 'Settle scouts and freeze before synthesis. Verify packet digest and check claims at source.',
  disprovers: 'Give each only the frozen packet and draft. No board, peer output or joint discussion.',
};

// Smooth weighted round robin carries remainders across waves, including one-slice waves.
function schedule(entries, slices, waveSize) {
  const total = entries.reduce((sum, e) => sum + e.weight, 0);
  const waves = [];
  const scouts = [];
  for (let i = 0; i < slices; i++) {
    if (i % waveSize === 0) waves.push({ wave: waves.length + 1, slices: [] });
    for (const e of entries) e.credit += e.weight;
    const next = entries.reduce((a, b) => a.credit >= b.credit ? a : b);
    next.credit -= total;
    const slice = 's' + (i + 1);
    waves.at(-1).slices.push(slice);
    scouts.push({ ...next.seat, slice, wave: waves.length, boardAccess: 'read-post' });
  }
  return { waves, scouts };
}

export async function plan(argv) {
  const { f, slices, tokens, waveSize } = parse(argv);
  const { g: { pools, warnings }, loaded, catalogs } = await readInputs(f);
  if (warnings?.length) {
    if (warnings.some(w => /quota cache invalid/i.test(w))) return held('quota cache invalid');
    if (warnings.some(w => /symlink/i.test(w))) return held('quota cache symlink refused');
    return held('quota cache unavailable');
  }
  function bind(key, effort, scope) {
    const c = bindPinned({ key, effort, scope, pools, settings: loaded?.settings, catalogs });
    if (c.action !== 'pick') return { reason: key + ': ' + c.reason };
    if (BLOCKED.has(c.pool.state) || !measuredPool(c.pool)) return { reason: key + ': pool ' + c.pool.state };
    const { lab, model, target } = c;
    return { lab, model, effort, delegateArgs: { role: 'research', isolation: 'shared', target } };
  }

  const trio = ['sonnet', 'sol', 'neon'].map(key => bind(key, 'high', 'swarm:synthesize'));
  const gap = trio.find(s => s.reason);
  if (gap) return held(gap.reason);
  const [first] = rank([pools.claude, pools.openai]);
  const frozen = { boardAccess: 'frozen-read-only' };
  const synthesizer = { ...trio.find(s => s.lab === first.lab), ...frozen };
  const disprovers = trio.filter(s => s.lab !== first.lab).map(s => ({ ...s, ...frozen, blindToPeerDisprover: true }));

  const entries = [];
  const excluded = [];
  for (const [key, weight] of [['haiku', 3], ['terra', 2], ['helium', 1]]) {
    if (key === 'haiku' && tokens > MAINTENANCE_TOKENS / 2) excluded.push('haiku: tool headroom');
    else if (key === 'helium' && pools.google.state === 'behind') excluded.push('helium: reserve Google for Neon');
    else {
      const seat = bind(key, 'medium', 'swarm:scout');
      if (seat.reason) excluded.push(seat.reason);
      else entries.push({ seat, weight, credit: 0 });
    }
  }
  if (!entries.length) return held('no usable scouts: ' + excluded.join(', '));
  return { action: 'pick', grantsAuthority: false, slices, waveSize, ...schedule(entries, slices, waveSize),
    boardProtocol, synthesizer, disprovers, excluded };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === '--help') console.log(help);
  else {
    try {
      const result = await plan(argv);
      console.log(JSON.stringify(result, null, argv.includes('--json') ? 0 : 2));
      process.exitCode = result.action === 'pick' ? 0 : 2;
    } catch (error) {
      console.error(JSON.stringify({ grantsAuthority: false, reason: error instanceof SyntaxError ? 'invalid JSON' : error.message }));
      process.exitCode = 1;
    }
  }
}
