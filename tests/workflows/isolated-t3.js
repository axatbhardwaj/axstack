import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { killGroup } from '../../skills/axstack/scripts/command-capture.js';

function canonical(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const slash = path.lastIndexOf('/');
    return canonical(path.slice(0, slash) || '/') + '/' + path.slice(slash + 1);
  }
}

function assertIsolatedBase(base, home) {
  if (!base?.startsWith('/') || !home?.startsWith('/')) throw new Error('absolute isolation paths required');
  const live = canonical(home + '/.t3');
  const target = canonical(base);
  if (target === live || target.startsWith(live + '/')) throw new Error('refusing the default T3 base');
}

function run(t3, env, cwd, args) {
  const command = Bun.spawnSync([t3, ...args], { cwd, env, timeout: 15_000, stderr: 'pipe' });
  if (command.exitCode !== 0) throw new Error(`T3 ${args.slice(0, 2).join(' ')} failed`);
  return command.stdout.toString();
}

function ownsListener(pid, group, port) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  const proc = `/proc/${pid}`;
  try {
    const stat = readFileSync(`${proc}/stat`, 'utf8');
    const [, , pgid, sid] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (Number(pgid) !== group || Number(sid) !== group) return false;
    // The TCP table maps the exact IPv4 loopback listener to its socket inode.
    const local = `0100007F:${port.toString(16).toUpperCase().padStart(4, '0')}`;
    const sockets = new Set(readFileSync('/proc/net/tcp', 'utf8').trim().split('\n')
      .map((row) => row.trim().split(/\s+/))
      .filter((row) => row[1] === local && row[3] === '0A')
      .map((row) => `socket:[${row[9]}]`));
    for (const fd of readdirSync(`${proc}/fd`)) {
      try {
        if (sockets.has(readlinkSync(`${proc}/fd/${fd}`))) return true;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  } catch {
    // A vanished or unreadable process cannot prove ownership.
  }
  return false;
}

function groupRunning(pid) {
  // An orphaned zombie can retain the group ID after all runnable children exit.
  const ps = Bun.spawnSync(['ps', '-s', String(pid), '-o', 'pgid=,stat=']);
  if (ps.exitCode !== 0 && (ps.exitCode !== 1 || ps.stderr.length)) throw new Error('could not inspect isolated T3 process group');
  return ps.stdout.toString().trim().split('\n').some((line) => {
    const [pgid, status] = line.trim().split(/\s+/);
    return Number(pgid) === pid && !/^[XZ]/.test(status);
  });
}

async function waitForGroupExit(pid) {
  const deadline = performance.now() + 4000;
  do {
    if (!groupRunning(pid)) return true;
    await Bun.sleep(50);
  } while (performance.now() < deadline);
  return false;
}

export async function usingIsolatedT3({ t3, defaultLocation = false, beforeStart }, work) {
  const originalHome = Bun.env.HOME;
  const temp = realpathSync(Bun.env.TMPDIR || '/tmp');
  const resolvedHome = realpathSync(originalHome);
  if (temp === resolvedHome || temp.startsWith(resolvedHome + '/')) throw new Error('isolated T3 scratch must be outside HOME');
  const root = realpathSync(mkdtempSync(temp + '/axstack-isolated-t3-'));
  const home = root + '/home';
  const base = defaultLocation ? home + '/.t3' : root + '/base';
  const workflows = defaultLocation ? base + '/workflows' : root + '/workflows';
  const project = root + '/project';
  const env = {
    HOME: home, PATH: Bun.env.PATH ?? '/usr/bin:/bin', TMPDIR: root, TZ: 'UTC',
    XDG_CONFIG_HOME: home + '/.config', XDG_DATA_HOME: home + '/.local/share',
    XDG_CACHE_HOME: home + '/.cache', XDG_RUNTIME_DIR: root + '/xdg-runtime',
    ...(!defaultLocation ? { T3CODE_WORKFLOWS: workflows } : {}),
  };
  let child;
  const runtimePath = base + '/userdata/server-runtime.json';
  const guard = () => {
    assertIsolatedBase(base, originalHome);
    if (canonical(base + '/userdata') !== base + '/userdata') throw new Error('isolated T3 state must stay in scratch');
  };
  const stop = async (signal = 'SIGTERM') => {
    if (!child) return;
    const proc = child;
    if (groupRunning(proc.pid)) {
      killGroup(proc, signal);
      if (!await waitForGroupExit(proc.pid)) {
        killGroup(proc, 'SIGKILL');
        if (!await waitForGroupExit(proc.pid)) throw new Error('isolated T3 process group did not exit');
      }
    }
    await proc.exited;
    if (child === proc) child = null;
  };
  const startServer = async () => {
    guard();
    if (child) throw new Error('isolated server already running');
    rmSync(runtimePath, { force: true });
    const listener = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
    const port = listener.port;
    const origin = `http://127.0.0.1:${port}`;
    await listener.stop(true);
    child = Bun.spawn([t3, 'serve', '--base-dir', base, '--host', '127.0.0.1', '--port', String(port), '--no-browser', project], {
      env, cwd: project, detached: true, stdout: 'ignore', stderr: 'ignore',
    });
    const proc = child;
    const deadline = performance.now() + 12_000;
    try {
      while (performance.now() < deadline) {
        if ((proc.exitCode !== null || proc.signalCode !== null) && !groupRunning(proc.pid)) break;
        let state;
        try {
          if (realpathSync(runtimePath) === runtimePath) state = JSON.parse(readFileSync(runtimePath, 'utf8'));
        } catch { /* The runtime record may still be under construction. */ }
        if (state?.origin === origin && ownsListener(state.pid, proc.pid, port)) {
          const response = await fetch(`${origin}/`, { redirect: 'error', signal: AbortSignal.timeout(400) }).catch(() => null);
          await response?.body?.cancel().catch(() => {});
          if (response?.ok && ownsListener(state.pid, proc.pid, port)) return;
        }
        await Bun.sleep(100);
      }
      throw new Error('isolated T3 server did not become ready');
    } catch (error) {
      await stop();
      throw error;
    }
  };
  const commandArgs = (args) => {
    guard();
    const section = args[0] === 'workflow' && args[1] === 'store' ? 3 : 2;
    return [...args.slice(0, section), '--base-dir', base, ...args.slice(section)];
  };
  const command = (...args) => {
    const result = run(t3, env, project, commandArgs(args));
    return args.includes('--json') ? JSON.parse(result) : result;
  };
  const startArgs = (name, key, payload) =>
    ['workflow', 'start', name, '--key', key, '--input', JSON.stringify(payload), '--json'];
  const start = (name, key, payload = null) => command(...startArgs(name, key, payload)).run;
  const waitFor = async (runId, status, ms = 15000) => {
    const deadline = Date.now() + ms;
    let run;
    do {
      run = command('workflow', 'show', runId, '--json').run;
      if (run.status === status) return run;
      if (['paused', 'completed', 'stopped', 'cancelled', 'skipped'].includes(run.status)) break;
      await Bun.sleep(120);
    } while (Date.now() < deadline);
    throw new Error(`expected ${status}; observed ${run?.status ?? 'unknown'}`);
  };
  try {
    guard();
    for (const dir of [workflows, base + '/userdata', home, project, env.XDG_RUNTIME_DIR]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const settings = base + '/userdata/settings.json';
    writeFileSync(settings, '{"workflowsEnabled":true}', { mode: 0o600 });
    const session = {
      root, home, base, workflows, project, env, command, start, waitFor, stop, t3,
      restart: async (signal) => { await stop(signal); await startServer(); },
      version: run(t3, env, project, ['--version']).trim().replace(/^t3 v/, ''),
    };
    await beforeStart?.(session, settings);
    await startServer();
    return await work(session);
  } finally {
    await stop();
    rmSync(root, { recursive: true, force: true });
  }
}
