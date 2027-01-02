import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { PROFILE, requireSafe } from './context-files.js';
import { frontMatter } from './context-modules.js';
import { hashContent } from './manifest.js';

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
  // Reject control bytes even though the body is read on demand.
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

// A hostname is used only when it is a valid card name, because anything else must never match or echo.
export function validHostname(value) {
  return typeof value === 'string' && HOST_NAME.test(value) ? value : null;
}

// Drop only the transport newline, because trimming would let ' io ' match the io card.
export function parseHostname(raw) {
  return validHostname(raw.replace(/\n$/, ''));
}

const readKernel = () => readFileSync('/proc/sys/kernel/hostname', 'utf8');
const runUname = () => spawnSync('uname', ['-n'], { timeout: 5000 });

// Kernel hostname without node:os, or null, because a failed lookup must fail closed.
export function localHostname(read = readKernel, spawn = runUname) {
  try {
    return parseHostname(read());
  } catch {
    try {
      const result = spawn();
      return !result.error && result.status === 0 ? parseHostname(result.stdout.toString()) : null;
    } catch {
      return null;
    }
  }
}

export function withHosts(text, profile) {
  if (!profile?.hosts) return text;
  const hostname = validHostname(profile.hostname);
  const local = hostname && profile.hosts.some(card => card.host === hostname);
  const pointer = local ? `Read \`~/${PROFILE}/hosts/${hostname}.md\` for this host.`
    : hostname ? `This host: unknown (no hosts/${hostname}.md).`
      : 'This host: unknown (hostname is not a valid card name).';
  return [text, '## This host', pointer,
    `Declared only. Verify live placement under \`~/${PROFILE}/modules/fleet.md\` before routing.`, '',
  ].join('\n');
}
