// The driver verifies provenance and relevance against the actual T3 runs.
const seats = [
  ['antigravity', 'gemini-helium', 'thought_level'],
  ['claudeAgent', 'claude-sonnet-5-5', 'effort'],
  ['codex', 'gpt-6.2-sol', 'reasoningEffort'],
];

const text = value => typeof value === 'string' && value.trim() !== '';
const token = value => text(value) && !/[\s\p{Cc}\p{Cf}]/u.test(value);
const sha256 = value => new Bun.CryptoHasher('sha256').update(value).digest('hex');

export function ticketDigest(ticket) {
  return sha256(JSON.stringify(ticket, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value));
}

function reference(value) {
  if (!token(value)) return false;
  const link = /^(https|t3-thread):\/\/([\w.-]+)\/(.+)$/.exec(value);
  if (link) {
    const [, scheme, host, path] = link;
    if (scheme === 't3-thread') return host === 'v2' && /^[\w-]+\/[\w:%.-]+$/.test(path);
    return /^[\w-]+(?:\.[\w-]+)+$/.test(host) && /^[\w.@:+~#%?&=/-]+$/.test(path)
      && path.split('/').every(part => part && part !== '.' && part !== '..');
  }
  const parts = value.replace(/^\//, '').split('/');
  return parts.length >= 2 && parts.every(part => /^[\w.@+-]+$/.test(part) && /\w/.test(part));
}

function validInput(ticket, spec, approvalRef) {
  return token(ticket?.id) && token(ticket.revision) && !Object.hasOwn(ticket, 'scopeAudit')
    && ['spec', 'finding', 'idea'].includes(ticket.source)
    && text(spec) && spec.isWellFormed() && reference(approvalRef);
}

function binding(ticket, spec) {
  return { id: ticket.id, revision: ticket.revision, ticketDigest: ticketDigest(ticket), specDigest: sha256(spec) };
}

export function blindPacket({ tickets, scopeAudit }) {
  const { spec, approvalRef } = scopeAudit ?? {};
  if (!tickets.every(ticket => validInput(ticket, spec, approvalRef))) return null;
  return { spec, approvalRef, proposals: tickets.map(ticket => ({ ticket, ...binding(ticket, spec) })) };
}

function checkAnswer(vote, ticket, lines, approvalRef) {
  const { specLine, need, cost, verdict } = vote;
  const covered = specLine !== 'none';
  if (covered && (!text(specLine) || !lines.has(specLine))) return false;
  if (!['prs', 'lines', 'reviewRounds'].every(key => Number.isSafeInteger(cost?.[key]) && cost[key] >= 0)) {
    return false;
  }
  if (need === 'none') return verdict === 'drop';
  if (need?.kind === 'approval') {
    if (ticket.source !== 'spec' || !covered || need.ref !== approvalRef) return false;
  } else if (need?.kind !== 'external' || !reference(need.ref) || need.ref === approvalRef) {
    return false;
  }
  return verdict === 'ask-axat' || (covered && verdict === 'proceed');
}

export function evaluateScopeAudit(proof) {
  const { ticket, spec, approvalRef, votes } = proof ?? {};
  const hold = reason => ({ verdict: 'hold', reason });
  if (!validInput(ticket, spec, approvalRef)) return hold('invalid ticket source, spec or approvalRef');
  if (!Array.isArray(votes) || votes.length !== seats.length) return hold('expected three votes');
  const expected = binding(ticket, spec);
  const lines = new Set(spec.split(/\r?\n/));
  const runs = new Set();
  for (const [provider, model, option] of seats) {
    const vote = votes.find(item => item?.provider === provider);
    if (!vote || vote.model !== model || vote.options?.[option] !== 'medium' ||
        Object.keys(vote.options).length !== 1 || vote.status !== 'completed' ||
        !token(vote.run) || runs.has(vote.run)) return hold(`invalid seat or run for ${provider}`);
    runs.add(vote.run);
    if (Object.entries(expected).some(([key, value]) => vote[key] !== value)) {
      return hold(`stale binding for ${provider}`);
    }
    if (!checkAnswer(vote, ticket, lines, approvalRef)) return hold(`invalid answer for ${provider}`);
  }
  if (votes.some(vote => vote.verdict === 'ask-axat')) {
    return { verdict: 'escalate', reason: 'escalate to Council' };
  }
  const proceeds = votes.filter(vote => vote.verdict === 'proceed').length;
  return { verdict: proceeds >= 2 ? 'proceed' : 'drop' };
}
