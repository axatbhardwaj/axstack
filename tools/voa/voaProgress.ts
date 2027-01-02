export type Checkpoint = {
  id: string;
  title: string;
  done: boolean;
  children: Checkpoint[];
  baseline: number;
  issue?: string;
  thread?: { environmentId: string; threadId: string };
  status?: string;
  url?: string;
  owner?: string;
  area?: string;
  mine?: boolean;
};

export type Slice = {
  id: string;
  project: string;
  title: string;
  checkpoints: Checkpoint[];
  baseline: number;
};

function fractionFor(point: Checkpoint): number {
  if (!point.children.length) return point.done ? 1 : 0;
  return point.children.reduce((sum, child) => sum + fractionFor(child), 0) / point.children.length;
}

export function summarize(points: Checkpoint[], baseline: number) {
  const parts = points.map(fractionFor);
  const total = points.length;
  return {
    parts,
    total,
    done: parts.filter((value) => value === 1).length,
    fraction: total ? parts.reduce((sum, value) => sum + value, 0) / total : null,
    delta: total - baseline,
    unplanned: baseline === 0,
  };
}

export function percent(fraction: number) {
  return fraction === 1 ? 100 : Math.min(99, Math.round(fraction * 100));
}

// Scope membership belongs to a top-level ticket. Splitting it into steps
// changes its completion fraction without changing its share of the work.
export function scopeViews(slice: Slice) {
  const all = slice.checkpoints;
  if (!all.some((point) => point.area)) return [];
  const mine = all.filter((point) => point.mine === true);
  const core = all.filter((point) => point.area === "Wallet Core");
  return [
    { kind: "mine" as const, points: mine, baseline: mine.length },
    { kind: "core" as const, points: core, baseline: core.length },
    { kind: "all" as const, points: all, baseline: slice.baseline },
  ];
}
