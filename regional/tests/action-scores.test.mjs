import assert from "node:assert/strict";
import test from "node:test";
import { compareActionStages, selectActionEvidence } from "../site/action-scores.mjs";
import { findEvidence, indexCatalog } from "../site/catalog-reader.mjs";

const claim = (statement, stage, domain = "Water", type) => ({
  id: statement, statement, stage, domains: [domain], evidence: [{ page: 1, start: 0, end: 9, originalExcerpt: "Water act" }],
  type: type ?? (["Underway", "Delivered"].includes(stage) ? "Reported implementation" : "Policy intent"),
  sourceKind: "anchored-claim", method: "regional-corpus-v1",
});

const edition = (id, claims, submitted = "2025-01-01", extra = {}) => ({
  id, kind: "NDC", submitted, claims, pages: 8, analysis: { reviewedPages: 8, remainingPages: [], reviewIssuesPages: [3] }, ...extra,
});

const country = (id, documents) => ({ id, name: id, documents });

function staged(total, active, domain = "Water") {
  return Array.from({ length: total }, (_, i) => claim(`Measure ${i + 1}`, i < active ? "Underway" : "Planned action", domain));
}

test("counts the latest public NDC’s distinct sourced records and separates unstaged evidence", () => {
  const first = edition("first", [claim("Previous dam", "Delivered")], "2021-01-01");
  const recent = edition("recent", [claim("Adopt a water strategy.", "Commitment"), claim("adopt a water strategy", "Commitment", "Water", "Target"),
    claim("Opened the water plant.", "Delivered"), claim("The reported target was adopted.", null, "Water", "Target"),
    claim("The scheme was planned.", "Underway", "Water", "Policy intent"), claim("Road access is low.", "Delivered", "Water", "Context")]);
  const local = edition("local", [claim("Local-only action", "Delivered")], "2026-01-01", { localUpload: true });
  const [row] = compareActionStages([country("A", [first, recent, local])], ["Water"], "latest", "Water").rows;
  assert.deepEqual(row.counts, { Commitment: 1, "Planned action": 0, Underway: 0, Delivered: 1 });
  assert.equal(row.raw, 50);
  assert.equal(row.delivered, 50);
  assert.equal(row.unstaged, 2);
  assert.deepEqual(row.sensitivity, [0, 100]);
  assert.equal(row.documents[0].id, "recent");
  assert.equal(row.regional, null);
});

test("uses tie-aware positions in a sufficiently supported single-domain national cohort", () => {
  const countries = [0, 2, 2, 3, 5].map((n, i) => country(`C${i}`, [edition(`ndc${i}`, staged(5, n))]));
  countries.push(country("thin", [edition("thin", staged(1, 1))]));
  countries.push(country("joint", [edition("joint", staged(5, 5), undefined, { scope: "joint" })]));
  countries.push(country("partial", [edition("partial", staged(5, 5), undefined, { analysis: { reviewedPages: 7, remainingPages: [8] } })]));
  countries.push(country("missing", [edition("missing", staged(5, 5, "Energy"))]));
  const { rows, reference } = compareActionStages(countries, ["Water", "Energy"], "latest", "Water");
  assert.equal(reference.size, 5);
  assert.deepEqual(rows.slice(0, 5).map((r) => r.regional), [10, 40, 40, 70, 90]);
  assert.deepEqual(rows.slice(5).map((r) => r.regional), [null, null, null, null]);
  assert.equal(rows[5].raw, 100);
  assert.equal(rows[8].raw, null);
  assert.deepEqual(rows[1].sensitivity, [20, 60]);
  assert.equal(compareActionStages(countries.slice(0, 4), ["Water"], "latest", "Water").rows[0].regional, null);
  assert.equal(compareActionStages(countries, ["Water"], "all", "Water").rows[0].regional, null);
  assert.equal(compareActionStages(countries, ["Water"], "latest", "").rows[0].regional, null);
});

test("score evidence links return exactly the contributing records and exclude conflicting stage assignments", () => {
  const main = claim("Open the monitoring office.", "Delivered");
  const recent = edition("recent", [main, claim("Open the monitoring office", "Delivered", "Energy"),
    claim("Water audit", "Planned action"), claim("Water audit.", "Delivered")]);
  const item = country("A", [recent, edition("older", [claim("Old works", "Delivered")], "2020-01-01")]);
  const result = compareActionStages([item], ["Water", "Energy"], "latest", "Water").rows[0];
  assert.equal(result.conflicting, 1);
  assert.equal(result.actions, 1);
  assert.deepEqual([...selectActionEvidence(item, "latest", "Water")], [main]);
  const index = indexCatalog({ countries: [item] });
  const matches = findEvidence(index, new URLSearchParams("country=A&domain=Water&stage=Delivered&scope=score-latest"));
  assert.deepEqual(matches.map(({ claim }) => claim), [main]);
});
