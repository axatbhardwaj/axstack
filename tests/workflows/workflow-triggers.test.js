import { expect, spyOn, test } from 'bun:test';
// The independent parser checks the accepted subset in tests only. It never ships with the reader.
import { isAlias, parseAllDocuments, visit } from 'yaml';
import { readFileSync } from 'node:fs';
import * as reader from '../../skills/axstack/scripts/workflow-triggers.js';

const { inlineSteps, producer, workflows } = reader;
const matches = (...args) => inlineSteps(...args).match === true;
const trigger = 'pull_request_review';
const policy = 'on:\n  pull_request_review:\n    types: [submitted]\njobs:\n  policy:\n    name: Policy\n    runs-on: linux\n';
const path = '.github/workflows/policy.yml';
const entry = (text = policy, name = 'policy.yml') => ({
  name, mode: 33188, type: 'blob',
  object: { oid: 'd'.repeat(40), isBinary: false, isTruncated: false, text },
});
const tree = entries => ({ file: { object: { entries } } });
const parse = text => workflows(tree([entry(text)]));

const shipped = ['ci.yml', 'publish.yml', 'registry-auth-check.yml'].map(name =>
  entry(readFileSync(import.meta.dir + '/../../.github/workflows/' + name, 'utf8'), name));

test('read shipped workflows and ignore non-YAML entries', () => {
  const files = structuredClone(shipped);
  files[1].mode = 33261;
  const result = workflows(tree([...files, entry('invalid: [', 'notes.txt')]));
  expect(result.size).toBe(shipped.length);
  for (const file of files) expect(result.get('.github/workflows/' + file.name).text).toBe(file.object.text);
});

test('read ordinary workflow syntax without interpreting block scalar contents', () => {
  const ordinary = [
    '--- # start', '# workflow', '"on":', '  push:', "    paths: ['**/*.js', ':!path']",
    '    branches:', '    - main', '  schedule:', "    - cron: '0 * * * *'", "'jobs':",
    '  notify:', '    if: ${{ !cancelled() &&', "      github.actor != 'bot' }}", '    steps:',
    '    - run: |', '        case "$name" in', "          *test) echo '&nbsp;' ;;", '        esac',
    '    - run: |', '        - [Report](link)',
  ].join('\n');
  expect(parse(ordinary).get(path).on.push.branches).toEqual(['main']);
  expect(parse(ordinary.replaceAll('\n', '\r\n')).get(path).jobs.notify.steps).toHaveLength(2);
});

for (const [label, change] of [
  ['missing tree', t => { delete t.file; }],
  ['missing entries', t => { delete t.file.object.entries; }],
  ['non-string oid', t => { t.file.object.entries[0].object.oid = ['d'.repeat(40)]; }],
  ['non-string text', t => { t.file.object.entries[0].object.text = Object(policy); }],
  ['duplicate file', t => t.file.object.entries.push(entry())],
  ...Object.entries({ type: 'tree', mode: 40960, name: 'nested/policy.yml' }).map(([field, value]) =>
    [field, t => { t.file.object.entries[0][field] = value; }]),
  ...['', null, 'x\ny.yml'].map(name => ['bad name ' + JSON.stringify(name), t => { t.file.object.entries[0].name = name; }]),
  ...Object.entries({ isBinary: true, isTruncated: true, text: null, oid: 'g'.repeat(40) }).map(([field, value]) =>
    [field, t => { t.file.object.entries[0].object[field] = value; }]),
  ...['isBinary', 'isTruncated', 'text', 'oid'].map(field =>
    ['absent ' + field, t => { delete t.file.object.entries[0].object[field]; }]),
]) test('tree refuses ' + label, () => {
  const input = tree([entry()]);
  expect(workflows(input).get(path).text).toBe(policy);
  change(input);
  expect(workflows(input)).toBeNull();
});

const job = '  policy:\n    name: Policy\n    runs-on: linux\n';
const jobs = 'jobs:\n' + job;
const event = '  pull_request_review:\n    types: [submitted]\n';
const on = 'on:\n' + event;
for (const [label, from, to] of [
  ['duplicate document key', on, on + on],
  ['duplicate event', event, event + event],
  ['duplicate types', '    types:', '    types: [edited]\n    types:'],
  ['duplicate job', job, job + job],
  ['duplicate name', '    name:', '    name: Other\n    name:'],
  ['inline events', on, 'on: {pull_request_review: null}\n'],
  ['continued events', on, 'on: {\n  pull_request_review: {}, pull_request_review: null }\n'],
  ['continued types', event, '  pull_request_review: {\n    types: [edited], types: [submitted] }\n'],
  ['inline jobs', jobs, 'jobs: {policy: {}}\n'],
  ['inline job', job, '  policy: {name: Policy}\n'],
  ['continued job', job, '  policy: {\n    name: Policy, name: Other }\n'],
  ['continued list', '[submitted]', '[\n      submitted]'],
  ['continued events list', on, 'on: [\n  pull_request_review]\n'],
  ['missing jobs', jobs, ''],
  ['empty list of jobs', jobs, 'jobs: []'],
  ['scalar jobs', jobs, 'jobs: invalid'],
  ['scalar job', job, '  policy: invalid'],
  ['list of jobs', job, '  - policy'],
  ['explicit document end', jobs, jobs + '...\n'],
  ['second document', on, on + '---\n'],
  ['indentation tab', '  policy:', '\tpolicy:'],
  ['byte order mark', 'on:', '\uFEFFon:'],
  ['unclosed list', '[submitted]', '[submitted'],
]) test('workflow refuses ' + label, () => {
  expect(parse(policy).get(path).text).toBe(policy);
  expect(parse(policy.replace(from, to))).toBeNull();
});

const answer = { path, id: 'policy' };
const choose = (text, context = 'Policy') => {
  const files = parse(text);
  return files && producer(files, context);
};
test('identify a review producer by job id or literal name', () => {
  expect(choose(policy)).toEqual(answer);
  expect(choose(policy.replace('    name: Policy\n', ''), 'policy')).toEqual(answer);
  expect(choose(policy, 'Absent')).toBeUndefined();
  for (const value of [trigger, '[' + trigger + ']', '\n  pull_request_review:', '\n  pull_request_review: {}']) {
    expect(choose('on: ' + value + '\n' + jobs)).toEqual(answer);
  }
  expect(choose(policy.replace('[submitted]', '[edited, submitted]'))).toEqual(answer);
});
for (const [label, change] of [
  ['second trigger', on + '  push:\n'], ['other event', 'on:\n  push:\n'],
  ['two events in a list', 'on: [pull_request_review, push]\n'], ['different list event', 'on: [push]\n'],
  ['push', 'on: push\n'], ['missing trigger', ''], ['event scalar', 'on:\n  pull_request_review: edited\n'],
  ...['[edited]', '[dismissed]', '[]', 'submitted'].map(types => ['types ' + types, on.replace('[submitted]', types)]),
]) test('producer needs a submitted review, rejects ' + label, () => {
  expect(choose(policy)).toEqual(answer);
  expect(choose(change + jobs)).toBeNull();
});

