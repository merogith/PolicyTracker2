import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { extractRegionalEvidence } from "./extractor.mjs";

const forest = "Biodiversity, Land Use, Forestry, and Ecosystems";
const settlements = "Buildings, Urbanization, and Infrastructure";
const investment = "The ministry will establish city forest belts by 2030, subject to international grants.";
const maintenance = "The city will maintain existing belts at school sites by 2028.";
const p15 = `${investment} ${maintenance}`;
const p16 = "Subject to international grants, city forest belts are planned for establishment by 2030.";
const doc = {
  id: "sample", title: "Climate action plan", region: "Central Asia", country: "Exampleland",
  language: "en", sourceUrl: "https://example.org/plan.pdf",
  pages: [{ page: 15, text: p15 }, { page: 16, text: p16 }],
};
const s15 = "sample:p15:s1";
const s16 = "sample:p16:s1";

function action(ownerSegmentId, statement, domains, original, facets = []) {
  return {
    ownerSegmentId, statement, domains, informationType: "Policy intent",
    deliveryStage: "Planned action", otherDomain: null,
    evidence: [{ segmentId: ownerSegmentId, original, english: original }],
    facets: facets.map(([kind, value]) => ({ kind, value, sourceValue: value, evidenceIndex: 0 })),
  };
}

function extraction() {
  return {
    items: [
      action(s15, investment, [forest, settlements], p15, [
        ["target_period", "2030"], ["condition", "subject to international grants"],
      ]),
      action(s15, maintenance, [settlements], p15, [["target_period", "2028"]]),
      action(s16, "The plan proposes establishing city forest belts by 2030 if international grants are available.",
        [settlements], p16, [["target_period", "2030"], ["condition", "international grants"]]),
    ],
    coverage: [
      { segmentId: s15, disposition: "covered", reason: "" },
      { segmentId: s16, disposition: "covered", reason: "" },
    ],
  };
}

function provider(extract = () => extraction(), review = () => ({ verdict: "pass", issues: [] })) {
  return {
    name: "test", model: "fixture", reasoningEffort: "fixture",
    run({ phase, payload }) {
      if (phase === "extract") return extract(payload);
      if (phase === "review") {
        return { ...review(payload), inspected: payload.segments.map((segment) => segment.id) };
      }
      if (phase === "reconcile") {
        return { decisions: payload.pairs.map(({ left, right }) => ({
          left: left.id, right: right.id,
          relation: left.statement.includes("2030") && right.statement.includes("2030")
            ? "same_claim" : "distinct",
        })) };
      }
      throw new Error(`Unexpected phase ${phase}`);
    },
  };
}

test("repairs a delivery stage that conflicts with the information type", async () => {
  let attempts = 0;
  const fixture = provider(() => {
    const { items, coverage } = extraction();
    const draft = { items: items.slice(0, 2), coverage: coverage.slice(0, 1) };
    if (++attempts === 1) draft.items[0].deliveryStage = "Delivered";
    return draft;
  });
  const report = await extractRegionalEvidence({ documents: [{ ...doc, pages: [doc.pages[0]] }], provider: fixture });
  assert.ok(attempts >= 2);
  assert.ok(report.claims.every((item) => item.deliveryStage === "Planned action"));
});

test("combines a forest-belt restatement across domains and keeps the distinct shared-quote action", async () => {
  const report = await extractRegionalEvidence({ documents: [doc], provider: provider() });
  assert.equal(report.status, "complete");
  assert.equal(report.claims.length, 2);
  const establishment = report.claims.find((claim) => claim.statement.includes("2030"));
  const schoolMaintenance = report.claims.find((claim) => claim.statement.includes("2028"));
  assert.deepEqual(establishment.domains, [forest, settlements]);
  assert.equal(establishment.evidence[0].id, schoolMaintenance.evidence[0].id);
  assert.deepEqual(establishment.evidence.map(({ page }) => page), [15, 16]);
  assert.ok(establishment.facets.some(({ kind, value }) => kind === "condition" && value.includes("grants")));
  assert.ok(establishment.facets.some(({ kind, value }) => kind === "target_period" && value === "2030"));
  assert.equal(report.coverage.length, 2);
  assert.deepEqual(report.coverage[1].claimIds, [establishment.id]);
  assert.equal(report.documents[0].sourceUrl, "https://example.org/plan.pdf");
});

