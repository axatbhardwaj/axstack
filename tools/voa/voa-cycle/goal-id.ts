// The ledger, prior weekly matches and exclusions share the original base-36
// goal keys. Keep the seed-zero Wyhash variant used when those keys were made.
const k0 = 0xa0761d6478bd642fn;
const k1 = 0xe7037ed1a0b428dbn;
const k2 = 0x8ebc6af09c88c6e3n;
const k3 = 0x589965cc75374cc3n;
const low = (n: bigint) => BigInt.asUintN(64, n);
function mix(x: bigint, y: bigint) {
  const product = x * y;
  return low(product) ^ (product >> 64n);
}

export function goalId(parts: string[]) {
  const data = Buffer.from(JSON.stringify(parts));
  const size = data.length;
  const word = (offset: number) => data.readBigUInt64LE(offset);
  let seed = mix(k0, k1);
  let a = 0n, b = 0n;
  if (size <= 3) {
    // The shortest possible input is "[]".
    a = BigInt((data[0] << 16) | (data[size >> 1] << 8) | data[size - 1]);
  } else if (size <= 16) {
    const delta = (size >> 3) << 2;
    const pair = (i: number, j: number) =>
      (BigInt(data.readUInt32LE(i)) << 32n) | BigInt(data.readUInt32LE(j));
    a = pair(0, delta);
    b = pair(size - 4, size - 4 - delta);
  } else {
    let i = 0;
    if (size > 48) {
      let second = seed, third = seed;
      for (; i + 48 < size; i += 48) {
        seed = mix(word(i) ^ k1, word(i + 8) ^ seed);
        second = mix(word(i + 16) ^ k2, word(i + 24) ^ second);
        third = mix(word(i + 32) ^ k3, word(i + 40) ^ third);
      }
      seed ^= second ^ third;
    }
    for (; i + 16 < size; i += 16) seed = mix(word(i) ^ k1, word(i + 8) ^ seed);
    a = word(size - 16);
    b = word(size - 8);
  }
  const product = (a ^ k1) * (b ^ seed);
  return mix(low(product) ^ k0 ^ BigInt(size), (product >> 64n) ^ k1).toString(36);
}
