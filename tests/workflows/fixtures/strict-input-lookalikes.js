// Shared look-alike vectors for strict-input grammars. Each caller test sweeps its own
// grammar: applyLookalike(vector, validValue) must be rejected (null).
// Each entry has a name and exactly one of:
//   suffix  - appended to the value;
//   prefix  - prepended to the value;
//   replace - substituted for the first character (code point) of the value.
// Strings are written as escapes so that this file stays plain ASCII.
// ASCII case variants of a valid value are often valid too (ABC-1 and abc-1 are distinct ids),
// so they live in each grammar's own tests; the generic case vectors here are Unicode
// characters whose case mapping lands on ASCII.

const v = (name, how, text) => Object.freeze({ name, [how]: text });

export const LOOKALIKES = Object.freeze([
  // Zero-width and format characters.
  v('zero-width space', 'suffix', '\u200b'),
  v('zero-width space first', 'prefix', '\u200b'),
  v('zero-width non-joiner', 'suffix', '\u200c'),
  v('zero-width joiner', 'suffix', '\u200d'),
  v('word joiner', 'suffix', '\u2060'),
  v('soft hyphen', 'suffix', '\u00ad'),
  v('left-to-right mark', 'suffix', '\u200e'),
  v('right-to-left mark', 'prefix', '\u200f'),
  v('right-to-left override', 'prefix', '\u202e'),
  v('first strong isolate', 'suffix', '\u2068'),
  v('arabic letter mark', 'suffix', '\u061c'),
  v('mongolian vowel separator', 'suffix', '\u180e'),
  v('tag latin small a', 'suffix', '\u{e0061}'),
  v('null byte', 'suffix', '\u0000'),
  v('line feed', 'suffix', '\n'),
  v('carriage return', 'suffix', '\r'),
  v('tab first', 'prefix', '\t'),
  v('space', 'suffix', ' '),
  v('space first', 'prefix', ' '),
  v('delete', 'suffix', '\u007f'),
  v('next line', 'suffix', '\u0085'),
  // Variation selectors and combining marks.
  v('variation selector 16', 'suffix', '\ufe0f'),
  v('variation selector 1', 'suffix', '\ufe00'),
  v('variation selector 17', 'suffix', '\u{e0100}'),
  v('combining acute accent', 'suffix', '\u0301'),
  v('combining long solidus overlay', 'suffix', '\u0338'),
  v('combining grapheme joiner', 'suffix', '\u034f'),
  v('combining enclosing circle', 'suffix', '\u20dd'),
  // BOM and non-breaking spaces.
  v('byte order mark', 'prefix', '\ufeff'),
  v('byte order mark last', 'suffix', '\ufeff'),
  v('no-break space', 'suffix', '\u00a0'),
  v('narrow no-break space', 'suffix', '\u202f'),
  v('figure space', 'suffix', '\u2007'),
  v('ideographic space', 'prefix', '\u3000'),
  // Full-width and Cyrillic homoglyphs.
  v('full-width small a', 'replace', '\uff41'),
  v('full-width capital a', 'replace', '\uff21'),
  v('full-width digit zero', 'replace', '\uff10'),
  v('full-width solidus', 'suffix', '\uff0f'),
  v('full-width full stop', 'suffix', '\uff0e'),
  v('cyrillic small a', 'replace', '\u0430'),
  v('cyrillic small o', 'replace', '\u043e'),
  v('cyrillic capital a', 'replace', '\u0410'),
  v('greek small omicron', 'replace', '\u03bf'),
  v('mathematical bold small a', 'replace', '\u{1d41a}'),
  v('one dot leader', 'suffix', '\u2024'),
  v('fraction slash', 'suffix', '\u2044'),
  // The replacement character and lone surrogates.
  v('replacement character', 'suffix', '\ufffd'),
  v('replacement character first', 'replace', '\ufffd'),
  v('lone high surrogate', 'suffix', '\ud800'),
  v('lone low surrogate', 'suffix', '\udc00'),
  v('lone high surrogate first', 'replace', '\udbff'),
  // Percent-escapes and case variants.
  v('percent-escaped small a', 'replace', '%61'),
  v('percent-escaped null', 'suffix', '%00'),
  v('percent-escaped full stop', 'suffix', '%2e'),
  v('percent-escaped solidus', 'suffix', '%2F'),
  v('kelvin sign', 'replace', '\u212a'),
  v('long s', 'replace', '\u017f'),
  v('dotless small i', 'replace', '\u0131'),
  v('dotted capital i', 'replace', '\u0130'),
]);

export function applyLookalike(vector, value) {
  if ('suffix' in vector) return value + vector.suffix;
  if ('prefix' in vector) return vector.prefix + value;
  const [first] = value;
  return vector.replace + value.slice(first.length);
}
