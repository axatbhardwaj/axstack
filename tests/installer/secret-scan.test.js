import { expect, test } from 'bun:test';
import { scanText } from '../../src/secret-scan.js';

// Fixtures are assembled at runtime so this file never holds a literal secret shape.
const fill = (n, c = 'a') => c.repeat(n);
const SHAPES = [
  ['github-token', `ghp_${fill(36, 'A')}`],
  ['github-token', `gho_${fill(36, 'B')}`],
  ['github-token', `ghu_${fill(36, 'C')}`],
  ['github-token', `ghs_${fill(36, 'D')}`],
  ['github-token', `ghr_${fill(36, 'E')}`],
  ['github-token', `github_pat_${fill(22, 'F')}_${fill(59, 'g')}`],
  ['openai-key', `sk-${fill(48, 'H')}`],
  ['openai-key', `sk-proj-${fill(48, 'h')}`],
  ['anthropic-key', `sk-ant-api03-${fill(80, 'I')}`],
  ['google-api-key', `AIza${fill(35, 'J')}`],
  ['aws-access-key', `AKIA${fill(16, 'K')}`],
  ['aws-access-key', `ASIA${fill(16, 'L')}`],
  ['slack-token', `xoxb-${fill(12, '1')}-${fill(24, 'm')}`],
  ['slack-token', `xoxp-${fill(12, '2')}-${fill(24, 'n')}`],
  ['npm-token', `npm_${fill(36, 'O')}`],
  ['private-key', `-----BEGIN ${'OPENSSH'} PRIVATE KEY-----`],
  ['private-key', `-----BEGIN ${'RSA'} PRIVATE KEY-----`],
  ['jwt', `eyJ${fill(20, 'p')}.eyJ${fill(30, 'q')}.${fill(43, 'r')}`],
  ['op-reference', `op://${'vault'}/item/field`],
  ['authorization-header', `Authorization: Bearer ${fill(24, 'b')}`],
  ['authorization-header', `curl -H 'authorization: token ${fill(20, 'c')}'`],
  ['authorization-header', `curl -H "Authorization: Basic ${fill(16, 'd')}" https://x.test`],
  ['authorization-header', `  authorization: digest ${fill(12, 'e')}`],
];

for (const [rule, secret] of SHAPES) {
  test(`shape ${rule} matches ${secret.slice(0, 8)}…`, () => {
    const findings = scanText('runs/a.md', `first line\nprefix ${secret} suffix\n`);
    expect(findings).toContainEqual({ path: 'runs/a.md', line: 2, rule });
    expect(JSON.stringify(findings)).not.toContain(secret);
  });
}

// Tier 1: every closed credential noun, written as a final key segment.
const STRICT_KEYS = [
  'password', 'passwd', 'passphrase', 'secret', 'token', 'api_key', 'access_key', 'access_token', 'refresh_token',
  'id_token', 'auth_token', 'bearer_token', 'session_token', 'private_key', 'client_secret', 'cookie',
  'authorization', 'auth',
];
const camel = key => key.replace(/_(\w)/g, (_, c) => c.toUpperCase());
const SYNTAXES = {
  json: (key, value) => `{"note": "n", "${camel(key)}": ${typeof value === 'number' ? value : `"${value}"`}}`,
  yaml: (key, value) => `  ${key}: ${value}`,
  toml: (key, value) => `${key} = ${typeof value === 'number' ? value : `"${value}"`}`,
  env: (key, value) => `export APP_${key.toUpperCase()}=${value}`,
};
for (const key of STRICT_KEYS) {
  for (const [syntax, render] of Object.entries(SYNTAXES)) {
    for (const value of ['Z', 7]) {
      test(`strict key ${key} in ${syntax} holds on ${typeof value}`, () => {
        const findings = scanText('notes.txt', `ok\n${render(key, value)}\n`);
        expect(findings).toEqual([{ path: 'notes.txt', line: 2, rule: 'credential-field' }]);
      });
    }
  }
}