const caller = 'uses: example/project/.github/workflows/check.yml@main';
const matrix = 'strategy:\n      matrix: {os: [linux]}';
const expression = `\${{ matrix.os }}`;
function competitor(context, name, extra = '') {
  const source = policy.replace('name: Policy', 'name: ' + context);
  return choose(source + '  other:\n    name: ' + name + '\n    ' + extra + '\n', context);
}
for (const name of ['Policy', 'P' + expression + 'y', expression, 'P${{', '42', 'null', '""', '"  "']) {
  test('competing producer ' + name, () => {
    expect(competitor('Policy', 'Other')).toEqual(answer);
    expect(competitor('Policy', name)).toBeNull();
  });
}
for (const [name, extra] of [['Policy', caller], ['Policy', matrix], [expression, '']]) {
  test('sole producer cannot be dynamic ' + name + extra, () => {
    expect(choose(policy)).toEqual(answer);
    expect(choose(policy.replace('name: Policy', 'name: ' + name + '\n    ' + extra))).toBeNull();
  });
}
for (const [context, extra, prefixes] of [
  ['A / B / C / D', caller, ['A', 'A / B', 'A / B / C']],
  ['A (B) (C) (D)', matrix, ['A', 'A (B)', 'A (B) (C)']],
  ['A / B (linux) / C', caller + '\n    ' + matrix, ['A', 'A / B', 'A / B (linux)']],
]) test('producer compares every prefix of ' + context, () => {
  expect(competitor(context, 'Other', extra)).toEqual(answer);
  for (const name of prefixes) expect(competitor(context, name, extra)).toBeNull();
});
for (const name of [
  `"\${{ '}}' == 'x' && 'nope' || 'Policy' }}"`,
  `"\${{ format('{0}}}', 'x') }}"`,
  `"\${{ format('{{0}}') }}icy"`,
  `"Pol\${{ '}}' && 'icy' }}"`,
]) test('ambiguous expression boundary in ' + name, () => {
  for (const other of ['Other', `Other \${{ inputs.x }}`]) expect(competitor('Policy', other)).toEqual(answer);
  expect(competitor('Policy', name)).toBeNull();
});
test('a quoted expression only has a reliable prefix', () => {
  expect(competitor('Policy', '"Other }}"')).toBeNull();
  expect(competitor('Policy', `"Other \${{ '}}' }}"`)).toEqual(answer);
});
test('the requested name itself must be literal even when it equals the source', () => {
  expect(choose(policy)).toEqual(answer);
  expect(choose(policy.replace('Policy', expression), expression)).toBeNull();
});

const time = '2026-01-01T00:00:00Z';
const command = 'gh api repos/example/project/pulls/7';
function runner(...steps) {
  return ["Current runner version: '2.0.0'", "Runner name: 'host'", 'Operating System', 'Linux', 'Runner Image', 'Image: ubuntu',
    'Runner Image Provisioner', 'Build Date: 2026-01-01', 'GITHUB_TOKEN Permissions', 'Contents: read', 'Secret source: Actions',
    'Prepare workflow directory', 'Prepare all required actions', 'Complete job name: Notify',
    ...steps.flatMap(script => ['##[group]Run ' + script.split('\n')[0],
      ...script.split('\n').map(line => '\x1b[36;1m' + line + '\x1b[0m'), 'shell: /usr/bin/bash -e {0}', 'env:',
      '  GH_TOKEN: ***', '##[endgroup]', 'src/build/test.js', 'test/changed.js']), 'Cleaning up orphan processes']
    .map(line => time + ' ' + line).join('\n');
}
const log = runner(command);
const hook = phase => [`A job ${phase} hook has been configured by the self-hosted runner administrator`,
  "##[group]Run '/opt/runner/hook.sh'", 'shell: /usr/bin/bash -e {0}', '##[endgroup]'].map(line => time + ' ' + line + '\n').join('');
const started = hook('started'), completed = hook('completed');
function withHooks(first = started, last = completed) {
  return log.replace(time + ' ##[group]Run', first + time + ' ##[group]Run')
    .replace(time + ' Cleaning up', last + time + ' Cleaning up');
}
const summaryPipe = '| tee -a "$GITHUB_STEP_SUMMARY"';
const success = { status: 'completed', conclusion: 'success' };
const report = { name: 'Notify', steps: [success, success] };
const workflow = (...scripts) => ({ jobs: { Notify: { steps: scripts.map(run => ({ run })) } } });
const confirm = (file, output = log) => matches(file, report, output);
const accepts = script => confirm(workflow(script), runner(script));

test('job id, display name and unrelated jobs', () => {
  const file = workflow(command);
  expect(confirm(file)).toBe(true);
  file.jobs.Other = { name: 'Elsewhere', steps: [{ run: 'make' }] };
  expect(confirm(file)).toBe(true);
  file.jobs.Other.name = 'Notify';
  expect(confirm(file)).toBe(false);
  delete file.jobs.Notify;
  expect(confirm(file)).toBe(false);
  file.jobs.Other.steps[0].run = command;
  expect(confirm(file)).toBe(true);
  file.jobs.Other.name = 'Elsewhere';
  expect(confirm(file)).toBe(false);
});
test('an overwritten run cannot match the log of the first command', () => {
  const source = 'on: push\njobs:\n  Notify:\n    steps:\n      - run: ' + command + '\n';
  expect(confirm(parse(source).get(path))).toBe(true);
  expect(parse(source + '        run: gh api other\n')).toBeNull();
});
const hooked = withHooks();
test('a single announced hook must be on the correct side of the steps', () => {
  for (const [phase, other] of [[started, completed], [completed, started]]) {
    const output = phase === started ? withHooks(started, '') : withHooks('', completed);
    expect(confirm(workflow(command), output)).toBe(true);
    expect(confirm(workflow(command), output.replace(phase, other))).toBe(false);
  }
});
test('a BOM, runner hooks with their own shell and orphan cleanup', () => {
  const output = '\uFEFF' + withHooks(started.replace('/usr/bin/bash', '/bin/sh')) + '\n' + time + ' Terminate orphan process: pid (1)\n';
  expect(confirm(workflow(command), output)).toBe(true);
});
for (const [label, changed] of [
  ['unannounced', withHooks(started.slice(started.indexOf('\n') + 1))],
  ['unannounced end', withHooks(started, completed.slice(completed.indexOf('\n') + 1))],
  ['duplicate start', withHooks(started + started)], ['duplicate end', withHooks(started, completed + completed)],
  ['late start', withHooks(started, started)], ['early completion', withHooks(completed, completed)],
  ['missing shell', withHooks(started.replace('shell:', 'other:'))],
  ['relative path', withHooks(started.replace('/opt', 'opt'))], ['unquoted', withHooks(started.replaceAll("'", ''))],
  ['body', withHooks(started.replace('shell:', '\x1b[36;1mecho x\x1b[0m\n' + time + ' shell:'))],
]) test('hook refuses ' + label, () => {
  expect(confirm(workflow(command), hooked)).toBe(true);
  expect(confirm(workflow(command), changed)).toBe(false);
});

test('52-line inline job with continued commands and an inline summary', () => {
  const script = [
    '# Read the event', 'set -euo pipefail', 'repo=example/project', 'number=7',
    'event=$(gh api "repos/$repo/pulls/$number")',
    'a=$(echo "$event" | jq -r \'.base.ref\')',
    'b=$(echo "$event" | jq -r \'.head.ref\')',
    '', '# Select changed files',
    'files=$(gh api --paginate "repos/$repo/pulls/$number/files" |',
    '  jq -r \'.[] |', '    select(.changes > 0) |', '    select(.status != "removed") |',
    '    {name: .filename, label: "# file"} |', '    .name\')',
    '', '# Select reviewers',
    'reviews=$(gh api "repos/$repo/pulls/$number/reviews")',
    'names=$(echo "$reviews" | jq -r \'.[] |', '  select(.state != "DISMISSED") |', '  .user.login\')',
    '', '# Send requests', 'if [ "$a" != "$b" ]; then', '  for name in $names; do',
    '    if [ -n "$name" ]; then',
    '      gh api --method POST "repos/$repo/pulls/$number/requested_reviewers" \\',
    '        -f "reviewers[]=$name" > /dev/null \\', '        && echo requested \\', '        || echo skipped',
    '    fi', '  done', 'else', '  echo unchanged', 'fi',
    '', '# Write the summary', '{', '  echo "## Reviewers"',
    '  echo "Count: $(echo "$reviews" | jq -r \'map(.user.login) | length\')"',
    '  echo "$names"', '  echo "## Changed files"', '  echo "$files"',
    '  if [ -z "$files" ]; then', '    echo none', '  elif [ "$a" = main ]; then',
    '    echo main', '  else', '    echo "$a"', '  fi', '} ' + summaryPipe, 'echo done',
  ];
  expect(script).toHaveLength(52);
  const run = script.join('\n');
  const output = runner(run).replace(time + ' ##[group]Run', started + time + ' ##[group]Run')
    .replace(time + ' Cleaning up', completed + time + ' Cleaning up');
  expect(confirm(workflow(run), '\uFEFF' + output)).toBe(true);
});

