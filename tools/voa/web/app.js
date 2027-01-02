import { resolveThreadUrl } from "./threads.js";

const byId = (id) => document.getElementById(id);
const view = byId("view");
const query = byId("query");
const route = byId("route");
const dialog = byId("owner-dialog");
const nav = [...document.querySelectorAll("nav [data-view]")];
const dateFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const clock = (at) => at ? dateFormat.format(new Date(at)) + " IST" : "Unknown";
const views = {
  needs: "Needs You & Holds", week: "Weekly Cycle", owners: "Captains & Yonkos",
  feeds: "Feeds & Calendar", health: "Quota & Health",
};
const sources = { snapshot: "VOA snapshot", week: "Weekly cycle", sweep: "VOA sweep", owners: "Owner handoffs" };
const feedNames = ["Calendar", "Linear", "Teams", "Notion"];
const state = {
  page: "needs", filter: "all", ownerFilters: new Set(), activeOwner: null,
  dashboard: null, live: null, errors: {}, pending: false, lastRequest: 0,
};

function element(tag, className = "", ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

const paragraph = (text, className = "") => element("p", className, text);
const meta = (...items) => element("div", "row-meta", ...items.filter(Boolean).map((text) => element("span", "", text)));
const empty = (text) => paragraph(text, "empty");
const matches = (...parts) => {
  const term = query.value.trim().toLowerCase();
  return !term || parts.some((part) => String(part ?? "").toLowerCase().includes(term));
};

function section(title, content, count = null) {
  return element("section", "panel", element("header", "panel-head",
    element("h2", "", title), count === null ? null : element("span", "meta count", String(count)),
  ), content);
}

function list(items, render, emptyText, preview = 0) {
  const rows = (items) => element("ul", "list", ...items.map((item) => element("li", "row", render(item))));
  if (!items.length) return empty(emptyText);
  if (!preview || query.value.trim() || items.length <= preview) return rows(items);
  const more = items.slice(preview);
  return element("div", "", rows(items.slice(0, preview)),
    element("details", "more", element("summary", "", `Show ${more.length} more`), rows(more)));
}

function metaTime(at) {
  if (!at) return element("span", "meta", "Unknown");
  const time = element("time", "meta", clock(at));
  time.dateTime = new Date(at).toISOString();
  return time;
}

function saved(key, value) {
  try {
    if (value !== undefined) localStorage.setItem("voa." + key, value);
    return localStorage.getItem("voa." + key);
  } catch {
    return null;
  }
}

let toastTimer;
function notify(message) {
  const toast = byId("copy-status");
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 2500);
}

function copyButton(raw, small = false) {
  const copy = element("button", small ? "copy tiny-copy" : "copy", element("span", "copy-icon"));
  copy.type = "button";
  copy.title = "Copy raw T3 link";
  copy.setAttribute("aria-label", copy.title);
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(raw);
      notify("T3 link copied");
    } catch {
      const field = element("input");
      field.value = raw;
      field.readOnly = true;
      copy.replaceWith(field);
      field.focus();
      field.select();
    }
  });
  return copy;
}

function link(label, url, small = false) {
  if (!url) return element("span", "", label);
  const a = element("a", "", label);
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  if (/^t3-thread:\/\//i.test(url)) {
    a.href = resolveThreadUrl(url, state.dashboard?.t3Environments ?? {}, route.value) ?? url;
    return element("span", "thread", a, copyButton(url, small));
  }
  a.href = url;
  return a;
}

function markdown(html) {
  const body = element("div", "markdown");
  // The server emits escaped text and a fixed set of formatting tags and schemes.
  body.innerHTML = html;
  for (const a of body.querySelectorAll("a[href]")) {
    a.replaceWith(link(a.textContent, a.getAttribute("href"), true));
  }
  return body;
}

function meter(label, amount, description = null) {
  const value = Number.isFinite(amount) ? `${amount}%` : "Unknown";
  const progress = amount === null ? null : element("progress");
  if (progress) {
    progress.max = 100;
    progress.value = amount;
    progress.setAttribute("aria-label", label);
  }
  return element("div", "meter",
    element("div", "meter-label", element("span", "", label), element("strong", "", description ?? value)),
    progress);
}

function signalRow(row) {
  return element("div", "", element("div", "row-title", link(row.title, row.url)),
    row.detail ? paragraph(row.detail, "row-body") : null,
    element("div", "row-meta", metaTime(row.at)));
}