test("combines identical extracted wording without dropping a separate supported domain label", async () => {
  const report = await extractRegionalEvidence({
    documents: [doc],
    provider: provider(() => {
      const result = extraction();
      const [establishment] = result.items;
      establishment.domains = [forest];
      result.items.push({ ...establishment, domains: [settlements] });
      return result;
    }),
  });
  assert.deepEqual(report.claims.find((claim) => claim.statement.includes("2030")).domains, [forest, settlements]);
});

test("retries when the source review finds a missing condition and rejects a repeated failure", async () => {
  const documents = [{ ...doc, pages: [doc.pages[0]] }];
  const progress = [];
  function initialOrRepaired(payload) {
    const result = extraction();
    result.items.pop();
    result.coverage.pop();
    if (!payload.repair) {
      result.items[0].statement = "The ministry will establish city forest belts by 2030.";
      result.items[0].facets = result.items[0].facets.slice(0, 1);
    } else {
      assert.equal(payload.repair.previous.items[0].statement, "The ministry will establish city forest belts by 2030.");
      assert.deepEqual(payload.repair.previous.items[1], result.items[1]);
    }
    return result;
  }
  function review(payload) {
    return payload.items[0].statement.includes("subject to international grants")
      ? { verdict: "pass", issues: [] }
      : { verdict: "repair", issues: [{ segmentId: s15, message: "Restore the stated grant condition." }] };
  }
  const result = await extractRegionalEvidence({
    documents, provider: provider(initialOrRepaired, review), onProgress: (event) => progress.push(event),
  });
  assert.ok(result.claims[0].statement.includes("subject to international grants"));
  const retry = progress.find((event) => event.phase === "repair");
  assert.equal(retry.page, 15);
  assert.match(retry.reason, /conditions/);
  assert.doesNotMatch(retry.reason, /grant/);
  await assert.rejects(() => extractRegionalEvidence({
    documents, provider: provider(() => initialOrRepaired({}), review),
  }), { code: "COVERAGE_FAILED", message: /physical page 15.*conditions/ });
});

test("keeps source review feedback after a revised draft fails deterministic verification", async () => {
  const issue = { segmentId: s15, message: "Restore the stated grant condition." };
  let attempt = 0;
  const result = await extractRegionalEvidence({
    documents: [{ ...doc, pages: [doc.pages[0]] }],
    provider: provider((payload) => {
      attempt += 1;
      const { items, coverage } = extraction();
      const candidate = { items: items.slice(0, 2), coverage: coverage.slice(0, 1) };
      if (attempt === 2) candidate.items[0].evidence[0].original = "An invented source quote.";
      if (attempt === 3) {
        assert.ok(payload.repair.issues.some((record) => record.message === issue.message));
        assert.ok(payload.repair.issues.some((record) => record.message.includes("does not match")));
        assert.equal(payload.repair.previous.items[0].evidence[0].original, "An invented source quote.");
      }
      return candidate;
    }, () => attempt === 1 ? { verdict: "repair", issues: [issue] } : { verdict: "pass", issues: [] }),
  });
  assert.equal(result.status, "complete");
});

test("rejects a fabricated quote, missing page disposition, or unsupported number in a claim or facet", async () => {
  const modifications = [
    [(result) => { result.items[0].evidence[0].original = "This was invented."; }, /does not match/],
    [(result) => { result.coverage.pop(); }, /lack a coverage disposition/],
    [(result) => { result.items[0].statement = investment.replace("2030", "2035"); }, /claim contains a number absent/],
    [(result) => { result.items[0].facets[0] = { kind: "quantity", value: "30", sourceValue: "30", evidenceIndex: 0 }; },
      /facet contains a number absent/],
  ];
  for (const [modify, message] of modifications) {
    await assert.rejects(() => extractRegionalEvidence({
      documents: [{ ...doc, pages: [doc.pages[0]] }], provider: provider(() => {
        const result = extraction();
        result.items.pop();
        result.coverage.pop();
        modify(result);
        return result;
      }),
    }), { code: "COVERAGE_FAILED", message });
  }
});

