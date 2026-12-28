import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute } from './posixpath.js';

function readObject(path) {
  try {
    if (lstatSync(path).isFile()) {
      const data = JSON.parse(readFileSync(path, 'utf8'));
      if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    }
  } catch {
    // Missing and unreadable files both require manual inspection.
  }
  throw new Error('Check the settings path and its .voa.json receipt. Both must be regular JSON object files.');
}

function validPrevious(value) {
  const nonempty = (text) => typeof text === 'string' && text.length > 0;
  return value == null || nonempty(value.directory) || (nonempty(value.server) && nonempty(value.publicKey));
}

export function restoreFrontend(settings) {
  const receipt = settings + '.voa.json';
  const data = readObject(settings);
  const saved = readObject(receipt);
  if (
    saved.version !== 1 ||
    Object.keys(saved).some((key) => !['version', 'directory', 'managed', 'present', 'previous'].includes(key)) ||
    !isAbsolute(saved.directory) ||
    (Object.hasOwn(saved, 'managed') && saved.managed !== true) ||
    typeof saved.present !== 'boolean' ||
    saved.present !== Object.hasOwn(saved, 'previous') ||
    !validPrevious(saved.previous)
  ) {
    throw new Error('Invalid VOA receipt. Check the .voa.json file against a trusted backup before retrying.');
  }
  const current = data.customFrontend;
  if (current == null && saved.previous == null) {
    unlinkSync(receipt);
    return false;
  }
  if (current?.directory !== saved.directory || Object.keys(current).length !== 1) {
    throw new Error(
      'Desktop frontend changed. Check customFrontend against the .voa.json receipt before restoring manually.',
    );
  }
  if (saved.present) data.customFrontend = saved.previous;
  else delete data.customFrontend;
  const temp = settings + '.' + crypto.randomUUID();
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  try {
    renameSync(temp, settings);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
  unlinkSync(receipt);
  return true;
}