function feedRows(name) {
  const feed = state.dashboard?.snapshot?.feeds[name];
  return feed?.filter((row) => (!row.until || row.until > Date.now()) && matches(row.title, row.detail))
    .sort((a, b) => name === "Calendar" ? (a.at ?? Infinity) - (b.at ?? Infinity)
      : (a.rank ?? 99) - (b.rank ?? 99) || (b.at ?? 0) - (a.at ?? 0));
}

function feedSection(name, title = name, preview = 0) {
  const rows = feedRows(name);
  return section(title, rows ? list(rows, signalRow, "No matching items.", preview) : empty("Feed unavailable."), rows?.length);
}

function ownerButton(owner) {
  const button = element("button", "owner-name", owner.title);
  button.type = "button";
  button.addEventListener("click", () => {
    state.activeOwner = owner.slug;
    showOwner();
    if (!dialog.open) dialog.showModal();
  });
  return button;
}

function ownerMeta(owner) {
  return element("div", "row-meta",
    element("span", "", owner.kind === "captain" ? "Captain" : "Yonko"),
    owner.pilot ? element("strong", "", "Pilot") : null,
    element("span", owner.overSoftCap ? "warning" : "",
      `${owner.lines} lines${owner.overHardCap ? " · Over hard cap" : owner.overSoftCap ? " · Over soft cap" : ""}`),
    element("span", "", `${owner.holds.length} ${owner.holds.length === 1 ? "hold" : "holds"}`),
  );
}

function syncStatus(owner) {
  return meta(owner.pilotSynced ? "Sync watermark present" : "No sync watermark", "Last synced " + clock(owner.lastSyncedAt));
}

function showOwner() {
  const owner = state.dashboard?.owners.find(({ slug }) => slug === state.activeOwner);
  if (!owner) {
    if (dialog.open) dialog.close();
    return;
  }
  byId("owner-title").textContent = owner.title;
  byId("owner-body").replaceChildren(ownerMeta(owner), syncStatus(owner),
    ...[owner.threadUrl ? element("p", "row-actions", link("Open T3 thread", owner.threadUrl)) : null].filter(Boolean),
    markdown(owner.bodyHtml));
}

function needs() {
  const all = state.filter === "all";
  if (state.filter === "production") return feedSection("Production");
  if (state.filter === "blockers") return feedSection("Blockers", "Urgent blockers");
  const holds = state.dashboard.owners.flatMap((owner) =>
    owner.holds.filter((hold) => matches(owner.title, hold.id, hold.text)).map((hold) => ({ owner, hold })));
  const holdPanel = section("Active holds", list(holds, ({ owner, hold }) => element("div", "",
    element("div", "row-title", ownerButton(owner)), paragraph(hold.id, "hold-id"), markdown(hold.html),
    owner.threadUrl ? element("div", "row-actions", link("Open T3 thread", owner.threadUrl)) : null,
  ), "No matching holds.", all ? 3 : 0), holds.length);
  if (!all) return holdPanel;
  return element("div", "layout-columns needs-columns",
    feedSection("Blockers", "Urgent blockers", 2), holdPanel, feedSection("Production", "Production", 2));
}

function weekly() {
  const week = state.dashboard.week;
  if (!week) return empty("Weekly cycle unavailable.");
  const goals = week.goals.filter((goal) => (state.filter !== "review" || goal.review)
    && matches(goal.title, goal.owner, goal.projects, ...goal.tickets.map((ticket) => `${ticket.id} ${ticket.title} ${ticket.owner}`)));
  const goalRows = list(goals, (goal) => {
    const total = goal.tickets.length;
    const finished = goal.tickets.filter((ticket) => ticket.done).length;
    const tickets = list(goal.tickets, (ticket) => element("div", "",
      link([ticket.id, ticket.title].filter(Boolean).join(" · "), ticket.url),
      meta(ticket.owner, ticket.status),
    ), "No matched tickets.");
    const extra = element("details", "row-body", element("summary", "", "Tickets and steps"), tickets,
      ...goal.steps.map((step) => paragraph(step)),
      goal.dependencies.length ? paragraph("Dependencies · " + goal.dependencies.join(" · "), "meta") : null);
    return element("div", "", element("h3", "", goal.title), meta(goal.owner, goal.projects),
      element("div", "row-meta",
        element("span", "", total ? `${finished}/${total} tickets done` : "Unmatched"),
        goal.checked ? element("span", "good", "Checked in plan") : null,
        goal.review ? element("strong", "warning", "Needs review") : null), extra);
  }, "No matching goals.");
  const blockers = week.blockers.filter((row) => matches(row.id, row.title, row.owner, ...row.by));
  const assessments = week.assessments.filter((row) => matches(row.model, row.note, ...row.ids));
  return element("div", "layout-columns",
    section("Weekly goals", element("div", "",
      element("div", "row", element("strong", "", link(week.plan || "Weekly plan", week.url)),
        meta(week.start && week.end ? `${week.start} to ${week.end}` : "", week.cycle,
          week.reconciled === false ? "Reconciliation pending" : "")),
      goalRows), goals.length),
    element("div", "layout-stack",
      section("Aged blockers", list(blockers, (row) => element("div", "",
        element("h3", "", row.title || row.id), meta(row.owner, row.since ? "Since " + clock(row.since) : ""),
        row.by.length ? paragraph(row.by.join(" · "), "row-body") : null,
        row.affected.length ? meta("Affects " + row.affected.join(", ")) : null,
      ), "No matching aged blockers."), blockers.length),
      section("Assessments", list(assessments, (row) => element("div", "",
        element("h3", "", row.model), paragraph(row.note, "row-body"),
        row.ids.length ? meta(row.ids.join(", ")) : null,
      ), "No matching assessments."), assessments.length)));
}

