import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const renderer = new URL('./vendor/pele.mjs', import.meta.url);
export async function loadRenderer() {
  const bytes = await readFile(renderer);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== '37bea5005aa6d2dde929032ced5d2958cf642667cbc1fe675f9dfacf4ba15a51') {
    throw new Error('hash mismatch for Pele 1.13.0');
  }
  // Import the same bytes we verified, even if the file changes.
  return import('data:text/javascript;base64,' + bytes.toString('base64'));
}