const STRICT_EXTRAS = [
  `password: x`, `run --password=x`, `f(api_key="x")`, `$TOKEN=x`, `"token": "unterminated`,
  `x.access_token=y`, `user:password=w`, `see https://example.test/cb?code=1&token=abc`, `GITHUB_TOKEN: x`,
  `"dbPassword": "x"`, `aws.secretAccessKey: x`, `{"user":"a","accessToken":"k"}`, `Cookie: a=b`,
  `refresh-token = "x"`, `"privateKey": "x"`, `"coinmarketcap_api_key": "x"`, `client.secret=1`,
  `obj["x"].password=hunter2`, `fn().token=abc`, `list[0].access_token: k`, `a?.b.secret = s`,
  `${'a'.repeat(300)}_password=x`, `${'a.'.repeat(200)}password=x`, `${'a-'.repeat(200)}token: x`,
];
for (const line of STRICT_EXTRAS) {
  test(`strict form holds: ${line.slice(0, 24)}`, () => {
    expect(scanText('a.log', line).map(f => f.rule)).toContain('credential-field');
  });
}

const OPAQUE = `${fill(10, 'a')}Z9_-/+${fill(6, 'b')}`;
for (const key of ['session', 'credential', 'credentials', 'signing_key', 'secret_key', 'encryptionKey']) {
  test(`heuristic key ${key} holds only on an opaque value of 16+ characters`, () => {
    expect(scanText('a.json', `{"${key}": "${OPAQUE}"}`)).toEqual([{ path: 'a.json', line: 1, rule: 'credential-opaque' }]);
    expect(scanText('a.env', `${key.toUpperCase()}=${OPAQUE}`).map(f => f.rule)).toEqual(['credential-opaque']);
    expect(scanText('a.json', `{"${key}": "short-value"}`)).toEqual([]);
    expect(scanText('a.yaml', `${key}: two words that are long enough`)).toEqual([]);
  });
}

test('the benign corpus has no findings', () => {
  const text = [
    '# Run notes',
    'author: Axat Bhardwaj',
    '"authors": ["a", "b"], "authority": "driver", "authorizedBy": "axat", "authorized_by": "axat"',
    '"axstackAuthor": "codex", "manualAuth": true, "authMode": "subscription", "auth_type": "oauth"',
    '"sessionRemaining": 1234567890, "sessionId": "0f8b5f3e-6c1d-4d7a-9a51-1b2c3d4e5f60", "session_end": "2026-12-18"',
    '"token_count": 123456789, "max_tokens": 8000, "input_tokens": 123456789, "tokens": 12, "tokenizer": "cl100k"',
    'has_password: false',
    '"password": null, "secret": "", "token": true, "passwd": ~',
    '"secretsCount": 3, "secret_name": "gh", "token_type": "bearer", "token_path": "/run/x", "password_length": 16',
    '"tokenExpiry": "2026-12-19", "token_expires": 3600, "api_key_id": "abc", "cookie_name": "sid"',
    '"digest": "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"',
    'commit 4fa80c11b2c0f7c5e8d1a9b3c4d5e6f708192a3b',
    'risk-assessment-for-the-big-task-list is fine',
    'see https://github.com/owner/repo/pull/12',
    'eyJ alone is not a token',
    '"credential": "gh", "session": "short"',
  ].join('\n');
  expect(scanText('notes.md', text)).toEqual([]);
});

// Structured booleans and nulls under credential keys are metadata, at any depth and in any syntax.
const NESTED_BENIGN = [
  '{"run":{"permissions":{"authorization":false}}}',
  '{"run": {"permissions": {"authorization": null, "token": true, "password": false}}}',
  '{"a":{"b":{"c":{"auth":false,"secret":null,"cookie":true}}}}',
  '[{"authorization":false},{"accessToken":null}]',
  'authorization: false',
  '  nested:\n    authorization: null\n    password: ~\n    token: true',
  'authorization = false',
  'AUTHORIZATION=false',
  '"Authorization": null',
  'permissions: { authorization: false, token: null }',
];
for (const text of NESTED_BENIGN) {
  test(`nested boolean or null credential fields pass: ${text.slice(0, 32)}`, () => {
    expect(scanText('meta.json', text)).toEqual([]);
  });
}