test("reviews and stores the anchored original for declared English even if the redundant English copy differs", async () => {
  const original = p15.replace("by 2030", "by\n2030");
  const entries = [
    Object.freeze({ segmentId: s16, original: p16, english: "A redundant English quote is inaccurate." }),
    Object.freeze({ segmentId: s15, original: p15, english: p15.replace("2030", "2035") }),
  ];
  const candidate = {
    items: [{
      ...action(s15, investment, [forest, settlements], p15),
      evidence: Object.freeze(entries),
      facets: [{ kind: "condition", value: "international grants", sourceValue: "international grants", evidenceIndex: 0 }],
    }],
    coverage: [
      { segmentId: s15, disposition: "covered", reason: "" },
      { segmentId: s16, disposition: "covered", reason: "" },
    ],
  };
  const report = await extractRegionalEvidence({
    documents: [{ ...doc, language: "English", pages: [{ page: 15, text: original }, doc.pages[1]] }],
    provider: provider(() => candidate, (payload) => {
      assert.deepEqual(payload.items[0].evidence, [
        { segmentId: s16, original: p16, english: p16 },
        { segmentId: s15, original, english: original },
      ]);
      assert.equal(payload.items[0].facets[0].evidenceIndex, 0);
      return { verdict: "pass", issues: [] };
    }),
  });
  const [claim] = report.claims;
  assert.equal(claim.sourceExcerpt, original);
  assert.equal(claim.englishExcerpt, original);
  assert.equal(claim.facets[0].evidenceId, claim.evidence.find(({ page }) => page === 16).id);
  assert.equal(candidate.items[0].evidence[1].english, p15.replace("2030", "2035"));
});

test("rejects changed numbers in English translations when the original language is non-English or unknown", async () => {
  const original = "Se establecerán cinturones forestales urbanos para 2030.";
  const wronglyTranslated = "Urban forest belts will be established by 2035.";
  for (const language of ["es", undefined]) {
    await assert.rejects(() => extractRegionalEvidence({
      documents: [{ ...doc, language, pages: [{ page: 15, text: original }] }],
      provider: provider(() => ({
        items: [{
          ...action(s15, "Urban forest belts will be established by 2030.", [forest], original),
          evidence: [{ segmentId: s15, original, english: wronglyTranslated }],
        }],
        coverage: [{ segmentId: s15, disposition: "covered", reason: "" }],
      })),
    }), { code: "COVERAGE_FAILED", message: /English excerpt changed or omitted source numbers/ });
  }
});

test("validates the spaced Belarus programme years in the claim and the anchored event period", async () => {
  const original = "State Programme “Energy Saving” for 2021 -2025 adopted by the Resolution of \n"
    + "the Council of Ministers of the Republic of Belarus of February 19, 2021,  \nNo. 103;";
  const statement = "Belarus adopted the Energy Saving State Programme for 2021-2025.";
  const report = await extractRegionalEvidence({
    documents: [{ ...doc, pages: [{ page: 15, text: original }] }],
    provider: provider(() => ({
      items: [{
        ...action(s15, statement, ["Energy"], original),
        facets: [{
          kind: "event_period", value: "2021-2025 programme period", sourceValue: "2021 -2025", evidenceIndex: 0,
        }],
      }],
      coverage: [{ segmentId: s15, disposition: "covered", reason: "" }],
    })),
  });
  assert.equal(report.claims[0].statement, statement);
  assert.equal(report.claims[0].sourceExcerpt, original);
  assert.equal(report.claims[0].facets[0].sourceValue, "2021 -2025");
});

test("validates translated calendar years without losing adjacent negative quantities or decimal precision", async () => {
  const original = "Programa 2021 -2025. Balance 2021 −2025 toneladas, 2021 -2025٫753 toneladas y 2021 -2025 kg.";
  const translated = "Programme 2021–2025. Balance 2021 −2025 tonnes, 2021 -2025.753 tonnes and 2021 -2025 kg.";
  const extract = (english) => extractRegionalEvidence({
    documents: [{ ...doc, language: "es", pages: [{ page: 15, text: original }] }],
    provider: provider(() => ({
      items: [{
        ...action(s15, "The programme covers 2021-2025.", ["Energy"], original),
        evidence: [{ segmentId: s15, original, english }],
      }],
      coverage: [{ segmentId: s15, disposition: "covered", reason: "" }],
    })),
  });
  assert.equal((await extract(translated)).claims[0].englishExcerpt, translated);
  for (const changed of [
    translated.replace("−2025 tonnes", "2025 tonnes"),
    translated.replace("-2025.753 tonnes", "-2025.75 tonnes"),
    translated.replace("-2025 kg", "2025 kg"),
  ]) {
    await assert.rejects(() => extract(changed),
      { code: "COVERAGE_FAILED", message: /English excerpt changed or omitted source numbers/ });
  }
});

