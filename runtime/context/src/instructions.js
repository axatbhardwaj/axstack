import { requireSafe } from './context-files.js';
import { hashContent } from './manifest.js';

const retiredV4 = '5f39182bbf5bf4e7317ee9443ea087666600e7fe4a8eb966b3b97674770b15cb';

// Check the complete live file, since a block at the end of a prefix is not trailing.
export function stripRetiredRouting(text) {
  const routing = locateInstructionBlock(text);
  if (!routing) return text;
  const { start, end, block } = routing;
  const tail = text.slice(end);
  const prefix = text.slice(0, start);
  requireSafe((tail === '' || tail === '\n') && prefix.endsWith('\n\n') &&
    hashContent(block) === retiredV4);
  return prefix.slice(0, -1);
}

export function locateInstructionBlock(text) {
  const begins = [...text.matchAll(/<!--\s*axstack:begin\b[^>]*-->/g)];
  const ends = [...text.matchAll(/<!--\s*axstack:end\s*-->/g)];
  if (begins.length === 0 && ends.length === 0) return null;
  if (begins.length !== 1 || ends.length !== 1) {
    throw new Error('invalid Axstack instruction markers: duplicate or incomplete marker');
  }
  if (!/^<!-- axstack:begin v\d+ -->$/.test(begins[0][0])) {
    throw new Error('invalid Axstack instruction begin marker');
  }
  const start = begins[0].index;
  const end = ends[0].index + ends[0][0].length;
  if (begins[0].index >= ends[0].index) {
    throw new Error('invalid Axstack instruction markers: nested or reversed marker');
  }
  const body = text.slice(start, end);
  if (/<!--\s*axstack:(?:begin|end)\b/.test(body.slice(begins[0][0].length, -ends[0][0].length))) {
    throw new Error('invalid Axstack instruction markers: nested marker');
  }
  return { start, end, block: body };
}
