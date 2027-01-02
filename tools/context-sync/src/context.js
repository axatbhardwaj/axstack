import { checkGlobalBudget } from './context-budget.js';
import { indexedCore } from './context-modules.js';
import {
  localHostname, validHostname, withHosts,
} from './context-hosts.js';
import { projectFile } from './context-block.js';
import { FILES, GEMINI, requireSafe } from './context-files.js';
import { runSourceSync } from './context-source.js';
export function runContextSync(options) {
  const hostname = options.hostname === undefined ? localHostname() :
    validHostname(options.hostname);
  return runSourceSync(options, (files, state, profile, gaps) =>
    planRender(files, state, { ...profile, hostname }, gaps));
}

function planRender(files, state, profile, gaps) {
  const destinations = [];
  const changes = [];
  const check = previewCheck(gaps);
  for (const [index, pair] of FILES.entries()) {
    const [path, alias] = pair;
    const before = check(path, () => files.read(path));
    const targets = check(alias ?? path, () => files.targets(pair, !!before));
    const item = { path, targets: targets ?? [path], bytes: Buffer.byteLength(before?.text ?? '') };
    if (!targets || before === undefined) continue;
    if (profile && (!profile.core || !profile.modules || profile.legacy === undefined ||
      profile.hosts === undefined)) continue;
    check(path, () => {
      const row = state.rows[index];
      const owner = row?.current.owner;
      const oldSeparator = owner?.separator ?? null;
      const core = withHosts(indexedCore(profile, path), profile);
      if (profile) checkGlobalBudget(path, core, gaps);
      const plan = projectFile(before, owner, 'install', core, profile?.legacy);
      // Both sides must fit, because restore must be able to write the original.
      if (path === GEMINI && item.bytes > 24000) {
        gaps.push(`${path} already exceeds 24000 bytes`);
        return;
      }
      requireSafe(plan.text !== undefined);
      const separator = plan.separator;
      const after = plan.text === null ? null : {
        text: plan.text, mode: before?.mode ?? 0o600, gid: before?.gid ?? process.getegid(),
      };
      item.bytes = Buffer.byteLength(after?.text ?? '');
      destinations.push(item);
      if (path === GEMINI && item.bytes > 24000) gaps.push(`${path} exceeds 24000 bytes`);
      changes.push({ path, pair, targets, before, after, oldSeparator, separator });
    });
  }
  return { destinations, changes };
}

function previewCheck(gaps) {
  return (path, operation) => {
    try {
      return operation();
    } catch {
      gaps.push(`Cannot safely preview ${path}`);
    }
  };
}