test('complete hosted runner log agrees with inline reviewer assignment', () => {
  const script = [
    'set -euo pipefail',
    'config="$(gh api "repos/$REPO/contents/config?ref=$BASE" --jq .content)"',
    'files=$(gh api --paginate "repos/$REPO/pulls/$PR/files" | jq -r \'.[] | .filename\')',
    'reviews=$(gh api "repos/$REPO/pulls/$PR/reviews")',
    'names=$(echo "$config" | jq -r \'map(select(.paths | any(.[]; . != ""))) | .[].name\')',
    'if [ -n "$files" ] && [ -n "$reviews" ]; then',
    '  for name in $names; do',
    '    gh api --method POST "repos/$REPO/pulls/$PR/requested_reviewers" -f "reviewers[]=$name"',
    '    echo "$name"', '  done', 'fi',
  ].join('\n');
  expect(accepts(script)).toBe(true);
});

for (const char of ['\0', '\x85', '\u2028', '\u2029', '\x7f', '\uFEFF']) {
  for (const [label, source] of [
    ['trigger', on + '  # note~  push:\n' + jobs],
    ['job', policy + '  # note~  other:~    name: Policy\n'],
    ['service', policy + '    # note~    services: {}\n'],
  ]) test(label + ' behind a comment with U+' + char.codePointAt(0).toString(16), () => {
    expect(choose(source.replaceAll('~', ' '))).toEqual(answer);
    expect(parse(source.replaceAll('~', char))).toBeNull();
  });
}
test('bare carriage return even where Bun accepts the comment', () => {
  const comment = '# 日本語 🎯 ~ # ok\n' + policy;
  expect(choose(comment.replace('~', '\r\n'))).toEqual(answer);
  const input = comment.replace('~', '\r');
  expect(Bun.YAML.parse(input).jobs.policy.name).toBe('Policy');
  expect(parse(input)).toBeNull();
});
test('the display name replaces the job id', () => {
  expect(choose(policy, 'Policy')).toEqual(answer);
  expect(choose(policy, 'policy')).toBeNull();
  expect(choose(policy.replace('Policy', 'Elsewhere'), 'policy')).toBeUndefined();
  const file = workflow(command);
  expect(confirm(file)).toBe(true);
  file.jobs.Notify.name = 'Elsewhere';
  expect(confirm(file)).toBe(false);
});
for (const name of ['" Policy "', '"Policy "', `" \${{ inputs.x }}"`]) test('trimmed competitor ' + name, () => {
  expect(competitor('Policy', '" Other "')).toEqual(answer);
  expect(competitor('Policy', name)).toBeNull();
  expect(choose(policy.replace('Policy', name))).toBeNull();
});
for (const [reported, other, field = ''] of [
  ['Notify', `\${{ 'Notify' }}`], ['Notify', `Not\${{ inputs.x }}`], ['Notify', '" Notify "'],
  ['A (B)', 'A', matrix], ['A / B', 'A', caller], ['A / B (linux) / C', 'A / B', matrix + '\n    ' + caller],
]) test('inline rejects a second possible job ' + other + ' for ' + reported, () => {
  const check = name => {
    const script = '    steps:\n      - run: ' + command + '\n';
    const input = 'on: pull_request\njobs:\n  a:\n    name: ' + reported + '\n' + script +
      '  b:\n    name: ' + name + '\n    ' + field + '\n    services: {tool: {image: example/tool}}\n' + script;
    return matches(parse(input).get(path), { ...report, name: reported }, log.replace('Notify', reported));
  };
  expect(check('Other')).toBe(true);
  expect(check(other)).toBe(false);
});
test('a group must close before runner cleanup', () => {
  const end = time + ' ##[endgroup]';
  expect(confirm(workflow(command))).toBe(true);
  expect(confirm(workflow(command), log.replace(end + '\n', '') + '\n' + end)).toBe(false);
});
test('trim both sides for comparison without granting a padded literal', () => {
  expect(choose(policy, ' Policy ')).toBeNull();
  expect(choose(policy.replace('Policy', '" Policy "'), ' Policy ')).toBeNull();
  expect(competitor('A  / B', 'A', caller)).toBeNull();
  expect(competitor('A  (B)', 'A', matrix)).toBeNull();
  expect(competitor('Policy', 'Pol' + expression + 'licy')).toBeNull();
  expect(matches(workflow(command), {}, log)).toBe(false);
  expect(matches(workflow(command), { ...report, name: ' Notify ' }, log.replace('Notify', ' Notify '))).toBe(false);
});
test('a tab before a comment is still indentation', () => {
  expect(choose('# note\n' + policy)).toEqual(answer);
  expect(parse('\t# note\n' + policy)).toBeNull();
});
test('literal punctuation and ordinary block environment entries are readable', () => {
  const input = policy.replace('    name: Policy', '    env:\n      LANGUAGE: 日本語\n    name: "Policy?"');
  expect(choose(input, 'Policy?')).toEqual(answer);
  expect(parse(input.replace('LANGUAGE: 日本語', '{LANGUAGE: 日本語}'))).toBeNull();
});

test('two literal jobs remain ambiguous even when both logs would match', () => {
  const file = workflow(command);
  file.jobs.Other = { name: 'Other', steps: [{ run: command }] };
  expect(confirm(file)).toBe(true);
  file.jobs.Other.name = 'Notify';
  expect(confirm(file)).toBe(false);
});
test('all JavaScript whitespace at YAML boundaries', () => {
  const whitespace = [];
  for (let point = 0; point <= 0x10ffff; point++) {
    const char = String.fromCodePoint(point);
    if (/\s/u.test(char)) whitespace.push(char);
  }
  const sample = '--- # start\n' + policy.replace('[submitted]', '[edited, submitted] # events')
    .replace('name: Policy', 'name: Policy\n      # note') + '    steps:\n      - run: echo ok\n';
  expect(choose(sample)).toEqual(answer);
  expect(choose(sample.replaceAll('\n', '\r\n'))).toEqual(answer);
  expect(parse(sample.replace('# note', '#\tnote'))).toBeNull();
  expect(parse(sample.replace('  policy:', '\tpolicy:'))).toBeNull();
  let positions = 0;
  for (const [i, char] of [...sample].entries()) {
    if (char !== ' ' && char !== '\n') continue;
    positions++;
    for (const space of whitespace) {
      if (' \t\n'.includes(space)) continue;
      const changed = sample.slice(0, i) + space + sample.slice(i + 1);
      expect(parse(changed), 'U+' + space.codePointAt(0).toString(16) + ' at ' + i).toBeNull();
    }
  }
  console.log({ whitespace: whitespace.length, positions });
});
test('omitted event types differ from an explicitly empty value', () => {
  expect(choose(policy.replace('    types: [submitted]\n', ''))).toEqual(answer);
  for (const value of ['', 'null', '~', '# empty']) expect(choose(policy.replace('[submitted]', value))).toBeNull();
});
function checkNames(target, other, field = '') {
  const source = on + 'jobs:\n  policy:\n    name: ' + JSON.stringify(target) +
    '\n    steps:\n      - run: ' + command + '\n  other:\n    name: ' + JSON.stringify(other) + '\n    ' + field + '\n';
  const files = parse(source);
  return [producer(files, target), matches(files.get(path), { ...report, name: target }, log.replace('Notify', () => target))];
}
const named = [answer, true], ambiguous = [null, false];
test('only exact names qualify, including the length boundary', () => {
  expect(checkNames('A'.repeat(99), 'Other')).toEqual(named);
  expect(checkNames('A'.repeat(100), 'Other')).toEqual(ambiguous);
  for (const other of ['POLICY', 'Ｐｏｌｉｃｙ', 'Po li cy', 'Policy }}']) {
    expect(checkNames('Policy', other)).toEqual(ambiguous);
  }
  expect(checkNames('Policy', expression + ' tests')).toEqual(ambiguous);
  expect(checkNames('Policy', expression + ' Policy ' + expression)).toEqual(ambiguous);
  expect(checkNames('Policy', 'Policy ' + expression)).toEqual(ambiguous);
  expect(checkNames('Policy', expression + ' Policy')).toEqual(ambiguous);
  expect(checkNames('Policy', expression + ' ' + expression)).toEqual(ambiguous);
  expect(checkNames('Policy', 'Other ' + expression)).toEqual(named);
  expect(checkNames('Policy', 'Test (' + expression + ')')).toEqual(named);
  expect(checkNames('Policy/linux', 'Policy', caller)).toEqual(ambiguous);
  expect(checkNames('Policy(linux)', 'Policy', matrix)).toEqual(ambiguous);
  expect(choose(policy.replace('Policy', 'POLICY'))).toBeNull();
});

