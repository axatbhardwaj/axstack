import { test, expect } from 'bun:test';
import { readdirSync, readFileSync, existsSync } from 'node:fs';

const root = `${import.meta.dir}/../../skills`;
const skills = readdirSync(root).filter((name) => existsSync(`${root}/${name}/SKILL.md`)).sort();

test('skill catalog includes VOA and keeps handoff runtime-owned', () => {
  expect(skills).toEqual([
    'axstack-align', 'axstack-anatomy', 'axstack-audit', 'axstack-brainstorm', 'axstack-cleanup', 'axstack-correct', 'axstack-debug', 'axstack-explain', 'axstack-implement',
    'axstack-improve', 'axstack-perf', 'axstack-publish', 'axstack-research',
    'axstack-review', 'axstack-scout', 'axstack-spec', 'axstack-teach',
    'axstack-tickets', 'axstack-verify', 'axstack-watch', 'voa',
  ]);
  expect(existsSync(`${root}/axstack-handoff`)).toBe(false);
  expect(existsSync(`${root}/paseo-handoff`)).toBe(false);
  expect(existsSync(`${root}/axstack-work-chat`)).toBe(false);
  expect(existsSync(`${root}/axstack-test-fixing`)).toBe(false);
});

test('every bundled Markdown pointer resolves inside the installed skill bundle', () => {
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(`${dir}/${entry.name}`) : entry.name.endsWith('.md') ? [`${dir}/${entry.name}`] : []);
  const base = new URL(`file://${root}/`);
  for (const file of walk(root)) {
    const text = readFileSync(file, 'utf8');
    for (const [, link] of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      if (/^(?:https?:|mailto:)/.test(link)) continue;
      const url = new URL(link, `file://${file}`);
      expect(url.pathname.startsWith(base.pathname), `${file}: outside bundle: ${link}`).toBe(true);
      expect(existsSync(url.pathname), `${file}: missing ${link}`).toBe(true);
      if (url.hash) {
        const target = readFileSync(url.pathname, 'utf8');
        const anchors = [...target.matchAll(/^#{1,6}\s+(.+)$/gm)].map(([, heading]) =>
          heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/ /g, '-'));
        expect(anchors, `${file}: missing anchor ${link}`).toContain(decodeURIComponent(url.hash.slice(1)));
      }
    }
  }
});
