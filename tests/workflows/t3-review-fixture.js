import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';

export function reviewThread({
  id,
  base,
  head,
  digest,
  model = 'claude-opus-5-6',
  lane = 'normal',
  verdict = 'APPROVE',
  userText,
  assistantText,
  messages,
  thread = {},
  error = null,
}) {
  const runId = `run:thread:${id}:ordinal:1`;
  const requestLine = `Axstack-Review: base=${base} head=${head} digest=${digest}`;
  const replyLine = `Axstack-Review: ${verdict} lane=${lane} base=${base} head=${head} digest=${digest}`;
  return {
    thread: {
      threadId: id,
      status: 'completed',
      activeRunId: null,
      pendingRequestCount: 0,
      runCount: 1,
      createdBy: 'agent',
      relationshipToParent: 'subagent',
      parentThreadId: 'thread:parent-driver',
      model,
      latestRunId: runId,
      ...thread,
    },
    messages: messages ?? [
      { role: 'user', runId, text: userText ?? `Review this PR.\n\n${requestLine}` },
      { role: 'assistant', runId, text: assistantText ?? `${replyLine}\n\nAll checks verified.` },
    ],
    error,
  };
}

export function createFakeT3(dir) {
  const binDir = `${dir}/t3-bin`;
  const storeDir = `${dir}/t3-store`;
  mkdirSync(binDir, { recursive: true });
  mkdirSync(storeDir, { recursive: true });
  const runnerPath = `${binDir}/fake-t3.mjs`;
  const wrapperPath = `${binDir}/t3`;
  const callsPath = `${storeDir}/calls.jsonl`;

  writeFileSync(
    runnerPath,
    `import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const store = ${JSON.stringify(storeDir)};
const calls = ${JSON.stringify(callsPath)};
const argv = process.argv.slice(2);
appendFileSync(calls, JSON.stringify({ argv, cwd: process.cwd() }) + '\\n');
if (argv[0] !== 'thread' || argv[1] !== 'show' || argv[3] !== '--messages' || argv[4] !== '1000' || argv[5] !== '--json') {
  await Bun.write(Bun.stderr, 'unexpected arguments: ' + argv.join(' ') + '\\n');
  process.exitCode = 1;
} else {
  const id = argv[2];
  const file = store + '/' + encodeURIComponent(id) + '.json';
  if (!existsSync(file)) {
    await Bun.write(Bun.stderr, 'Thread ' + id + ' is no longer available.\\n');
    process.exitCode = 1;
  } else {
    const entry = JSON.parse(readFileSync(file, 'utf8'));
    if (entry.sleepMs) Bun.sleepSync(entry.sleepMs);
    if (entry.stderr) await Bun.write(Bun.stderr, entry.stderr);
    if (entry.raw !== undefined) await Bun.write(Bun.stdout, entry.raw);
    else if (entry.json !== undefined) await Bun.write(Bun.stdout, JSON.stringify(entry.json) + '\\n');
    process.exitCode = entry.exitCode ?? 0;
  }
}
`,
  );
  writeFileSync(
    wrapperPath,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} --no-env-file ${JSON.stringify(runnerPath)} "$@"\n`,
  );
  chmodSync(wrapperPath, 0o755);

  const fileFor = (id) => `${storeDir}/${encodeURIComponent(id)}.json`;
  return {
    binDir,
    callsPath,
    env(baseEnv = process.env) {
      return { ...baseEnv, PATH: `${binDir}:${baseEnv.PATH ?? '/usr/bin:/bin'}` };
    },
    put(id, entry) {
      const payload = entry && ('raw' in entry || 'json' in entry || 'sleepMs' in entry || 'exitCode' in entry)
        ? entry
        : { json: entry };
      writeFileSync(fileFor(id), JSON.stringify(payload));
      return id;
    },
    putThread(options) {
      const data = reviewThread(options);
      writeFileSync(fileFor(options.id), JSON.stringify({ json: data }));
      return options.id;
    },
  };
}