function* render(parts, values) {
  if (parts.length === 1) yield parts[0];
  else for (const value of values) for (const suffix of render(parts.slice(1), values)) yield parts[0] + value + suffix;
}
test('rendered job names cannot compete with a producer or an inline job', () => {
  let renderings = 0, collisions = 0, comparisons = 0;
  const missed = [];
  for (const [baseName, suffix, field] of [
    ['Policy', '', ''], ['Policy', ' (linux)', matrix], ['Policy', ' / build', caller],
    ['Policy', ' / build (linux)', caller + '\n    ' + matrix],
  ]) {
    const target = baseName + suffix;
    const values = ['', ' ', target, baseName, 'Pol', 'icy', 'P', 'ol', 'cy', 'Σ', 'e\u0301', '🚀', 'İ', 'Ｐ'];
    for (const count of [1, 2, 3]) for (const literal of ['', ' ', 'Policy', 'Policy ', ' Policy', ' Policy ', 'Pol', 'icy', 'Other']) {
      for (let slot = 0; slot <= count; slot++) {
        const parts = Array(count + 1).fill('');
        parts[slot] = literal;
        let matches = false;
        for (const rendered of render(parts, values)) {
          renderings++;
          // A trimmed prefix can equal the target at some cut exactly when the target starts the rendered text.
          if (!(rendered.trim() + suffix).startsWith(target) && !rendered.trimStart().startsWith(baseName)) continue;
          collisions++;
          matches = true;
        }
        if (!matches) continue;
        for (const token of [expression, `\${{ '}}' && inputs.x }}`]) {
          const template = parts.join(token);
          for (const candidate of [template, template.toUpperCase()]) {
            comparisons++;
            const [selected, confirmed] = checkNames(target, candidate, field);
            if (selected !== null || confirmed) missed.push({ target, candidate, selected, confirmed });
          }
        }
      }
    }
  }
  console.log({ renderings, collisions, comparisons, missed: missed.length });
  expect(collisions).toBeGreaterThan(0);
  expect(missed.slice(0, 3)).toEqual([]);
});

test('script effects are unverified even when an inline step tests old code', () => {
  expect(accepts('curl -o old.tgz https://example.org/archive/old.tar.gz\ntar xf old.tgz\ncd old\nnpm test')).toBe(true);
  expect(accepts('RANDOM=7\ncat <(printf "%s" "$RANDOM")')).toBe(true);
});

test('each documented key is allowed and environment contents are unverified', () => {
  const file = workflow(command, 'npm test');
  const env = { PATH: '/custom', RANDOM: 7 };
  Object.assign(file, { text: '', name: 'CI', 'run-name': 'check', on: 'push', permissions: {}, env, concurrency: 'ci' });
  Object.assign(file.jobs.Notify, { name: 'Notify', 'runs-on': 'linux', if: true, needs: 'prepare',
    permissions: {}, env, concurrency: 'notify', 'timeout-minutes': 5, outputs: {} });
  Object.assign(file.jobs.Notify.steps[0], { name: 'one', id: 'one', if: true, env, 'timeout-minutes': 1, 'working-directory': '.' });
  const output = runner(command, 'npm test').replace('/usr/bin/bash', '/bin/bash').replace('GH_TOKEN: ***', 'odd value');
  expect(inlineSteps(file, report, output)).toEqual({ match: true });
});

const shell = 'shell: /usr/bin/bash -e {0}', close = '##[endgroup]', cleanup = 'Cleaning up orphan processes';
const title = '##[group]Run ', identity = 'Complete job name: Notify';
test('count blank lines and marker text inside scripts before comparing the shell', () => {
  const script = ['echo first', '', shell, close, 'env:', 'echo last', ''].join('\n');
  const file = workflow((script + '\n').replaceAll('\n', '\r\n'));
  expect(confirm(file, runner(script).replaceAll('\n', '\r\n') + '\r\n')).toBe(true);
  expect(confirm(workflow('first', 'second'), runner('second', 'first'))).toBe(false);
  expect(confirm(file, runner(script.trimEnd()))).toBe(false);
  expect(confirm(file, runner(script.replace('last', 'changed')))).toBe(false);
  expect(confirm(file, runner(script).replace(shell + '\n', 'shell: wrong\n'))).toBe(false);
});

const contradictions = [
  'Download action', 'downloading action', 'HEAD is now at abc', 'Syncing repository', 'Cloning into',
  '##[command]tool', '[command]tool', 'actions/checkout@v4', 'gh repo clone project', 'gh pr checkout 1',
  ...['clone', 'checkout', 'fetch', 'pull', 'switch', 'worktree'].flatMap(verb =>
    ['git ' + verb, '/usr/bin/GIT -C dir -c key=value --quiet ' + verb]),
];
const refusals = [
  ['results', (_, job) => { delete job.steps; }],
  ['job', file => { file.jobs.Notify.name = 'Other'; }],
  ['job', file => { file.jobs.other = { name: 'Notify' }; }],
  ['job', file => { file.jobs.Notify.strategy = {}; }],
  ['job', file => { file.jobs.Notify.uses = 'another'; }],
  ...['defaults', 'unexpected'].map(key => ['keys', file => { file[key] = {}; }]),
  ...['container', 'services', 'defaults', 'continue-on-error', 'unexpected'].map(key =>
    ['keys', file => { file.jobs.Notify[key] = {}; }]),
  ...['uses', 'shell', 'continue-on-error', 'unexpected'].map(key =>
    ['keys', file => { file.jobs.Notify.steps[0][key] = 'other'; }]),
  ['steps', file => { delete file.jobs.Notify.steps; }],
  ...[{}, [], [null], ['text'], [{}], [{ run: 1 }], [{ run: '' }], [{ run: '  ' }], [{ run: 'echo ' + expression }]]
    .map(steps => ['steps', file => { file.jobs.Notify.steps = steps; }]),
  ...[null, '', log.slice(0, -1), log.slice(time.length + 1), log.replace('Current runner', 'Other runner'),
    log.replace("version: '2.0.0'", "version: ''"), log.replace("version: '2.0.0'", "version: '2.0.0' extra"),
    log.replace('Operating System', title + 'unexplained'), log.replace(time + ' Cleaning', 'Cleaning'),
    log + '\n' + time + ' Terminate orphan processes',
    log.replace(time + ' env:', 'env:'), log.replace(identity, 'Complete job name: Other'),
    log.replace(identity, identity + '\n' + time + ' Complete job name: Other'), log + '\n' + time + ' extra',
    log + '\nTerminate orphan process: pid (1)', log.replace(identity, cleanup).replace(cleanup + '\n', cleanup + '\n' + time + ' ' + identity + '\n')]
    .map(output => ['log', () => output]),
  ...[log.replace(command, 'other'), log.replace('36;1mgh', '36;1mother'), log.replace(shell, 'shell: /bin/sh -e {0}'),
    log.replace(shell, shell + ' extra'), runner(), runner(command, command)].map(output => ['script', () => output]),
  ...[log.replace('env:', 'other:'), log.replace(close, ''), log.replace('src/build/test.js', close),
    log.replace('src/build/test.js', '##[group]other'), log.replace('  GH_TOKEN: ***', '##[group]other'),
    log.replace(close, close + 'extra'), log.replace('src/build/test.js', close + 'extra'),
    withHooks(started + started), withHooks(completed, ''),
    runner().replace(time + ' Cleaning up', completed + time + ' Cleaning up')].map(output => ['group', () => output]),
  ...contradictions.flatMap(marker => [
    ['visible', () => log.replace('Operating System', marker)],
    ['visible', file => { file.jobs.Notify.steps[0].run += '\n' + marker; }],
  ]),
];
test('one change to a matching pair reaches each refusal reason', () => {
  const reached = new Set();
  for (const [index, [reason, change]] of refusals.entries()) {
    const file = workflow(command);
    expect(inlineSteps(file, report, log)).toEqual({ match: true });
    const job = { ...report };
    const output = change(file, job);
    const result = inlineSteps(file, job, output === undefined ? log : output);
    expect(result, 'change ' + index).toEqual({ match: false, reason });
    reached.add(result.reason);
  }
  expect(reached).toEqual(new Set(Object.values(reader.inlineReasons)));
});

