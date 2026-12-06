import assert from "node:assert/strict";
import test from "node:test";
import { buildDashboard, filterRiskEvidence } from "../site/dashboard-data.mjs";
import { indexCatalog } from "../site/catalog-reader.mjs";

const f = (id, statement, type, domains, extra = {}) => ({
  id, statement, type, domains, sourceKind: "anchored-claim", method: "regional-corpus-v1", page: 2,
  evidence: [{ page: 2, start: 0, end: 4, originalExcerpt: "Text" }], ...extra,
});

const catalog = indexCatalog({ domains: ["Water", "Health"], countries: [
  { id: "AAA", name: "Country A", documents: [{ id: "d", claims: [
    f("flood", "River flooding increases damage to drinking water systems and health facilities.", "Concern", ["Water", "Health"]),
    f("heat", "Extreme heat days could increase under high emissions.", "Projection", ["Health"]),
    f("works", "Construct flood defences by 2030.", "Policy intent", ["Water"], { stage: "Planned action" }),
    f("passage", "Flood risk", "Concern", ["Water"], { sourceKind: "source-passage" }),
    f("context", "Heat pumps are being installed", "Context", ["Health"]),
  ] }] },
  { id: "BBB", name: "Country B", documents: [{ id: "local", localUpload: true, claims: [f("local-risk", "Heatwaves affect workers.", "Concern", ["Health"])] }] },
] });

test("builds linked domain counts and deduplicated hazard coverage from cited public findings", () => {
  const result = buildDashboard(catalog);
  assert.equal(result.findings, 4);
  assert.deepEqual(result.domains.map(({ id, findings }) => [id, findings]), [["Water", 2], ["Health", 3]]);
  assert.deepEqual(result.countries.map(({ id, findingCount, riskCount }) => [id, findingCount, riskCount]), [["AAA", 4, 2], ["BBB", 0, 0]]);
  assert.deepEqual(filterRiskEvidence(result, { country: "AAA", hazard: "flood" }).map(({ entry }) => entry.claim.id), ["flood"]);
  assert.deepEqual(filterRiskEvidence(result, { hazard: "heat", type: "Projection" }).map(({ entry }) => entry.claim.id), ["heat"]);
  assert.deepEqual(filterRiskEvidence(result, { hazard: "heat", type: "Concern" }), []);
});
