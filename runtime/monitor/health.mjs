import { parseSaved } from './lib/saved-input.mjs';
import { readFileSync } from 'node:fs';
import { workflowOptions } from './lib/workflow-options.mjs';
import catalog from './lib/catalog.json' with { type: 'json' };
import { journalPolicy, journalRegistration } from './lib/health-journal.mjs';
import { dueSlot, object, runChecks, runInventory, term, timestamp, word } from './lib/health-runs.mjs';
import { validHostName } from './lib/observations.mjs';
import { validateWorkflowManifest, workflowVersions } from './lib/workflow-contract.mjs';
import { reportedHold } from './sweep-read.mjs';

function manifestEntries(manifest) {
  try {
    return Object.keys(validateWorkflowManifest(manifest).workflows);
  } catch {
    return null;
  }
}

function registryIndex(snapshot) {
  if (!Array.isArray(snapshot?.workflows)) return null;
  const registered = new Set();
  for (const row of snapshot.workflows) {
    if (!word(row?.name) || !Number.isSafeInteger(row.version) || row.version < 1) return null;
    const key = row.name + '@' + row.version;
    if (registered.has(key)) return null;
    registered.add(key);
  }
  return registered;
}

function definitionCheck(registered, identity, runs, fallback, reachable) {
  if (registered) return registered.has(identity)
    ? term('pass', 'exact version present in native registry')
    : term('fail', 'exact version absent from native registry');
  const retired = runs?.find((run) => run.endedAt === null && run.retired === true);
  if (retired) return term('fail', { runId: retired.runId, reason: 'native run version is retired' });
  const current = runs?.find((run) => run.endedAt === null && run.retired === false);
  if (current) return term('pass', { runId: current.runId, reason: 'active native run is registered' });
  return fallback ?? term('unknown', reachable ? 'native registry and exact-version trigger or load-probe evidence unavailable' : 'host unreachable');
}

function loaderCheck(problem, reachable) {
  if (!reachable || !(problem === null || word(problem))) return term('unknown', 'native workflow registry loader diagnostics unavailable');
  return problem === null ? term('pass', 'native loader reports no problems') : term('fail', problem);
}

function workflowHealth(host, identity, inventory, registered, now, localCatalog) {
  const [name, rawVersion] = identity.split('@');
  const version = Number(rawVersion);
  const binding = object(host.policies) && Object.hasOwn(host.policies, identity) ? host.policies[identity] : null;
  const policy = journalPolicy(binding, host.journal, name, version);
  const known = object(localCatalog) && Object.hasOwn(localCatalog, name) && Number.isSafeInteger(localCatalog[name]);
  const exactRuns = inventory.runs?.filter((run) => run.workflow === name && run.version === version);
  const superseded = registered && [...registered].some((key) => key.startsWith(name + '@') && Number(key.split('@')[1]) > version);
  const slot = host.reachable === true ? dueSlot(policy, now, superseded) : term('unknown', 'host unreachable');
  const fallback = journalRegistration(host, name, version, policy, slot, now);
  return { name, version, checks: {
    catalog: known && localCatalog[name] >= version
      ? term('pass', { catalogVersion: localCatalog[name] })
      : term('unknown', 'owned version absent from supplied catalog'),
    definitionLoaded: definitionCheck(registered, identity, exactRuns, fallback, host.reachable === true),
    dueSlot: slot,
    ...runChecks(exactRuns, inventory.complete, host, policy, now),
  } };
}