test('authorization prose without a header scheme is not a header', () => {
  expect(scanText('a.md', 'The authorization: step needs review before merge').map(f => f.rule))
    .not.toContain('authorization-header');
  expect(scanText('a.json', `{"authorization":"${fill(12, 'v')}"}`).map(f => f.rule)).toEqual(['credential-field']);
});

// Long adversarial lines must scan in linear time, because state files may hold minified or generated text.
const LONG_LINES = {
  'dotted keys without a separator': `${'a.'.repeat(100_000)}a`,
  'dotted keys before a separator': `${'a.'.repeat(100_000)}a=1`,
  'dashed keys without a separator': `${'a-'.repeat(100_000)}a`,
  'quoted dotted keys': `"${'a.'.repeat(100_000)}"`,
  'repeated jwt prefixes': `${'eyJ.'.repeat(50_000)}`,
  'repeated token prefixes': `${'sk-'.repeat(66_000)}`,
  'key=value chains': `${'a='.repeat(100_000)}`,
  'key: quote chains': `${'a:"'.repeat(66_000)}`,
  'repeated credential fields': `${'token='.repeat(33_000)}`,
  'repeated password keys': `${'password:'.repeat(22_000)}`,
  'one dash run': `${'-'.repeat(200_000)}a`,
  'dot and dash runs between keys': `${'.-'.repeat(100_000)}a=1`,
  'bracketed member chains': `${'x].'.repeat(66_000)}`,
};
for (const [name, line] of Object.entries(LONG_LINES)) {
  test(`a 200 KB line of ${name} scans in under 100 ms`, () => {
    const started = performance.now();
    scanText('big.txt', line);
    expect(performance.now() - started).toBeLessThan(100);
  });
}

// One adversarial unit per rule, repeated to the target size. Quadratic growth is 16 times per 4 times the
// input, so a generous 10 times ratio with a small floor separates it from noise, plus an absolute limit.
const SCALING_UNITS = {
  'github-token': `ghp_${'a'.repeat(19)} `,
  'anthropic-key': `sk-ant-${'a'.repeat(19)} `,
  'openai-key': `sk-${'a'.repeat(19)}!`,
  'google-api-key': `AIza${'a'.repeat(34)} `,
  'aws-access-key': `AKIA${'A'.repeat(15)} `,
  'slack-token': 'xoxb-aaaaaaaa ',
  'npm-token': `npm_${'a'.repeat(35)} `,
  'private-key': '-----BEGIN A A ',
  'jwt run': '-eyJaaaaaaaa',
  'jwt dots': 'eyJaaaaaaaa.',
  'op-reference': 'op:/',
  'authorization-header': ' authorization: bearer',
  'url-credentials': 'a://b:c',
  'url userinfo run': 'a://b:c:d:e',
  'field dotted': 'a.',
  'field chain': 'a=',
  'flag': '--a ',
  'trailing key': 'a.b',
  'escapes': '\\"',
};
const sized = (unit, size) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
const timed = line => {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 3; i++) {
    const started = performance.now();
    scanText('big.txt', line);
    best = Math.min(best, performance.now() - started);
  }
  return best;
};
for (const [name, unit] of Object.entries(SCALING_UNITS)) {
  test(`scan time for ${name} lines grows linearly`, () => {
    // A trailing separator also exercises the end-of-line key check.
    const small = timed(`${sized(unit, 64 * 1024)}:`);
    const large = timed(`${sized(unit, 256 * 1024)}:`);
    expect(large).toBeLessThan(Math.max(10 * small, 25));
    expect(large).toBeLessThan(250);
  });
}

test('a credential key near the end of a long line still holds', () => {
  expect(scanText('big.txt', `${'x '.repeat(50_000)}password=1`).map(f => f.rule)).toEqual(['credential-field']);
});