const markers = [close, shell, title + 'first', title + 'second', cleanup, identity];
const version = "Current runner version: '2.0.0'", orphan = 'Terminate orphan process: pid (1)';
for (const area of ['  GH_TOKEN: ***', 'src/build/test.js']) test('marker imitation at ' + area, () => {
  const file = workflow('first', 'second');
  for (const marker of markers) {
    const imitate = output => output.replace(area, area + '\n' + time + ' ' + marker);
    expect(confirm(file, imitate(runner('first', 'second')))).toBe(marker === shell);
    expect(confirm(file, imitate(runner('first')))).toBe(false);
  }
});

test('remove, repeat, swap, insert and truncate every position of a two-step log', () => {
  const file = workflow('first', 'second');
  const lines = [version, identity, title + 'first', 'first', shell, close,
    title + 'second', 'second', shell, close, cleanup];
  const check = (changed, allowed = false) => {
    const output = changed.map(line => time + ' ' + line).join('\n');
    expect(confirm(file, output), output).toBe(allowed);
  };
  check(lines, true);
  for (const [i, line] of lines.entries()) {
    check(lines.toSpliced(i, 1));
    check(lines.toSpliced(i, 0, line));
    check(lines.slice(0, i + 1), i === lines.length - 1);
    for (let j = i + 1; j < lines.length; j++) check(lines.with(i, lines[j]).with(j, line), line === lines[j]);
  }
  for (let i = 0; i <= lines.length; i++) for (const marker of [...markers, version, orphan, '##[group]other', 'env:', ...contradictions]) {
    // Runner setup may contain groups. Between groups only plain output is free.
    const setup = i === 1 && [close, '##[group]other', shell, 'env:', orphan].includes(marker);
    const output = [2, 6, 10].includes(i) && [shell, 'env:', orphan].includes(marker);
    const emptyEnv = [5, 9].includes(i) && marker === 'env:';
    check(lines.toSpliced(i, 0, marker), setup || output || emptyEnv || (i === lines.length && marker === orphan));
  }
});

const skipped = { ...success, conclusion: 'skipped' };
const finished = { ...report, steps: [{ ...success, name: 'Set up job' }, success, { ...success, name: 'Complete job' }] };
for (const [label, job] of [
  ['missing', { name: report.name }], ['empty', { ...report, steps: [] }],
  ['non-array', { ...report, steps: { length: 1 } }], ['malformed entry', { ...report, steps: [null] }],
  ...[skipped, { ...success, conclusion: 'failure' }, { ...success, conclusion: 'cancelled' },
    { ...success, status: 'in_progress' }, { status: 'completed' }, { conclusion: 'success' }]
    .map(step => [JSON.stringify(step), { ...report, steps: [success, step, success] }]),
]) test('GitHub step results must all be complete and successful, refusing ' + label, () => {
  const file = workflow(command);
  expect(inlineSteps(file, finished, log)).toEqual({ match: true });
  expect(inlineSteps(file, job, log)).toEqual({ match: false, reason: 'results' });
});

for (const area of ['output', 'environment']) test('a skipped step imitated in ' + area + ' cannot match', () => {
  const file = workflow(command, 'echo b');
  const second = [title + 'echo b', 'echo b', shell, close];
  const body = area === 'output' ? [close, ...second] : ['env:', '  T: a', close, ...second.slice(0, -1), close];
  const text = [version, identity, title + command, command, shell, ...body, cleanup].map(line => time + ' ' + line).join('\n');
  expect(inlineSteps(file, finished, text)).toEqual({ match: true });
  expect(inlineSteps(file, { ...report, steps: [success, skipped] }, text)).toEqual({ match: false, reason: 'results' });
});

const continuation = '\\' + '\n';
for (const script of ['git' + continuation + ' clone x', 'git' + continuation + 'clone x',
  'git -C a ' + continuation + 'checkout b', 'git ' + continuation + 'clo' + continuation + 'ne x']) {
  test('check continued source lines for ' + JSON.stringify(script), () => {
    expect(accepts('gh api ' + continuation + 'repos/example/project')).toBe(true);
    expect(inlineSteps(workflow(script), report, runner(script))).toEqual({ match: false, reason: 'visible' });
  });
}
test('keep independent source lines and runner output separate', () => {
  expect(accepts('git\nclone x')).toBe(true);
  expect(confirm(workflow(command), log.replace('src/build/test.js', 'git' + continuation + time + '  clone x'))).toBe(true);
});

test('each source step needs a successful GitHub result, with room for runner steps', () => {
  const file = workflow('first', 'second'), output = runner('first', 'second');
  expect(inlineSteps(file, report, output)).toEqual({ match: true });
  expect(inlineSteps(file, finished, output)).toEqual({ match: true });
  expect(inlineSteps(file, { ...report, steps: [success] }, output)).toEqual({ match: false, reason: 'results' });
});

test('literal names cannot contain either expression delimiter', () => {
  for (const name of ['${{', '}}']) expect(checkNames(name, 'Other')).toEqual(ambiguous);
  expect(checkNames('Policy', `Other }} \${{ 'x' }}`)).toEqual(ambiguous);
});

for (const [noun, verb] of [['pr', 'checkout'], ['repo', 'clone']]) {
  for (const middle of [noun + ' -R o/r', '-R o/r ' + noun, '--repo=o/r ' + noun + ' --verbose']) {
    const script = 'gh ' + middle + ' ' + verb + ' 7';
    test('visible command with options ' + script, () => {
      expect(inlineSteps(workflow(script), report, runner(script))).toEqual({ match: false, reason: 'visible' });
      expect(confirm(workflow(command), log.replace('Operating System', script))).toBe(false);
    });
  }
}

test('every previously visible command stays visible on generated short lines', () => {
  const git = /\bgit\s+(?:-.*?\s+)?(?:clone|checkout|fetch|pull|switch|worktree)\b/i;
  const gh = /\bgh\s+(?:repo\s+clone|pr\s+checkout)\b/i;
  const file = workflow(command);
  let checked = 0;
  for (const prefix of ['git', '/bin/GIT', 'gh', 'gh repo', 'GH pr', 'git - git', 'echo git']) {
    for (const middle of [' ', '\t', ' - ', ' -C a ', ' --quiet -c a=b ', ' -x; tool ', ' -a\tb\t', ' -d x git - ']) {
      for (const verb of ['clone', 'CHECKOUT', 'fetch', 'pull', 'switch', 'worktree']) for (const end of ['', ' x', ';']) {
        const line = prefix + middle + verb + end;
        if (!git.test(line) && !gh.test(line)) continue;
        checked++;
        expect(inlineSteps(file, report, log.replace('Operating System', line)), line).toEqual({ match: false, reason: 'visible' });
      }
    }
  }
  expect(checked).toBeGreaterThan(500);
});

function withinSecond(label, read) {
  const start = performance.now();
  const result = read();
  const elapsed = performance.now() - start;
  console.log(label, elapsed.toFixed(2) + ' ms');
  expect(elapsed, label).toBeLessThan(1000);
  return result;
}
for (const unit of ['git - ', 'git   ', 'gh repo ', 'gh   ', 'gh - ', 'gh pr - ', 'gh repo - ', 'Download', ' ', '\x1b[1;', '1']) {
  test('long log and script line ' + JSON.stringify(unit), () => {
    const line = unit.repeat(Math.ceil(60000 / unit.length));
    const file = workflow(command), output = log.replace('Operating System', line);
    expect(withinSecond('log ' + JSON.stringify(unit), () => confirm(file, output))).toBe(true);
    const script = 'echo ' + line;
    expect(withinSecond('script ' + JSON.stringify(unit), () => accepts(script))).toBe(true);
  });
}
for (const unit of ['${{', `\${{x}}`, `\${{''}}`, 'a']) {
  test('long job name ' + unit, () => {
    const name = unit.repeat(Math.ceil(60000 / unit.length));
    expect(withinSecond('name ' + unit, () => checkNames('Policy', name))).toEqual(ambiguous);
  });
}

test('option scans only count whole verbs after the option', () => {
  for (const script of ['clone git -C here status', 'checkout gh -R o/r pr view',
    'git -C here reclone fetched', 'gh pr -R o/r precheckout clones']) {
    expect(accepts(script)).toBe(true);
  }
  expect(accepts('git -C here status && git -C there switch branch')).toBe(false);
  expect(accepts('gh -R o/r pr view && gh pr -R o/r checkout 7')).toBe(false);
});

