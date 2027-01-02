export function resolveThreadUrl(raw, environments, preset = "axat-vps") {
  const match = /^t3-thread:\/\/v2\/([a-f0-9-]+)\/([^/?#]+)(?:[?#].*)?$/i.exec(raw);
  if (!match) return null;
  const [, targetId, encodedThread] = match;
  const target = Object.hasOwn(environments, targetId) ? environments[targetId] : null;
  if (!target) return null;
  let thread;
  try {
    thread = decodeURIComponent(encodedThread);
  } catch {
    return null;
  }
  if (thread === "." || thread === ".." || /[\u0000-\u001f]/.test(thread)) return null;
  const [hubId, hub] = Object.entries(environments).find(([, env]) => env.host === preset) ?? [];
  const threadPath = encodeURIComponent(thread);
  if (preset === "direct" || hubId === targetId) return `${target.base}/${targetId}/${threadPath}`;
  if (!hub || !hubId) return null;
  return `${hub.base}/linked/${hubId}/${targetId}/${threadPath}?connect=true`;
}
