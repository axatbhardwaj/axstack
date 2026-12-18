import { readFileSync } from 'node:fs';
import { profileText } from './context-block.js';
import { PROFILE, requireSafe } from './context-files.js';
import { frontMatter, listMarkdown } from './context-modules.js';
import { hashContent } from './manifest.js';

const directory = `${PROFILE}/hosts`;
// One host name grammar for files and hostnames, because the spec caps a name at 63 characters.
const HOST_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const TASK_CLASSES = [
  'browser-test', 'teams-read', 'android-emulator', 'heavy-cpu', 'gpu', 'unattended',
];

// Pure parser shared with placement, so that routing reads the same declared facts.
export function parseHostCard(name, text) {
  const stem = name.replace(/\.md$/, '');
  requireSafe(HOST_NAME.test(stem));
  const { fields, body } = frontMatter(text, ['host', 'role', 'summary', 'accepts', 'denies']);
  // Keep the rendered body free of control bytes, because it reaches every agent prompt.
  requireSafe(!/[^\P{Cc}\t\n\r]/u.test(body));
  const list = key => fields.get(key)?.split(',').map(value => value.trim()) ?? [];
  const accepts = list('accepts');
  const denies = list('denies');
  for (const values of [accepts, denies]) {
    requireSafe(values.every(value => TASK_CLASSES.includes(value)) &&
      new Set(values).size === values.length);
  }
  const role = fields.get('role');
  const summary = fields.get('summary');
  requireSafe(fields.get('host') === stem && role && summary &&
    !accepts.some(value => denies.includes(value)));
  return { host: stem, role, summary, accepts, denies, body, hash: hashContent(text) };
}

// Cards sorted by host, or null without hosts/, because unseeded hosts have no cards yet.
export function readHosts(files) {
  const names = listMarkdown(files, directory);
  const cards = names?.map(name => {
    requireSafe(name.endsWith('.md') && HOST_NAME.test(name.slice(0, -3)));
    return parseHostCard(name, profileText(files, `hosts/${name.slice(0, -3)}`));
  });
  return cards?.sort((left, right) => (left.host < right.host ? -1 : 1)) ?? null;
}

// A hostname is used only when it is a valid card name, because anything else must never match or echo.
export function validHostname(value) {
  return typeof value === 'string' && HOST_NAME.test(value) ? value : null;
}

// Drop only the transport newline, because trimming would let ' io ' match the io card.
export function parseHostname(raw) {
  return validHostname(raw.replace(/\n$/, ''));
}

const readKernel = () => readFileSync('/proc/sys/kernel/hostname', 'utf8');
const runUname = () => Bun.spawnSync(['uname', '-n']);

// Kernel hostname without node:os, or null, because a failed lookup must fail closed.
export function localHostname(read = readKernel, spawn = runUname) {
  try {
    return parseHostname(read());
  } catch {
    try {
      const result = spawn();
      return result.exitCode === 0 ? parseHostname(result.stdout.toString()) : null;
    } catch {
      return null;
    }
  }
}

// Append This host and the fleet index, leaving the text unchanged without hosts/.
export function withHosts(text, profile) {
  if (!profile?.hosts) return text;
  const { hosts, hostname } = profile;
  const list = values => (values.length ? values.join(', ') : 'none');
  const local = hosts.find(card => card.host === hostname);
  // Warn before the first declared line, because truncation or a list must not hide it.
  const warning = hosts.length ? [
    'Declared only; confirm live state with `axstack fleet view --task <class> --json`' +
      ' before routing, because declared facts can be stale.', '',
  ] : [];
  const self = local ? [
    `${local.host} · ${local.role} · ${local.summary}`,
    `Accepts (declared): ${list(local.accepts)}`,
    `Denies (declared): ${list(local.denies)}`,
    local.body.trim(),
  ] : HOST_NAME.test(hostname ?? '') ? [`This host: unknown (no hosts/${hostname}.md).`]
    // Never echo an invalid hostname, because it could carry an Axstack delimiter into the block.
    : ['This host: unknown (hostname is not a valid card name).'];
  const fleet = hosts.map(card => `- ${card.host}: ${card.role}, ${card.summary}; ` +
    `accepts ${list(card.accepts)}; denies ${list(card.denies)}`);
  const index = fleet.length ? ['', '## Fleet hosts (declared)', ...fleet] : [];
  return [text, '## This host', ...warning, ...self, ...index, ''].join('\n');
}

// Local card status and hash for doctor that never throw, because a check that could not run must still report.
export function hostCardState(files, hostname) {
  let file;
  try {
    const names = listMarkdown(files, directory);
    if (names === null) return { status: 'absent' };
    if (!validHostname(hostname) || !names.includes(`${hostname}.md`)) return { status: 'missing' };
    file = files.read(`${directory}/${hostname}.md`);
    if (!file) return { status: 'missing' };
  } catch {
    // Could not check is not missing, because a hidden card must not read as absent.
    return { status: 'unreadable' };
  }
  try {
    const card = parseHostCard(`${hostname}.md`, profileText({ read: () => file }, `hosts/${hostname}`));
    return { status: 'present', hash: card.hash };
  } catch {
    return { status: 'missing' };
  }
}

export function hostCardReport(files, hostname) {
  return hostCardState(files, hostname).status;
}

// The local card a render used, or null when it read no cards, because doctor compares it with its own reads.
export function plannedHostCard(hosts, hostname) {
  if (hosts === undefined) return null;
  if (hosts === null) return { status: 'absent' };
  const card = hosts.find(item => item.host === hostname);
  return card ? { status: 'present', hash: card.hash } : { status: 'missing' };
}
