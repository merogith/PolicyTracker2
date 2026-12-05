import assert from "assert";
import { readFileSync } from "fs";

const cases = [];
const test = (name, run) => cases.push({ name, run });
const reader = import("../site/catalog-reader.mjs").catch(() => null);

const catalog = {
  countries: [
    { id: "TUR", name: "Türkiye", documents: [
      { id: "TUR-NDC", title: "National Contribution", claims: [
        { id: "A", statement: "Flood protection", quote: "Sel riski", english: "Flood risk", domain: "Water", domains: ["Land"], type: "Plan", sourceKind: "anchored-claim" },
        { id: "B", statement: "Flood protection", quote: "Sel yönetimi", domain: "Water", type: "Passage", sourceKind: "source-passage" },
      ] },
      { id: "TUR-OTHER", title: "Adaptation Annex", claims: [] },
    ] },
    { id: "ARM", name: "Armenia", documents: [] },
  ],
};

test("counts source passages and anchored claims separately while retaining countries without documents", ({ indexCatalog }) => {
  const { countries, counts } = indexCatalog(catalog);
  assert.deepStrictEqual(counts, { countries: 2, countriesWithDocuments: 1, documents: 2, passages: 1, claims: 1, other: 0 });
  assert.strictEqual(countries[0].name, "Armenia");
  assert.strictEqual(countries[0].counts.documents, 0);
});

test("finds unaccented country names and terms distributed across evidence fields", ({ indexCatalog, findEvidence }) => {
  const index = indexCatalog(catalog);
  assert.deepStrictEqual(findEvidence(index, new URLSearchParams({ q: "turkiye flood risk katkı" })), []);
  assert.deepStrictEqual(findEvidence(index, new URLSearchParams({ q: "turkiye flood risk" })).map(({ claim }) => claim.id), ["A"]);
});

test("combines the country, document, domain, type and record filters", ({ indexCatalog, findEvidence }) => {
  const index = indexCatalog(catalog);
  const filters = new URLSearchParams({ country: "TUR", document: "TUR-NDC", domain: "Land", type: "Plan", source: "anchored-claim" });
  assert.deepStrictEqual(findEvidence(index, filters).map(({ claim }) => claim.id), ["A"]);
  filters.set("source", "source-passage");
  assert.deepStrictEqual(findEvidence(index, filters), []);
});

test("evidence links round-trip encoded IDs and search context", ({ readRoute, routeLink }) => {
  const link = routeLink(["evidence", "C/2025", "A B"], { country: "CYP", q: "flood water", page: 2 });
  assert.strictEqual(link, "#evidence/C%2F2025/A%20B?country=CYP&q=flood+water&page=2");
  const { path, params } = readRoute(link);
  assert.deepStrictEqual(path, ["evidence", "C/2025", "A B"]);
  assert.strictEqual(params.get("q"), "flood water");
});

test("page links preserve the PDF query string, replace an old fragment and reject executable URLs", ({ pdfLink }) => {
  const base = "https://merogith.github.io/PolicyTracker2/";
  assert.strictEqual(pdfLink("./sources/report.pdf?raw=1#title", 12, base), "https://merogith.github.io/PolicyTracker2/sources/report.pdf?raw=1#page=12");
  assert.strictEqual(pdfLink("javascript:alert(1)", 12, base), null);
  assert.strictEqual(pdfLink("", 12, base), null);
});

test("CSV includes all matching records and retains each citation on its own row", ({ indexCatalog, findEvidence, evidenceCsv }) => {
  const withCitations = JSON.parse(JSON.stringify(catalog));
  const [main, annex] = withCitations.countries[0].documents;
  main.url = "./original.pdf";
  annex.url = "./annex.pdf?download=1";
  main.claims[0].evidence = [
    { documentId: main.id, page: 5, originalExcerpt: 'Sel "riski"\nTürkiye', englishExcerpt: "Flood risk" },
    { documentId: annex.id, page: 12, originalExcerpt: '  =HYPERLINK("bad")', englishExcerpt: "@example" },
  ];
  main.claims[1].page = 9;
  const index = indexCatalog(withCitations);
  const matches = findEvidence(index, new URLSearchParams({ country: "TUR", page: "2" }));
  const csv = evidenceCsv(index, matches, "https://merogith.github.io/PolicyTracker2/");
  assert.ok(csv.startsWith('\ufeff"Country"'), "includes a UTF-8 byte order mark for spreadsheet readers");
  assert.ok(csv.includes('"Sel ""riski""\nTürkiye","Flood risk","5","https://merogith.github.io/PolicyTracker2/original.pdf#page=5"'));
  assert.ok(csv.includes('"Adaptation Annex"') && csv.includes('"\'  =HYPERLINK(""bad"")","\'@example","12","https://merogith.github.io/PolicyTracker2/annex.pdf?download=1#page=12"'));
  assert.ok(csv.includes('"Sel yönetimi","","9","https://merogith.github.io/PolicyTracker2/original.pdf#page=9"'), "exports records without a citations array");
  assert.strictEqual(csv.split("\r\n").length, 5, "one header, three citation rows and a final line break");
});

test("the shared taxonomy guide defines every reader and runtime label", ({ indexCatalog }) => {
  const taxonomy = JSON.parse(readFileSync(new URL("../reader-taxonomy.json", import.meta.url), "utf8"));
  const guide = indexCatalog({ ...catalog, ...taxonomy }).definitions;
  assert.strictEqual(taxonomy.domains.length, 15);
  assert.strictEqual(taxonomy.types.length, 8);
  for (const category of ["domains", "types"]) {
    assert.deepStrictEqual(Object.keys(guide[category]).sort(), [...taxonomy[category]].sort());
    assert.ok(Object.values(guide[category]).every((definition) => definition.length > 10));
  }
});

const implementation = await reader;
assert.ok(implementation, "The reader catalog module must expose search, navigation and source links");
for (const { name, run } of cases) {
  run(implementation);
  console.log(`PASS ${name}`);
}
