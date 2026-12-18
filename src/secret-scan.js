// Dependency-free credential scan for text that leaves the host.
// Findings name the path, line and rule only, never the matched value.
// A JWT is three dot-separated base64url segments, the first holding `eyJ`. Each maximal run of token and dot
// characters is split once on dots and checked segment by segment, so that the check is linear with no
// boundary before `eyJ` that a delimiter such as `-` could defeat.
const TOKEN_RUN = /[A-Za-z0-9_.-]+/g;
const jwt = {
  test(line) {
    if (!line.includes('eyJ')) return false;
    for (const [run] of line.matchAll(TOKEN_RUN)) {
      const parts = run.split('.');
      for (let i = 0; i + 2 < parts.length; i++) {
        const at = parts[i].indexOf('eyJ');
        if (at >= 0 && parts[i].length - at - 3 >= 8 && parts[i + 1].length >= 8 && parts[i + 2].length >= 8) return true;
      }
    }
    return false;
  },
};

/** @type {[string, {test: (text: string) => boolean}][]} */
const RULES = [
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/],
  ['anthropic-key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['openai-key', /\bsk-(?!ant-)[A-Za-z0-9_-]{20,}/],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['aws-access-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['slack-token', /\bxox[abpr]-[A-Za-z0-9-]{10,}/],
  ['npm-token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['private-key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/],
  ['jwt', jwt],
  ['op-reference', /\bop:\/\/[^\s'"]+/],
  // A password in URL userinfo, as in scheme://user:password@host; every part is bounded.
  ['url-credentials', /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/:@'"]{0,256}:[^\s/@'"]{1,256}@/i],
  // HTTP header syntax only: the colon follows the name directly and a scheme precedes the value.
  ['authorization-header', /(?:^|[\s'"])authorization:[ \t]*(?:bearer|basic|token|digest)[ \t]+[^\s'"]+/i],
];

// One key and its scalar value in JSON, YAML, TOML, env, flag or query syntax. The value sits in a
// lookahead so a value that itself holds `key=value` is matched again as its own field. A key starts only
// where no word character and `.` or `-` run precedes it, so it never restarts inside a dotted or dashed key
// yet starts after `].`, `).`, `$` or `--`. Each key run is tried once and every value part is capped far
// above the length rules, so that a line scans in linear time. An unquoted value stops at `=` after
// base64 padding.
const FIELD = /(?=["']?\w)(?<!\w[.-]*)["']?(\w[\w.-]*)["']?\]?\s*[:=]\s*(?=("(?:[^"\\]|\\.){0,512}"|'[^']{0,512}'|["'].{0,128}|[^\s,;{}[\]"'&=]{1,128}={0,2})?)/g;
// Tier 1: closed credential nouns, matched against the final one or two key tokens.
const STRICT = new Set(['password', 'passwd', 'passphrase', 'secret', 'token', 'cookie', 'authorization', 'auth',
  'apikey', 'accesskey', 'accesstoken', 'refreshtoken', 'idtoken', 'authtoken', 'bearertoken', 'sessiontoken',
  'privatekey', 'clientsecret']);
// Tier 2: ambiguous nouns that hold only on an opaque token-like value.
const AMBIGUOUS = new Set(['session', 'credential', 'credentials', 'creds', 'signingkey', 'secretkey', 'encryptionkey']);
const OPAQUE = /^[A-Za-z0-9_\-+/=.:~]{16,}$/;
const NOT_A_VALUE = /^(?:true|false|null|none|nil|~)$/i;

function keyTokens(key) {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase().split(/[\s_.-]+/).filter(Boolean);
}

function nounIn(set, tokens) {
  return set.has(tokens.at(-1) ?? '') || set.has(tokens.slice(-2).join(''));
}

/** @returns {string | null} the credential rule a key and value pair breaks */
// Skips keys that cannot hold a credential noun before tokenizing; the decision itself stays token based.
const NOUN_HINT = /pass|secret|token|cookie|auth|key|session|cred/i;

function fieldRule(key, raw) {
  if (!NOUN_HINT.test(key)) return null;
  const quoted = /^["']/.test(raw);
  const value = !quoted ? raw : raw.length > 1 && raw.endsWith(raw[0]) ? raw.slice(1, -1) : raw.slice(1);
  if (!value || (!quoted && NOT_A_VALUE.test(value))) return null;
  const tokens = keyTokens(key);
  if (nounIn(STRICT, tokens)) return 'credential-field';
  if (nounIn(AMBIGUOUS, tokens) && OPAQUE.test(value)) return 'credential-opaque';
  return null;
}

// A command-line flag with its value after a space. The value may not start with `-` or a shell operator,
// so that `--token --verbose` and `--with-token < file` pass.
const FLAG = /(?<![\w-])--([A-Za-z][\w-]*)[ \t]+(?=("(?:[^"\\]|\\.){0,512}"|'[^']{0,512}'|[^\s<>|&;'"-][^\s<>|&;]{0,127}))/g;
// A key at the end of a line whose value starts the next line, as in multiline JSON or YAML.
const TRAILING = /(?=["']?\w)(?<!\w[.-]*)["']?(\w[\w.-]*)["']?\]?\s*[:=]\s*$/;
const KEY_START = /^["']?[\w.-]+["']?\]?\s*[:=]/;
const FIRST_VALUE = /^(?:"(?:[^"\\]|\\.){0,512}"|'[^']{0,512}'|[^\s,}\]]{1,128})/;

// The next line carries a value when it opens with a non-empty scalar, not a key, list item or bracket.
function nextValue(next) {
  const text = next?.trim() ?? '';
  if (!text || /^[-{}[\]#]/.test(text) || KEY_START.test(text)) return false;
  const raw = FIRST_VALUE.exec(text)?.[0] ?? '';
  const quoted = /^["']/.test(raw);
  const value = quoted ? raw.slice(1, -1) : raw;
  return Boolean(value) && (quoted || !NOT_A_VALUE.test(value));
}

// One credential field is enough to hold a line, so scanning stops at the first hit.
function fieldRules(line, next) {
  if (line.includes(':') || line.includes('=')) {
    for (const [, key, raw = ''] of line.matchAll(FIELD)) {
      const rule = fieldRule(key, raw);
      if (rule) return [rule];
    }
  }
  if (line.includes('--')) {
    for (const [, key, raw = ''] of line.matchAll(FLAG)) {
      const rule = fieldRule(key, raw);
      if (rule) return [rule];
    }
  }
  if (next !== undefined && /[:=]\s*$/.test(line)) {
    const key = TRAILING.exec(line)?.[1];
    if (key && NOUN_HINT.test(key) && nounIn(STRICT, keyTokens(key)) && nextValue(next)) return ['credential-field'];
  }
  return [];
}

// Escaped text such as JSON inside a JSON string hides its quotes behind backslashes, so each line is also
// scanned after up to three rounds of unescaping. An escaped newline splits the variant into separate lines.
const MAX_UNESCAPE = 3;
const ESCAPE = /\\(u[0-9a-fA-F]{4}|[\s\S])/g;
const unescapeOnce = text => text.replace(ESCAPE, (_, c) => {
  if (c.length === 5) return String.fromCharCode(Number.parseInt(c.slice(1), 16));
  return c === 'n' || c === 'r' ? '\n' : c === 't' ? '\t' : c;
});

function variants(line) {
  const out = [line];
  for (let current = line, round = 0; round < MAX_UNESCAPE && current.includes('\\'); round++) {
    const next = unescapeOnce(current);
    if (next === current) break;
    out.push(next);
    current = next;
  }
  return out;
}

/** @returns {{path: string, line: number, rule: string}[]} */
export function scanText(path, text) {
  const findings = [];
  const lines = text.split('\n');
  lines.forEach((content, index) => {
    const rules = new Set();
    for (const variant of variants(content)) {
      const parts = variant.split('\n');
      parts.forEach((part, at) => {
        for (const [rule, pattern] of RULES) if (pattern.test(part)) rules.add(rule);
        for (const rule of fieldRules(part, parts[at + 1] ?? lines[index + 1])) rules.add(rule);
      });
    }
    for (const rule of rules) findings.push({ path, line: index + 1, rule });
  });
  return findings;
}