const anchor = 'defaults:\n  a: &ref submitted\n';
for (const [label, source] of [
  ['alias after quote in types', anchor + policy.replace('[submitted]', '[edited, "x]\n      # ", *ref]')],
  ['two-line job name', policy + '  q:\n    name: "Other\n      # "\n'],
  ['alias after quote in env', anchor + policy + '    env: {A: "x}\n      # ", B: *ref}\n'],
  ['block event', 'on:\n  - >-\n    pull_request_review\n   # note\n' + jobs],
  ['block type', policy.replace('[submitted]', '\n      - >-\n        submitted\n       # note')],
  ['merge in env', policy + '    env: {A: 1, <<: {B: 2}}\n'],
  ['small reference file', anchor + policy + '    steps:\n      - run: echo ok\n        env: [*ref, *ref, *ref]\n'],
]) test('plain forms refuse ' + label, () => expect(parse(source)).toBeNull());

for (const [target, other] of [
  ['AΣB', 'AΣ' + expression], ['ΟΔΟΣ ΑΒ', 'ΟΔΟΣ' + expression], ['Cafe\u0301 tests', 'Cafe' + expression + ' tests'],
  ['Policy', 'PolΣ'], ['Policy', 'Pİ'], ['Policy', 'Ｐ'], ['Policy', 'Pol🚀'], ['Policy', 'P\u0301'],
  ['Policy', 'Z'.repeat(101)], ['Policy', 'Pol' + expression + 'zzz'], ['Policy', 'Po' + expression + ' }}'],
]) test('uncertain name ' + target + ' beside ' + other, () => expect(checkNames(target, other)).toEqual(ambiguous));
test('only the certain part of a competing name counts', () => {
  for (const other of ['Test ' + expression, 'Other 🚀', 'Other ' + expression + ' }}', 'x'.repeat(100)]) {
    expect(checkNames('Policy', other)).toEqual(named);
  }
  for (const target of ['', ' ', ' Policy', 'Policy ', '🚀', 'a'.repeat(100)]) expect(choose(policy, target)).toBeNull();
  for (const value of ['yes', 'Y', 'N', 'true', 'off', 'null', '~', '2026-01-01', '1e2', '42', '']) {
    expect(competitor('Policy', value)).toBeNull();
    if (value) expect(choose(policy.replace('Policy', JSON.stringify(value)), value)).toEqual(answer);
  }
});

const size = 262144;
const padded = (source, length = size) => source + '#é' + 'x'.repeat(length - Buffer.byteLength(source) - 3);
test('UTF-8 byte limits for files and the entire commit', () => {
  const full = padded(policy);
  expect(parse(full)).not.toBeNull();
  expect(parse(full + 'a')).toBeNull();
  const files = Array.from({ length: 8 }, (_, i) => entry(full, i + '.yml'));
  expect(workflows(tree(files)).size).toBe(8);
  expect(workflows(tree([...files, entry(policy)]))).toBeNull();
  files[7] = entry(padded(policy, size - Buffer.byteLength(policy) + 1), '7.yml');
  expect(workflows(tree([...files, entry(policy)]))).toBeNull();
});

const nested = depth => 'extra:\n' + Array.from({ length: depth - 1 }, (_, i) => '  '.repeat(i + 1) + 'key:').join('\n') + ' x\n';
test('nesting is bounded for block and flow collections', () => {
  for (const make of [nested, n => 'extra: ' + '['.repeat(n - 1) + 'x' + ']'.repeat(n - 1) + '\n']) {
    expect(choose(make(32) + policy)).toEqual(answer);
    expect(parse(make(33) + policy)).toBeNull();
  }
});
for (const extra of [
  'x: &a value', 'x: !str value', 'x: *alias', 'x: [a, ? b]', 'x: {a: }', 'x: {a: b, a: c}',
  'x: {a: 1, b: [*alias]}', 'x: [!tag text]', 'x: {a: &a b}', 'x: [a,\n  b]', 'x: |2\n  body',
  'x: |\n    first\n  between', 'x: |\n     \n    first', 'x: {a: [b}}', 'x: plain # end\n  more',
  'x: plain\n  more # end', 'x: plain\n  - next', 'x:\n  text', 'x:\n  "quoted"', 'x: [a, b] more',
  'x:\n  a: 1\n  "a": 2', 'x:\n  - a: 1\n    a: 2', 'x:\n   a: 1\n  b: 2', 'x: a: value',
  '? key: value', '%YAML 1.2', 'x: \tbad', 'x: "unfinished', 'x: {a: "unfinished}', 'x: "closed" text',
]) test('refuse outside deciding fields ' + JSON.stringify(extra), () => expect(parse(extra + '\n' + policy)).toBeNull());

for (const [from, to] of [
  ['name: Policy', 'name: [Policy]'], ['name: Policy', 'name:\n      key: value'],
  ['name: Policy', 'steps: [value]'], [on, 'on:\n  pull_request_review: {types: [submitted]}\n'],
  ['policy:', '"policy":'], ['policy:', 'job.id:'], ['policy:', '7job:'], ['policy:', 'policy: {}'],
  ['name: Policy', 'name: "P\\u006flicy"'], ['name: Policy', 'name: a\\b'], ['name: Policy', 'name: Policy\n      continued'],
  ['name: Policy', 'name: |\n      Policy'], ['pull_request_review:', '"pull_request_review":'],
  ['[submitted]', '["submitted"]'], ['[submitted]', '[Submitted]'], ['[submitted]', '[false, submitted]'],
  ['[submitted]', '[submitted, 2]'], ['[submitted]', 'submitted'], ['[submitted]', '\n      - "submitted"'],
  [on, 'on: "pull_request_review"\n'], [on, 'on: ["pull_request_review"]\n'], [on, 'on: [push, MANUAL]\n'],
]) test('refuse deciding field ' + to, () => expect(parse(policy.replace(from, to))).toBeNull());

test('plain lists, nested collections, block text and plain continuations', () => {
  const extras = [
    '--- # one\n# two\n', 'x: {a: [b, "c,d", {d: e}]} # ok\n', 'x: plain\n  and more\n',
    'x:\n  - a: x\n    b: "hello"\n  - c: [one, two]\n', 'x: |\n  &a *a !tag ? << ---\n',
    'x: >- # fold\n  one\n  two\n', "'a/b-c.d': 'it''s ok'\n",
  ];
  for (const prefix of extras) expect(choose(prefix + policy), prefix).toEqual(answer);
  expect(choose('on:\n  - pull_request_review\n' + jobs)).toEqual(answer);
  expect(choose(policy.replace('[submitted]', '\n      - edited\n      - submitted'))).toEqual(answer);
});

function facts(file) {
  const review = file.on?.pull_request_review;
  return [Object.keys(file), file.on, Object.keys(review ?? {}), review?.types,
    Object.entries(file.jobs).map(([id, value]) => [id, Object.keys(value), value.name,
      value.steps?.length, Array.isArray(value.steps) ? value.steps.map(step => [step?.name, step?.run]) : null])];
}
function reference(text) {
  const docs = parseAllDocuments(text, { uniqueKeys: true });
  const doc = docs[0];
  if (docs.length !== 1 || doc.errors.length || doc.warnings.length) throw Error('reference rejected');
  visit(doc, (_, node) => {
    if (node && (node.tag || node.anchor || isAlias(node))) throw Error('node property');
  });
  return facts(doc.toJS({ maxAliasCount: 0 }));
}
function picker() {
  let seed = Number(process.env.WORKFLOW_SEED ?? 7224);
  function pick(list) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return list[(seed >>> 8) % list.length];
  }
  return pick;
}

