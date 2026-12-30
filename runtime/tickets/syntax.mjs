import { Marked } from './vendor/marked.mjs';
import { characterEntities } from './vendor/character-entities.mjs';
import colors from './vendor/color-name.cjs';

// Only visible text can explain a diagram. Keep inline tags until code
// and pre contents have been removed. Block HTML contributes nothing.
const omit = () => '';
const markdown = new Marked({
  renderer: {
    code: omit,
    codespan: omit,
    heading: omit,
    image: omit,
    checkbox: omit,
    html: (token) => (token.block ? '' : token.text),
    text(token) {
      return token.tokens ? this.parser.parseInline(token.tokens) : token.text;
    },
  },
});

function entity(raw, name) {
  if (name[0] !== '#') return Object.hasOwn(characterEntities, name) ? characterEntities[name] : raw;
  const point = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return point <= 0x10ffff ? String.fromCodePoint(point) : '\ufffd';
}

export function hasProse(source) {
  // Marked expects whitespace after a checkbox. An empty checked item
  // otherwise leaks its "x" into the explanation.
  const body = source.replace(/^( *(?:> *)*(?:[-*+]|\d+[.)]) +)\[[xX]\][ \t]*$/gm, '$1[ ]');
  const text = markdown
    .parse(body)
    .replace(/&(#(?:[xX][\da-fA-F]{1,6}|\d{1,7})|[a-zA-Z][\da-zA-Z]+);/g, entity)
    .replace(/<(code|pre)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]*>/g, '');
  return /[\p{L}\p{N}]/u.test(text);
}

const clamp = (x) => Math.max(0, Math.min(1, x));
const byte = (x) => Math.round(255 * clamp(x));
const number = /^[+-]?(?:\d*\.)?\d+(?:[eE][+-]?\d+)?%?$/;
const percent = (value) => Number(value.slice(0, -1)) / 100;
const channel = (value) => (value.endsWith('%') ? percent(value) : Number(value) / 255);

function functionalColor(value) {
  // checkStyle splits declarations at commas, so only space syntax reaches here.
  const match = /^(rgba?|hsla?|hwb)\(\s*([^/()]+?)(?:\s*\/\s*([^\s()]+))?\s*\)$/i.exec(value);
  if (!match) return;
  const [, fn, args, alpha] = match;
  const parts = args.split(/\s+/);
  if (parts.length !== 3 || (alpha && !number.test(alpha))) return;
  if (/^rgb/i.test(fn)) return parts.every((v) => number.test(v)) ? parts.map((v) => byte(channel(v))) : undefined;
  const [angle, first, second] = parts;
  const unit = /(?:deg|grad|rad|turn)$/i.exec(angle)?.[0].toLowerCase() ?? '';
  const hue = angle.slice(0, angle.length - unit.length);
  if (!number.test(hue) || hue.endsWith('%') || ![first, second].every((v) => number.test(v) && v.endsWith('%')))
    return;
  const degrees = Number(hue) * ({ deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 }[unit] ?? 1);
  const x = clamp(percent(first)),
    y = clamp(percent(second));
  const hwb = /^hwb$/i.test(fn);
  if (hwb && x + y >= 1) return Array(3).fill(byte(x / (x + y)));
  const chroma = hwb ? 1 - x - y : x * (1 - Math.abs(2 * y - 1));
  const low = hwb ? x : y - chroma / 2;
  return [0, 4, 2].map((shift) => {
    const sector = (((degrees / 60 + shift) % 6) + 6) % 6;
    return byte(low + chroma * clamp(Math.abs(sector - 3) - 1));
  });
}

export function strokeColor(source) {
  // Bun reads the first CSS colour token, including before !important.
  const value = /^#?[a-zA-Z0-9_-]+(?=$|[! \t])/.exec(source)?.[0] ?? source;
  let channels;
  if (Object.hasOwn(colors, value)) channels = colors[value];
  else if (value === 'transparent') channels = [0, 0, 0];
  else if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) {
    const hex = value.length <= 5 ? value.slice(1).replace(/./g, '$&$&') : value.slice(1);
    channels = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  } else channels = functionalColor(value);
  if (!channels?.every(Number.isFinite)) return;
  const [r, g, b] = channels;
  return { r, g, b };
}
