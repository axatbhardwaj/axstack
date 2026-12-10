// The fleet-intake gate admits exactly three cases. Read in rule text only (no
// reason clause): the alternatives after "only when" or "only if", split at
// commas and "or". Each case is a concept set that matches exactly one
// alternative; an alternative joined by "and" matches none, and no extra
// alternative is allowed, so a conjunction or an added case fails.
const cases = [
  [/\bnamed\b/i, /\banother host\b/i],
  [/\bintakeRouting\b/, /\btrue\b/i],
  [/\bonly another fleet host has\b/i],
];

export function intakeCases(rule) {
  const lead = rule.match(/\bonly (?:when|if)\b\s*/i);
  if (!lead) return [];
  return rule.slice(lead.index + lead[0].length).split(/\s*,\s*(?:or\s+)?|\s+or\s+/)
    .map((part) => part.replace(/[.\s]+$/, '').trim()).filter(Boolean);
}

export function exactIntakeCases(rule) {
  const alternatives = intakeCases(rule);
  return alternatives.length === cases.length && cases.every((concepts) => alternatives
    .filter((alternative) => !/\band\b/i.test(alternative) && concepts.every((concept) => concept.test(alternative)))
    .length === 1);
}
