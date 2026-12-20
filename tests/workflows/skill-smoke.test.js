import { afterAll, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { publicDocPaths } from './public-docs.js';
import { isVendored } from './vendored-paths.js';

const root = `${import.meta.dir}/../..`;
const VERIFY_SKILL_PATH = '.agents/skills/verify-axstack/SKILL.md';

const ACTIVE_V2_ROLES = Object.freeze([
  'axstack-owner',
  'axstack-driver',
  'axstack-author',
  'axstack-reviewer',
  'axstack-scout',
  'axstack-council',
  'axstack-verifier',
  'axstack-sweeper',
]);
const ACTIVE_V2_ROLE_SET = new Set(ACTIVE_V2_ROLES);

const RETIRED_V1_SKILLS = Object.freeze([
  'axstack-align',
  'axstack-brainstorm',
  'axstack-spec',
  'axstack-tickets',
  'axstack-audit',
  'axstack-scout',
  'axstack-improve',
  'axstack-verify',
  'axstack-watch',
  'axstack-correct',
]);

const RETIRED_V1_ROLES = Object.freeze([
  'axstack-reviewer-primary',
  'axstack-reviewer-secondary',
  'axstack-reviewer-peer',
  'axstack-reviewer-peer-neon',
  'axstack-advisor-codex',
  'axstack-advisor-claude',
  'axstack-advisor-neon',
  'axstack-diligence',
  'axstack-checker',
  'axstack-planner-opus',
  'axstack-escalation-fable',
  'axstack-stream-driver',
  'axstack-stream-driver-medium',
  'axstack-arena-candidate-opus',
  'axstack-arena-candidate-neon',
  'axstack-arena-candidate-antigravity',
  'axstack-arena-candidate-grok',
  'axstack-arena-judge-astra',
  'axstack-arena-judge-neon',
  'axstack-arena-judge-opus',
  'axstack-research-requirements',
  'axstack-research-code',
  'axstack-research-code-sol',
  'axstack-research-code-neon',
  'axstack-research-code-neon-high',
  'axstack-research-web',
  'axstack-research-web-sol',
  'axstack-research-web-neon',
  'axstack-research-web-neon-high',
  'axstack-research-web-google',
  'axstack-research-x',
  'axstack-explore-codebase',
  'axstack-explore-codebase-terra',
  'axstack-explore-codebase-flash',
  'axstack-explore-codebase-neon',
  'axstack-explore-codebase-neon-high',
  'axstack-explore-execution',
  'axstack-explore-execution-sol',
  'axstack-auditor',
  'axstack-auditor-sol',
  'axstack-debug-investigator-1',
  'axstack-debug-investigator-2',
  'axstack-debug-investigator-3',
  'axstack-debug-investigator-4',
  'axstack-explainer',
  'axstack-explainer-review',
  'axstack-ui-verifier',
  'axstack-ui-verifier-sonnet',
]);

// Removed v1 scripts (evidence-inspector.js is retained for live consumers).
const REMOVED_V1_SCRIPTS = Object.freeze([
  'envelope.js',
  'envelope-streams.js',
  'scope-claim.js',
  'scope-conflict.js',
  'fs-lock.js',
  'run-init.js',
  'check-run.js',
  'ledger-reconcile.js',
  'fleet-config.js',
  'fleet-destination.js',
  'fleet-dispatch.js',
  'fleet-facts.js',
  'fleet-inventory.js',
  'fleet-native-receipt.js',
  'fleet-proc.js',
  'fleet-receipt.js',
  'fleet-route-cli.js',
  'fleet-route.js',
  'fleet-route-plan.js',
  'fleet-sample-cli.js',
  'fleet-sample-io.js',
  'fleet-sample.js',
  'fleet-sample-manifest.js',
  'fleet-scope.js',
  'design-matrix-ancestry.js',
  'design-matrix-classify.js',
  'design-matrix.js',
  'design-matrix-parse.js',
  'readiness.js',
  'readiness-run.js',
  'archive-evidence.js',
  'usage-split.js',
  'hooks-check.js',
  'scratch.js',
  'dispatch-plan.js',
  'resolve-models.js',
  'default-policy.js',
  'driver-history.js',
  'pr-fresh.js',
  'lane-owner.js',
]);

// Untouched by v2 request; may retain legacy role spellings only inside these two skills.
const LEGACY_ROLE_EXEMPT_SKILLS = new Set(['axstack-anatomy', 'axstack-teach']);

// Only this named pattern block is masked when scanning this test file itself.
const RETIRED_PATTERNS = {
  runtime: /orca/i,
  predecessor: /paseo/i,
  anatomyGeometry: /\bmotorCable(?:Bridge|Rim)\b/g,
  legacyConstant: /^export const LEGACY_ROUTING_PATTERN = [^\n]+;$/m,
  installerFixtures: [
    'expect(block).not.toMatch(/model|opus|claude|codex|orca/i);',
    "const legacy = 'Route all reviewers and writers through Orca orchestration.';",
    "expect(findLegacyRoutingLines('Orca is installed for rollback.')).toEqual([]);",
    "const original = 'Use Orca orchestration via the orca CLI for every delegated worker.\\n';",
    "const original = 'Use Orca orchestration via the orca CLI for every delegated worker.\\nKeep my personal rules.\\n';",
  ],
  forbiddenHostRefs: ['/home/', '/Users/', 'C:\\', '~/.agents', 'matt-pocock', 'poteto', 'haoshoku'],
  readOnlySymlink: /\bread[-\s]+only\b[^.!?]{0,160}\bsymlink(?:s|ed|ing)?\b|\bsymlink(?:s|ed|ing)?\b[^.!?]{0,160}\bread[-\s]+only\b/i,
  // Keep Hydrogen for existing pins alongside Helium and Neon.
  retiredGemini: /\bgemini\b(?!(?:-helium|-4-(?:neon|hydrogen))\b)/i,
};

function normalizeSegs(segs) {
  const out = [];
  for (const seg of segs) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out;
}

function joinPath(...parts) {
  const abs = parts.length > 0 && parts[0].startsWith('/');
  return (abs ? '/' : '') + normalizeSegs(parts.flatMap((p) => p.split('/'))).join('/');
}

function dirname(p) {
  const clean = p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p;
  const idx = clean.lastIndexOf('/');
  if (idx < 0) return '.';
  return idx === 0 ? '/' : clean.slice(0, idx);
}

function resolveRel(baseDir, rel) {
  if (rel.startsWith('/')) return `/${normalizeSegs(rel.split('/')).join('/')}`;
  return joinPath(baseDir, rel);
}

function walkFiles(baseDir, relPrefix = '') {
  const out = [];
  const dir = relPrefix ? joinPath(baseDir, relPrefix) : baseDir;
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const full = joinPath(baseDir, rel);
    if (entry.isSymbolicLink()) out.push({ rel, full, symlink: true });
    else if (entry.isDirectory()) out.push(...walkFiles(baseDir, rel));
    else if (entry.isFile()) out.push({ rel, full, symlink: false });
  }
  return out;
}