test('escaped JSON at any of three levels holds through fields and headers', () => {
  const inner = { password: 'hunter2', api_key: 'live_9f8e7d6c5b4a3210', Authorization: 'Bearer opaque_token_999' };
  const once = JSON.stringify({ body: JSON.stringify(inner) });
  expect(scanText('a.jsonl', once)).toEqual([{ path: 'a.jsonl', line: 1, rule: 'credential-field' }]);
  // A raw HTTP request logged inside escaped JSON holds through the header rule.
  const request = JSON.stringify({ raw: JSON.stringify({ http: 'GET / HTTP/1.1\r\nAuthorization: Bearer opaque_token_999\r\n' }) });
  expect(scanText('a.jsonl', request).map(f => f.rule)).toContain('authorization-header');
  const twice = JSON.stringify({ log: JSON.stringify({ body: JSON.stringify({ password: 'x' }) }) });
  expect(scanText('a.jsonl', twice).map(f => f.rule)).toEqual(['credential-field']);
  const thrice = JSON.stringify({ a: JSON.stringify({ b: JSON.stringify({ c: JSON.stringify({ token: 'x' }) }) }) });
  expect(scanText('a.jsonl', thrice).map(f => f.rule)).toEqual(['credential-field']);
  // An escaped newline separates fields, so a value cannot run into the next key.
  expect(scanText('a.log', String.raw`msg="note: ok
password: x"`).map(f => f.rule)).toEqual(['credential-field']);
});

for (const url of ['postgres://admin:superSecretPass99@db.internal:5432/app', 'https://user:pass@host',
  'redis://:p4ss@cache:6379', 'mongodb+srv://svc:s3cr3t@cluster0.example.net/db', 'git clone https://x-access-token:abc@github.com/o/r']) {
  test(`URL userinfo holds: ${url.slice(0, 28)}`, () => {
    expect(scanText('a.log', url).map(f => f.rule)).toContain('url-credentials');
  });
}

test('URLs without a password in userinfo pass', () => {
  for (const url of ['https://github.com/owner/repo/pull/12', 'http://localhost:3000/api', 'ssh://git@github.com/o/r.git',
    'git@github.com:owner/repo.git', 'mailto:someone@example.com', 'https://host:8080/path@v2', 'http://[::1]:8080/x']) {
    expect(scanText('a.log', url)).toEqual([]);
  }
});

test('PGP private key blocks hold', () => {
  expect(scanText('k.asc', `x\n-----BEGIN ${'PGP'} PRIVATE KEY BLOCK-----\n`))
    .toEqual([{ path: 'k.asc', line: 2, rule: 'private-key' }]);
  expect(scanText('k.asc', `-----BEGIN ${'PGP'} PUBLIC KEY BLOCK-----`)).toEqual([]);
});

for (const line of ['2fa_secret: abc123', '0auth_token=x', 'os.environ["API_KEY"] = "live_abc"', "env['TOKEN']='x'",
  '$_ENV["DB_PASSWORD"]="x"', 'config["client_secret"]: x', 'run --password value', 'cli --api-key "quoted value"',
  'cmd --token abc --verbose', "tool --client-secret 'x' -v"]) {
  test(`key shape holds: ${line}`, () => {
    expect(scanText('a.sh', line).map(f => f.rule)).toEqual(['credential-field']);
  });
}

test('flags without a credential value pass', () => {
  for (const line of ['gh auth login --with-token < token.txt', 'docker login --password-stdin', 'cli --token-file ./t',
    'cli --token --verbose', 'cli --password', 'echo --token | cat', 'cli --secret-name gh', '2024-12-18T10:00:00']) {
    expect(scanText('a.sh', line)).toEqual([]);
  }
});

