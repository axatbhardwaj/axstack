export function normalize(raw: any) {
  const seats = new Map();
  for (const entry of raw) {
    try {
      const v =
        typeof entry.reply === "string"
          ? JSON.parse(
              entry.reply
                .trim()
                .replace(/^\x60{3}(?:json)?\s*/i, "")
                .replace(/\s*\x60{3}$/, ""),
            )
          : entry.reply;
      const strings = (a: any) => Array.isArray(a) && a.every((x) => typeof x === "string");
      if (
        typeof v?.note !== "string" ||
        !strings(v.focus) ||
        !Array.isArray(v.matches) ||
        !v.matches.every((m: any) => typeof m?.goal === "string" && strings(m.ids))
      )
        continue;
      seats.set(entry.name, { name: entry.name, note: v.note, focus: v.focus, matches: v.matches });
    } catch {}
  }
  return [...seats.values()];
}
