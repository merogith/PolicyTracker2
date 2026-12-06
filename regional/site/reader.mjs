import { citationsForEntry, evidenceCsv, findEvidence, indexCatalog, pdfLink, readRoute, routeLink, searchText, sourceLabels } from "./catalog-reader.mjs";
import { actionStages, compareActionStages } from "./action-scores.mjs";

const screens = [...document.querySelectorAll("[data-screen]")];
const pageSize = 25;
const formatNumber = new Intl.NumberFormat("en").format;
const $ = (selector) => document.querySelector(selector);
const form = $("#evidence-form");
const compareForm = $("#compare-form");
const scoreNumber = new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format;
const languageCodes = {
  albanian: "sq", armenian: "hy", azerbaijani: "az", belarusian: "be", bosnian: "bs", english: "en",
  georgian: "ka", greek: "el", kazakh: "kk", kyrgyz: "ky", macedonian: "mk", montenegrin: "cnr",
  romanian: "ro", russian: "ru", serbian: "sr", tajik: "tg", turkish: "tr", türkmen: "tk",
  turkmen: "tk", ukrainian: "uk", uzbek: "uz",
};

let index;
let loadFailed = false;

function node(tag, className, ...children) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.append(...children.flat());
  return element;
}

function anchor(text, href, className) {
  const element = node("a", className, text);
  element.href = href;
  return element;
}

function heading(text, id) {
  const element = node("h1", null, text);
  element.id = id;
  element.tabIndex = -1;
  return element;
}

function labelledScreen(screen, title) {
  const element = heading(title, `${screen.id}-heading`);
  screen.setAttribute("aria-labelledby", element.id);
  return element;
}

function plural(count, singular, multiple = `${singular}s`) {
  return `${formatNumber(count)} ${count === 1 ? singular : multiple}`;
}

function evidenceCounts(counts) {
  const parts = [];
  if (counts.claims) parts.push(plural(counts.claims, "finding"));
  if (counts.passages) parts.push(plural(counts.passages, "source passage"));
  if (counts.other) parts.push(plural(counts.other, "unclassified record"));
  return parts.join(", ") || "No findings published";
}