function owners() {
  const filters = state.ownerFilters;
  const owners = state.dashboard.owners.filter((owner) =>
    (!filters.has("pilot") || owner.pilot) && (!filters.has("holds") || owner.holds.length > 0) &&
    (!filters.has("captain") || owner.kind === "captain") && (!filters.has("yonko") || owner.kind === "yonko") &&
    matches(owner.title, owner.slug, ...owner.holds.map((hold) => hold.text)));
  return element("div", "layout-columns equal-columns", ...["captain", "yonko"].flatMap((kind) => {
    if (filters.has(kind === "captain" ? "yonko" : "captain")) return [];
    const items = owners.filter((owner) => owner.kind === kind);
    return [section(kind === "captain" ? "Captains" : "Yonkos", list(items, (owner) => element("div", "",
      element("h3", "", ownerButton(owner)), ownerMeta(owner), syncStatus(owner),
      owner.threadUrl ? element("div", "row-actions", link("Open T3 thread", owner.threadUrl)) : null,
    ), "No matching owners."), items.length)];
  }));
}

function checkpoints(points) {
  return element("ul", "checkpoint-list", ...points.map((point) => element("li", "",
    element("strong", point.done ? "good" : "", point.done ? "Done · " : ""),
    link([point.issue, point.title].filter(Boolean).join(" · "), point.url),
    meta(point.owner, point.status, point.area),
    point.threadUrl ? element("div", "row-actions", link("Open T3 thread", point.threadUrl)) : null,
    point.children.length ? checkpoints(point.children) : null,
  )));
}

function feeds() {
  const snapshot = state.dashboard.snapshot;
  const slices = snapshot?.slices.filter((slice) => matches(slice.project, slice.title, JSON.stringify(slice.checkpoints))) ?? [];
  const progress = section("Checkpoint progress", list(slices, (slice) => {
    const { done, total, fraction, delta } = slice.progress;
    const percent = fraction === null ? null : fraction === 1 ? 100 : Math.min(99, Math.round(fraction * 100));
    const details = element("details", "row-body", element("summary", "", "Checkpoints"), checkpoints(slice.checkpoints));
    return element("div", "", element("h3", "", slice.title), meta(slice.project),
      meter("Completion", percent, percent === null ? "Unknown" : `${percent}% · ${done}/${total} complete`),
      delta ? meta(`${Math.abs(delta)} ${delta > 0 ? "above" : "below"} baseline`) : null,
      total ? details : null);
  }, snapshot ? "No matching checkpoints." : "Snapshot unavailable."), slices.length);
  if (state.filter === "checkpoints") return progress;
  if (state.filter !== "all") return feedSection(state.filter);
  return element("div", "layout-stack", progress, element("div", "layout-columns equal-columns",
    ...feedNames.map((name) => feedSection(name, name === "Calendar" ? "Calendar · IST" : name))));
}

function runSummary(run) {
  if (!run) return paragraph("No run reported.", "meta");
  return element("div", "", meta(run.status, run.updatedAt ? "Updated " + clock(run.updatedAt) : "",
    run.startedAt ? "Started " + clock(run.startedAt) : "", run.endedAt ? "Ended " + clock(run.endedAt) : "",
    run.resumesAt ? "Resumes " + clock(run.resumesAt) : "", run.pauses ? `${run.pauses} pauses` : ""),
  run.detail ? paragraph(run.detail, "row-body warning") : null);
}

