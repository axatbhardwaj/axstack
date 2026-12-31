// Scans text that JSON.parse accepted, because JSON.parse keeps the last duplicate.
export function duplicateKeys(text) {
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const top = stack.at(-1);
    if (text[i] === '"') {
      let end = i + 1;
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      if (top?.keys && top.expectKey) {
        const key = JSON.parse(text.slice(i, end + 1));
        if (top.keys.has(key)) return true;
        top.keys.add(key);
        top.expectKey = false;
      }
      i = end;
    } else if (text[i] === '{') stack.push({ keys: new Set(), expectKey: true });
    else if (text[i] === '[') stack.push({ keys: null });
    else if (text[i] === '}' || text[i] === ']') stack.pop();
    else if (text[i] === ',' && top?.keys) top.expectKey = true;
  }
  return false;
}
