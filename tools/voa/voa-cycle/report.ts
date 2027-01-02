import { dependencyState, observe, reconcile } from "./cycle.ts";
export function prepare(f: any, previous: any, at: number) {
  const { plan, issues, cycle, gaps } = f;
  const prior = previous?.key === plan.key && previous.cycle === cycle ? previous : null;
  const weekly = prior?.reconciled !== true;
  const full =
    weekly ||
    prior.seats.length < 2 ||
    plan.goals.some((g: any) => !prior.goals.some((p: any) => p.id === g.id));
  const observed = observe(issues, previous, at);
  const states: Record<string, string> = {};
  const current = new Set(f.facts.map((r: string[]) => r[0]));
  const active = new Set<string>(
    prior?.goals.flatMap((g: any) => g.tickets.map((t: any) => t.id)) || [],
  );
  const changes = [],
    watch = [];
  const state = dependencyState(issues);
  const open = (d: any) =>
    !["completed", "canceled", "duplicate", undefined].includes(state(d)?.statusType);
  for (const t of issues) {
    const sig = JSON.stringify([
      t.status,
      t.assignee,
      t.title,
      t.relations?.blockedBy?.map((d: any) => d.id).sort(),
    ]);
    states[t.id] = sig;
    if (!weekly && current.has(t.id) && prior.states[t.id] !== sig) changes.push(t.id);
    if (observed.tracks[t.id])
      watch.push([
        t.id,
        t.title,
        t.status,
        t.assignee,
        Math.floor((at - observed.tracks[t.id]!.since) / 3600000),
        (t.relations?.blockedBy || []).filter(open).map((d: any) => d.id),
      ]);
  }
  const selected = f.facts.filter(
    ([id]: string[]) => full || active.has(id!) || changes.includes(id),
  );
  const facts = selected.map(([id, owner, project, title, scope]: string[]) => [
    id,
    owner.split("@")[0],
    project,
    title,
    scope,
    JSON.parse(states[id])[0],
  ]);
  const packet = {
    from: plan.start,
    to: plan.end,
    cycle,
    objectives: plan.goals,
    changes,
    watch,
    tickets: facts,
  };
  return {
    weekly,
    packet,
    base: { ...plan, ...observed, states, cycle, gaps, weekly, prior: weekly ? [] : prior.goals },
  };
}
export function finish(f: any, base: any, votes: any[], exclusions: Record<string, string[]> = {}) {
  const { prior, weekly, ...report } = base;
  const ids = new Set(f.facts.map((r: string[]) => r[0]));
  const valid = f.issues.filter((t: any) => ids.has(t.id));
  const goals = reconcile(base.goals, valid, votes);
  for (const g of goals) {
    const previous = prior.find((p: any) => p.id === g.id);
    if (!previous) continue;
    // Retain weekly matches across partial sweeps. Flag disagreement for a human.
    for (const ticket of previous.tickets) {
      if (g.tickets.some((t) => t.id === ticket.id)) continue;
      const t = valid.find((i: any) => i.id === ticket.id);
      g.review = true;
      if (t)
        g.tickets.push({
          id: t.id,
          title: t.title,
          owner: t.assignee || "Unassigned",
          status: t.status,
          done: t.statusType === "completed",
        });
      else report.gaps.push("Previous match outside current scope · " + ticket.id);
    }
  }
  for (const g of goals) {
    const omit = new Set(exclusions[g.id] || []);
    g.tickets = g.tickets.filter((t) => !omit.has(t.id));
    if (!g.tickets.length) g.review = true;
  }
  return {
    ...report,
    reconciled: weekly === false || new Set(votes.map((v) => v.name)).size >= 2,
    goals,
    seats: votes.map((v) => v.name),
    assessments: votes.map((v) => ({
      model: v.name,
      note: v.note.slice(0, 320),
      ids: [...new Set(v.focus.filter((id: string) => ids.has(id)))].slice(0, 4),
    })),
  };
}
