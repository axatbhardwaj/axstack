import {
  percent,
  scopeViews,
  summarize,
  type Slice,
} from "./voaProgress.ts";
export function scopeLine(slice: Slice) {
  const names = { mine: "Mine", core: "Wallet Core", all: "End to end" };
  return scopeViews(slice)
    .map(({ kind, points, baseline }) => {
      const { done, total, fraction } = summarize(points, baseline);
      return (
        names[kind] +
        (fraction === null ? " —" : " " + done + "/" + total + " (" + percent(fraction) + "%)")
      );
    })
    .join(" · ");
}
