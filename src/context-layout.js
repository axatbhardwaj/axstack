import { PROFILE } from './context-files.js';

export const ROLE_DIRS = Object.freeze(['modules/captains', 'modules/yonkos']);
export const MODULE_DIRS = Object.freeze(['modules', ...ROLE_DIRS]);
const sourceDirectories = [...MODULE_DIRS, 'hosts'];
export const SOURCE_DIRS = Object.freeze([PROFILE, ...sourceDirectories.map((path) => `${PROFILE}/${path}`)]);

export const isSourceDirectory = (path) => sourceDirectories.includes(path);

export function isSourceFile(directory, name) {
  if (directory === '') return name === 'core.md' || name === 'legacy.md';
  return isSourceDirectory(directory) && typeof name === 'string' && /^[a-z0-9][a-z0-9-]{0,62}\.md$/.test(name);
}

export function isSourcePath(path) {
  const slash = path.lastIndexOf('/');
  return slash !== 0 && isSourceFile(slash < 0 ? '' : path.slice(0, slash), path.slice(slash + 1));
}
