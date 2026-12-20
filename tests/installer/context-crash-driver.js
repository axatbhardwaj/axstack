import {
  lstatSync, readFileSync, readdirSync, readlinkSync,
} from 'node:fs';

// Snapshot a quiescent fixture, including state and writer artifacts.
// Keys are relative paths, with "." for the root. Bytes are hex.
export function snapshotTree(root) {
  const entries = new Map();
  const names = new TextDecoder('utf-8', {
    fatal: true, ignoreBOM: true,
  });

  function visit(relative, path) {
    const stat = lstatSync(path);
    const metadata = { mode: stat.mode & 0o7777, gid: stat.gid };
    if (stat.isDirectory()) {
      entries.set(relative, { kind: 'directory', ...metadata });
      const children = readdirSync(path, { encoding: 'buffer' })
        .map(bytes => names.decode(bytes)).sort();
      for (const name of children) {
        visit(relative === '.' ? name : `${relative}/${name}`,
          `${path}/${name}`);
      }
    } else if (stat.isFile()) {
      const bytes = readFileSync(path).toString('hex');
      entries.set(relative, { kind: 'file', ...metadata, bytes });
    } else if (stat.isSymbolicLink()) {
      const link = readlinkSync(path, { encoding: 'buffer' });
      const target = link.toString('hex');
      entries.set(relative, { kind: 'link', ...metadata, target });
    } else {
      throw new Error(`Unsupported fixture entry ${relative}`);
    }
  }
  visit('.', root);
  return entries;
}

export function changedSnapshotPaths(before, after) {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].sort().filter(path => {
    const old = before.get(path);
    const next = after.get(path);
    return !old || !next || old.kind !== next.kind ||
      old.mode !== next.mode || old.gid !== next.gid ||
      old.bytes !== next.bytes || old.target !== next.target;
  });
}

function indexCoverage(items, phase, label, scope) {
  const byId = new Map();
  for (const item of items) {
    if (typeof item.id !== 'string' || !item.id) {
      throw new Error(`Missing ID for ${phase} ${label}${scope}`);
    }
    if (byId.has(item.id)) {
      throw new Error(`Duplicate ${phase} ${label} ${item.id}${scope}`);
    }
    byId.set(item.id, item);
  }
  return byId;
}

function pairCoverage(planned, completed, label, scope = '') {
  const expected = indexCoverage(planned, 'planned', label, scope);
  const actual = indexCoverage(completed, 'completed', label, scope);
  for (const id of expected.keys()) {
    if (!actual.has(id)) {
      throw new Error(`Missing ${label} ${id}${scope}`);
    }
  }
  for (const id of actual.keys()) {
    if (!expected.has(id)) {
      throw new Error(`Unexpected ${label} ${id}${scope}`);
    }
  }
  return planned.map(item => [item, actual.get(item.id)]);
}

// Each shard is { id, operations: [{ id, category }] }. Operation IDs
// identify individual planned points within a shard. Supply categories
// independently of the plan so a gap in both inputs still fails.
export function assertCrashCoverage(
  planned, completed, requiredCategories,
) {
  if (!planned.length) {
    throw new Error('Crash coverage plan has no shards');
  }
  const categories = new Set();
  const shards = pairCoverage(planned, completed, 'shard');
  for (const [expected, actual] of shards) {
    const scope = ` in shard ${expected.id}`;
    if (!expected.operations.length) {
      throw new Error(`No planned operations${scope}`);
    }
    const operations = pairCoverage(
      expected.operations, actual.operations, 'operation', scope,
    );
    for (const [point, report] of operations) {
      const { id, category } = point;
      if (typeof category !== 'string' || !category) {
        throw new Error(`Missing category for operation ${id}${scope}`);
      }
      if (report.category !== category) {
        throw new Error(
          `Expected ${category} for operation ${id}${scope}` +
          `, got ${report.category}`,
        );
      }
      categories.add(category);
    }
  }
  for (const category of requiredCategories) {
    if (!categories.has(category)) {
      throw new Error(`Missing operation category ${category}`);
    }
  }
}
