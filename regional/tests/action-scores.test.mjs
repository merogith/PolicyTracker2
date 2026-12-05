import assert from "node:assert/strict";
import test from "node:test";
import { compareActionStages, standardNormalCdf } from "../site/action-scores.mjs";

const claim = (statement, stage, domain = "Water", type = "Policy intent") => ({
  statement, stage, domains: [domain], type, evidence: [{ page: 1, start: 0, end: 9, originalExcerpt: "Water act" }],
  sourceKind: "anchored-claim", method: "regional-corpus-v1",
});

const edition = (id, claims, submitted = "2025-01-01", extra = {}) => ({
  id, kind: "NDC", submitted, claims, pages: 8, analysis: { reviewedPages: 8, remainingPages: [], reviewIssuesPages: [3] }, ...extra,
});

const country = (id, documents) => ({ id, name: id, documents });

test("uses the latest available NDC, counts each reported action once and excludes context", () => {
  const announced = claim("Adopt a water strategy.", "Commitment");
  const first = edition("first", [claim("Build a previous dam.", "Delivered", "Water", "Reported implementation")], "2021-01-01");
  const recent = edition("recent", [announced, announced, claim("Road access is low.", "Delivered", "Water", "Context"),
    claim("Opened the water plant.", "Delivered", "Water", "Reported implementation")]);
  const result = compareActionStages([country("A", [first, recent])], ["Water"], "latest", "Water");
  const [row] = result.rows;
  assert.deepEqual(row.counts, { Commitment: 1, "Planned action": 0, Underway: 0, Delivered: 1 });
  assert.equal(row.raw, 62.5);
  assert.equal(row.documents[0].id, "recent");
  assert.equal(row.regional, null);
});

test("normalizes within the chosen domain and cohort and marks joint and partial editions separately", () => {
  const countries = [
    country("A", [edition("a", [claim("Adopt a plan.", "Commitment")])]),
    country("B", [edition("b", [claim("A water works was opened.", "Delivered", "Water", "Reported implementation")])]),
    country("CYP", [edition("eu", [claim("EU water programme opened.", "Delivered", "Water", "Reported implementation")], undefined,
      { scopeNote: "Joint submission by the European Union and its Member States." })]),
    country("C", [edition("c", [claim("Start upgrading pipes.", "Underway", "Water", "Reported implementation")], undefined,
      { analysis: { reviewedPages: 4, remainingPages: [5] } })]),
    country("D", [edition("d", [claim("The energy works are ongoing.", "Underway", "Energy", "Reported implementation")])]),
  ];
  const { rows, reference } = compareActionStages(countries, ["Water", "Energy"], "latest", "Water");
  assert.equal(reference.size, 2);
  assert.equal(reference.mean, 62.5);
  assert.equal(rows[2].regional, null);
  assert.equal(rows[3].regional, null);
  assert.equal(rows[4].raw, null);
  assert.ok(Math.abs(rows[0].regional - 100 * standardNormalCdf(-1)) < .00001);
  assert.ok(Math.abs(rows[1].regional - 100 * standardNormalCdf(1)) < .00001);
});

test("weights scored domains equally and uses 50 for tied regional values", () => {
  const many = [claim("One.", "Commitment"), claim("Two.", "Commitment"), claim("Three.", "Commitment"),
    claim("Energy works completed.", "Delivered", "Energy", "Reported implementation")];
  const items = [country("A", [edition("a", many)]), country("B", [edition("b", many)])];
  const { rows } = compareActionStages(items, ["Water", "Energy"], "all", "");
  assert.equal(rows[0].raw, 62.5);
  assert.equal(rows[0].actions, 4);
  assert.equal(rows[0].regional, 50);
});
