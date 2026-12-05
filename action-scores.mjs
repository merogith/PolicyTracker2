export const actionStages = ["Commitment", "Planned action", "Underway", "Delivered"];

const actionTypes = new Set(["Target", "Policy intent", "Reported implementation"]);
const points = new Map(actionStages.map((stage, index) => [stage, index + 1]));
const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

export function isScoredAction(claim) {
  return claim.sourceKind === "anchored-claim" && claim.method !== "edition-highlights-v1"
    && actionTypes.has(claim.type) && points.has(claim.stage)
    && claim.evidence?.some(({ page, start, end, originalExcerpt }) => Number.isInteger(page) && page > 0
      && Number.isInteger(start) && start >= 0 && Number.isInteger(end) && end > start && originalExcerpt?.trim());
}

function selectedEditions(country, scope) {
  const publicEditions = country.documents.filter((edition) => !edition.localUpload);
  if (scope === "all") return publicEditions;
  const ndcs = publicEditions.filter((edition) => ["NDC", "Voluntary NDC"].includes(edition.kind));
  return ndcs.sort((a, b) => (b.submitted ?? "").localeCompare(a.submitted ?? "") || a.id.localeCompare(b.id)).slice(0, 1);
}

function commonActions(documents) {
  const actions = new Map();
  for (const edition of documents) {
    for (const claim of edition.claims) {
      if (!isScoredAction(claim)) continue;
      const statement = claim.statement.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();
      const identity = JSON.stringify([statement, claim.type, claim.stage]);
      const current = actions.get(identity) ?? { stage: claim.stage, domains: new Set() };
      for (const domain of claim.domains ?? [claim.domain]) current.domains.add(domain);
      actions.set(identity, current);
    }
  }
  return [...actions.values()];
}

function stageScore(actions) {
  return actions.length ? 25 * average(actions.map(({ stage }) => points.get(stage))) : null;
}

function countryScore(country, domains, scope, selectedDomain) {
  const documents = selectedEditions(country, scope);
  const allActions = commonActions(documents);
  const scoped = selectedDomain ? allActions.filter((action) => action.domains.has(selectedDomain)) : allActions;
  const scoredDomains = selectedDomain ? [selectedDomain] : domains;
  const domainScores = scoredDomains.map((domain) => stageScore(scoped.filter((action) => action.domains.has(domain))))
    .filter((score) => score !== null);
  const flags = documents.reduce((sum, edition) => sum + (edition.analysis?.reviewIssuesPages?.length ?? 0), 0);
  const complete = documents.length > 0 && documents.every((edition) =>
    edition.analysis?.reviewedPages === edition.pages && edition.analysis?.remainingPages?.length === 0);
  const joint = documents.some((edition) => edition.scope === "joint" || /^Joint submission\b/i.test(edition.scopeNote ?? ""));
  const counts = Object.fromEntries(actionStages.map((stage) => [stage, scoped.filter((action) => action.stage === stage).length]));
  return { id: country.id, name: country.name, documents, counts, flags, complete, joint, actions: scoped.length,
    scoredDomains: domainScores.length, raw: domainScores.length ? average(domainScores) : null };
}

/** Same normal CDF approximation as the earlier dashboard, Abramowitz–Stegun 26.2.17. */
export function standardNormalCdf(z) {
  if (z === 0) return 0.5;
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const density = Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);
  const tail = density * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return Math.max(0, Math.min(1, z < 0 ? tail : 1 - tail));
}

export function compareActionStages(countries, domains, scope = "latest", domain = "") {
  const rows = countries.map((country) => countryScore(country, domains, scope, domain));
  const eligible = rows.filter((row) => row.complete && !row.joint && row.raw !== null);
  const values = eligible.map(({ raw }) => raw);
  const mean = values.length >= 2 ? average(values) : null;
  const sd = mean === null ? null : Math.sqrt(average(values.map((value) => (value - mean) ** 2)));
  const members = new Set(eligible.map(({ id }) => id));
  return {
    rows: rows.map((row) => ({ ...row, regional: sd === null || !members.has(row.id) ? null
      : sd === 0 ? 50 : 100 * standardNormalCdf((row.raw - mean) / sd) })),
    reference: { size: eligible.length, mean, sd },
  };
}
