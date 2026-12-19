import { afterAll, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';

const scratch = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/spec-diagrams-`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function check(markdown, checker = 'ticket-check', ...options) {
  const script = `${import.meta.dir}/../../skills/axstack/scripts/${checker}.js`;
  const file = `${scratch}/spec.md`;
  writeFileSync(file, markdown);
  const result = Bun.spawnSync([process.execPath, script, '--spec', ...options, file]);
  return { code: result.exitCode, error: result.stderr.toString() };
}

function view(name, body) {
  return `## ${name}
~~~mermaid
---
config:
${name === 'Sequence' ? '  sequence:\n    actorMargin: 50\n    messageMargin: 42' : '  layout: elk'}
${name === 'C4' ? '  flowchart:\n    nodeSpacing: 90\n    rankSpacing: 110\n' : ''}---
${body}
~~~
${name} explains the reservation.
`;
}

const c4 = view('C4', `flowchart TB
  accTitle: Booking
  accDescr: The desk checks rooms.
  subgraph Hotel
    D["Desk (service)"]
    R["Rooms (database)"]
  end
  D -->|checks| R`);
const state = view('State', `stateDiagram-v2
  accTitle: Availability
  accDescr: Booking reserves a room.
  Free --> Reserved`);
const sequence = view('Sequence', `sequenceDiagram
  accTitle: Booking request
  accDescr: The desk confirms or declines.
  Guest->>Desk: Book
  alt Room free
    Desk-->>Guest: Confirmed
  else Full
    Desk-->>Guest: Declined
  end`);
const valid = c4 + state + sequence;

function reject(markdown, message) {
  const result = check(markdown);
  expect(result.error).toContain(message);
  expect(result.code).toBe(1);
}

test('spec mode accepts either detail order and prose before a fence', () => {
  expect(check(valid).code).toBe(0);
  const before = sequence.replace('Sequence explains the reservation.', '').replace('~~~mermaid', 'A guest books.\n~~~mermaid');
  expect(check(`~~~~text\n${valid}~~~~\n${c4}${before}${state}`, 'mermaid-check').code).toBe(0);
});

for (const [kind, block] of [['C4', c4], ['state', state], ['sequence', sequence]]) {
  test(`require exactly one rendered ${kind} view with its own explanation`, () => {
    reject(valid.replace(block, ''), `Missing ${kind} diagram`);
    reject(valid + block, `Duplicate ${kind} diagram`);
    reject(valid.replace(block, block.replace('accTitle:', '%% accTitle:')), kind);
    reject(valid.replace(block, block.replace(/^.*explains.*$/m, '~~~js\nexample\n~~~')), kind);
  });
}

test('reject extra diagrams, wrong order and shared sections', () => {
  reject(valid + view('Extra', 'timeline'), 'Extra');
  reject(state + c4 + sequence, 'first');
  reject(valid.replace('## Sequence', ''), 'section');
});

test('require an ELK container boundary, typed nodes and labeled relationships', () => {
  reject(valid.replace('  layout: elk\n', '').replace('flowchart TB', 'flowchart TB\n  %% layout-fallback: legacy'), 'ELK');
  reject(valid.replace('  subgraph Hotel\n', '').replace('  end\n', ''), 'C4');
  reject(valid.replace(' (database)', ''), 'C4');
  reject(valid.replace('|checks|', ''), 'C4');
  reject(valid.replace('  D -->|checks| R', ''), 'C4');
});

test('require transitions and messages on both labeled paths', () => {
  reject(valid.replace('Free --> Reserved', 'state Free'), 'state');
  reject(valid.replace('  else Full\n', ''), 'sequence');
  reject(valid.replace('alt Room free', 'alt'), 'sequence');
  reject(valid.replace('Desk-->>Guest: Declined', 'Note over Guest: Declined'), 'sequence');
  reject(valid.replace('Desk-->>Guest: Confirmed', '%% Desk-->>Guest: Confirmed'), 'sequence');
});

test('unavailable Pele is distinct from bad content', () => {
  expect(check(valid, 'mermaid-check', '--pele', `${scratch}/absent`).code).toBe(3);
});

test('require explicit TB and visible prose and boundary names', () => {
  reject(valid.replace('flowchart TB', 'flowchart TD'), 'C4');
  reject(valid.replace('subgraph Hotel', 'subgraph Hotel[ ]'), 'C4');
  reject(valid.replace('State explains the reservation.', '<!--\ninternal note\n-->'), 'state');
});

for (const indent of ['    ', '\t']) {
  test(`ignore literal Mermaid samples indented by ${JSON.stringify(indent)}`, () => {
    const sample = state.replace(/^~~~mermaid[\s\S]*?~~~$/m,
      fence => fence.replace(/^/gm, indent));
    reject(c4 + sample + sequence, 'Missing state diagram');
  });
}

for (const sample of ['<br>', '<span title="note"></span>', '&nbsp;',
  '`example`', '<code>example</code>', '![caption](image.png)', '    example']) {
  test(`reject explanation containing only ${sample}`, () => {
    reject(valid.replace('Sequence explains the reservation.', sample),
      'sequence diagram needs');
  });
}

test('ticket preflight names missing views before loading Pele', () => {
  const dir = mkdtempSync(`${scratch}/offline-`);
  cpSync(`${import.meta.dir}/../../skills/axstack/scripts`, dir, { recursive: true });
  const file = `${dir}/spec.md`;
  function offline(source) {
    writeFileSync(file, source);
    return Bun.spawnSync([process.execPath, `${dir}/ticket-check.js`, '--spec', file]);
  }
  const missing = offline(c4 + state);
  expect(missing.stderr.toString()).toContain('Missing sequence diagram');
  expect(missing.exitCode).toBe(1);
  const complete = offline(valid);
  expect(complete.stderr.toString()).toContain('renderer: missing:');
  expect(complete.stderr.toString()).toContain('hold: renderer unavailable');
  expect(complete.exitCode).toBe(2);
});

for (const body of ['[*] --> Free\n    Free --> Reserved: book', 'Free --> Reserved\n    --\n    Idle --> Busy']) {
  test(`accept transitions inside a composite state with ${body}`, () => {
    expect(check(valid.replace('Free --> Reserved', `state Active {\n    ${body}\n  }`)).code).toBe(0);
  });
}

test('reject composite states without transitions', () => {
  reject(valid.replace('Free --> Reserved', 'state Active {\n    state Free\n  }'), 'include a transition');
});

test('a nested system boundary needs a real node inside', () => {
  const nested = valid.replace('subgraph Hotel', 'subgraph Hotel\n    subgraph DeskService');
  expect(check(nested.replace('  end', '    end\n  end')).code).toBe(0);
  reject(nested.replace('    D[', '    end\n  end\n    D[').replace('  end\n  D -->', '  D -->'),
    'named system boundary');
});

for (const prefix of ['<!-- note --> ', '<!-- note\n--> ', '<!-- a --> <!-- b\n    --> ']) {
  test(`keep prose after ${JSON.stringify(prefix)}`, () => {
    expect(check(valid.replace('State explains', prefix + 'State explains')).code).toBe(0);
  });
}

test('ignore Mermaid inside a second comment on the same line', () => {
  reject(c4 + '<!-- a --> <!--\n' + state + '-->\n' + sequence, 'Missing state diagram');
});

test('ignore prose hidden after an inline code span and two comments', () => {
  reject(valid.replace('State explains the reservation.', '`example` <!-- a --> <!--\nHidden prose\n-->'),
    'state diagram needs');
});

test('literal comment markers in code do not hide later views', () => {
  for (const sample of ['`<!--`', '``a ` <!--``', '```html\n<!--\n```', '~~~html\n<!--\n~~~']) {
    expect(check(c4 + sample + '\n' + state + sequence).code).toBe(0);
  }
});

test('ignore prose inside a second multiline comment', () => {
  reject(valid.replace('State explains the reservation.', '<!-- a --> <!--\nHidden prose\n-->'),
    'state diagram needs');
});
