const basicString = String.raw`"(?:\\[^\r\n]|[^"\\\r\n])*"`;
const literalString = String.raw`'[^'\r\n]*'`;
const key = String.raw`(?:[\w-]+|${basicString}|${literalString})`;
const dottedKey = String.raw`[ \t]*${key}(?:[ \t]*\.[ \t]*${key})*[ \t]*`;
const header = new RegExp(
  String.raw`\[(?:\[${dottedKey}\]|${dottedKey})\][ \t]*(?:#[^\r\n]*)?(?=\r?\n|$)`, 'y',
);

// Match complete strings and comments before brackets so their contents cannot affect depth.
const tokens = new RegExp([
  String.raw`"""(?:\\[\s\S]|[^"\\]|"{1,2}(?!"))*"{3,5}`,
  `'''(?:[^']|'{1,2}(?!'))*'{3,5}`,
  basicString,
  literalString,
  String.raw`#[^\r\n]*`,
  String.raw`(?<lineStart>^[^\S\r\n]*\[)`,
  String.raw`(?<bracket>[\[\]])`,
].join('|'), 'gm');

/** @param {string} text */
export function parseTomlStrict(text) {
  let depth = 0;
  for (const { index, groups: { lineStart, bracket } } of text.matchAll(tokens)) {
    if (lineStart && depth === 0) {
      // Bun 1.3.14 can accept a table header truncated at EOF.
      header.lastIndex = index + lineStart.length - 1;
      if (!header.test(text)) {
        const line = text.slice(0, index).split('\n').length;
        throw new SyntaxError(`Invalid TOML table header on line ${line}`);
      }
    }
    if (lineStart || bracket === '[') depth++;
    if (bracket === ']') depth--;
  }
  return Bun.TOML.parse(text);
}