function* punctuation(limit) {
  const pick = picker(), job = 'on: push\njobs:\n  p:\n    ', step = job + 'steps:\n      - ';
  const bits = [...'!"#$%&\'()*+,-./:;<=>?@[\\]^_{}~ ', '\x60', 'a', 'b', '1', '0', '...', '---', ': ', ' #',
    "''", '""', '\\"', '\\n', '\\u0041', '\\x41', expression, 'null', 'true', 'yes', '0x1', '0o7', '0b1',
    '.inf', '-.inf', '.nan', '1e3', '1E+3', '1.', '+1', '-1', '00', '1:2', 'NaN', 'Infinity', '.5', '1_0',
    '12:30', '2020-01-01', '<<', 'é', '🚀', 'on', '\\/', '\\ ', '\\0', '\\e', '\\_', '0-', '+.5', '1e3.5'];
  const word = () => Array.from({ length: pick([1, 2, 3, 4, 5]) }, () => pick(bits)).join('');
  const key = () => pick(['a', '1', 'a.b', '"x"', "'y'", 'yes', '1.0', '0x1', '-a', '.a', '/a', '_', '1e1', '2020-01-01', 'null']);
  const positions = ['x:\n- @\n- b', 'x: a\n  @', 'x:\n- a: @\n  b: c', 'x:\n  - @\n  - b', 'env:\n  A: @',
    'name: @', 'x: |\n  @', 'x: a # @\n# @'].map(prefix => prefix + '\n' + policy);
  positions.push(job + 'name: @', job + 'if: @', job + 'if: a\n      @', step + 'run: @', step + 'name: @\n        run: a',
    step + 'run: a\n          @', step + 'run: >-\n          @\n          b', step + 'run: a\n        with:\n          k: @',
    job + 'steps: [{run: @}]', 'on: @\n' + jobs, on.replace('[submitted]', '@') + jobs);
  for (let i = 0; i < limit; i++) {
    const value = pick([word(), '"' + word() + '"', "'" + word() + "'", '[' + word() + ', ' + word() + ']',
      '[' + word() + ']', '{a: ' + word() + '}', '{' + key() + ': ' + word() + ', d: ["' + word() + '", ' + word() + ']}',
      word() + ' # ' + word()]);
    yield pick([...positions, key() + ': @\n' + policy]).replaceAll('@', () => value) + '\n';
  }
}

function* altered(limit) {
  const pick = picker();
  const edits = ['q', '7', ' ', ' ', '_', 'Policy', 'word', 'x-', 'yes', '42', '\n', '\n  ', '# note', '🚀', '!', '!',
    '"', "'", '#', ' #', ' ', '  ', '|', '>', '|2', '[', ']', '{', '}', ': ', ',', '- ', '&a ', '*a',
    '!tag ', '\t', '\n', '\n  ', '\n---\n', '\u00a0', '\u2028', '\r', '\r\n', '? ', '<<: ', 'name: B\n    ', 'x', ''];
  let count = 0;
  function edit(source, i) {
    const insert = pick(edits);
    return source.slice(0, i) + insert + source.slice(i + (!insert || pick([false, true]) ? 1 : 0));
  }
  for (const { object: { text } } of shipped) {
    const stride = Math.max(1, Math.ceil(text.length / Math.ceil(limit / 30)));
    for (let i = 0; i < text.length && count < limit; i += stride) {
      const changed = edit(text, i);
      if (text !== changed) { yield changed; count++; }
    }
  }
  for (let i = 0; i < limit / 3 && count < limit; i++, count++) {
    const field = pick(['run', 'name', 'if']), header = pick(['|', '|-', '|+', '>', '>-', '>+']);
    const lines = ['first', ...Array.from({ length: pick([0, 1, 2, 3, 4, 5]) },
      () => pick(['next', '  deeper', '    deep', 'more', '', '# text', '\ttab', 'a: b']))];
    const end = pick(['', '\n', '\n\n', '\n\n\n', '\n    ', '\n\n      - run: next\n', '\n# comment\n']);
    yield policy + '    steps:\n      - ' + field + ': ' + header + '\n' +
      lines.map(line => line ? '          ' + line : pick(['', '    ', '          '])).join('\n') + end;
  }
  while (count < limit) {
    const eventText = pick([on, 'on: [push, pull_request]\n', 'on: pull_request_review\n', 'on:\n  - push\n', on.replace('[submitted]', '\n      - submitted')]);
    const name = pick(['Policy', '"Policy"', "'Policy'", 'Test (' + expression + ')', 'Other 🚀']);
    const run = pick(['echo ok', '"echo a"', "'echo a'", '|\n          one\n          two', '>-\n          a\n          b']);
    const prefix = pick(['', '--- # start\n', '# comment\n', 'name: Example\n']);
    const env = pick(['{A: [a, b]}', '{A: "x:y"}', '\n      A: one\n      B: two', '{a: {b: c}}']);
    const extra = pick(['', ' # note', '\n    if: first\n      and second']);
    const source = (prefix + eventText + 'jobs:\n  j' + count + ':\n    name: ' + name + extra +
      '\n    env: ' + env + '\n    steps:\n      - run: ' + run + '\n').replaceAll('\n', pick(['\n', '\r\n']));
    for (let i = 0; i <= source.length && count < limit; i++) {
      const changed = edit(source, i);
      if (source !== changed) { yield changed; count++; }
    }
  }
}

function compare(generate, limit) {
  const count = Number(limit ?? 3000), digest = new Bun.CryptoHasher('sha256');
  let accepted = 0, differences = 0, index = 0;
  const samples = [];
  for (const text of generate(count)) {
    const file = parse(text)?.get(path);
    index++;
    if (!file) continue;
    accepted++;
    const { text: original, ...workflowFile } = file;
    const actual = JSON.stringify(facts(workflowFile));
    digest.update(JSON.stringify([index, original, actual]));
    try {
      if (actual !== JSON.stringify(reference(text))) throw Error('different facts');
    } catch (error) {
      differences++;
      if (samples.length < 8) samples.push([text, error.message]);
    }
  }
  console.log(JSON.stringify({ count, accepted, differences, digest: digest.digest('hex'), samples }));
  expect(accepted).toBeGreaterThan(count / 10);
  expect(differences).toBe(0);
}
test('independent reader agrees on altered files', () => compare(altered, process.env.WORKFLOW_CASES), 300000);
test('independent reader agrees on punctuation', () => compare(punctuation, process.env.WORKFLOW_SOUP), 300000);

// Run each large fixture separately under a hard process-group memory limit.
if (process.env.WORKFLOW_BOUND) test('workflow resource bounds', () => {
  const fill = (prefix, token) => padded(prefix + token.repeat(Math.floor((size - Buffer.byteLength(prefix) - 3) / token.length)));
  function records(start, line, count) {
    const rows = [start];
    let length = start.length;
    for (let i = 0; i < count; i++) {
      const row = line(i);
      if (length + row.length + 3 > size) break;
      length += row.length;
      rows.push(row);
    }
    return padded(rows.join(''));
  }
  const cases = {
    references: () => padded(anchor + policy + '    env: [' + '*ref, '.repeat(43650) + '*ref]\n'),
    chains: () => records(policy + 'x:\n  a: &r0 x\n', i => '  b' + i + ': &r' + (i + 1) + ' [*r' + i + ', *r' + i + ']\n', 10000),
    keys: () => records(policy, i => 'k' + i + ': 1\n', size),
    depth: () => fill(policy + 'x: ', '['),
    name: () => fill(policy.replace('Policy\n    runs-on: linux\n', ''), '${{'),
    jobs: () => records('on: push\njobs:\n', i => '  j' + i + ':\n    runs-on: x\n', size),
    quotes: () => fill(policy + 'x: ', "'"),
    brackets: () => fill(policy + 'x: [', '[],'),
    dashes: () => fill(policy + 'x:\n  ', '- '),
    spaces: () => fill(policy + 'x: ', ' '),
    script: () => fill(policy + '    steps:\n      - run: |\n          ', '&a *a '),
  };
  const key = process.env.WORKFLOW_BOUND, text = cases[key]();
  expect(Buffer.byteLength(text)).toBe(size);
  const started = performance.now(), result = parse(text);
  const ms = performance.now() - started, kb = process.resourceUsage().maxRSS;
  console.log(JSON.stringify({ key, ms, kb, accepted: !!result }));
  expect(ms).toBeLessThan(1000);
  expect(kb * 1024).toBeLessThan(200000000);
  if (['references', 'chains', 'depth', 'dashes'].includes(key)) expect(result).toBeNull();
  if (['keys', 'name', 'jobs', 'script'].includes(key)) expect(result).not.toBeNull();
});

test('block text must have an unambiguous first content line', () => {
  const block = raw => policy + '    steps:\n      - run: ' + raw + '\n';
  expect(parse(block('|\n\n          one'))).not.toBeNull();
  expect(parse(block('>-\n\n          one'))).toBeNull();
  expect(parse(block('>-\n          one\n          \ttwo'))).toBeNull();
  expect(parse(block('|\nname: text'))).toBeNull();
});

