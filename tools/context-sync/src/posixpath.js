function normalizeSegments(parts, { allowAboveRoot }) {
  const out = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
      else if (allowAboveRoot) out.push('..');
    } else {
      out.push(part);
    }
  }
  return out;
}

export function normalize(p) {
  if (typeof p !== 'string') throw new TypeError('path must be a string');
  if (p === '') return '.';
  const absolute = p.startsWith('/');
  const trailing = p.length > 1 && p.endsWith('/');
  const segs = normalizeSegments(p.split('/'), { allowAboveRoot: !absolute });
  let result = (absolute ? '/' : '') + segs.join('/');
  if (result === '') result = absolute ? '/' : '.';
  else if (trailing && result !== '/') result += '/';
  return result;
}
