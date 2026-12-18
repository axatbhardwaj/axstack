// Inert scaffold for the shared strict-input module: every export accepts its input
// unchanged so the strict-input tests can go red against unchecked behaviour.

export const decodeUtf8 = (bytes) => new TextDecoder().decode(bytes);
export const readStrictJson = (_path, _options) => ({ value: null });
export const ticketId = (s) => s;
export const repoSlug = (s) => s;
export const branchName = (s) => s;
export const githubPrUrl = (s) => ({ repo: null, pr: s });
export const printable = (s) => s;