function show(screen, nav, title, focus = false) {
  for (const section of screens) section.hidden = section.id !== screen;
  for (const link of document.querySelectorAll("[data-nav]")) {
    if (link.dataset.nav === nav) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  document.title = title ? `${title} | Policy Tracker` : "Regional Policy Tracker";
  if (focus) {
    $(`#${screen} h1`).focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

function renderRegion() {
  const words = searchText($("#country-search").value).trim().split(/\s+/).filter(Boolean);
  const matches = index.countries.filter(({ name, id }) => words.every((word) => searchText(`${name} ${id}`).includes(word)));
  const tiles = matches.map(({ id, name, counts }) => {
    const coverage = counts.documents
      ? `${plural(counts.documents, "document")} · ${evidenceCounts(counts)}`
      : "No documents in this collection";
    return node("li", "country-tile", anchor([
      node("span", "country-code", id),
      node("span", null, node("span", "country-name", name), node("span", "country-detail", coverage)),
    ], routeLink(["country", id])));
  });
  $("#country-list").replaceChildren(...tiles);
  $("#region-status").textContent = words.length ? (matches.length ? plural(matches.length, "country", "countries") : "No countries match this search.") : "";
}

function initialiseCatalog() {
  const counts = index.counts;
  const recorded = index.countries.flatMap(({ documents }) => documents).filter(({ evidence }) => evidence.length).length;
  const stats = [
    ["Countries with documents", counts.countriesWithDocuments, counts.countriesWithDocuments === counts.countries ? null : counts.countries],
    ["Documents with evidence", recorded, counts.documents],
    ["Selected findings", counts.claims],
  ];
  if (counts.passages) stats.push(["Source passages", counts.passages]);
  $("#region-counts").classList.toggle("metrics-four", stats.length === 4);
  $("#region-counts").replaceChildren(...stats.map(([label, value, total]) => {
    const number = node("dd", null, formatNumber(value));
    if (total) number.append(node("span", "metric-total", ` of ${formatNumber(total)}`));
    return node("div", "metric", node("dt", null, label), number);
  }));
  $("#region-counts").hidden = false;
  $("#country-search-label").hidden = false;
  if (index.updated) $("#catalog-date").textContent = `Catalogue updated ${index.updated}`;
  renderRegion();
  renderTaxonomy();
}

function renderTaxonomy() {
  const sections = [["Domains", index.definitions.domains], ["Claim types", index.definitions.types]];
  if (!sections.every(([, definitions]) => definitions && Object.keys(definitions).length)) return;
  $("#taxonomy-definitions").replaceChildren(...sections.flatMap(([label, definitions]) => [
    node("h3", null, label),
    node("dl", "definitions", ...Object.entries(definitions).flatMap(([term, definition]) => [node("dt", null, term), node("dd", null, definition)])),
  ]));
}

function breadcrumbs(links) {
  const nav = node("nav", "breadcrumbs", ...links.map(([label, href]) => anchor(label, href)));
  nav.setAttribute("aria-label", "Related views");
  return nav;
}

function documentInfo(country, source) {
  const meta = [source.kind, source.language, source.pages ? plural(source.pages, "PDF page") : null, source.submitted].filter(Boolean).join(" · ");
  const title = node("h3", null, source.title);
  const details = node("div", null, title);
  if (meta) details.append(node("p", "document-meta", meta));
  const emptyLabel = source.localUpload ? "No findings returned" : "No findings published for this document";
  const count = source.evidence.length ? evidenceCounts(source.counters) : emptyLabel;
  details.append(node("p", "document-status", count));
  if (source.status && (source.evidence.length || source.localUpload)) details.append(node("p", "document-meta", source.status));
  if (Number.isInteger(source.analysis?.reviewedPages)) {
    const { reviewedPages, reviewIssuesPages = [] } = source.analysis;
    details.append(node("p", "document-meta", `${reviewedPages} of ${source.pages} PDF pages reviewed`));
    if (reviewIssuesPages.length) {
      const pages = node("p", null, `PDF ${reviewIssuesPages.length === 1 ? "page" : "pages"} `);
      for (const [index, page] of reviewIssuesPages.entries()) {
        if (index) pages.append(", ");
        const href = pdfLink(source.url, page, location.href);
        if (!href) {
          pages.append(String(page));
          continue;
        }
        const link = anchor(String(page), href);
        link.setAttribute("aria-label", `Open original PDF page ${page}`);
        pages.append(link);
      }
      details.append(node("details", "document-meta",
        node("summary", null, `${plural(reviewIssuesPages.length, "page")} with open review questions`),
        pages));
    }
  }
  for (const note of [source.scopeNote, source.sourceNotes].flat().filter(Boolean)) details.append(node("p", "document-meta", note));

  const controls = node("div", "document-links");
  const pdf = pdfLink(source.url, undefined, location.href);
  if (pdf) controls.append(anchor("Original PDF", pdf));
  if (source.evidence.length) controls.append(anchor("View evidence", routeLink(["evidence"], { country: country.id, document: source.id })));
  if (source.sha256) {
    const hash = node("details", "document-meta", node("summary", null, "PDF fingerprint"), node("code", null, source.sha256));
    details.append(hash);
  }
  const item = node("li", "document", details, controls);
  item.tabIndex = -1;
  return item;
}

function renderCountry(country, documentId, focus) {
  const screen = $("#country");
  const recordCount = country.counts.claims + country.counts.passages + country.counts.other;
  const intro = node("div", "country-head", node("div", null, labelledScreen(screen, country.name),
    node("p", "lead", `${plural(country.counts.documents, "policy document")} · ${evidenceCounts(country.counts)}`)));
  if (recordCount) intro.append(node("div", "country-actions",
    anchor("Search evidence", routeLink(["evidence"], { country: country.id }), "button solid"),
    anchor("Compare policy stages", "#compare", "button secondary")));
  screen.replaceChildren(breadcrumbs([["All countries", "#region"]]), intro, node("h2", null, "Policy documents"));
  if (country.documents.length) {
    const items = country.documents.map((source) => documentInfo(country, source));
    screen.append(node("ul", "document-list", ...items));
    show("country", "region", country.name, focus);
    if (documentId) {
      const position = country.documents.findIndex(({ id }) => id === documentId);
      items[position]?.focus();
    }
  } else {
    screen.append(node("p", "notice", "No documents are available for this country in the current collection."));
    show("country", "region", country.name, focus);
  }
}

function optionList(select, label, pairs, selected) {
  const options = [new Option(label, ""), ...pairs.map(([value, name]) => new Option(name, value))];
  if (selected && !options.some(({ value }) => value === selected)) options.push(new Option(`Unavailable (${selected})`, selected));
  select.replaceChildren(...options);
  select.value = selected ?? "";
}

function categoryPairs(values) {
  return values.map((value) => [value, value]);
}

const stageColumns = ["Committed", "Planned", "Underway", "Delivered"];

function renderCompare(params, focus) {
  const domain = index.domains.includes(params.get("domain")) ? params.get("domain") : "";
  const scope = params.get("scope") === "all" ? "all" : "latest";
  const sort = ["regional", "stage"].includes(params.get("sort")) ? params.get("sort") : "country";
  optionList(compareForm.elements.domain, "All domains", categoryPairs(index.domains), domain);
  compareForm.elements.scope.value = scope;
  compareForm.elements.sort.value = sort;
  const { rows, reference } = compareActionStages(index.countries, index.domains, scope, domain);
  const metric = sort === "regional" ? "regional" : "raw";
  if (sort !== "country") rows.sort((a, b) => (b[metric] ?? -1) - (a[metric] ?? -1) || a.name.localeCompare(b.name, "en"));
  $("#comparison-summary").textContent = reference.size >= 2
    ? `Regional reference uses ${reference.size} countries with documented actions. The average action stage was ${scoreNumber(reference.mean)}/100.`
    : `${plural(reference.size, "country", "countries")} can enter the regional reference. A regional score requires at least two.`;
  const columns = ["Country and sources", ...stageColumns, "Average stage", "Regional score"];
  const head = node("thead", null, node("tr", null, ...columns.map((label) => {
    const cell = node("th", null, label);
    cell.scope = "col";
    return cell;
  })));
  const rowCell = (label, className, value) => node("td", className,
    node("span", "comparison-cell-label", label), node("span", null, value));
  const body = node("tbody", null, ...rows.map((row) => {
    const hint = [];
    if (row.documents.length === 1) {
      const { id, title, submitted } = row.documents[0];
      hint.push(anchor([title, submitted].filter(Boolean).join(" · "), routeLink(["country", row.id, id])));
    } else if (row.documents.length) hint.push(node("span", null, plural(row.documents.length, "PDF")));
    else hint.push(node("span", null, "No matching source"));
    const notes = [];
    if (row.joint) notes.push("Joint EU submission");
    if (row.documents.length && !row.complete) notes.push("Page review in progress");
    if (row.flags) notes.push(`${plural(row.flags, "page")} with open questions`);
    const location = node("th", "comparison-country", anchor(row.name, routeLink(["country", row.id])),
      node("span", "comparison-source", ...hint), notes.length ? node("span", "comparison-source", notes.join(" · ")) : []);
    location.scope = "row";
    const stageCells = actionStages.map((stage, i) => {
      if (!row.actions) return rowCell(stageColumns[i], "comparison-stage", "—");
      if (!row.counts[stage]) return rowCell(stageColumns[i], "comparison-stage", "0");
      const link = anchor(formatNumber(row.counts[stage]), routeLink(["evidence"], {
        country: row.id, domain, stage, scope: "score", document: row.documents.length === 1 ? row.documents[0].id : "",
      }));
      link.setAttribute("aria-label", `${row.name} ${stage} evidence (${row.counts[stage]} documented actions)`);
      return rowCell(stageColumns[i], "comparison-stage", link);
    });
    return node("tr", null, location, ...stageCells,
      rowCell("Average stage", "comparison-average", row.raw === null ? "—" : `${scoreNumber(row.raw)}/100`),
      rowCell("Regional score", "comparison-regional", row.regional === null ? "—" : `${scoreNumber(row.regional)}/100`));
  }));
  const table = node("table", "comparison-table", node("caption", "visually-hidden", "Documented action stage by country"), head, body);
  table.setAttribute("role", "table");
  for (const [selector, role] of [["thead, tbody", "rowgroup"], ["tr", "row"], ["thead th", "columnheader"], ["tbody th", "rowheader"], ["td", "cell"]]) {
    for (const item of table.querySelectorAll(selector)) item.setAttribute("role", role);
  }
  $("#comparison-results").replaceChildren(table);
  show("compare", "compare", "Compare policy stages", focus);
}

function entryMetadata(entry) {
  const { claim, domains, source } = entry;
  const labels = [node("span", `record-label ${source}`, sourceLabels[source])];
  if (claim.type) labels.push(node("span", null, claim.type));
  if (domains.length) labels.push(node("span", null, domains.join(", ")));
  if (claim.stage) labels.push(node("span", null, claim.stage));
  return node("div", "metadata", ...labels);
}

function entryTitle({ claim, source }) {
  if (source === "source-passage" && (!claim.statement || claim.statement === claim.quote)) {
    return claim.page ? `Source passage on PDF page ${claim.page}` : sourceLabels[source];
  }
  return claim.statement || sourceLabels[source];
}

function evidenceItem(entry, params) {
  const { country, document: source, claim } = entry;
  const title = anchor(entryTitle(entry), routeLink(["evidence", source.id, claim.id], params));
  const description = node("p", "document-meta", [country.name, source.title, claim.page ? `PDF page ${claim.page}` : null].filter(Boolean).join(" · "));
  const item = node("article", "evidence-item", entryMetadata(entry), node("h2", null, title), description);
  const quote = claim.english || claim.quote || claim.evidence?.[0]?.englishExcerpt || claim.evidence?.[0]?.originalExcerpt;
  if (quote && quote !== claim.statement) {
    const snippet = quote.replace(/\s+/g, " ");
    const excerpt = snippet.length <= 200 ? snippet : `${snippet.slice(0, 197).trimEnd()}…`;
    item.append(node("p", "source-preview", `“${excerpt}”`));
  }
  return item;
}

function renderEvidence(params, focus) {
  form.elements.q.value = params.get("q") ?? "";
  optionList(form.elements.country, "All countries", index.countries.map(({ id, name }) => [id, name]), params.get("country"));
  optionList(form.elements.domain, "All domains", categoryPairs(index.domains), params.get("domain"));
  optionList(form.elements.type, "All claim types", categoryPairs(index.types), params.get("type"));
  optionList(form.elements.stage, "All action stages", categoryPairs(actionStages), params.get("stage"));
  const recordCounts = { "anchored-claim": index.counts.claims, "source-passage": index.counts.passages, unclassified: index.counts.other };
  const sourceOptions = Object.entries(sourceLabels).filter(([id]) => recordCounts[id]);
  const source = params.get("source");
  const hideSourceFilter = sourceOptions.length < 2 && !source;
  $("#source-filter").hidden = hideSourceFilter;
  form.classList.toggle("filters-four", hideSourceFilter);
  optionList(form.elements.source, "All record types", sourceOptions, source);

  const results = findEvidence(index, params);
  $("#download-results").disabled = results.length === 0;
  const totalPages = Math.max(1, Math.ceil(results.length / pageSize));
  const page = Math.min(totalPages, Math.max(1, Number.parseInt(params.get("page"), 10) || 1));
  const first = (page - 1) * pageSize;
  const last = Math.min(first + pageSize, results.length);
  $("#evidence-status").textContent = results.length > pageSize
    ? `${formatNumber(first + 1)}–${formatNumber(last)} of ${plural(results.length, "result")}`
    : plural(results.length, "result");
  const activeDocument = params.get("document");
  const scoped = $("#evidence-scope");
  scoped.replaceChildren();
  if (activeDocument) {
    const broader = new URLSearchParams(params);
    broader.delete("document");
    broader.delete("page");
    const source = index.documentsById.get(activeDocument);
    scoped.append(`${source?.title ?? "Unavailable document"} `, anchor("Show all documents", routeLink(["evidence"], broader)));
  }
  $("#clear-filters").hidden = ![...params.keys()].some((key) => key !== "page");

  const list = $("#evidence-list");
  list.replaceChildren(...results.slice(first, last).map((entry) => evidenceItem(entry, params)));
  if (!results.length) list.append(node("p", "notice", "No evidence matches these filters. Try another word or clear your filters."));

  const pagination = $("#evidence-pages");
  pagination.replaceChildren();
  pagination.hidden = totalPages <= 1;
  const pageLink = (n, label) => {
    const next = new URLSearchParams(params);
    if (n === 1) next.delete("page");
    else next.set("page", n);
    return anchor(label, routeLink(["evidence"], next), "button secondary");
  };
  if (page > 1) pagination.append(pageLink(page - 1, "Previous page"));
  pagination.append(node("span", "muted", `Page ${page} of ${totalPages}`));
  if (page < totalPages) pagination.append(pageLink(page + 1, "Next page"));
  show("evidence", "evidence", "Evidence explorer", focus);
}

function sourceQuote(evidence) {
  const source = evidence.document;
  const pdf = pdfLink(source.url, evidence.page, location.href);
  const original = evidence.originalExcerpt;
  const quote = node("div", "source-quote", node("h3", null, "Original quotation"));
  const tableLayout = evidence.textOrigin === "PDF table layout";
  if (tableLayout || /ocr|transcri/i.test(evidence.textOrigin ?? "")) {
    quote.append(node("p", "document-meta", evidence.textOrigin));
  }
  if (original) {
    const block = node("blockquote", tableLayout ? "source-table" : null, original);
    const language = String(source.language ?? "").toLowerCase();
    if (languageCodes[language]) block.lang = languageCodes[language];
    if (pdf) block.cite = pdf;
    quote.append(block);
  } else {
    quote.append(node("p", "muted", "Original quotation unavailable."));
  }
  if (evidence.englishExcerpt) {
    const english = node("blockquote", null, evidence.englishExcerpt);
    english.lang = "en";
    quote.append(node("div", "translation", node("h3", null, "English translation"), english));
  }
  const citation = evidence.page ? `${source.title}, PDF page ${evidence.page}` : source.title;
  quote.append(node("p", "source-link", pdf ? anchor(citation, pdf) : citation));
  return quote;
}

function renderRecord(entry, params, focus) {
  const screen = $("#record");
  const { country, document: source } = entry;
  const title = entryTitle(entry);
  const citations = citationsForEntry(index, entry);
  screen.replaceChildren(
    breadcrumbs([["Back to evidence", routeLink(["evidence"], params)], [country.name, routeLink(["country", country.id, source.id])]]),
    node("article", "record-body", entryMetadata(entry), labelledScreen(screen, title),
      node("h2", null, citations.length > 1 ? "Source evidence" : "Source"),
      ...citations.map(sourceQuote)),
  );
  show("record", "evidence", title, focus);
}

function renderMessage(title, message, focus) {
  const screen = $("#unavailable");
  screen.replaceChildren(labelledScreen(screen, title), node("p", null, message), node("p", null, anchor("Browse countries", "#region")));
  show("unavailable", null, title, focus);
}

function renderRoute(focus = false) {
  const { path, params } = readRoute(location.hash);
  const [view, id, key] = path;
  if (view === "method" || view === "intake") {
    show(view, view, view === "method" ? "Methodology" : "Add documents", focus);
    return;
  }
  if (view === "region" || view === "main") {
    show("region", "region", null, focus);
    return;
  }
  if (!index) {
    renderMessage(loadFailed ? "Catalogue unavailable" : "Loading catalogue", loadFailed ? "Reload the page to try again." : "Preparing country information and evidence.", focus);
    return;
  }
  if (view === "country") {
    const country = index.countries.find(({ id: countryId }) => countryId === id);
    if (country && (!key || country.documents.some(({ id: docId }) => docId === key))) {
      renderCountry(country, key, focus);
      return;
    }
  }
  if (view === "compare") {
    renderCompare(params, focus);
    return;
  }
  if (view === "evidence") {
    if (!id) {
      renderEvidence(params, focus);
      return;
    }
    const source = index.documentsById.get(id);
    const correctedId = source?.reviewRedirects && Object.hasOwn(source.reviewRedirects, key) ? source.reviewRedirects[key] : null;
    let entry = source?.evidence.find(({ claim }) => claim.id === (correctedId ?? key));
    const archived = !entry && source?.earlierHighlights?.find(({ id: claimId }) => claimId === key);
    if (archived) {
      const country = index.countries.find(({ documents }) => documents.includes(source));
      entry = { country, document: source, claim: archived, domains: archived.domains, source: archived.sourceKind };
    }
    if (entry) {
      renderRecord(entry, params, focus);
      if (correctedId) $("#record article h1").after(node("p", "notice", "This finding was updated after source review."));
      if (archived) $("#record article h1").after(node("p", "notice", "Saved finding from the first edition of the tracker."));
      return;
    }
  }
  renderMessage("Page unavailable", "This link does not match a country, document or evidence record in the catalogue.", focus);
}

document.body.classList.add("enhanced");
$(".skip-link").addEventListener("click", (event) => {
  event.preventDefault();
  $("#main").focus();
});
$("#country-search").addEventListener("input", renderRegion);

compareForm.addEventListener("submit", (event) => event.preventDefault());
compareForm.addEventListener("change", () => {
  const params = new URLSearchParams(new FormData(compareForm));
  history.replaceState(null, "", routeLink(["compare"], params));
  renderCompare(params, false);
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const params = new URLSearchParams(new FormData(form));
  params.set("q", params.get("q").trim());
  const current = readRoute(location.hash).params;
  if (current.get("country") === params.get("country") && current.get("document")) params.set("document", current.get("document"));
  if (current.get("scope") === "score" && params.get("stage")) params.set("scope", "score");
  const next = routeLink(["evidence"], params);
  if (location.hash === next) renderEvidence(params, false);
  else location.hash = next;
});

$("#download-results").addEventListener("click", () => {
  const results = findEvidence(index, readRoute(location.hash).params);
  const csv = evidenceCsv(index, results, location.href);
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const download = anchor("", url);
  download.download = "policy-tracker-evidence.csv";
  document.body.append(download);
  download.click();
  download.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

window.addEventListener("hashchange", () => renderRoute(true));
renderRoute();

try {
  const response = await fetch(new URL("./catalog.json", import.meta.url));
  if (!response.ok) throw new Error(`Catalogue request returned HTTP ${response.status}`);
  const catalog = await response.json();
  if (catalog.localWorkspace === true) {
    const intake = new URL("../", import.meta.url);
    document.querySelector('[data-nav="intake"]').href = intake.href;
    document.querySelector("#intake .button").href = intake.href;
    document.querySelector('footer a[href="./snapshot.html"]').href =
      "https://merogith.github.io/PolicyTracker2/snapshot.html";
    if (readRoute(location.hash).path[0] === "intake") location.replace(intake.href);
  }
  index = indexCatalog(catalog);
  if (catalog.coverage) {
    const { reviewedPages, physicalPages, editionsReviewComplete, editionsFullyExamined = editionsReviewComplete, documents, flaggedPages, resolvedReviewPages } = catalog.coverage;
    const resolved = resolvedReviewPages ? ` Focused review resolved questions on ${plural(resolvedReviewPages, "page")}.` : "";
    $("#review-coverage").textContent = `Page-by-page review has examined ${reviewedPages.toLocaleString()} of ${physicalPages.toLocaleString()} PDF pages. All pages have been examined in ${editionsFullyExamined} of ${documents} editions.${resolved} ${flaggedPages.toLocaleString()} reviewed ${flaggedPages === 1 ? "page has" : "pages have"} open questions.`;
  }
  initialiseCatalog();
  renderRoute();
} catch (error) {
  console.error("Unable to load the policy catalogue", error);
  loadFailed = true;
  $("#region-status").replaceChildren("The catalogue could not be loaded. ", anchor("Reload this page", location.href), ".");
  renderRoute();
}
