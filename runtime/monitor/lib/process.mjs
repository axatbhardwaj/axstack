import { spawnSync } from 'node:child_process';

// No shell, no implicit stdin, no partial success on timeout or output overflow.
// Node does not load .env files by default. Keep preload flags out of helper children.
export function helperEnv(env = process.env) {
  const clean = { ...env };
  delete clean.NODE_OPTIONS;
  delete clean.NODE_PATH;
  delete clean.NODE_COMPILE_CACHE;
  delete clean.NODE_V8_COVERAGE;
  return clean;
}

export function runSync([program, ...args], { cwd, env, stdin, stderr = 'pipe', timeout } = {}) {
  const input = Buffer.isBuffer(stdin) ? stdin : undefined;
  const result = spawnSync(program, args, {
    cwd, env: helperEnv(env), input, stdio: [input ? 'pipe' : 'ignore', 'pipe', stderr],
    timeout, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error?.code === 'ETIMEDOUT') {
    return { exitCode: null, signalCode: result.signal, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  }
  if (result.error) throw result.error;
  return { exitCode: result.status, signalCode: result.signal, stdout: result.stdout, stderr: result.stderr };
}
