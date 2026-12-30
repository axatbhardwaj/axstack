import {
  percent,
  scopeViews,
  summarize,
  type Slice,
} from "./voaProgress.ts";
export function scopeLine(slice: Slice) {
  return scopeViews(slice)
    .map(({ label, points, baseline }) => {
      const { done, total, fraction } = summarize(points, baseline);
      return (
        label +
        (fraction === null ? " —" : " " + done + "/" + total + " (" + percent(fraction) + "%)")
      );
    })
    .join(" · ");
}