function hostHealth(host, now, priorHold) {
  const reachable = host.reachable === true;
  const identities = manifestEntries(host.manifest);
  const inventory = runInventory(host);
  const registered = reachable ? registryIndex(host.registry) : null;
  const workflows = (identities ?? []).sort().map((identity) => workflowHealth(host, identity, inventory, registered, now,
    Object.hasOwn(host, 'catalog') ? host.catalog : workflowVersions(catalog)));
  // A missing observation cannot clear an unknown state from the last report.
  const hold = reportedHold(host.hold) ?? (priorHold?.state === 'unknown' ? priorHold : null);
  const holdReason = hold?.state === 'held' ? `held (${hold.kind}): ${hold.reason}; source: ${hold.source}`
    : hold?.state === 'unknown' ? `${hold.reason}; source: ${hold.source}` : null;
  const unavailable = holdReason ?? 'host unreachable';
  return {
    host: host.host,
    source: word(host.evidence) ? host.evidence : null,
    ...(hold && { hold }),
    checks: {
      ownership: reachable && identities ? term('pass', { owned: identities.length })
        : term('unknown', reachable ? 'manifest unavailable or unreadable' : unavailable),
      inventory: inventory.complete.running && inventory.complete.waiting && inventory.complete.paused
        ? term('pass', { runs: inventory.runs.length })
        : term('unknown', reachable ? 'T3 active run inventory is incomplete' : unavailable),
      loader: !reachable && holdReason ? term('unknown', holdReason) : loaderCheck(host.registry?.definition?.problem, reachable),
    },
    workflows,
  };
}

function holdAlerts(hosts, prior) {
  const groups = new Map();
  for (const { host, hold } of hosts) {
    const before = prior.get(host);
    if (!hold || (hold.state === 'unknown') === (before?.state === 'unknown')) continue;
    const state = hold.state === 'unknown' ? 'started' : 'cleared';
    const { reason, source } = state === 'started' ? hold : before;
    const key = JSON.stringify([state, reason, source]);
    if (!groups.has(key)) groups.set(key, { state, hosts: [], reason, source });
    groups.get(key).hosts.push(host);
  }
  return [...groups.values()];
}

export async function runWorkflowHealth(path) {
  if (!path) throw new Error('health requires --input <observations.json|->');
  const input = parseSaved(readFileSync(path === '-' ? 0 : path));
  const now = timestamp(input?.at);
  if (!Number.isFinite(now) || !Array.isArray(input?.hosts) || !input.hosts.every((row) => validHostName(row?.host)) ||
      new Set(input.hosts.map((row) => row.host)).size !== input.hosts.length) {
    throw new Error('health requires a zoned observation time and distinct valid host names in hosts');
  }
  const previous = input.previous?.hosts;
  const prior = new Map((Array.isArray(previous) ? previous : [])
    .filter(row => validHostName(row?.host)).map(row => [row.host, reportedHold(row.hold)]));
  const hosts = input.hosts.map(host => hostHealth(host, now, prior.get(host.host)));
  const expected = Array.isArray(input.expectedHosts) ? new Set(input.expectedHosts) : null;
  let coverage = term('unknown', 'expectedHosts must be a nonempty list of distinct valid host names');
  if (expected?.size && expected.size === input.expectedHosts.length && expected.values().every(validHostName)) {
    const observed = new Set(input.hosts.map((row) => row.host));
    const missing = [...expected].filter((host) => !observed.has(host));
    const unexpected = [...observed].filter((host) => !expected.has(host));
    coverage = term(missing.length || unexpected.length ? 'unknown' : 'pass', { missing, unexpected });
    for (const host of missing) hosts.push(hostHealth({ host }, now, prior.get(host)));
  }
  console.log(JSON.stringify({ at: input.at, coverage, hosts, holdAlerts: holdAlerts(hosts, prior) }, null, 2));
  const incomplete = (checks) => Object.values(checks).some((check) => check.status === 'unknown');
  if (coverage.status === 'unknown' || hosts.some((row) => row.hold?.state === 'unknown' || incomplete(row.checks) ||
      row.workflows.some((workflow) => incomplete(workflow.checks)))) process.exitCode = 2;
}

if (import.meta.main) await workflowOptions(['input'], `Usage: node runtime/monitor/health.mjs --input <observations.json|->
Input must include a zoned observation time (at), a hosts array, and a nonempty
expectedHosts array of distinct valid host names. For complete coverage, supply one
observation for each expected host. Missing hosts are reported as unknown.
Pass the last report in previous to report changes to unknown hold state.
Read-only. Exit 0 complete, 1 invalid invocation or malformed observations,
2 incomplete evidence, including missing or invalid expectedHosts or unexpected hosts.`,
  ({ input }) => runWorkflowHealth(input));