test("preserves exact original line breaks and stores a separate verified-number English translation", async () => {
  const original = "Se establecerán cinturones forestales urbanos\npara 2030 si se reciben subvenciones.";
  const translated = "Urban forest belts will be established by 2030 if grants are received.";
  const report = await extractRegionalEvidence({
    documents: [{ ...doc, language: "es", pages: [{ page: 15, text: original }] }],
    provider: provider(() => ({
      items: [{
        ...action(s15, translated, [forest], original),
        evidence: [{ segmentId: s15, original: original.replace("\n", " "), english: translated }],
      }],
      coverage: [{ segmentId: s15, disposition: "covered", reason: "" }],
    })),
  });
  assert.equal(report.claims[0].sourceExcerpt, original);
  assert.equal(report.claims[0].englishExcerpt, translated);
  assert.equal(report.claims[0].evidence[0].start, 0);
  assert.equal(report.claims[0].evidence[0].end, original.length);
});

test("blocks blank unrecovered pages and accepts explicitly verified nontext pages", async () => {
  const noText = { ...doc, pages: [{ page: 1, text: "" }] };
  await assert.rejects(() => extractRegionalEvidence({ documents: [noText], provider: provider() }),
    { code: "PAGE_UNREADABLE" });
  noText.pages[0].status = "nontext";
  noText.pages[0].note = "Verified decorative cover with no text.";
  const report = await extractRegionalEvidence({ documents: [noText], provider: provider() });
  assert.equal(report.coverage[0].disposition, "nontext");
  assert.deepEqual(report.claims, []);
});

test("resumes verified batches only when the exact document text and settings match", async () => {
  const checkpointDir = mkdtempSync(join(tmpdir(), "policytracker-checkpoint-"));
  try {
    const first = await extractRegionalEvidence({ documents: [doc], provider: provider(), checkpointDir });
    const unavailable = { ...provider(), run() { throw new Error("Uncached provider call"); } };
    const recovered = await extractRegionalEvidence({ documents: [doc], provider: unavailable, checkpointDir });
    assert.deepEqual(recovered, first);
    const revised = { ...doc, pages: [{ page: 15, text: p15 + " Annex." }, doc.pages[1]] };
    await assert.rejects(() => extractRegionalEvidence({ documents: [revised], provider: unavailable, checkpointDir }),
      /Uncached provider call/);
  } finally {
    rmSync(checkpointDir, { recursive: true, force: true });
  }
});

test("recovers a rejected batch through narrower reviewed scopes and resumes approved halves", async () => {
  const checkpointDir = mkdtempSync(join(tmpdir(), "policytracker-split-"));
  const progress = [];
  const priorExtractCalls = [];
  let interrupt = true;
  const splitProvider = provider((payload) => {
    const ids = payload.segments.map((segment) => segment.id);
    priorExtractCalls.push(ids);
    const result = extraction();
    if (ids.length > 1) {
      result.coverage.pop();
      return result;
    }
    if (interrupt && ids[0] === s16) throw new Error("Interrupted after the first approved scope");
    const items = result.items.filter((item) => ids.includes(item.ownerSegmentId));
    if (ids[0] === s16) {
      items[0].evidence.push({ segmentId: s15, original: investment, english: investment });
    }
    return { items, coverage: result.coverage.filter((record) => ids.includes(record.segmentId)) };
  });
  const args = { documents: [doc], provider: splitProvider, checkpointDir, onProgress: (event) => progress.push(event) };
  try {
    await assert.rejects(() => extractRegionalEvidence(args), /Interrupted after the first approved scope/);
    assert.deepEqual(priorExtractCalls, [[s15, s16], [s15], [s16]]);
    const split = progress.find((event) => event.phase === "split");
    assert.equal(split.page, 15);
    assert.equal(split.endPage, 16);
    assert.equal(split.reason, "One or more owned source segments lack a coverage disposition.");

    interrupt = false;
    priorExtractCalls.length = 0;
    const resumed = await extractRegionalEvidence(args);
    assert.deepEqual(priorExtractCalls, [[s16]]);
    assert.deepEqual(resumed.coverage.map(({ segmentId, page }) => [segmentId, page]), [[s15, 15], [s16, 16]]);
    const establishment = resumed.claims.find((claim) => claim.statement.includes("2030"));
    assert.deepEqual(new Set(establishment.evidence.map(({ page }) => page)), new Set([15, 16]));
    assert.equal(resumed.method.batches, 2);
    assert.equal(resumed.method.batchSplits, 1);
  } finally {
    rmSync(checkpointDir, { recursive: true, force: true });
  }
});