test('a credential key whose value is on the next line holds on the key line', () => {
  expect(scanText('a.json', '{\n  "password":\n    "hunter2"\n}')).toEqual([{ path: 'a.json', line: 2, rule: 'credential-field' }]);
  expect(scanText('a.yaml', 'db:\n  password:\n    hunter2\n')).toEqual([{ path: 'a.yaml', line: 2, rule: 'credential-field' }]);
  expect(scanText('a.json', '{"token":\n 12345}')).toEqual([{ path: 'a.json', line: 1, rule: 'credential-field' }]);
  for (const text of ['{\n  "password":\n    null\n}', 'auth:\n  user: x\n', 'password:\n', 'token:\n  - a\n',
    'secret:\n  {"a": 1}', 'password:\n\n  false']) {
    expect(scanText('a.yaml', text)).toEqual([]);
  }
});

// Every secret shape in every carrier must hold; there is no known-miss table.
const MATRIX_SECRETS = {
  'github token': `ghp_${fill(36, 'A')}`,
  'github fine-grained token': `github_pat_${fill(22, 'F')}_${fill(59, 'g')}`,
  'openai key': `sk-proj-${fill(48, 'h')}`,
  'anthropic key': `sk-ant-api03-${fill(80, 'I')}`,
  'google key': `AIza${fill(35, 'J')}`,
  'aws key': `AKIA${fill(16, 'K')}`,
  'slack token': `xoxb-${fill(12, '1')}-${fill(24, 'm')}`,
  'npm token': `npm_${fill(36, 'O')}`,
  jwt: `eyJ${fill(20, 'p')}.eyJ${fill(30, 'q')}.${fill(43, 'r')}`,
  'plain password': 'hunter2Pass!',
  'one character': 'x',
  digits: '12345678',
};
const MATRIX_CARRIERS = {
  json: v => JSON.stringify({ note: 'n', api_key: v }),
  'escaped JSON': v => JSON.stringify({ body: JSON.stringify({ api_key: v }) }),
  'twice escaped JSON': v => JSON.stringify({ log: JSON.stringify({ body: JSON.stringify({ api_key: v }) }) }),
  yaml: v => `  api_key: ${v}`,
  env: v => `API_KEY=${v}`,
  'flag with a space': v => `cli --api-key ${v}`,
  'flag with =': v => `cli --api-key=${v}`,
  subscript: v => `os.environ["API_KEY"] = "${v}"`,
  'URL userinfo': v => `https://deploy:${v}@example.test/x`,
  'URL query': v => `https://example.test/cb?api_key=${v}&x=1`,
  header: v => `Authorization: Bearer ${v}`,
  CRLF: v => `ok\r\napi_key: ${v}\r\nnext: 1\r\n`,
};
for (const [secretName, secret] of Object.entries(MATRIX_SECRETS)) {
  for (const [carrierName, carry] of Object.entries(MATRIX_CARRIERS)) {
    test(`matrix: ${secretName} in ${carrierName} holds`, () => {
      const findings = scanText('cell.txt', carry(secret));
      expect(findings.length).toBeGreaterThan(0);
      expect(JSON.stringify(findings)).not.toContain(secret.length > 1 ? secret : '"x"');
    });
  }
}

test('a JWT holds after any delimiter, including a dash or inside a longer run', () => {
  const jwt = `eyJ${fill(20, 'p')}.eyJ${fill(30, 'q')}.${fill(43, 'r')}`;
  for (const line of [`jwt-${jwt}`, `x--${jwt}`, `id_${jwt}`, `a.${jwt}`, `-${jwt}-`, `(${jwt})`, `token:${jwt}`]) {
    expect(scanText('a.log', line).map(f => f.rule)).toContain('jwt');
  }
  expect(scanText('a.log', `eyJ${fill(7, 'p')}.${fill(20, 'q')}.${fill(20, 'r')}`)).toEqual([]);
  expect(scanText('a.log', `eyJ${fill(20, 'p')}.${fill(7, 'q')}.${fill(20, 'r')}`)).toEqual([]);
});

test('reports each rule once per line with its own line number', () => {
  const key = `AKIA${fill(16, 'Z')}`;
  expect(scanText('x.log', `ok\n${key} ${key}\nok\n${key}\n`)).toEqual([
    { path: 'x.log', line: 2, rule: 'aws-access-key' },
    { path: 'x.log', line: 4, rule: 'aws-access-key' },
  ]);
});