test('unrelated scalar values never decide a review producer', () => {
  const input = 'env:\n  RANGE: 0-20000\n' + policy + '    if: >-\n      ok\n        and more\n      end\n';
  expect(choose(input)).toEqual(answer);
});
test('a continuation cannot restart after a full line comment', () => {
  expect(parse('x: a\n  # no continuation\n  b\n' + policy)).toBeNull();
});

test('typed keys cannot silently change the reference key set', () => {
  for (const raw of ['null', 'NULL', 'True', '01', '0x10']) {
    expect(parse(policy + '    ' + raw + ': value\n')).toBeNull();
    expect(choose(policy + '    "' + raw + '": value\n')).toEqual(answer);
  }
  expect(parse(policy + '    env: {null: a, "": b}\n')).toBeNull();
});
test('keywords and dates are uncertain while digit-prefixed labels are literal', () => {
  expect(competitor('Policy', '2025-01-02 12:00:00')).toBeNull();
  expect(competitor('Policy', '1password')).toEqual(answer);
});
test('block text cannot hide line separators from the parser', () => {
  for (const separator of ['\r', '\0', '\x85', '\u2028', '\u2029']) {
    expect(parse(policy + '    steps:\n      - run: |\n          echo a' + separator + 'text\n')).toBeNull();
  }
});

test('unsafe structure is refused before reaching the parser', () => {
  const parser = spyOn(Bun.YAML, 'parse');
  try {
    expect(parse(policy)).not.toBeNull();
    parser.mockClear();
    expect(workflows(tree([entry(), entry(padded(policy) + 'x', 'too-large.yml')]))).toBeNull();
    for (const raw of [
      'name: Building...', 'x: Building--- now', 'x: [Building... now]', 'x: [Building--- now]',
      'name: +1', 'x: [{run: [0-]}]', '0-: x', 'x: {0-: x}',
      'run: >\n  a\n    b', 'name: >-\n  a\n    b', 'if: |+\n  a', 'run: >+\n  a',
      'x: |', 'x: >\n\n  first', 'x: >\n  first\n  \tsecond',
      'x: ["a" "b"]', 'x: ?b', 'x: |\n     \n    first',
      'a b: x', 'x: [a, b', 'x: "unfinished', 'x: "a" text', 'x: "\\u0001"', 'x: a: b', 'x: ab:',
      'x: [what?]', 'x: [-a]', 'x: [a, @b]', 'x: [a, %b]', 'x: [a, ?b]', 'x: [a, *b]',
      'x: [a, &b c]', 'x: [a, !c d]', 'x: {a: }', 'x: [? a]', 'x: # note\n  plain value',
      'x: |\n    a\n  b', 'x: >\n     \n    first', 'x: |2\n  first', 'x: a # note\n  continued',
      'x: a\n  # note\n  continued', 'x: a\n  b: c', 'x: a\n  b:', 'x: a\n  b # c', 'x: a\n  - item',
      'x:\n   a: 1\n  b: 2', 'x: a\n---', 'x: a\n...', 'x: 1\n"x": 2',
    ]) {
      expect(parse(raw + '\n' + policy), raw).toBeNull();
      expect(parser, raw).not.toHaveBeenCalled();
    }
  } finally { parser.mockRestore(); }
});

test('parser disagreement vetoes every deciding field', () => {
  const source = policy + '    steps:\n      - run: echo ok\n';
  const original = Bun.YAML.parse(source);
  const parser = spyOn(Bun.YAML, 'parse');
  try {
    for (const change of [
      f => { const event = f.on; delete f.on; f.on = event; },
      f => { f.extra = true; }, f => { f.on = [trigger]; }, f => { f.on.push = null; },
      f => { f.on[trigger].extra = true; }, f => { f.on[trigger].types = ['edited']; },
      f => { f.jobs.extra = {}; }, f => { f.jobs.policy.uses = 'other'; }, f => { f.jobs.policy.name = 'Other'; },
      f => { f.jobs.policy.steps.push({ run: 'extra' }); }, f => { f.jobs.policy.steps[0].run = 'changed'; },
    ]) {
      const file = structuredClone(original);
      change(file);
      parser.mockReturnValueOnce(file);
      expect(parse(source), String(change)).toBeNull();
    }
  } finally { parser.mockRestore(); }
});

test('a tab cannot establish block indentation even after blank lines', () => {
  const parser = spyOn(Bun.YAML, 'parse');
  try {
    for (const header of ['|', '>']) for (const blank of ['', '\n', '  \n']) {
      expect(parse('x: ' + header + '\n' + blank + '  \tfirst\n' + policy)).toBeNull();
      expect(parser).not.toHaveBeenCalled();
    }
  } finally { parser.mockRestore(); }
});

test('literal blocks retain tabs inside lines and at the start of later lines', () => {
  const source = policy + '    steps:\n      - run: |\n          a\tb\n          \tsecond\n';
  expect(parse(source).get(path).jobs.policy.steps[0].run).toBe('a\tb\n\tsecond\n');
});

for (const header of ['|', '|-', '>', '>-']) test('final newline does not change inline steps for ' + header, () => {
  const source = 'on: push\njobs:\n  Notify:\n    steps:\n      - run: ' + header + '\n          ' + command;
  for (const end of ['', '\n']) expect(inlineSteps(parse(source + end).get(path), report, log)).toEqual({ match: true });
});

for (const field of ['run', 'name', 'if']) test('block headers and deeper lines in step ' + field, () => {
  const step = policy + '    steps:\n      - ' + field + ': ';
  const flat = '\n          a\n          b\n', deep = '\n          a\n            x\n          b\n          c\n';
  for (const header of ['|', '>']) {
    expect(parse(step + header + flat)).not.toBeNull();
    expect(parse(step + header + '+' + flat)).toBeNull();
    for (const suffix of ['', '-']) {
      const file = parse(step + header + suffix + deep);
      if (header === '>' && field !== 'if') expect(file).toBeNull();
      else expect(file).not.toBeNull();
    }
  }
});

test('document markers only interrupt unquoted column-zero values', () => {
  for (const mark of ['...', '---']) {
    expect(parse('name: Building' + mark + '\n' + policy)).toBeNull();
    expect(parse('x: [Building' + mark + ' now]\n' + policy)).toBeNull();
    for (const raw of ['[Building' + mark + ']', '"Building' + mark + '"', '["Building' + mark + ' now"]', 'Building' + mark + 'now']) {
      expect(parse('x: ' + raw + '\n' + policy)).not.toBeNull();
    }
    expect(parse(policy + '    steps:\n      - name: Building' + mark + '\n')).not.toBeNull();
  }
});
test('number-like values require plain decimals in exact fields', () => {
  for (const raw of ['+.5', '+1', '1e3.5', '0-', '1-', '1E3']) {
    expect(parse(policy.replace('Policy', raw))).toBeNull();
    expect(parse(policy + '    steps: [{run: [' + raw + ']}]\n')).toBeNull();
    expect(parse(policy + '    if: ' + raw + '\n')).not.toBeNull();
    expect(parse(policy.replace('Policy', '"' + raw + '"'))).not.toBeNull();
  }
  for (const raw of ['3', '-1', '1.25']) expect(parse(policy.replace('Policy', raw))).not.toBeNull();
  expect(parse('0-: x\n' + policy)).toBeNull();
  expect(parse('x: {0-: x}\n' + policy)).toBeNull();
  expect(parse('"0-": x\n' + policy)).not.toBeNull();
});
test('step names and scripts cannot be mappings or lists', () => {
  for (const key of ['name', 'run']) for (const value of ['{a: .nan}', '{a: .inf}', '[one, two]']) {
    expect(parse(policy + '    steps: [{' + key + ': ' + value + '}]\n')).toBeNull();
    expect(parse(policy + '    steps:\n      - ' + key + ': ' + value + '\n')).toBeNull();
  }
});
test('a bare sign cannot join adjacent bracketed values', () => {
  expect(parse('x: [+,Infinity]\n' + policy)).toBeNull();
  expect(parse('x: [+]\n' + policy)).toBeNull();
  expect(parse('x: ["+",Infinity]\n' + policy)).not.toBeNull();
});