test("keeps a reviewed sibling and retries the unresolved leaf using its last draft", async () => {
  const checkpointDir = mkdtempSync(join(tmpdir(), "policytracker-retained-"));
  const calls = [];
  let recover = false;
  const retainedProvider = provider((payload) => {
    const ids = payload.segments.map((segment) => segment.id);
    calls.push(ids);
    const result = extraction();
    if (ids.length > 1) {
      result.coverage.pop();
      return result;
    }
    if (recover) {
      assert.deepEqual(ids, [s15]);
      assert.equal(payload.repair.previous.items[1].statement, maintenance);
      assert.deepEqual(payload.repair.issues, [{ segmentId: s15, message: "Restore the stated grant condition." }]);
    }
    return {
      items: result.items.filter(({ ownerSegmentId }) => ids.includes(ownerSegmentId)),
      coverage: result.coverage.filter(({ segmentId }) => ids.includes(segmentId)),
    };
  }, (payload) => !recover && payload.segments[0].id === s15
    ? { verdict: "repair", issues: [{ segmentId: s15, message: "Restore the stated grant condition." }] }
    : { verdict: "pass", issues: [] });
  const args = { documents: [doc], provider: retainedProvider, checkpointDir };
  try {
    const progress = [];
    const retained = await extractRegionalEvidence({
      ...args, retainReviewed: true, onProgress: (event) => progress.push(event),
    });
    assert.equal(retained.status, "needs_review");
    assert.equal(retained.claims.length, 1);
    assert.equal(retained.claims[0].sourcePage, 16);
    assert.deepEqual(retained.sourceItems.map((item) => item.evidence[0].page), [16]);
    assert.deepEqual(retained.coverageSummary, {
      totalSegments: 2, reviewedSegments: 1, needsReviewSegments: 1, needsReviewPages: 1,
    });
    const unresolved = retained.coverage[0];
    assert.deepEqual(unresolved, {
      documentId: "sample", page: 15, segmentId: s15, start: 0, end: p15.length,
      disposition: "needs_review", reason: "Source review requested 1 correction involving conditions and scenarios.",
      claimIds: [],
    });
    assert.ok(progress.some(({ phase, page }) => phase === "needs_review" && page === 15));
    assert.deepEqual(calls, [[s15, s16], [s15], [s15], [s15], [s16]]);

    calls.length = 0;
    recover = true;
    const resumed = await extractRegionalEvidence(args);
    assert.deepEqual(calls, [[s15]]);
    assert.equal(resumed.status, "complete");
    assert.equal(resumed.claims.length, 2);
    assert.equal(resumed.coverageSummary.needsReviewSegments, 0);
  } finally {
    rmSync(checkpointDir, { recursive: true, force: true });
  }
});

test("CLI cleanly reports an unavailable provider without creating an output report", () => {
  const directory = mkdtempSync(join(tmpdir(), "policytracker-test-"));
  try {
    const input = join(directory, "input.json");
    const output = join(directory, "report.json");
    writeFileSync(input, JSON.stringify({ documents: [doc] }));
    const result = spawnSync(process.execPath, ["regional/extractor.mjs", "--input", input, "--output", output, "--retain-reviewed"], {
      env: { ...process.env, REGIONAL_AI_PROVIDER: "openai", OPENAI_API_KEY: "" },
      encoding: "utf8",
    });
    assert.equal(result.status, 2);
    assert.equal(JSON.parse(result.stdout.trim().split("\n").at(-1)).code, "PROVIDER_UNAVAILABLE");
    assert.equal(existsSync(output), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