function health() {
  const live = state.live;
  const attentionOnly = state.filter === "attention";
  const poolStates = live?.quota.pools;
  const labs = Object.entries({ claude: "Claude", openai: "OpenAI", google: "Google" })
    .filter(([lab, name]) => matches(name, poolStates?.[lab]?.status));
  const quota = poolStates ? element("div", "quota-grid", ...labs.filter(([lab]) =>
    !attentionOnly || poolStates[lab]?.status !== "ok").map(([lab, name]) => {
    const pool = poolStates[lab];
    return section(name, element("div", "row",
      meta(pool.status, `${pool.viableSeats}/${pool.totalSeats} viable seats`),
      pool.checkedAt ? meta("Source checked " + clock(pool.checkedAt)) : null,
      pool.error ? paragraph(pool.error, "meta") : null,
      meter("Weekly remaining", pool.weeklyRemaining), meter("5 hour remaining", pool.sessionRemaining),
      ...Object.entries(pool.scoped).map(([scope, remaining]) => meter(scope + " weekly remaining", remaining)),
    ));
  })) : section("Quota", empty(live ? live.quota.error : (state.errors.live || "Checking live quota…")));

  const latest = (live?.workflows.core ?? []).filter((row) => matches(row.workflow, row.latest?.status, row.latest?.detail)
    && (!attentionOnly || row.missingRecentCompletion || row.latest?.unhealthy));
  const attention = (live?.workflows.attention ?? []).filter((run) => matches(run.workflow, run.status, run.detail));
  const status = section("Core workflows", list(latest, (row) => element("div", "",
    element("h3", "", row.workflow), runSummary(row.latest),
    meta("Last completed " + clock(row.lastCompletedAt)),
    row.missingRecentCompletion ? paragraph(`No completion in the last ${row.limitMinutes} minutes.`, "warning meta") : null,
  ), live?.workflows.error || state.errors.live || (live ? "No matching workflows." : "Checking workflow status…")));
  const flagged = attention.length ? section("Paused or stopped", list(attention, (run) => element("div", "",
    element("h3", "", run.workflow), runSummary(run)), ""), attention.length) : null;
  const freshness = Object.entries(state.dashboard?.sources ?? {}).filter(([name, row]) =>
    matches(sources[name], row.status) && (!attentionOnly || row.status !== "fresh"));
  return element("div", "layout-stack", quota,
    element("div", "layout-columns", status, element("div", "layout-stack", flagged,
      section("Data freshness", list(freshness, ([name, row]) => element("div", "",
        element("h3", "", sources[name]), element("strong", row.status === "fresh" ? "good meta" : "warning meta", row.status),
        element("div", "row-meta", metaTime(row.at), element("span", "", `Stale after ${row.limitMinutes} min`)),
      ), "No matching sources.")),
    )));
}

function alerts() {
  const warnings = [];
  if (state.errors.dashboard) warnings.push(paragraph(state.errors.dashboard));
  if (state.errors.live) warnings.push(paragraph(state.errors.live));
  const data = state.dashboard;
  if (data) {
    for (const [name, row] of Object.entries(data.sources)) {
      if (row.status !== "fresh") warnings.push(paragraph(`${sources[name]} ${row.status} · ${clock(row.at)}`));
    }
    const missing = data.snapshot ? ["Blockers", "Production", ...feedNames].filter((feed) => !data.snapshot.feeds[feed]) : [];
    if (missing.length && data.sources.snapshot.status === "fresh") warnings.push(paragraph("Missing feeds · " + missing.join(", ")));
  }
  const live = state.live;
  if (live) {
    if (!live.quota.ok) warnings.push(paragraph(live.quota.error));
    if (!live.workflows.ok) warnings.push(paragraph(live.workflows.error));
    const core = live.workflows.core.filter((row) => row.missingRecentCompletion);
    if (core.length) {
      warnings.push(paragraph("No recent completion · " + core.map((row) => row.workflow).join(", ")));
    }
    for (const run of live.workflows.attention) {
      warnings.push(paragraph([`${run.workflow} ${run.status}`, clock(run.updatedAt ?? run.startedAt), run.detail].filter(Boolean).join(" · ")));
    }
  }
  const gaps = Object.entries(data?.gaps ?? {}).flatMap(([name, items]) => items.map((item) => `${sources[name]} · ${item}`));
  const root = byId("alerts");
  const gapsOpen = root.querySelector("details")?.open ?? false;
  const toggle = gaps.length ? element("details", "", element("summary", "", `${gaps.length} source ${gaps.length === 1 ? "gap" : "gaps"}`),
    element("ul", "", ...gaps.map((gap) => element("li", "", gap)))) : null;
  if (toggle) toggle.open = gapsOpen;
  root.replaceChildren(...(warnings.length || toggle ? [element("div", "callout",
    warnings.length ? element("strong", "", "Needs attention") : null, ...warnings, toggle)] : []));
}