function stripMarkdownCode(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let fenceChar = null;
  let fenceLen = 0;
  for (const line of lines) {
    const open = line.match(/^[ ]{0,3}(`{3,}|~{3,})/);
    if (!fenceChar && open) {
      fenceChar = open[1][0];
      fenceLen = open[1].length;
      continue;
    }
    if (fenceChar) {
      const close = line.match(new RegExp(`^[ ]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`));
      if (close) { fenceChar = null; fenceLen = 0; }
      continue;
    }
    // Mask inline code spans (`...`, ``...``) while leaving normal links intact.
    let masked = '';
    let i = 0;
    while (i < line.length) {
      if (line[i] === '`') {
        let ticks = 1;
        while (line[i + ticks] === '`') ticks++;
        const closeIdx = line.indexOf('`'.repeat(ticks), i + ticks);
        if (closeIdx !== -1) {
          i = closeIdx + ticks;
          continue;
        }
      }
      masked += line[i++];
    }
    out.push(masked);
  }
  return out.join('\n');
}

function hasShortDescription(frontmatter) {
  const lines = frontmatter.split('\n').filter((line) => !/^\s*(?:#|$)/.test(line));
  const key = /^(?:description|'description'|"description")[ \t]*:[ \t]*/;
  const descriptions = lines.filter((line) => key.test(line));
  if (descriptions.length !== 1) return false;

  const [line] = descriptions;
  const nextLine = lines[lines.indexOf(line) + 1] ?? '';
  if (/^[>|]/.test(line.replace(key, '')) || /^[ \t]/.test(nextLine)) return false;

  try {
    const { description } = Bun.YAML.parse(line);
    return typeof description === 'string' && description.trim() !== ''
      && !/[\r\n\u0085\u2028\u2029]/.test(description) && [...description].length <= 80;
  } catch {
    return false;
  }
}

function checkFrontmatter(base) {
  const issues = [];
  const skillsDir = joinPath(base, 'skills');
  if (!existsSync(skillsDir)) return ['missing skills/ directory'];
  if (existsSync(joinPath(skillsDir, 'axstack', 'SKILL.md'))) {
    issues.push('skills/axstack/SKILL.md must not exist on the shared root');
  }
  for (const item of walkFiles(skillsDir)) {
    if (item.symlink) issues.push(`skills/${item.rel}: symlink not allowed in skill bundle`);
  }
  const shipped = readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'axstack')
    .map((entry) => `skills/${entry.name}/SKILL.md`);
  for (const path of [...shipped, VERIFY_SKILL_PATH]) {
    const skillPath = joinPath(base, path);
    if (!existsSync(skillPath)) {
      issues.push(`${path}: missing skill file`);
      continue;
    }
    if (lstatSync(skillPath).isSymbolicLink()) {
      issues.push(`${path}: must not be a symlink`);
      continue;
    }
    const text = readFileSync(skillPath, 'utf8');
    const match = text.match(/^---\n([\s\S]*?)\n---/);
    if (!match) {
      issues.push(`${path}: missing YAML frontmatter`);
      continue;
    }
    const fm = match[1];
    const name = dirname(path).split('/').at(-1);
    const names = [...fm.matchAll(/^name:\s*(.+)$/gm)].map((m) => m[1].trim());
    if (names.length !== 1 || names[0] !== name) {
      issues.push(`${path}: frontmatter name must equal ${name}`);
    }
    if (!hasShortDescription(fm)) {
      issues.push(`${path}: expected one non-empty description on one line (max 80 characters)`);
    }
  }
  return issues;
}

function checkLocalLinks(base) {
  const issues = [];
  const skillsDir = joinPath(base, 'skills');
  const bundlePrefix = `${skillsDir}/`;
  for (const item of walkFiles(skillsDir)) {
    if (item.symlink || !item.rel.endsWith('.md')) continue;
    const repoRel = `skills/${item.rel}`;
    if (isVendored(repoRel)) continue;
    const prose = stripMarkdownCode(readFileSync(item.full, 'utf8'));
    for (const match of prose.matchAll(/\]\(([^)\n]+)\)/g)) {
      const raw = match[1].trim().replace(/\s+["'][^"']*["']$/, '');
      if (!raw || /^(?:https?:|mailto:|#|t3-thread:)/i.test(raw)) continue;
      const targetPart = raw.split('#')[0];
      if (!targetPart) continue;
      let decoded = targetPart;
      try { decoded = decodeURIComponent(targetPart); } catch {}
      const resolved = resolveRel(dirname(item.full), decoded);
      if (resolved !== skillsDir && !resolved.startsWith(bundlePrefix)) {
        issues.push(`${repoRel}: link escapes skills/ bundle: ${raw}`);
        continue;
      }
      if (!existsSync(resolved)) {
        issues.push(`${repoRel}: broken local link: ${raw}`);
      }
    }
  }
  return issues;
}

function checkActiveV2Roles(base) {
  const issues = [];
  const skillsDir = joinPath(base, 'skills');
  for (const script of ['quota-pick.js', 'dispatch.js']) {
    const full = joinPath(skillsDir, 'axstack/scripts', script);
    if (!existsSync(full)) continue;
    const src = readFileSync(full, 'utf8');
    for (const role of ACTIVE_V2_ROLES) {
      if (!src.includes(role)) issues.push(`skills/axstack/scripts/${script}: missing active v2 role ${role}`);
    }
  }
  const retiredRoleRe = new RegExp(`\\b(?:${RETIRED_V1_ROLES.join('|')})\\b`, 'g');
  for (const item of walkFiles(skillsDir)) {
    if (item.symlink || !item.rel.endsWith('.md')) continue;
    const repoRel = `skills/${item.rel}`;
    if (isVendored(repoRel)) continue;
    const topSkill = item.rel.split('/')[0];
    if (LEGACY_ROLE_EXEMPT_SKILLS.has(topSkill)) continue;
    const text = readFileSync(item.full, 'utf8');
    const retiredHits = [...new Set([...text.matchAll(retiredRoleRe)].map((m) => m[0]))];
    for (const hit of retiredHits) issues.push(`${repoRel}: retired v1 role ${hit}`);
    for (const m of text.matchAll(/--role\s+(axstack-[a-z0-9-]+)/g)) {
      if (!ACTIVE_V2_ROLE_SET.has(m[1])) issues.push(`${repoRel}: unknown --role ${m[1]}`);
    }
  }
  return issues;
}

function checkRemovedRefs(base) {
  const issues = [];
  const skillsDir = joinPath(base, 'skills');
  if (!existsSync(skillsDir)) return ['missing skills/ directory'];
  for (const skill of RETIRED_V1_SKILLS) {
    if (existsSync(joinPath(skillsDir, skill))) {
      issues.push(`skills/${skill}: retired v1 skill directory still exists`);
    }
  }
  for (const script of REMOVED_V1_SCRIPTS) {
    if (existsSync(joinPath(skillsDir, 'axstack/scripts', script))) {
      issues.push(`skills/axstack/scripts/${script}: removed v1 script still exists`);
    }
  }
  const nonRoleRetiredSkills = RETIRED_V1_SKILLS.filter((s) => s !== 'axstack-scout');
  const retiredSkillRe = new RegExp(`\\b(?:${nonRoleRetiredSkills.join('|')})\\b|skills\\/axstack-scout\\b|\\.\\.\\/axstack-scout\\b`, 'g');
  const removedScriptRe = new RegExp(`\\b(?:${REMOVED_V1_SCRIPTS.map((s) => s.replaceAll('.', '\\.')).join('|')})\\b`, 'g');
  const removedProtoRe = /\bAXSTACK-MSG\b|coordinator-runs\/|\brun-record\.md\b/g;

  for (const item of walkFiles(skillsDir)) {
    if (item.symlink || !item.rel.endsWith('.md')) continue;
    const repoRel = `skills/${item.rel}`;
    if (isVendored(repoRel)) continue;
    const text = readFileSync(item.full, 'utf8');
    for (const hit of new Set([...text.matchAll(retiredSkillRe)].map((m) => m[0]))) {
      issues.push(`${repoRel}: references retired v1 skill ${hit}`);
    }
    for (const hit of new Set([...text.matchAll(removedScriptRe)].map((m) => m[0]))) {
      issues.push(`${repoRel}: references removed v1 script ${hit}`);
    }
    for (const hit of new Set([...text.matchAll(removedProtoRe)].map((m) => m[0]))) {
      issues.push(`${repoRel}: references removed v1 protocol/doc ${hit}`);
    }
  }
  return issues;
}

// Match only the auditor seat, because other bindings in these files still need checking.
const auditHelium = new Map([
  ['skills/axstack/scripts/scope-audit.js', "  ['antigravity', 'gemini-helium', 'thought_level'],"],
  ['skills/axstack/scripts/ticket-check.js', 'Seats (each option medium): antigravity gemini-helium thought_level,'],
  ['skills/axstack-plan/SKILL.md', 'antigravity/gemini-helium (thought_level), claudeAgent/claude-sonnet-5-5'],
]);

function checkSafetyGates(base) {
  const issues = [];
  const activeRoots = ['skills', 'src', 'bin', 'profiles', 'tests', 'AGENTS.md', 'package.json'];
  const docPaths = existsSync(joinPath(base, 'README.md')) || existsSync(joinPath(base, 'docs'))
    ? publicDocPaths(base) : [];

  const scanActive = (rel) => {
    const full = joinPath(base, rel);
    if (!existsSync(full)) return;
    if (RETIRED_PATTERNS.runtime.test(rel)) issues.push(`${rel}: retired runtime in filename`);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      for (const name of readdirSync(full)) scanActive(`${rel}/${name}`);
      return;
    }
    if (isVendored(rel) && rel === 'skills/axstack/vendor/mermaid/mermaid.min.js') return;
    let text = readFileSync(full, 'utf8');
    if (isVendored(rel) && rel === 'skills/axstack-anatomy/examples/ripple-tank/build.mjs') {
      text = text.replace(RETIRED_PATTERNS.anatomyGeometry, 'motorHarness');
    }
    if (rel === 'src/instructions.js') text = text.replace(RETIRED_PATTERNS.legacyConstant, '');
    if (rel === 'tests/installer/instructions.test.js') {
      text = text.split('\n').filter((l) => !RETIRED_PATTERNS.installerFixtures.includes(l.trim())).join('\n');
    }
    if (rel === 'tests/workflows/skill-smoke.test.js') {
      text = text.replace(/^const RETIRED_PATTERNS = \{[\s\S]*?^\};/m, '');
    }
    if (RETIRED_PATTERNS.runtime.test(text)) issues.push(`${rel}: retired runtime reference`);
    if (rel.startsWith('skills/') && rel.endsWith('.md') && !isVendored(rel) && RETIRED_PATTERNS.predecessor.test(text)) {
      issues.push(`${rel}: retired predecessor reference`);
    }
  };
  for (const p of new Set([...activeRoots, ...docPaths])) scanActive(p);

  const skillsDir = joinPath(base, 'skills');
  for (const item of walkFiles(skillsDir)) {
    if (item.symlink) continue;
    const repoRel = `skills/${item.rel}`;
    if (isVendored(repoRel)) continue;
    let text = readFileSync(item.full, 'utf8');
    if (repoRel === 'skills/axstack-explain/SKILL.md') {
      text = text.replace(/^(Ideas: .*?)\[poteto\]\(https:\/\/github\.com\/poteto\/how\)(.*; guidance uses Axstack's own words\.)$/m, '$1$2');
    }
    if (repoRel === 'skills/axstack/references/perf-loop.md') {
      const credit = "Ideas paraphrased from pstack's perf-issue and hillclimb\n"
        + '[playbooks](https://github.com/cursor/plugins/blob/d0ef80d86795816da932a153458c5dbe192d294e/pstack/skills/poteto-mode/playbooks/) (MIT).';
      text = text.replace(credit, 'Pinned pstack credit (MIT).');
    }
    for (const forbidden of RETIRED_PATTERNS.forbiddenHostRefs) {
      if (text.includes(forbidden)) issues.push(`${repoRel}: forbidden local/upstream reference ${forbidden}`);
    }
    if (RETIRED_PATTERNS.readOnlySymlink.test(text)) {
      issues.push(`${repoRel}: K06 read-only symlink advice forbidden`);
    }
    const seat = auditHelium.get(repoRel);
    let geminiText = seat ? text.split('\n').filter((line) => line !== seat).join('\n') : text;
    if (repoRel === 'skills/voa/references/observations.md') {
      geminiText = geminiText.replaceAll('`.gemini/config/skills/axstack`', 'antigravity-skills-dir');
    }
    if (repoRel === 'skills/axstack/scripts/quota-pace.js') {
      geminiText = geminiText.replaceAll('/^(gemini-|neon)/i', 'neon-bucket-re');
    }
    // Mask only the rejection guard, because it identifies unsupported model names.
    if (repoRel === 'skills/axstack/scripts/model-binding.js') {
      geminiText = geminiText.replace(
        "if (typeof model === 'string' && model.startsWith('gemini-') && !modelFamily(model)) return null;",
        'reject-unknown-model',
      );
    }
    if ([
      'skills/axstack/scripts/quota-pick.js',
      'skills/axstack/workflows/bundles/axstack-dependabot-merge-v10.mjs',
      'skills/axstack/workflows/bundles/axstack-fleet-cleanup-v10.mjs',
      'skills/axstack/workflows/bundles/axstack-release-reinstall-v12.mjs',
    ].includes(repoRel)) {
      geminiText = geminiText.replace(
        /if \(\/\^gemini-\/i\.test\(target\?\.model\) && !family\)\s+throw Error\((['"])unknown Gemini model\1\);/,
        'reject-unknown-model',
      );
    }
    // The attribution check names vendors to detect self-identification, not to bind a model.
    if (repoRel === 'skills/axstack/scripts/council-evidence.js') {
      geminiText = geminiText.replace('(Claude|GPT|ChatGPT|Gemini|Codex|OpenAI|Anthropic|Google)', 'vendor-names');
    }
    if (RETIRED_PATTERNS.retiredGemini.test(geminiText)) {
      issues.push(`${repoRel}: unsupported Gemini model reference`);
    }
  }
  return issues;
}

const scratch = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/axstack-skill-smoke-`);
chmodSync(scratch, 0o700);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let counter = 0;
function makeRepo(files = {}) {
  const dir = `${scratch}/repo-${++counter}`;
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = `${dir}/${rel}`;
    mkdirSync(full.slice(0, full.lastIndexOf('/')), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

const VALID_REPO = {
  'AGENTS.md': '# Axstack\nT3 Code only.\n',
  'README.md': '# Axstack\n',
  'package.json': '{"name":"axstack"}\n',
  [VERIFY_SKILL_PATH]: '---\nname: verify-axstack\ndescription: Check Axstack changes.\n---\n',
  'skills/axstack/references/contracts.md': '# Contracts\nUse `axstack-owner` and `axstack-reviewer`.\n',
  'skills/axstack/scripts/quota-pick.js': '// axstack-owner axstack-driver axstack-author axstack-reviewer axstack-scout axstack-council axstack-verifier axstack-sweeper\n',
  'skills/axstack/scripts/dispatch.js': '// axstack-owner axstack-driver axstack-author axstack-reviewer axstack-scout axstack-council axstack-verifier axstack-sweeper\n',
  'skills/axstack/scripts/evidence-inspector.js': '// retained for live sandbox consumers\n',
  'skills/axstack-implement/SKILL.md': [
    '---',
    'name: axstack-implement',
    'description: When an approved task is ready to build, use axstack-implement.',
    '---',
    '# Implement',
    'Read [contracts](../axstack/references/contracts.md).',
    'Dispatch `--role axstack-author` and `--role axstack-reviewer`.',
    'Ignore code links: `[missing](../nope.md)`',
    '```md',
    '[also-missing](../nope2.md)',
    '```',
  ].join('\n'),
  'skills/axstack-anatomy/SKILL.md': [
    '---',
    'name: axstack-anatomy',
    'description: When asked for an anatomy figure, use axstack-anatomy.',
    '---',
    'Untouched skill may retain legacy role axstack-explainer-review and axstack-ui-verifier.',
  ].join('\n'),
  'skills/axstack-teach/SKILL.md': [
    '---',
    'name: axstack-teach',
    'description: When asked to tutor, use axstack-teach.',
    '---',
    'Untouched skill may retain legacy role axstack-explainer-review.',
  ].join('\n'),
};

test('fixture: frontmatter validator accepts valid skills and rejects broken, mismatched, or shared SKILL.md', () => {
  expect(checkFrontmatter(makeRepo(VALID_REPO))).toEqual([]);

  const badShared = makeRepo({ ...VALID_REPO, 'skills/axstack/SKILL.md': '---\nname: axstack\ndescription: bad\n---\n' });
  expect(checkFrontmatter(badShared).length).toBeGreaterThan(0);

  const missingFm = makeRepo({ ...VALID_REPO, 'skills/axstack-plan/SKILL.md': '# No frontmatter\n' });
  expect(checkFrontmatter(missingFm).length).toBeGreaterThan(0);

  const wrongName = makeRepo({
    ...VALID_REPO,
    'skills/axstack-plan/SKILL.md': '---\nname: wrong-name\ndescription: Valid desc.\n---\n',
  });
  expect(checkFrontmatter(wrongName).length).toBeGreaterThan(0);

  const missingDesc = makeRepo({
    ...VALID_REPO,
    'skills/axstack-plan/SKILL.md': '---\nname: axstack-plan\n---\n',
  });
  expect(checkFrontmatter(missingDesc).length).toBeGreaterThan(0);

  const linked = makeRepo(VALID_REPO);
  mkdirSync(`${linked}/skills/axstack-link`, { recursive: true });
  symlinkSync(`${linked}/skills/axstack-implement/SKILL.md`, `${linked}/skills/axstack-link/SKILL.md`);
  expect(checkFrontmatter(linked).length).toBeGreaterThan(0);
});

test.each([
  ['over 80 characters', `description: ${'x'.repeat(81)}`],
  ['missing', ''],
  ['blank', 'description:   '],
  ['comment only', 'description: # Describe the skill here'],
  ['quoted blank', 'description: " "'],
  ['duplicate', 'description: Check Axstack.\ndescription: Check the package.'],
  ['duplicate blank', 'description: Check Axstack.\ndescription:'],
  ['duplicate quoted key', 'description: Check Axstack.\n"description": Check the package.'],
  ['wrapped', 'description: Check Axstack\n  changes.'],
  ['on the next line', 'description:\n  Check Axstack.'],
  ['escaped newline', 'description: "Check\\nAxstack."'],
  ...['>', '|', '>2-', '|+2'].map((indicator) => [
    `block scalar ${indicator}`, `description: ${indicator}\n  Check Axstack.`,
  ]),
])('fixture: rejects a skill description that is %s', (_case, description) => {
  const path = 'skills/axstack-implement/SKILL.md';
  const repo = makeRepo({
    ...VALID_REPO,
    [path]: `---\nname: axstack-implement\n${description}\n---\n`,
  });
  const issues = checkFrontmatter(repo);
  expect(issues).toHaveLength(1);
  expect(issues[0]).toContain(path);
});

test('fixture: enforces the 80-character limit in the repo-local skill', () => {
  const repo = makeRepo({
    ...VALID_REPO,
    [VERIFY_SKILL_PATH]: `---\nname: verify-axstack\ndescription: ${'x'.repeat(80)}\n---\n`,
  });
  expect(checkFrontmatter(repo)).toEqual([]);
  const skill = joinPath(repo, VERIFY_SKILL_PATH);
  writeFileSync(skill, readFileSync(skill, 'utf8').replace('x'.repeat(80), 'x'.repeat(81)));
  const issues = checkFrontmatter(repo);
  expect(issues).toHaveLength(1);
  expect(issues[0]).toContain(VERIFY_SKILL_PATH);
});

test('fixture: requires the repo-local skill file', () => {
  const repo = makeRepo(VALID_REPO);
  rmSync(joinPath(repo, VERIFY_SKILL_PATH));
  const issues = checkFrontmatter(repo);
  expect(issues).toHaveLength(1);
  expect(issues[0]).toContain(VERIFY_SKILL_PATH);
});

test('fixture: local link validator resolves valid links, ignores code spans, and catches broken or escaping links', () => {
  expect(checkLocalLinks(makeRepo(VALID_REPO))).toEqual([]);

  const broken = makeRepo({
    ...VALID_REPO,
    'skills/axstack-implement/SKILL.md': `${VALID_REPO['skills/axstack-implement/SKILL.md']}\nSee [missing](../axstack/references/gone.md).\n`,
  });
  expect(checkLocalLinks(broken).length).toBeGreaterThan(0);

  const escaping = makeRepo({
    ...VALID_REPO,
    'skills/axstack-implement/SKILL.md': `${VALID_REPO['skills/axstack-implement/SKILL.md']}\nSee [escape](../../README.md).\n`,
  });
  expect(checkLocalLinks(escaping).length).toBeGreaterThan(0);
});

test('fixture: active v2 role validator catches retired v1 roles and unknown --role flags while exempting anatomy and teach', () => {
  expect(checkActiveV2Roles(makeRepo(VALID_REPO))).toEqual([]);

  const legacyRole = makeRepo({
    ...VALID_REPO,
    'skills/axstack-implement/SKILL.md': `${VALID_REPO['skills/axstack-implement/SKILL.md']}\nUse axstack-reviewer-primary.\n`,
  });
  expect(checkActiveV2Roles(legacyRole).length).toBeGreaterThan(0);

  const unknownRoleFlag = makeRepo({
    ...VALID_REPO,
    'skills/axstack-implement/SKILL.md': `${VALID_REPO['skills/axstack-implement/SKILL.md']}\nRun --role axstack-mystery.\n`,
  });
  expect(checkActiveV2Roles(unknownRoleFlag).length).toBeGreaterThan(0);
});

test('fixture: removed-refs validator catches retired v1 skills, removed scripts, and removed protocol markers while allowing retained scripts', () => {
  expect(checkRemovedRefs(makeRepo(VALID_REPO))).toEqual([]);

  const retiredDir = makeRepo({
    ...VALID_REPO,
    'skills/axstack-watch/SKILL.md': '---\nname: axstack-watch\ndescription: old\n---\n',
  });
  expect(checkRemovedRefs(retiredDir).length).toBeGreaterThan(0);

  const removedScript = makeRepo({
    ...VALID_REPO,
    'skills/axstack/scripts/fleet-route.js': '// obsolete\n',
  });
  expect(checkRemovedRefs(removedScript).length).toBeGreaterThan(0);

  const removedScriptRef = makeRepo({
    ...VALID_REPO,
    'skills/axstack-implement/SKILL.md': `${VALID_REPO['skills/axstack-implement/SKILL.md']}\nCall dispatch-plan.js.\n`,
  });
  expect(checkRemovedRefs(removedScriptRef).length).toBeGreaterThan(0);

  const removedProto = makeRepo({
    ...VALID_REPO,
    'skills/axstack/references/contracts.md': 'Use AXSTACK-MSG envelopes and run-record.md.\n',
  });
  expect(checkRemovedRefs(removedProto).length).toBeGreaterThan(0);
});

test('fixture: auditor declarations do not hide unsupported Gemini bindings', () => {
  for (const [path, seat] of auditHelium) {
    const scan = (text) => checkSafetyGates(makeRepo({ ...VALID_REPO, [path]: text }));
    expect(scan(seat)).toEqual([]);
    expect(scan(seat.replace('gemini-helium', 'gemini-4-helium'))).toHaveLength(1);
    expect(scan(`${seat}\nreviewer: gemini-4.1-neon`)).toHaveLength(1);
  }
});

test('fixture: safety gates catch retired runtime, predecessor, host paths, read-only symlinks, and retired Gemini IDs', () => {
  expect(checkSafetyGates(makeRepo(VALID_REPO))).toEqual([]);

  const runtimeWord = RETIRED_PATTERNS.runtime.source;
  const predecessorWord = RETIRED_PATTERNS.predecessor.source;
  const hostPath = RETIRED_PATTERNS.forbiddenHostRefs[0];

  const leakedRuntime = makeRepo({
    ...VALID_REPO,
    'skills/axstack/references/contracts.md': `Route through ${runtimeWord}.\n`,
  });
  expect(checkSafetyGates(leakedRuntime).length).toBeGreaterThan(0);

  const leakedPredecessor = makeRepo({
    ...VALID_REPO,
    'skills/axstack/references/contracts.md': `Use ${predecessorWord}.\n`,
  });
  expect(checkSafetyGates(leakedPredecessor).length).toBeGreaterThan(0);

  const leakedHost = makeRepo({
    ...VALID_REPO,
    'skills/axstack/references/contracts.md': `Read ${hostPath}alice/repo.\n`,
  });
  expect(checkSafetyGates(leakedHost).length).toBeGreaterThan(0);

  const leakedSymlink = makeRepo({
    ...VALID_REPO,
    'skills/axstack/references/contracts.md': 'Expose host node_modules via a read-only symlink.\n',
  });
  expect(checkSafetyGates(leakedSymlink).length).toBeGreaterThan(0);

  const script = 'skills/axstack/scripts/quota-spend.js';
  const scan = (text) => checkSafetyGates(makeRepo({ ...VALID_REPO, [script]: text }));
  for (const id of ['gemini-helium', 'gemini-helium-high']) {
    expect(scan(id)).toEqual([]);
  }
  for (const text of ['gemini-4-helium', "m.startsWith('gemini-')"]) {
    expect(scan(text)).toEqual([`${script}: unsupported Gemini model reference`]);
  }
  const leakedGemini = makeRepo({
    ...VALID_REPO,
    'skills/axstack/references/contracts.md': 'Dispatch gemini-4.1-neon.\n',
  });
  expect(checkSafetyGates(leakedGemini).length).toBeGreaterThan(0);
});

test('fixture: only quota sources may reject unknown Gemini models without flagging the guard', () => {
  const script = 'skills/axstack/scripts/quota-pick.js';
  const bundle = 'skills/axstack/workflows/bundles/axstack-fleet-cleanup-v10.mjs';
  const other = 'skills/axstack/workflows/bundles/other.mjs';
  const guard = "if (/^gemini-/i.test(target?.model) && !family) throw Error('unknown Gemini model');";
  const bundled = guard.replace(' throw', '\n    throw').replaceAll("'", '"');
  const scan = (path, text) => checkSafetyGates(makeRepo({ ...VALID_REPO, [path]: text }));
  const binding = 'skills/axstack/scripts/model-binding.js';
  const reject = "if (typeof model === 'string' && model.startsWith('gemini-') && !modelFamily(model)) return null;";
  expect(scan(binding, reject)).toEqual([]);
  expect(scan(other, reject)).toHaveLength(1);
  expect(scan(binding, "model.startsWith('gemini-')")).toHaveLength(1);
  expect(scan(script, '/^gemini-/i.test(target?.model)')).toHaveLength(1);
  for (const [path, text] of [[script, guard], [bundle, bundled]]) {
    expect(scan(path, text)).toEqual([]);
    for (const id of ['gemini-4-helium', 'gemini-4.1-neon']) {
      expect(scan(path, `${text}\nconst model = '${id}';`)).toEqual([`${path}: unsupported Gemini model reference`]);
    }
  }
  expect(scan(other, bundled)).toEqual([`${other}: unsupported Gemini model reference`]);
});

test('repository: skill frontmatter is valid for shipped skills and verify-axstack', () => {
  expect(checkFrontmatter(root)).toEqual([]);
});

test('repository: local relative links resolve inside skills/', () => {
  expect(checkLocalLinks(root)).toEqual([]);
});

test('repository: active skill prose uses only active v2 roles', () => {
  expect(checkActiveV2Roles(root)).toEqual([]);
});

test('repository: retired v1 skills, removed scripts, and removed protocol refs are absent', () => {
  expect(checkRemovedRefs(root)).toEqual([]);
});

test('repository: safety gates hold across active paths', () => {
  expect(checkSafetyGates(root)).toEqual([]);
});
