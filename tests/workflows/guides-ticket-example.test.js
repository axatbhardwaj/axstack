import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';

const root = `${import.meta.dir}/../..`;
const guide = readFileSync(`${root}/docs/guides.md`, 'utf8');
const section = guide.split('### Check a draft ticket map')[1].split('\n## ')[0];
const fences = (lang) => [...section.matchAll(new RegExp(`\`\`\`${lang}\\n([\\s\\S]*?)\`\`\``, 'g'))].map(match => match[1]);
const checker = 'bun skills/axstack/scripts/ticket-check.js';

function run(dir, script) {
  const result = Bun.spawnSync(['/bin/bash', '-e', '-c', script], {
    cwd: dir, stdout: 'pipe', stderr: 'pipe',
    env: { PATH: `${process.execPath.slice(0, process.execPath.lastIndexOf('/'))}:/usr/bin:/bin`, HOME: dir },
  });
  return { code: result.exitCode, out: `${result.stdout}${result.stderr}` };
}

test('the guide ticket map passes the checker with the commands the guide gives', () => {
  const [draft] = fences('json');
  const commands = fences('sh').join('\n').trim();
  expect(commands.split('\n').at(-1)).toBe(`${checker} tickets.json`);
  for (const line of commands.split('\n')) expect(line.startsWith('bun ')).toBe(true);
  const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/guides-tickets-`);
  try {
    symlinkSync(`${root}/skills`, `${dir}/skills`);
    writeFileSync(`${dir}/tickets.json`, draft);
    const result = run(dir, commands);
    expect(result.out).toContain('Checked 2 tickets, 1 accepted requirement.');
    expect(result.out).not.toContain('warning:');
    expect(result.code, result.out).toBe(0);

    const stored = readFileSync(`${dir}/tickets.json`, 'utf8');
    const mutate = (change) => {
      const data = JSON.parse(stored);
      change(data);
      writeFileSync(`${dir}/tickets.json`, JSON.stringify(data));
      return run(dir, `${checker} tickets.json`);
    };
    const cycle = mutate(data => { data.tickets[0].dependencies = ['shared-file']; });
    expect(cycle.code).toBe(1);
    expect(cycle.out).toContain('dependency cycle: "alias-paths" -> "shared-file" -> "alias-paths"');
    const orphan = mutate(data => { data.requirements.push('unlinked-need'); });
    expect(orphan.code).toBe(1);
    expect(orphan.out).toContain('orphaned requirement "unlinked-need"');
    const unproven = mutate(data => { delete data.tickets[1].proof; });
    expect(unproven.code).toBe(1);
    expect(unproven.out).toContain('tickets[1]: requirement "aliases-resolve" has no proof entry');
    const swapped = mutate(data => {
      data.proposedTerms = data.glossary.map((entry, index, all) => ({ term: entry.term, definition: all[1 - index].definition }));
    });
    expect(swapped.code).toBe(1);
    expect(swapped.out.match(/conflicting definition/g)).toHaveLength(2);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
