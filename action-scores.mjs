export const actionStages = ["Commitment", "Planned action", "Underway", "Delivered"];

const actionTypes = new Set(["Target", "Policy intent", "Reported implementation"]);
const activeStages = new Set(["Underway", "Delivered"]);
const minimumActions = 5;
const minimumPeers = 5;

export function isVerifiedFinding(claim) {
  return claim.sourceKind === "anchored-claim" && claim.method !== "edition-highlights-v1"
    && claim.evidence?.some(({ page, start, end, originalExcerpt }) => Number.isInteger(page) && page > 0
      && Number.isInteger(start) && start >= 0 && Number.isInteger(end) && end > start && originalExcerpt?.trim());
}

export function isScoredAction(claim) {
  return isVerifiedFinding(claim) && Boolean(claim.stage) && stageFitsInformationType(claim.type, claim.stage);
}

export function stageFitsInformationType(type, stage) {
  return stage == null || (actionTypes.has(type) && actionStages.includes(stage)
    && activeStages.has(stage) === (type === "Reported implementation"));
}

function selectedEditions(country, scope) {
  const publicEditions = country.documents.filter((edition) => !edition.localUpload);
  if (scope === "all") return publicEditions;
  return publicEditions.filter((edition) => ["NDC", "Voluntary NDC"].includes(edition.kind))
    .sort((a, b) => (b.submitted ?? "").localeCompare(a.submitted ?? "") || a.id.localeCompare(b.id)).slice(0, 1);
}

function statementKey(statement) {
  return statement.normalize("NFC").toLowerCase().replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"')
    .replace(/\s+/gu, " ").trim().replace(/[.!?]+$/u, "");
}

function actionEvidence(documents, domain) {
  const groups = new Map();
  for (const edition of documents) {
    for (const claim of edition.claims) {
      if (!actionTypes.has(claim.type) || !isVerifiedFinding(claim) || !claim.statement?.trim()) continue;
      const key = statementKey(claim.statement);
      const group = groups.get(key) ?? [];
      group.push(claim);
      groups.set(key, group);
    }
  }
  const selected = [];
  let conflicting = 0;
  let unstaged = 0;
  for (const group of groups.values()) {
    const scoped = domain ? group.filter((c) => (c.domains ?? [c.domain]).includes(domain)) : group;
    if (!scoped.length) continue;
    const stages = new Set(group.filter(isScoredAction).map((c) => c.stage));
    const representative = scoped.find(isScoredAction);
    if (stages.size > 1) conflicting++;
    else if (!representative) unstaged++;
    else selected.push(representative);
  }
  return { selected, conflicting, unstaged };
}

export function selectActionEvidence(country, scope, domain = "") {
  return actionEvidence(selectedEditions(country, scope), domain).selected;
}

function countryScore(country, domains, scope, domain) {
  const documents = selectedEditions(country, scope);
  const { selected, conflicting, unstaged } = actionEvidence(documents, domain);
  const counts = Object.fromEntries(actionStages.map((stage) => [stage, 0]));
  for (const claim of selected) counts[claim.stage]++;
  const actions = selected.length;
  const advanced = counts.Underway + counts.Delivered;
  const percent = (n) => actions ? n / actions * 100 : null;
  const flags = documents.reduce((sum, e) => sum + (e.analysis?.reviewIssuesPages?.length ?? 0), 0);
  const sourceLimits = documents.reduce((sum, e) => sum + (e.analysis?.sourceLimitPages?.length ?? 0), 0);
  const complete = documents.length > 0 && documents.every((e) =>
    e.analysis?.reviewedPages === e.pages && e.analysis?.remainingPages?.length === 0);
  const joint = documents.some((e) => e.scope === "joint" || /^Joint submission\b/i.test(e.scopeNote ?? ""));
  const scoredDomains = domain ? Number(actions > 0) : domains.filter((d) => selected.some((c) => (c.domains ?? [c.domain]).includes(d))).length;
  return { id: country.id, name: country.name, documents, counts, flags, sourceLimits, complete, joint, actions, advanced,
    scoredDomains, conflicting, unstaged, raw: percent(advanced), delivered: percent(counts.Delivered),
    sensitivity: actions ? [percent(Math.max(0, advanced - 1)), percent(Math.min(actions, advanced + 1))] : null };
}

export function compareActionStages(countries, domains, scope = "latest", domain = "") {
  const rows = countries.map((c) => countryScore(c, domains, scope, domain));
  const comparable = scope === "latest" && Boolean(domain);
  const peers = comparable ? rows.filter((r) => r.complete && !r.joint && r.actions >= minimumActions) : [];
  const members = new Set(peers.map(({ id }) => id));
  const enabled = peers.length >= minimumPeers;
  function position(row) {
    if (!enabled || !members.has(row.id)) return null;
    let lower = 0;
    let equal = 0;
    for (const peer of peers) {
      const difference = row.advanced * peer.actions - peer.advanced * row.actions;
      if (difference > 0) lower++;
      if (difference === 0) equal++;
    }
    return 100 * (lower + equal / 2) / peers.length;
  }
  return {
    rows: rows.map((row) => ({ ...row, regional: position(row) })),
    reference: { comparable, enabled, size: peers.length, minimumActions, minimumPeers },
  };
}
