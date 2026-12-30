import { asciiLower, isValidGithubLogin } from './codeowners.mjs';

const FULL_SHA_40 = /^[0-9a-f]{40}$/i;
const ISO_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFullSha = value => typeof value === 'string' && FULL_SHA_40.test(value);
const present = Object.hasOwn;
const isPlainRecord = value => isRecord(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

export function parseIsoTimestampNs(value) {
  if (typeof value !== 'string') return null;
  const match = ISO_TIMESTAMP.exec(value);
  if (!match) return null;
  const [y, m, d, h, min, sec] = match.slice(1, 7).map(Number);
  const [frac, , sign, oh = '0', om = '0'] = match.slice(7);
  if (h > 23 || min > 59 || sec > 59 || Number(oh) > 23 || Number(om) > 59) return null;

  // Date.UTC normalizes impossible dates, so check the local date before applying the offset.
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  const offsetMinutes = (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om));
  const ms = Date.UTC(y, m - 1, d, h, min, sec) - offsetMinutes * 60_000;
  return BigInt(ms) * 1_000_000n + BigInt((frac ?? '').padEnd(9, '0'));
}

export function reviewLogin(entry) {
  if (!isRecord(entry)) return '';
  const login = entry.author?.login ?? entry.author ?? entry.user?.login;
  return typeof login === 'string' ? asciiLower(login) : '';
}

function authorTypes(entry) {
  return [entry.authorType, entry.author?.__typename, entry.author?.type, entry.user?.__typename, entry.user?.type];
}

export function isBotReview(entry) {
  if (!isRecord(entry) || entry.isBot === false) return false;
  const types = authorTypes(entry);
  if (types.some(type => typeof type === 'string' && type && type !== 'Bot')) return false;
  return entry.isBot === true || types.includes('Bot') || /\[bot\]$/i.test(reviewLogin(entry));
}

export function reviewCommitOid(entry) {
  if (!isRecord(entry)) return undefined;
  return entry.commit?.oid ?? entry.commit_id;
}

// Ambiguous records can block every identity they name, but cannot prove an approval.
function candidateLogins(entry) {
  const logins = new Set();
  for (const key of ['author', 'user']) {
    const actor = entry[key];
    if (key === 'author' && typeof actor === 'string') logins.add(asciiLower(actor));
    if (isRecord(actor) && typeof actor.login === 'string') {
      logins.add(asciiLower(actor.login));
    }
  }
  return logins;
}

const hasLogin = actor => isPlainRecord(actor) && present(actor, 'login') && typeof actor.login === 'string';

function extractCanonicalHumanLogin(entry) {
  if (!isPlainRecord(entry) || !present(entry, 'state')) return null;
  if (present(entry, 'isBot') && entry.isBot !== false) return null;
  const types = [];
  if (present(entry, 'authorType')) types.push(entry.authorType);
  let login;
  if (present(entry, 'author')) {
    const { author } = entry;
    if (typeof author === 'string') {
      login = author;
    } else {
      if (!hasLogin(author)) return null;
      login = author.login;
      if (present(author, '__typename')) types.push(author.__typename);
      if (present(author, 'type')) types.push(author.type);
    }
  }
  if (present(entry, 'user')) {
    const { user } = entry;
    if (!hasLogin(user)) return null;
    if (login !== undefined && asciiLower(login) !== asciiLower(user.login)) return null;
    login = user.login;
    if (present(user, '__typename')) types.push(user.__typename);
    if (present(user, 'type')) types.push(user.type);
  }
  if (!types.length || types.some(type => type !== 'User') || !isValidGithubLogin(login)) return null;
  const canonical = asciiLower(login);
  return canonical === 'ghost' ? null : canonical;
}

function extractDecisiveTimestamp(entry) {
  if (!isPlainRecord(entry)) return null;
  const hasCamel = present(entry, 'submittedAt');
  const hasSnake = present(entry, 'submitted_at');
  if (!hasCamel && !hasSnake) return null;
  const raw = hasCamel ? entry.submittedAt : entry.submitted_at;
  const ns = parseIsoTimestampNs(raw);
  if (ns === null || (hasCamel && hasSnake && parseIsoTimestampNs(entry.submitted_at) !== ns)) return null;
  return { ns, raw };
}

function extractExactCommit40(entry) {
  if (!isPlainRecord(entry)) return null;
  const hasObj = present(entry, 'commit');
  const hasSnake = present(entry, 'commit_id');
  if (!hasObj && !hasSnake) return null;
  if (hasObj && (!isPlainRecord(entry.commit) || !present(entry.commit, 'oid') || !isFullSha(entry.commit.oid))) return null;
  if (hasSnake && !isFullSha(entry.commit_id)) return null;
  if (hasObj && hasSnake && asciiLower(entry.commit.oid) !== asciiLower(entry.commit_id)) return null;
  return hasObj ? entry.commit.oid : entry.commit_id;
}

function latestApproval(group, author, head) {
  if (!isValidGithubLogin(author) || author === 'ghost') return null;
  let latest;
  let tied = false;
  for (const review of group) {
    if (review.login !== author || !review.ts) return null;
    if (!latest || review.ts.ns > latest.ts.ns) {
      latest = review;
      tied = false;
    } else if (review.ts.ns === latest.ts.ns) {
      tied = true;
    }
  }
  if (tied || latest.entry.state !== 'APPROVED') return null;
  const commit = extractExactCommit40(latest.entry);
  if (!commit || asciiLower(commit) !== asciiLower(head)) return null;
  return { ...latest, commit };
}

export function partitionHumanChangeRequests(entries, head) {
  const groups = new Map();
  const requests = [];
  const botLogins = new Set();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!isRecord(entry)) continue;
    const candidates = candidateLogins(entry);
    const bot = isBotReview(entry);
    // Even non-decisive reviews or conflicting type fields can identify a bot.
    const nonFalseBotFlag = (present(entry, 'isBot') || entry.isBot !== undefined) && entry.isBot !== false;
    if (bot || nonFalseBotFlag || authorTypes(entry).includes('Bot')) {
      for (const login of candidates) botLogins.add(login);
    }
    if (bot || (entry.state !== 'APPROVED' && entry.state !== 'CHANGES_REQUESTED')) continue;
    const review = { entry, author: reviewLogin(entry), login: extractCanonicalHumanLogin(entry), ts: extractDecisiveTimestamp(entry) };
    if (!candidates.size) candidates.add('');
    for (const login of candidates) {
      if (!groups.has(login)) groups.set(login, []);
      groups.get(login).push(review);
    }
    if (entry.state === 'CHANGES_REQUESTED') requests.push(review);
  }

  const approvals = new Map();
  if (isFullSha(head)) {
    for (const [author, group] of groups) {
      if (botLogins.has(author)) continue;
      const approval = latestApproval(group, author, head);
      if (approval) approvals.set(author, approval);
    }
  }

  // Preserve input order across authors and keep the original records as evidence.
  const active = [], superseded = [];
  for (const { entry, author, login, ts } of requests) {
    const request = { entry, id: entry.id, author, commit: reviewCommitOid(entry) };
    const approval = approvals.get(author);
    if (approval && login === author && ts && approval.ts.ns > ts.ns) {
      const supersededBy = { id: approval.entry.id, commit: approval.commit, submittedAt: approval.ts.raw };
      superseded.push({ ...request, supersededBy });
    } else {
      active.push(request);
    }
  }
  return { active, superseded };
}
