export const NAME = 'axstack-pr-triage';
export const VERSION = 2;
export const IDENTITY = `${NAME}@${VERSION}`;
export const DAILY_TIME = '02:00';
const TRIGGER_KEY = `trigger:${NAME}/daily:${DAILY_TIME}:all:`;

export function slotOwner(scheduledAt, runs, now) {
  const due = Date.parse(scheduledAt);
  if (!Number.isFinite(due) || scheduledAt !== new Date(due).toISOString() || due > now || now - due > 600_000) return null;
  const active = runs.filter(({ status }) => ['running', 'waiting', 'paused'].includes(status));
  const run = active[0];
  if (active.length !== 1 || run.status !== 'running' || run.key !== TRIGGER_KEY + scheduledAt ||
      !/^[a-f0-9]{32}$/.test(run.id)) return null;
  return run.id;
}

export function triageFacts(repos, report) {
  const rows = Array.isArray(report?.repositories) ? report.repositories : [];
  const repositories = repos.map((repo) => {
    const matches = rows.filter((candidate) => candidate?.repo === repo);
    const row = matches[0];
    return matches.length === 1 && Array.isArray(row.prs) && ['pass', 'unknown'].includes(row.coverage?.status)
      ? row : { repo, coverage: { status: 'unknown', reason: 'collector observation unavailable' }, prs: [] };
  });
  const partial = typeof report?.login !== 'string' || !/^[A-Za-z0-9-]+$/.test(report.login) ||
    report.login === 'UNKNOWN' || rows.length !== repos.length ||
    repositories.some(({ repo, coverage, prs }) => coverage.status !== 'pass' ||
      prs.some((pr) => !completePr(repo, pr)) || new Set(prs.map((pr) => pr.number)).size !== prs.length);
  return {
    decision: partial ? 'partial' : repositories.some(({ prs }) => prs.length) ? 'normal' : 'quiet',
    facts: { login: report?.login ?? 'UNKNOWN', repositories },
  };
}

function completePr(repo, pr) {
  return Number.isSafeInteger(pr?.number) && pr.number > 0 && pr.url === `https://github.com/${repo}/pull/${pr.number}` &&
    typeof pr.head === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(pr.head) &&
    ['ERROR', 'EXPECTED', 'FAILURE', 'PENDING', 'SUCCESS', 'NONE'].includes(pr.ci) &&
    ['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED', 'NO_DECISION'].includes(pr.reviews) &&
    ['MERGEABLE', 'CONFLICTING'].includes(pr.mergeable) &&
    Number.isSafeInteger(pr.unresolvedThreads) && pr.unresolvedThreads >= 0 &&
    typeof pr.updatedAt === 'string' && Number.isFinite(Date.parse(pr.updatedAt)) &&
    typeof pr.draft === 'boolean' && typeof pr.stale === 'boolean';
}

// Every ranked row must match one collected PR, so that omissions and invented facts hold.
export function completeReport(facts, text) {
  let report;
  try { report = JSON.parse(text); } catch { return false; }
  if (report?.status !== 'complete' || Object.keys(report).length !== 2 || !Array.isArray(report.ranked)) return false;
  const remaining = new Map(facts.repositories.flatMap(({ prs }) => prs.map((pr) => [pr.url, pr])));
  const fields = ['ci', 'reviews', 'mergeable', 'unresolvedThreads', 'stale'];
  for (const row of report.ranked) {
    const pr = remaining.get(row?.url);
    if (!pr || Object.keys(row).length !== fields.length + 2 || !fields.includes(row.reason) ||
        !fields.every((field) => row[field] === pr[field])) return false;
    remaining.delete(row.url);
  }
  return remaining.size === 0;
}

export function sameReportBinding(expected, observed) {
  const model = observed?.model;
  return observed?.runtimeMode === expected.runtimeMode && model?.instanceId === expected.model.instanceId &&
    model.model === expected.model.model && Array.isArray(model.options) &&
    model.options.length === expected.model.options.length && expected.model.options.every(({ id, value }) =>
      model.options.some((option) => option?.id === id && option.value === value));
}
