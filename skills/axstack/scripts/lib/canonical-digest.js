/** SHA-256 of JSON with object keys sorted at every level. */
export const canonicalDigest = value => new Bun.CryptoHasher('sha256').update(JSON.stringify(value, (_, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
    : item)).digest('hex');
