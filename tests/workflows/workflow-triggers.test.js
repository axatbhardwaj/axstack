import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { metadata, producer, workflows } from '../../skills/axstack/scripts/workflow-triggers.js';

const trigger = 'pull_request_review';
const policy = 'on:\n  pull_request_review:\n    types: [submitted]\njobs:\n  policy:\n    name: Policy\n    runs-on: linux\n';
const path = '.github/workflows/policy.yml';
const entry = (text = policy, name = 'policy.yml') => ({
  name, mode: 33188, type: 'blob',
  object: { oid: 'd'.repeat(40), isBinary: false, isTruncated: false, text },
});
const tree = entries => ({ file: { object: { entries } } });
const parse = text => workflows(tree([entry(text)]));

test('read both shipped workflows and ignore non-YAML entries', () => {
  const files = ['ci.yml', 'publish.yml'].map(name =>
    entry(readFileSync(import.meta.dir + '/../../.github/workflows/' + name, 'utf8'), name));
  files[1].mode = 33261;
  const result = workflows(tree([...files, entry('invalid: [', 'notes.txt')]));
  expect(result.size).toBe(2);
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

const fields = [
  ['on', on, 'on:', trigger],
  ['event', event, '  pull_request_review:', '{}'],
  ['types', '    types: [submitted]\n', '    types:', '[submitted]'],
  ['jobs', jobs, 'jobs:', '{}'],
  ['job', job, '  policy:', '{}'],
  ...Object.entries({ name: 'Policy', uses: 'example/project/.github/workflows/check.yml@main', strategy: '{}', steps: '[]', env: '{}' })
    .map(([key, value]) => [key, '    name: Policy\n', '    ' + key + ':', value]),
];
for (const [label, original, key, value] of fields) {
  const prefix = 'defaultsForTest:\n  VALUE: &ref ' + value + '\n';
  const source = raw => prefix + policy.replace(original, key + ' ' + raw + '\n');
  const indent = ' '.repeat(key.length - key.trimStart().length + 2);
  for (const [marker, raw] of [
    ['anchor', '&other ' + value], ['alias', '*ref'], ['tag', '!custom ' + value],
    ['merge', '{<<: {other: ignored}}'], ['continued alias', '\n' + indent + '*ref'],
    ['continued anchor', '\n' + indent + '&other ' + value], ['continued tag', '\n' + indent + '!custom ' + value],
  ]) test(label + ' refuses ' + marker, () => {
    expect(parse(source(value))).not.toBeNull();
    expect(parse(source(raw))).toBeNull();
  });
}

for (const [key, value] of [['on:', trigger], ['on:\n  pull_request_review:\n    types:', 'submitted']]) {
  const prefix = 'defaultsForTest:\n  VALUE: &ref ' + value + '\n' + key;
  for (const list of [' [ITEM]', ' [' + value + ', ITEM]', '\n      - ITEM', '\n      -\n        ITEM']) {
    test('list elements at ' + key + ' in ' + JSON.stringify(list), () => {
      const read = item => parse(prefix + list.replace('ITEM', item) + '\n' + jobs);
      expect(read(value)).not.toBeNull();
      for (const item of ['*ref', '&other ' + value, '!custom ' + value]) expect(read(item)).toBeNull();
    });
  }
}

const answer = { path, id: 'policy' };
const choose = (text, context = 'Policy') => producer(parse(text), context);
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
test('unrelated expressions cannot match the required name', () => {
  expect(competitor('A / B', 'A')).toEqual(answer);
  expect(competitor('A (B)', 'A')).toEqual(answer);
  expect(competitor('PoP', 'P')).toEqual(answer);
  for (const name of ['oli' + expression, expression + 'oli', 'Other' + expression, expression + 'Other', 'P' + expression + 'Other' + expression + 'y']) {
    expect(competitor('Policy', name)).toEqual(answer);
  }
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
const group = '{ echo ok; } ';
const jobName = { name: 'Notify' };
const workflow = (...scripts) => ({ jobs: { Notify: { steps: scripts.map(run => ({ run })) } } });
const confirm = (file, output = log) => metadata(file, jobName, output);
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
test('all steps must be visible and one must call the API', () => {
  const file = workflow(command, 'echo done');
  expect(confirm(file, runner(command, 'echo done'))).toBe(true);
  expect(confirm(file)).toBe(false);
  expect(confirm(workflow(command), runner(command, 'echo done'))).toBe(false);
  expect(confirm(workflow(command, 'npm test'), runner(command, 'npm test'))).toBe(false);
  expect(accepts(command)).toBe(true);
  for (const text of ['echo done', "echo 'gh api x'", '# gh api x', '']) expect(accepts(text)).toBe(false);
  expect(confirm(workflow(command + '\r\n'))).toBe(true);
});
test('an overwritten run cannot match the log of the first command', () => {
  const source = 'on: push\njobs:\n  Notify:\n    steps:\n      - run: ' + command + '\n';
  expect(confirm(parse(source).get(path))).toBe(true);
  expect(confirm(parse(source + '        run: gh api other\n').get(path))).toBe(false);
});

for (const [label, change] of [
  ['absent steps', j => { delete j.steps; }], ['non-array steps', j => { j.steps = {}; }],
  ['non-object step', j => { j.steps[0] = null; }], ['non-string run', j => { j.steps[0].run = 1; }],
  ['action step', j => { j.steps[0] = { uses: 'example/action@main' }; }],
]) test('metadata refuses ' + label, () => {
  const file = workflow(command);
  expect(confirm(file)).toBe(true);
  change(file.jobs.Notify);
  expect(confirm(file)).toBe(false);
});

const scopes = file => [file, file.jobs.Notify, file.jobs.Notify.steps[0]];
for (const [index, label] of ['workflow', 'job', 'step'].entries()) {
  test('unsupported fields at ' + label, () => {
    for (const field of ['uses', 'shell', 'container', 'services', 'defaults', 'strategy', 'env']) {
      const file = workflow(command);
      expect(confirm(file)).toBe(true);
      scopes(file)[index][field] = field === 'env' ? [] : 'unknown';
      expect(confirm(file), field).toBe(false);
    }
  });
}
const reserved = [
  'BASH_ENV', 'BASHOPTS', 'BASH_FUNC_gh%%', 'SHELL', 'SHELLOPTS', 'PS4', 'ENV', 'PATH', 'path', 'IFS',
  'CDPATH', 'GLOBIGNORE', 'HOME', 'LD_PRELOAD', 'LD_AUDIT', 'LD_LIBRARY_PATH', 'DYLD_LIBRARY_PATH',
  'GCONV_PATH', 'LOCPATH', 'XDG_CONFIG_HOME', 'GIT_EXEC_PATH', 'PAGER', 'BROWSER', 'EDITOR', 'VISUAL',
  'ACTIONS_RUNTIME_URL', 'RUNNER_TEMP', 'GH_CONFIG_DIR', 'GH_PAGER', 'GITHUB_WORKSPACE', 'GITHUB_ENV',
  'GITHUB_PATH', 'GITHUB_STEP_SUMMARY', 'bad-name', '9NAME',
];
function environment(name) {
  const source = [0, 1, 2].map(index => {
    const file = workflow(command);
    scopes(file)[index].env = { [name]: 'value' };
    return confirm(file);
  });
  const output = log.replace('GH_TOKEN: ***', name + ': ***');
  return [...source, confirm(workflow(command), output), accepts(command + '\n' + name + '=value'),
    accepts(command + '\nfor ' + name + ' in a; do echo a; done')];
}
for (const key of reserved) test('environment rejects ' + key + ' in all six positions', () => {
  expect(environment('PR_NUMBER')).toEqual(Array(6).fill(true));
  expect(environment(key)).toEqual(Array(6).fill(false));
});
test('ordinary environment names, runner additions and both Bash paths', () => {
  for (const name of ['GH_TOKEN', 'GH_HOST', 'GH_REPO', 'GITHUB_TOKEN', '_CUSTOM_2']) {
    expect(environment(name)).toEqual(Array(6).fill(true));
  }
  expect(confirm(workflow(command), log.replace('/usr/bin/bash', '/bin/bash'))).toBe(true);
  expect(confirm(workflow(command), log.replace('GH_TOKEN: ***', 'EXTRA:'))).toBe(true);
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
  ['relative path', withHooks(started.replace('/opt', 'opt'))], ['unquoted', withHooks(started.replaceAll("'", ''))],
  ['body', withHooks(started.replace('shell:', '\x1b[36;1mecho x\x1b[0m\n' + time + ' shell:'))],
]) test('hook refuses ' + label, () => {
  expect(confirm(workflow(command), hooked)).toBe(true);
  expect(confirm(workflow(command), changed)).toBe(false);
});

for (const [label, changed] of [
  ['missing', null], ['empty', ''], ['cut', log.slice(0, -4)], ['no timestamp', log.slice(time.length + 1)],
  ['runner version', log.replace('Current runner', 'Other runner')],
  ['cleanup stamp', log.replace(time + ' Cleaning', 'Cleaning')], ['trailing text', log + '\n' + time + ' extra'],
  ['unstamped orphan', log + '\nTerminate orphan process: pid (1)'],
  ['late job name', log.replace(time + ' Complete job name: Notify\n', '')
    .replace('Cleaning up', 'Complete job name: Notify\n' + time + ' Cleaning up')],
  ['wrong job', log.replace('Complete job name: Notify', 'Complete job name: Another')],
  ['missing echo', log.split('\n').filter(line => !line.includes('36;1m')).join('\n')],
  ['extra echo', log.replace('shell:', '\x1b[36;1mecho x\x1b[0m\n' + time + ' shell:')],
  ['changed echo', log.replace('36;1mgh', '36;1mother')], ['changed title', log.replace(command, 'other')],
  ['missing shell', log.replace('shell:', 'other:')], ['missing end', log.replace('##[endgroup]', '')],
  ['unknown header', log.replace('env:', 'extra:')], ['missing indent', log.replace('  GH_TOKEN', 'GH_TOKEN')],
  ...['Download action', 'download action', 'Downloading action', 'HEAD is now at abc', 'Syncing repository', 'Cloning into', 'git checkout branch']
    .map(marker => [marker, log.replace('src/build/test.js', marker)]),
  ...['./run-tests {0}', 'C:\\Program Files\\PowerShell\\7\\pwsh.EXE -command ". \'{0}\'"', '/bin/sh -e {0}', 'bash']
    .map(shell => [shell, log.replace('/usr/bin/bash -e {0}', shell)]),
  ...['MISSING', 'NAME:value'].map(line => [line, log.replace('GH_TOKEN: ***', line)]),
]) test('runner log refuses ' + label, () => {
  expect(confirm(workflow(command))).toBe(true);
  expect(confirm(workflow(command), changed)).toBe(false);
});
test('the last group must end even when the command prints nothing', () => {
  const quiet = log.replace(time + ' src/build/test.js\n' + time + ' test/changed.js\n', '');
  expect(confirm(workflow(command), quiet)).toBe(true);
  expect(confirm(workflow(command), quiet.replace(time + ' ##[endgroup]\n', ''))).toBe(false);
});
test('blank lines in scripts must match', () => {
  const script = command + '\n\necho ok';
  expect(accepts(script)).toBe(true);
  expect(confirm(workflow(script), runner(command + '\necho ok'))).toBe(false);
});

test('52-line metadata job with continued commands and an inline summary', () => {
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

test('each command boundary accepts only the listed forms', () => {
  const actions = ['gh api x', 'echo done', 'jq .', 'x=one y=two', 'set -euo pipefail', '[ -n "$x" ]', '[ x != y ]'];
  for (const action of actions) for (const discard of ['', ' >/dev/null', ' > /dev/null']) {
    if (discard && !/^(gh|echo|jq) /.test(action)) continue;
    for (const end of ['\n', '; ', ' | ', ' && ', ' || ', ' &&\n', ' # note\n', ')', '']) for (const join of ['', ' \\\n ']) {
      const row = action + discard + join;
      const body = end === ')' ? 'echo "$(' + row + ')"' : row + end + (end ? 'echo next' : '');
      const suffix = end ? '\n' : '; ';
      const contexts = [body, 'if [ -n "$x" ]; then ' + body + suffix + 'fi', 'for x in a b; do ' + body + suffix + 'done',
        'echo "$(' + body + ')"'];
      for (const inner of contexts) {
        const run = command + '\n{ ' + inner + '\n} ' + summaryPipe + '\n' + body;
        expect(accepts(run), run).toBe(true);
        for (const bad of [run.replace(action + discard + join, 'make' + discard + join), run.replace(row, row + ' >file'),
          run.replace(row, row + ' 2>/dev/null'), run.replace(summaryPipe, summaryPipe + ' extra'), run.replace('"', ''),
          run.replace('} ', ''), run.replace('repos/', "repos/'tar'ball/")]) expect(accepts(bad), bad).toBe(false);
        if (inner.startsWith('if ') || inner.startsWith('for ')) expect(accepts(run.replace(/; (then|do) /, '; '))).toBe(false);
      }
    }
  }
});

const summaryCommand = summaryPipe.slice(2);
test('ordinary combinations agree across boundaries', () => {
  const examples = {
    'discard, newline, echo': `${command} > /dev/null\necho done`,
    'discard && echo || echo, one line': `${command} > /dev/null && echo done || echo skipped`,
    'discard, continuation, && echo, continuation, || echo': `${command} > /dev/null \\\n  && echo done \\\n  || echo skipped`,
    'no discard, continuation, both operators': `${command} \\\n  && echo done \\\n  || echo skipped`,
    'discard | echo': `${command} > /dev/null | echo a`,
    'discard then ;': `${command} > /dev/null; echo a`,
    'discard, continuation, more arguments': `${command} > /dev/null \\\n  -f a=b`,
    'discard then comment': `${command} > /dev/null # note\necho a`,
    'discard inside if condition': `if ${command} > /dev/null; then\n  echo a\nfi`,
    'quoted substitution with single-quoted jq filter': `x=1\necho "Count: $(${command} --jq '.a | .[] | "#\\(.b)"')"`,
    'summary group with substitutions': `{\n  echo "## Title"\n  echo "- $(echo "$x" | jq -r '.a | length')"\n} | ${summaryCommand}\n${command}`,
    'summary group, continued pipe': `{\n  echo a\n} \\\n  | ${summaryCommand}\n${command}`,
    'summary group then && echo': `{ echo a; } | ${summaryCommand} && echo b\n${command}`,
    'joined operator': command + ' &\\\n& echo done',
    'joined substitution': command + '\necho $\\\n(echo done)',
    'joined variable': command + '\necho $\\\n{na\\\nme}',
    'joined discard': command + ' >\\\n /dev/null',
  };
  for (const script of Object.values(examples)) expect(accepts(script), script).toBe(true);
});
test('only the listed commands and arguments are allowed', () => {
  for (const [valid, invalid] of [
    ['for x in a; do echo a; done', 'for x in a; echo x; do echo a; done'],
    [group + summaryPipe, 'if echo ok; then\n' + group + summaryPipe + '; fi'],
    ['x=one', 'x=one >/dev/null'],
    ['echo $(echo a)', 'echo $(echo a'],
    ['echo $(echo a)', 'echo $()'],
    [group + summaryPipe, group + summaryPipe.replace('tee', 'make')],
    [group + summaryPipe, group + summaryPipe.replace('-a', 'make')],
    ['echo "$x"', 'echo "$GITHUB_STEP_SUMMARY"'],
    ['gh api x', 'make api x'],
    ['gh api x', 'gh api TARBALL'],
    ['set -euo pipefail', 'make -euo pipefail'],
    ['set -euo pipefail', 'set -x pipefail'],
    ['set -euo pipefail', 'set -euo make'],
    ['set -euo pipefail', 'set -euo pipefail make'],
    ['set -euo pipefail', '; set -euo pipefail'],
    ['[ -n "$x" ]', 'make -n "$x" ]'],
    ['[ -n "$x" ]', '[ -n "$x" ] ]'],
    ['[ "$x" = b ]', '[ "$x" = b ] ]'],
    ['if echo a; then echo b; fi', 'if echo a; then echo b; fi make'],
    ['if echo a; then echo b; fi', 'if echo a; else echo b; fi'],
    ['if echo a; then echo b; else echo c; fi', 'if echo a; echo b; else echo c; fi'],
    ['if echo a; then echo b; else echo c; fi', 'if echo a; then echo b; else echo c; done'],
    ['for f in a b; do echo a; done', 'for f in a b; do echo a; done make'],
    ['for f in a b; do echo a; done', 'for f a b; do echo a; done'],
    ['echo a', 'echo {'],
    ['echo a', 'echo }'],
    ['echo a', '>/dev/null echo a'],
    [`echo \${x}`, `echo \${!x}`],
  ]) {
    expect(accepts(command + '\n' + valid), valid).toBe(true);
    expect(accepts(command + '\n' + invalid), invalid).toBe(false);
  }
});

for (const [prefix, suffix] of [
  ['if echo a', 'then echo b; fi'],
  ['if echo a; then echo b', 'elif echo c; then echo d; fi'],
  ['if echo a; then echo b', 'else echo c; fi'],
  ['if echo a; then echo b', 'fi'],
  ['for f in a b', 'do echo a; done'],
  ['for f in a b; do echo a', 'done'],
  ['{ echo a', '} ' + summaryPipe],
]) test('an operator must not lead into ' + suffix.split(' ')[0], () => {
  const script = separator => command + '\n' + prefix + separator + ' ' + suffix;
  expect(accepts(script(';'))).toBe(true);
  for (const op of [' |', ' &&']) expect(accepts(script(op)), script(op)).toBe(false);
});

test('unsupported command forms hold as text', () => {
  const refused = [
    'make', './t.sh', 'x=1 make', '"make"', "'make'", '$cmd', `\${cmd}`, 'echo $(make)', 'echo "$(make)"',
    `echo "\${x:-$(make)}"`, 'echo a | sh', 'echo a|bash -s', 'true && make', 'if make; then echo; fi', '! make',
    'for x in $(make); do echo; done', 'for x in a; do make; done', 'time make', 'eval x', '. ./x', 'source x',
    'exec make', 'command make', 'env make', 'xargs make', 'f() { make; }; f', 'cat <(make)', 'echo x > jq',
    'echo a & make', '`make`', 'ec\\ho x; ma\\ke', "echo $'\\''; make; echo 'b'", "echo $'\\''; make; echo $'\\''",
    'gh pr checkout 7', 'gh extension exec x', 'gh repo clone o/r', 'gh api x; gh run download',
    'gh\tapi x\tmake; make', 'alias jq=make', 'PATH=. jq', 'jq . x || make', '[[ a ]] || make',
    '[[ a && b ]] && make', '[ a ] && make', '[[ $(make) ]]', 'echo a # x\nmake', 'gh api repos/o/r/tarball/main',
    'gh api repos/o/r/zip\\\nball/main', 'case a in a) make;; esac', 'x=(make)', 'echo a\rmake',
    'while make; do echo; done', 'coproc make', 'gh api graphql -f query=\'x\' | python3', 'x="$(gh api y)" make',
    'echo a;make', 'else make', '# a\nmake', '#a\\\nmake', 'echo a # b\\\nmake', 'echo a#b; make',
    "# it's\nmake\necho 'x'", '# "\nmake\n# "', 'echo $# ; make', `echo \${#x}; make`, 'echo "#"; make',
    "echo '#'; make", '$(echo #)\nmake)', 'x=$(echo a # )\nmake\n)', 'echo a >/dev/null2', 'echo a >/dev/null/x',
    'echo a >/dev/null;make', 'echo a >/dev/null make | sh', '>/dev/null make', 'make >/dev/null',
    'echo a >  /dev/null', 'echo a >>/dev/null', 'echo a 2>/dev/null', 'echo a &>/dev/null', 'echo a >"/dev/null"',
    'echo a >/dev/null >x', 'echo a >x', 'echo a | tee x', 'echo a | tee -a x', 'echo a | tee "$GITHUB_STEP_SUMMARY"',
    'echo a | tee -a $GITHUB_STEP_SUMMARY', `echo a | tee -a "\${GITHUB_STEP_SUMMARY}"`,
    `echo a | ${summaryCommand} x`, `{ echo a; } | ${summaryCommand} x`, `{ echo a; } | ${summaryCommand} "$x"`,
    `{ echo a; }; ${summaryCommand}`, `{ echo a; } || ${summaryCommand}`, `{ make; } | ${summaryCommand}`,
    `{ echo a; make; } | ${summaryCommand}`, `{ echo $(make); } | ${summaryCommand}`,
    `{ echo "$(make)"; } | ${summaryCommand}`, `{ echo a; } | ${summaryCommand} | sh`, '{ echo a; } | sh',
    '{ echo a; } > x', '{ make; }', `{ echo a | ${summaryCommand}`, `echo a; } | ${summaryCommand}`,
    `f() { echo a; } | ${summaryCommand}`, `GITHUB_STEP_SUMMARY=x\n{ echo a; } | ${summaryCommand}`,
    `for GITHUB_STEP_SUMMARY in x; do { echo a; } | ${summaryCommand}; done`,
    `x=1 GITHUB_STEP_SUMMARY=y\n{ echo a; } | ${summaryCommand}`, `{ echo a; } | ${summaryCommand} && make`,
    `{ echo a; } | ${summaryCommand}\nmake`, `{ { make; }; } | ${summaryCommand}`,
    `{ echo a; } | x=1 ${summaryCommand}`, `{ echo a; } | tee -a "$GITHUB_STEP_SUMMARY$(make)"`,
    `{ echo a; } | tee -a "$GITHUB_STEP_SUMMARY/../x"`, `{echo a; } | ${summaryCommand}`, `{ echo a; } | tee -a "@"`,
    'echo @ | tee -a @', '{ echo a; } | tee -a @', "echo $'\\'' ; ./evil # '", "[[ 'x[$(./evil)]' -eq 0 ]]",
    "n='x[$(./evil)]'\n[[ \"$n\" -gt 0 ]]", "test -v 'x[$(./evil)]'", "z='x[$(./evil)]'\necho \"$[z]\"",
    `x='$(./evil)'\necho "\${x@P}"`, 'X=1 [[ a || ./evil ]]', "gh api repos/o/r/'tar'ball/main", '[[ "$x" == a ]]',
    'echo ok 2\\\n>/dev/null', 'x=one echo ok', '[ "$x" -eq 1 ]', '[ "$x" "$op" x ]', 'gh api',
    '[ "$a" -gt 1 ]', '[ "$a" "$op" b ]', '[ -v x ]', '[ a != b ] || make', 'x="a" gh api y', 'PAGER=x',
    '"gh" api', `echo \${x:-$(make)}`, 'if [ a = b ]; echo a; fi', 'then echo a', 'for x in a; echo b; done',
    'echo a &&', '|| echo a', 'echo a ||\n', '{ echo a; } | tee -a "$GITHUB_STEP_SUMMARY" \\\n  file',
    'gh api x >/dev/null >/dev/null', 'echo a |', '&& echo a', 'if echo ok; then echo a', 'for x in a; done',
  ];
  expect(accepts(command)).toBe(true);
  for (const text of refused) expect(accepts(command + '\n' + text), text).toBe(false);
});

for (const extra of ['git fetch', 'jq . | bash', 'echo ok && ./tools', 'echo ok || python script', 'echo ok; node file',
  'echo "$(git status)"', 'x=$(gh api repos/sample | sh)', 'x=one env', 'echo ok & npm test', 'echo ok\n$tool',
  'if true; then command sh; fi', 'gh repo clone project', 'gh api repos/sample/tarball', 'gh api repos/sample/zipball',
  'gh api repos/sample/archive', 'echo "$GITHUB_ENV"', 'echo "$GITHUB_PATH"', 'echo `date`', 'cat <<END', 'cat <(echo ok)',
  'f() { echo ok; }', 'echo "missing', 'echo \'missing', 'source script', 'eval "$x"', 'awk program', 'sed program',
  'echo ok | xargs echo', 'echo ok | find .', 'trap exit EXIT', 'exec tool', '. script', 'echo ok | /usr/bin/other']) {
  test('unsupported script line ' + extra, () => {
    expect(accepts(command)).toBe(true);
    expect(accepts(command + '\n' + extra)).toBe(false);
  });
}

for (const extra of [
  'echo ok # note\nmake', 'echo a#b; make', '# ignore \\\nmake', 'echo ok # \'note\nmake\n# end\'',
  ...['>/dev/null2', '>/dev/null/x', '> file', '>>/dev/null', '2>/dev/null', '&>/dev/null'].map(tail => 'echo ok ' + tail),
  'make >/dev/null', 'tee file', 'tee -a file', 'tee -a "$GITHUB_STEP_SUMMARY"', 'echo ok ' + summaryPipe,
  ...['tee file', 'tee -a file', 'tee "$GITHUB_STEP_SUMMARY"', 'tee -a $GITHUB_STEP_SUMMARY',
    `tee -a "\${GITHUB_STEP_SUMMARY}"`, 'tee -a "$GITHUB_STEP_SUMMARY" echo', 'sh'].map(tail => group + '| ' + tail),
  'GITHUB_STEP_SUMMARY=other\n' + group + summaryPipe, '{ make; } ' + summaryPipe, '{ echo a;', 'f() { echo a; }',
  'echo a; } ' + summaryPipe, group + summaryPipe + '; make', group + summaryPipe + ' >/dev/null2',
]) test('unsupported summary or discard ' + extra, () => {
  expect(accepts(command)).toBe(true);
  expect(accepts(command + '\n' + extra)).toBe(false);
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

test('reviewed metadata job discards API output and writes its step summary', () => {
  const script = [
    "# Collect review data; ignore this comment's punctuation",
    'data=$(gh api repos/example/project/pulls/7)',
    'names=$(echo "$data" | jq -r \'.[] |',
    '  {name: .login, label: "# reviewer"} |',
    '  select(any(.[]; . != "")) | .name\')',
    'gh api --method POST repos/example/project/pulls/7/requested_reviewers >/dev/null',
    '{', '  echo "# Reviewers"', '  echo "$names" # print the names', '} ' + summaryPipe + ' > /dev/null',
  ].join('\n');
  expect(accepts(script)).toBe(true);
});

test('comments, quoted separators and both discard spellings', () => {
  for (const extra of ['# a comment', 'echo a#b', 'echo "one; two | three"', 'echo ok >/dev/null', 'echo ok > /dev/null']) {
    expect(accepts(command + '\n' + extra)).toBe(true);
  }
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
  const comment = '# 日本語 🎯\t~ # ok\n' + policy;
  expect(choose(comment.replace('~', '\r\n'))).toEqual(answer);
  const input = comment.replace('~', '\r');
  expect(Bun.YAML.parse(input).jobs.policy.name).toBe('Policy');
  expect(parse(input)).toBeNull();
});
for (const [key, prefix, value, suffix, spaces] of [
  ['name', on + 'jobs:\n  p:\n    name:', 'Policy', '    runs-on: x\n', 6],
  ['on', 'on:', trigger, jobs, 2],
  ['event', 'on:\n  pull_request_review:', 'edited', jobs, 4],
  ['types', 'on:\n  pull_request_review:\n    types:', 'submitted', jobs, 6],
]) {
  const indent = ' '.repeat(spaces);
  const read = raw => parse(prefix + ' ' + raw + '\n' + suffix);
  for (const style of ['>-', '|-', '>', '|']) test(key + ' refuses block scalar ' + style, () => {
    expect(read(value)).not.toBeNull();
    expect(read(style + '\n' + indent + value + '\n' + indent.slice(1) + '# note')).toBeNull();
  });
  for (const quote of ['', '"', "'"]) test(key + ' refuses continuation in ' + (quote || 'plain text'), () => {
    expect(read(quote + value + ' text' + quote)).not.toBeNull();
    expect(read(quote + value + '\n' + indent + 'text' + quote)).toBeNull();
    expect(read('\n' + indent + quote + value + quote)).toBeNull();
  });
}
for (const [label, from, to] of [
  ['types', '[submitted]', '[submitted, ? *ref]'],
  ['list', '[submitted]', '[? submitted]'],
  ['mapping', 'name: Policy', 'env: {? X: value}'],
  ['continued env', 'name: Policy', 'env: {\n      X: value}'],
]) test('ambiguous inline value at ' + label, () => {
  const input = 'defaultsForTest:\n  value: &ref edited\n' + policy;
  expect(choose(input)).toEqual(answer);
  expect(parse(input.replace(from, to))).toBeNull();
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
]) test('metadata rejects a second possible job ' + other + ' for ' + reported, () => {
  const check = name => {
    const script = '    steps:\n      - run: ' + command + '\n';
    const input = 'on: pull_request\njobs:\n  a:\n    name: ' + reported + '\n' + script +
      '  b:\n    name: ' + name + '\n    ' + field + '\n    services: {tool: {image: example/tool}}\n' + script;
    return metadata(parse(input).get(path), { name: reported }, log.replace('Notify', reported));
  };
  expect(check('Other')).toBe(true);
  expect(check(other)).toBe(false);
});
for (const [allowed, refused] of [
  ['echo "a word"', 'echo "a \'$(make)\'"'], ['echo "a b"', 'echo "a\nb"'],
  ['[ -n "$x" ]', '[ -n $x ]'], ['[ "$a" = b ]', '[ $a = b ]'], ['[ a = "$b" ]', '[ a = $b ]'],
]) test('quoted command boundary ' + JSON.stringify(refused), () => {
  expect(accepts(command + '\n' + allowed)).toBe(true);
  expect(accepts(command + '\n' + refused)).toBe(false);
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
  expect(competitor('Policy', 'Pol' + expression + 'licy')).toEqual(answer);
  expect(metadata(workflow(command), {}, log)).toBe(false);
  expect(metadata(workflow(command), { name: ' Notify ' }, log.replace('Notify', ' Notify '))).toBe(false);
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
test('job names must start on the key line even for empty block values', () => {
  expect(choose(policy.replace('Policy', '"Policy"  # label'))).toEqual(answer);
  for (const raw of ['|', '>', '# label', '']) expect(parse(policy.replace('name: Policy', 'name: ' + raw))).toBeNull();
});
test('ordinary workflow labels, punctuation, inline comments and numeric object ids', () => {
  const text = 'name: |\n  Build and notify\n' + policy.replace('[submitted]', '[submitted]  # actions')
    .replace('  policy:', '  job.id-1: {}  # job\n  "job.id-2": {}\n  \'job.id-3\': {}\n  policy:');
  const input = entry(text, 'Policy.YAML');
  input.object.oid = '0123456789abcdef'.repeat(3).slice(0, 40);
  expect(producer(workflows(tree([input])), 'Policy')).toEqual({ path: '.github/workflows/Policy.YAML', id: 'policy' });
});
test('inline environment entries cannot take their value from an alias', () => {
  const text = 'defaultsForTest:\n  value: &ref test\n' + policy + '    env: {LANGUAGE: test}\n';
  expect(choose(text)).toEqual(answer);
  expect(parse(text.replace('LANGUAGE: test', 'LANGUAGE: *ref'))).toBeNull();
});
test('commented list entries still require an ordinary value', () => {
  const input = 'defaultsForTest:\n  value: &ref submitted\n' + policy.replace('[submitted]', '# choices\n      - # item\n        submitted');
  expect(choose(input)).toEqual(answer);
  expect(parse(input.replace('        submitted', '        *ref'))).toBeNull();
});
test('ordinary tabs and quoted operands in inline commands', () => {
  for (const text of ['gh\tapi x', command + "\n[ -n 'sample' ]", command + `\necho "\${PR_NUMBER}"`]) {
    expect(accepts(text)).toBe(true);
  }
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
  expect(choose(sample.replace('# note', '#\tnote'))).toEqual(answer);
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
for (const sequence of ['\\0', '\\x07', '\\r', '\\x1b', '\\u007f', '\\u0085']) {
  test('decoded controls in a nested YAML key or value ' + sequence, () => {
    for (const pattern of ['"a~b": ok', 'key: "a~b"', 'key: ["a~b"]']) {
      const input = policy + '    env:\n      ' + pattern + '\n';
      expect(choose(input.replace('~', ' '))).toEqual(answer);
      expect(parse(input.replace('~', sequence))).toBeNull();
    }
  });
}
test('escaped tabs and line feeds remain allowed in workflow text', () => {
  expect(choose(policy + '    env:\n      LABEL: "one\\ttwo\\nthree"\n')).toEqual(answer);
});
test('omitted event types differ from an explicitly empty value', () => {
  expect(choose(policy.replace('    types: [submitted]\n', ''))).toEqual(answer);
  for (const value of ['', 'null', '~', '# empty']) expect(choose(policy.replace('[submitted]', value))).toBeNull();
});
for (const start of [' ', '\n      ']) test('closed inline list after ' + JSON.stringify(start), () => {
  const input = 'defaultsForTest:\n  value: &ref submitted\n' + policy.replace(' [submitted]', start + '[edited, submitted]');
  expect(choose(input)).toEqual(answer);
  expect(parse(input.replace('edited, submitted]', 'edited, # ]\n        *ref]'))).toBeNull();
});

function checkNames(target, other, field = '') {
  const source = on + 'jobs:\n  policy:\n    name: ' + JSON.stringify(target) +
    '\n    steps:\n      - run: ' + command + '\n  other:\n    name: ' + JSON.stringify(other) + '\n    ' + field + '\n';
  const files = parse(source);
  return [producer(files, target), metadata(files.get(path), { name: target }, log.replace('Notify', () => target))];
}
const named = [answer, true], ambiguous = [null, false];
test('only exact names qualify, including the length boundary', () => {
  expect(checkNames('A'.repeat(99), 'Other')).toEqual(named);
  expect(checkNames('A'.repeat(100), 'Other')).toEqual(ambiguous);
  for (const other of ['POLICY', 'Ｐｏｌｉｃｙ', 'Po li cy', 'Policy }}', 'Other ${{']) {
    expect(checkNames('Policy', other)).toEqual(ambiguous);
  }
  expect(checkNames('Policy', expression + ' tests')).toEqual(named);
  expect(checkNames('Policy', expression + ' Policy ' + expression)).toEqual(ambiguous);
  expect(checkNames('Policy', 'Policy ' + expression)).toEqual(ambiguous);
  expect(checkNames('Policy', expression + ' Policy')).toEqual(ambiguous);
  expect(checkNames('Policy', expression + ' ' + expression)).toEqual(ambiguous);
  expect(checkNames('Policy', 'Other ' + expression)).toEqual(named);
  expect(checkNames('Policy', 'Other ' + expression + ' }}')).toEqual(ambiguous);
  expect(checkNames('Policy/linux', 'Policy', caller)).toEqual(ambiguous);
  expect(checkNames('Policy(linux)', 'Policy', matrix)).toEqual(ambiguous);
  expect(choose(policy.replace('Policy', 'POLICY'))).toBeNull();
});

function* render(parts, values) {
  if (parts.length === 1) yield parts[0];
  else for (const value of values) for (const suffix of render(parts.slice(1), values)) yield parts[0] + value + suffix;
}
test('rendered job names cannot compete with a producer or a metadata job', () => {
  let renderings = 0, collisions = 0, comparisons = 0;
  const missed = [];
  for (const [baseName, suffix, field] of [
    ['Policy', '', ''], ['Policy', ' (linux)', matrix], ['Policy', ' / build', caller],
    ['Policy', ' / build (linux)', caller + '\n    ' + matrix],
  ]) {
    const target = baseName + suffix;
    const values = ['', ' ', target, baseName, 'Pol', 'icy', 'P', 'ol', 'cy'];
    for (const count of [1, 2, 3]) for (const literal of ['', ' ', 'Policy', 'Policy ', ' Policy', ' Policy ', 'Pol', 'icy', 'Other']) {
      for (let slot = 0; slot <= count; slot++) {
        const parts = Array(count + 1).fill('');
        parts[slot] = literal;
        let matches = false;
        for (const rendered of render(parts, values)) {
          renderings++;
          if (rendered.trim() + suffix !== target) continue;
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
