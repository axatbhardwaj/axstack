import { profileText } from './context-block.js';
import { PROFILE, requireSafe } from './context-files.js';
import { parseHostCard } from './context-hosts.js';
import { parseModule } from './context-modules.js';

export const isContextSourceName = name => typeof name === 'string' &&
  /^[a-z0-9][a-z0-9-]{0,62}\.md$/.test(name);

/**
 * Parse the complete in-memory sync profile keyed by PROFILE-relative path.
 * @param {Map<string, string>} sources
 */
export function parseContextProfile(sources) {
  const files = {
    read(path) {
      const key = path.slice(PROFILE.length + 1);
      if (!sources.has(key)) return null;
      const text = sources.get(key);
      requireSafe(typeof text === 'string' && !text.includes('\0'));
      return { text };
    },
  };
  const core = profileText(files, 'core');
  const legacy = profileText(files, 'legacy');
  const modules = [];
  const hosts = [];
  for (const path of [...sources.keys()].sort()) {
    if (path === 'core.md' || path === 'legacy.md') continue;
    const [directory, name, extra] = path.split('/');
    requireSafe(extra === undefined && ['modules', 'hosts'].includes(directory) &&
      isContextSourceName(name));
    const text = profileText(files, path.slice(0, -3));
    if (directory === 'modules') modules.push(parseModule(name, text));
    else hosts.push(parseHostCard(name, text));
  }
  // Match readHosts' stem order, because a shared prefix sorts differently with the file extension.
  hosts.sort((left, right) => left.host < right.host ? -1 : 1);
  return { core, legacy, modules, hosts: hosts.length ? hosts : null };
}