const filterLabels = {
  needs: { all: "All items", blockers: "Blockers", production: "Production", holds: "Holds" },
  week: { all: "All goals", review: "Needs review" },
  owners: { pilot: "Pilot", holds: "Has holds", captain: "Captain", yonko: "Yonko" },
  feeds: { all: "All feeds", checkpoints: "Checkpoints", ...Object.fromEntries(feedNames.map((name) => [name, name])) },
  health: { all: "All health", attention: "Needs attention" },
};

function updateFilters() {
  const buttons = Object.entries(filterLabels[state.page]).map(([value, name]) => {
    const ownerFilter = state.page === "owners";
    const button = element("button", "", name);
    button.type = "button";
    const pressed = () => ownerFilter ? state.ownerFilters.has(value) : state.filter === value;
    button.setAttribute("aria-pressed", String(pressed()));
    button.addEventListener("click", () => {
      if (ownerFilter) {
        if (state.ownerFilters.has(value)) state.ownerFilters.delete(value);
        else {
          if (value === "captain") state.ownerFilters.delete("yonko");
          if (value === "yonko") state.ownerFilters.delete("captain");
          state.ownerFilters.add(value);
        }
      } else state.filter = value;
      for (const other of byId("filters").querySelectorAll("button")) {
        other.setAttribute("aria-pressed", String(ownerFilter ? state.ownerFilters.has(other.value) : state.filter === other.value));
      }
      renderView();
    });
    button.value = value;
    return button;
  });
  byId("filters").replaceChildren(...buttons);
}

const renderers = { needs, week: weekly, owners, feeds, health };
function renderView() {
  view.replaceChildren(state.dashboard || state.page === "health"
    ? renderers[state.page]()
    : empty(state.errors.dashboard ? "Dashboard unavailable. Refresh to try again." : "Loading dashboard…"));
}

function render() {
  alerts();
  const last = state.dashboard?.checkedAt;
  byId("updated").textContent = last ? "Dashboard read " + clock(last)
    : (state.errors.dashboard || "Reading VOA sources…");
  renderView();
  if (dialog.open) showOwner();
}

async function refresh() {
  if (state.pending) return;
  state.pending = true;
  state.lastRequest = Date.now();
  byId("refresh").setAttribute("aria-busy", "true");
  const load = async (name, label) => {
    try {
      const response = await fetch("/api/" + name, { cache: "no-store" });
      if (!response.ok) throw new Error();
      state[name] = await response.json();
      delete state.errors[name];
    } catch {
      state.errors[name] = label + " could not refresh." + (state[name] ? " Showing the last response." : "");
    }
    if (name === "dashboard") render();
    else {
      alerts();
      if (state.page === "health") renderView();
    }
  };
  try {
    await Promise.all([load("dashboard", "Dashboard"), load("live", "Live health")]);
  } finally {
    state.pending = false;
    byId("refresh").removeAttribute("aria-busy");
  }
}

for (const button of nav) {
  button.addEventListener("click", () => {
    state.page = button.dataset.view;
    state.filter = "all";
    query.value = "";
    byId("page-title").textContent = views[state.page];
    for (const item of nav) item.removeAttribute("aria-current");
    button.setAttribute("aria-current", "page");
    updateFilters();
    renderView();
  });
}
query.addEventListener("input", renderView);
const storedRoute = saved("route");
if (["axat-vps", "io", "direct"].includes(storedRoute)) route.value = storedRoute;
route.addEventListener("change", () => {
  saved("route", route.value);
  renderView();
  if (dialog.open) showOwner();
});

let theme = saved("theme");
function applyTheme() {
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  byId("theme-label").textContent = theme === "light" ? "Light" : theme === "dark" ? "Dark" : "System";
  byId("theme").title = "Theme: " + byId("theme-label").textContent;
}
byId("theme").addEventListener("click", () => {
  theme = theme === "light" ? "dark" : theme === "dark" ? "system" : "light";
  saved("theme", theme);
  applyTheme();
});

byId("refresh").addEventListener("click", refresh);
const refreshVisible = () => {
  if (document.visibilityState === "visible" && Date.now() - state.lastRequest >= 60_000) refresh();
};
setInterval(refreshVisible, 60_000);
document.addEventListener("visibilitychange", refreshVisible);
window.addEventListener("online", refresh);

updateFilters();
applyTheme();
refresh();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
