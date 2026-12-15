import { lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from './posixpath.js';

function readObject(path, optional = false) {
  try {
    if (!lstatSync(path).isFile()) throw new Error();
    const data = JSON.parse(readFileSync(path, 'utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
  }
  throw new Error('Expected an existing regular JSON object file for desktop settings or VOA receipt');
}

function writeNew(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

function replace(path, value) {
  const temp = path + '.' + crypto.randomUUID();
  writeNew(temp, value);
  try {
    renameSync(temp, path);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}

function buildPath(path) {
  try {
    const raw = path.replace(/\/+$/, '') || '/';
    if (!lstatSync(raw).isDirectory()) throw new Error();
    const directory = realpathSync(raw);
    const index = lstatSync(join(directory, 'index.html'));
    if (index.isFile() && index.size) return directory;
  } catch {
    // Use the same diagnostic for missing and invalid builds.
  }
  throw new Error('Expected a local frontend directory with a nonempty index.html');
}

export function switchFrontend(settings, requested, { managed = false } = {}) {
  const frontend = requested ? buildPath(requested) : undefined;
  const receipt = settings + '.voa.json';
  const data = readObject(settings);
  const saved = readObject(receipt, true);
  if (saved) {
    const current = data.customFrontend;
    if (
      saved.version !== 1 ||
      !isAbsolute(saved.directory) ||
      (Object.hasOwn(saved, 'managed') && saved.managed !== true) ||
      typeof saved.present !== 'boolean' ||
      saved.present !== Object.hasOwn(saved, 'previous')
    )
      throw new Error('Invalid VOA receipt');
    if (current?.directory !== saved.directory || Object.keys(current).length !== 1) {
      throw new Error('Desktop frontend changed. Leaving settings and receipt untouched.');
    }
  }
  if (frontend) {
    if (saved?.directory === frontend) {
      // Only a verified match can enroll an existing manual receipt in upgrades.
      if (managed && !saved.managed) replace(receipt, { ...saved, managed: true });
      return;
    }
    if (saved) {
      if (!managed || !saved.managed) throw new Error('Disable the current VOA frontend first');
      replace(receipt, { ...saved, directory: frontend });
    } else {
      const current = data.customFrontend;
      if (managed && current != null) {
        if (current.directory === frontend && Object.keys(current).length === 1) return;
        throw new Error('A different desktop frontend is already configured');
      }
      writeNew(receipt, {
        version: 1,
        directory: frontend,
        ...(managed ? { managed: true } : {}),
        present: Object.hasOwn(data, 'customFrontend'),
        previous: current,
      });
    }
    data.customFrontend = { directory: frontend };
    try {
      replace(settings, data);
    } catch (error) {
      if (saved) replace(receipt, saved);
      else unlinkSync(receipt);
      throw error;
    }
  } else {
    if (!saved) throw new Error('No VOA receipt for these settings');
    if (saved.present) data.customFrontend = saved.previous;
    else delete data.customFrontend;
    replace(settings, data);
    unlinkSync(receipt);
  }
}
