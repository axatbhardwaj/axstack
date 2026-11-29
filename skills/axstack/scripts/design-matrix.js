import { resolveAncestry } from './design-matrix-ancestry.js';
import { classifyMatrix } from './design-matrix-classify.js';
import { isId, parseMatrices } from './design-matrix-parse.js';

const helperVersion = '1.0.0';
const help = `Usage: bun skills/axstack/scripts/design-matrix.js --input <markdown-path>
  --input <markdown-path>  Read axstack-matrix blocks from a local Markdown file.
  --help                  Show this help.
Read-only. Prints JSON facts to stdout and invocation or read errors to stderr.
Exit: 0 complete facts (including failed criteria) or n/a, 2 incomplete, 1 invocation or read error.`;

function checkDocument(bytes) {
  const blocks = parseMatrices(bytes);
  const issues = resolveAncestry(blocks);
  /** @type {{id: string, status: string, split?: string, fr?: string, dp?: string, evidence: Record<string, unknown>}[]} */
  const terms = [{
    id: 'applicability',
    status: blocks.length ? 'pass' : 'n/a',
    evidence: { blocks: blocks.length },
  }];
  for (const block of blocks) {
    const { line, matrix } = block;
    const identity = isId(matrix?.split) ? { split: matrix.split } : {};
    const issue = issues.get(block);
    if (issue) {
      const { fr, dp, ...evidence } = issue;
      terms.push({
        id: 'format', status: 'fail', ...identity,
        ...(fr !== undefined && { fr }),
        ...(dp !== undefined && { dp }),
        evidence: { line, ...evidence },
      });
      terms.push({
        id: 'classification', status: 'unknown', ...identity,
        evidence: { line, value: 'unknown', reason: issue.reason },
      });
      continue;
    }
    terms.push({ id: 'format', status: 'pass', ...identity, evidence: { line, parent: matrix.parent } });
    const { pairing, classification, claim } = classifyMatrix(matrix);
    for (const fact of pairing) terms.push({ id: 'pairing', ...identity, ...fact });
    terms.push({ id: 'classification', ...identity, ...classification }, { id: 'claim', ...identity, ...claim });
  }
  return {
    version: 1,
    documentSha256: new Bun.CryptoHasher('sha256').update(bytes).digest('hex'),
    helperVersion,
    terms,
  };
}

async function main(args) {
  const [flag, path] = args;
  if (args.length === 1 && flag === '--help') {
    console.log(help);
    return 0;
  }
  if (args.length !== 2 || flag !== '--input' || !path || path.startsWith('--')) {
    console.error(help);
    return 1;
  }
  let bytes;
  try {
    bytes = await Bun.file(path).bytes();
  } catch (error) {
    console.error(`Cannot read input: ${error.message}`);
    return 1;
  }
  const report = checkDocument(bytes);
  console.log(JSON.stringify(report));
  return report.terms.some(({ status }) => status === 'unknown') ? 2 : 0;
}

process.exitCode = await main(process.argv.slice(2));
