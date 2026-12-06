import { isScoredAction, selectActionEvidence } from "./action-scores.mjs";

const filterKeys = ["country", "document", "domain", "type", "stage", "source", "q", "page", "scope", "sort", "hazard", "metric"];

export const sourceLabels = {
  "source-passage": "Source passage",
  "anchored-claim": "Finding",
  unclassified: "Unclassified record",
};

export function searchText(value) {
  return String(value ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/ı/g, "i");
}

function evidenceCounts(entries) {
  return {
    passages: entries.filter(({ source }) => source === "source-passage").length,
    claims: entries.filter(({ source }) => source === "anchored-claim").length,
    other: entries.filter(({ source }) => source === "unclassified").length,
  };
}

export function indexCatalog(catalog) {
  const entries = [];
  const documentsById = new Map();
  const countries = [...catalog.countries].sort((a, b) => a.name.localeCompare(b.name, "en")).map((country) => {
    const records = [];
    const documents = country.documents.map((document) => {
      const evidence = document.claims.map((claim) => {
        const domains = [...new Set([claim.domain, ...(claim.domains ?? [])].filter(Boolean))];
        const source = Object.prototype.hasOwnProperty.call(sourceLabels, claim.sourceKind) ? claim.sourceKind : "unclassified";
        const excerpts = (claim.evidence ?? []).flatMap((item) => [item.originalExcerpt, item.englishExcerpt]);
        const text = searchText([
          country.name, country.id, document.title, document.kind, claim.statement,
          claim.quote, claim.english, claim.type, claim.stage, ...domains, ...excerpts,
        ].filter(Boolean).join(" "));
        return { country, document, claim, domains, source, text };
      });
      records.push(...evidence);
      const indexed = { ...document, counters: evidenceCounts(evidence), evidence };
      documentsById.set(document.id, indexed);
      return indexed;
    });
    entries.push(...records);
    return { ...country, documents, counts: { documents: documents.length, ...evidenceCounts(records) } };
  });

  return {
    countries,
    documentsById,
    entries,
    domains: [...new Set([...(catalog.domains ?? []), ...entries.flatMap(({ domains }) => domains)])],
    types: [...new Set([...(catalog.types ?? []), ...entries.map(({ claim }) => claim.type).filter(Boolean)])],
    definitions: catalog.definitions ?? {},
    counts: {
      countries: countries.length,
      countriesWithDocuments: countries.filter(({ documents }) => documents.length).length,
      documents: documentsById.size,
      ...evidenceCounts(entries),
    },
    updated: catalog.updated,
  };
}

export function findEvidence(index, params) {
  const words = searchText(params.get("q")).trim().split(/\s+/).filter(Boolean);
  const countryId = params.get("country");
  const documentId = params.get("document");
  const domain = params.get("domain");
  const type = params.get("type");
  const stage = params.get("stage");
  const scope = params.get("scope");
  const scoreScope = scope === "score-latest" ? "latest" : ["score", "score-all"].includes(scope) ? "all" : null;
  const scored = scoreScope && new Set(index.countries.filter((c) => !countryId || c.id === countryId)
    .flatMap((c) => selectActionEvidence(c, scoreScope, domain || "")));
  const sourceKind = params.get("source");
  return index.entries.filter(({ country, document, claim, domains, source, text }) => (
    (!countryId || country.id === countryId) &&
    (!documentId || document.id === documentId) &&
    (!domain || domains.includes(domain)) &&
    (!type || claim.type === type) &&
    (!stage || (claim.stage === stage && isScoredAction(claim))) &&
    (!scored || scored.has(claim)) &&
    (!sourceKind || source === sourceKind) &&
    words.every((word) => text.includes(word))
  ));
}

export function routeLink(path, options = {}) {
  const input = new URLSearchParams(options);
  const params = new URLSearchParams();
  for (const key of filterKeys) {
    const value = input.get(key);
    if (value) params.set(key, value);
  }
  const query = params.toString();
  return `#${path.map(encodeURIComponent).join("/")}${query ? `?${query}` : ""}`;
}

export function readRoute(hash) {
  const [route, query] = hash.replace(/^#/, "").split(/\?(.*)/s, 2);
  try {
    return { path: (route || "region").split("/").map(decodeURIComponent), params: new URLSearchParams(query) };
  } catch {
    return { path: ["not-found"], params: new URLSearchParams() };
  }
}

export function pdfLink(source, page, base) {
  if (!source) return null;
  try {
    const url = new URL(source, base);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    if (Number.isInteger(Number(page)) && Number(page) > 0) url.hash = `page=${page}`;
    return url.href;
  } catch {
    return null;
  }
}

export function citationsForEntry(index, entry) {
  const { claim, document } = entry;
  const citations = claim.evidence?.length ? claim.evidence : [{
    documentId: document.id, page: claim.page, originalExcerpt: claim.quote, englishExcerpt: claim.english,
  }];
  return citations.map((citation) => ({
    ...citation,
    document: index.documentsById.get(citation.documentId) ?? document,
  }));
}

function quoteCsv(value) {
  const text = String(value ?? "");
  const spreadsheetFormula = /^[\s\u0000-\u001f]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text);
  return `"${spreadsheetFormula ? "'" : ""}${text.replace(/"/g, '""')}"`;
}

export function evidenceCsv(index, entries, base) {
  const rows = [[
    "Country", "Document", "Finding ID", "Record type", "Statement", "Domains", "Claim type",
    "Stage", "Citation document", "Original quotation", "English translation", "PDF page", "Source URL",
  ]];
  for (const entry of entries) {
    const { country, document, claim, domains, source } = entry;
    for (const citation of citationsForEntry(index, entry)) {
      rows.push([
        country.name, document.title, claim.id, sourceLabels[source], claim.statement, domains.join(" | "),
        claim.type, claim.stage, citation.document.title, citation.originalExcerpt, citation.englishExcerpt,
        citation.page, pdfLink(citation.document.url, citation.page, base),
      ]);
    }
  }
  return `\ufeff${rows.map((row) => row.map(quoteCsv).join(",")).join("\r\n")}\r\n`;
}
