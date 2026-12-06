import { citationsForEntry, evidenceCsv, findEvidence, indexCatalog, pdfLink, readRoute, routeLink, searchText, sourceLabels } from "./catalog-reader.mjs";
import { actionStages, compareActionStages } from "./action-scores.mjs";
import { buildDashboard, filterRiskEvidence, hazards } from "./dashboard-data.mjs";
import { indexedSeries, regionalSeries } from "./indicators.mjs";

const screens = [...document.querySelectorAll("[data-screen]")];
const pageSize = 25;
const formatNumber = new Intl.NumberFormat("en").format;
const $ = (selector) => document.querySelector(selector);
const form = $("#evidence-form");
const compareForm = $("#compare-form");
const riskForm = $("#risk-form");
const indicatorForm = $("#indicator-form");
const scoreNumber = new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format;
const languageCodes = {
  albanian: "sq", armenian: "hy", azerbaijani: "az", belarusian: "be", bosnian: "bs", english: "en",
  georgian: "ka", greek: "el", kazakh: "kk", kyrgyz: "ky", macedonian: "mk", montenegrin: "cnr",
  romanian: "ro", russian: "ru", serbian: "sr", tajik: "tg", turkish: "tr", türkmen: "tk",
  turkmen: "tk", ukrainian: "uk", uzbek: "uz",
};

let index;
let dashboard;
let loadFailed = false;
let indicatorData;
let indicatorRequest;
let indicatorFailed = false;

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
    [counts.countriesWithDocuments === counts.countries ? "Countries" : "Countries with documents",
      counts.countriesWithDocuments, counts.countries],
    [recorded === counts.documents ? "Documents" : "Documents with evidence", recorded, counts.documents],
    ["Findings", counts.claims],
  ];
  if (counts.passages) stats.push(["Source passages", counts.passages]);
  $("#region-counts").replaceChildren(...stats.map(([label, value, total]) => {
    const number = node("dd", null, formatNumber(value));
    if (total && total !== value) number.append(node("span", "metric-total", ` of ${formatNumber(total)}`));
    return node("div", "metric", node("dt", null, label), number);
  }));
  $("#region-counts").hidden = false;
  $("#country-search-label").hidden = false;
  dashboard = buildDashboard(index);
  renderRegionalDashboard();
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

function breadcrumbs(label, links) {
  const nav = node("nav", "breadcrumbs", ...links.map(([label, href]) => anchor(label, href)));
  nav.setAttribute("aria-label", label);
  return nav;
}

const reviewCategories = {
  "contradictory-source": "Conflicting source values",
  "detail-not-reported": "Detail absent from the source",
  "unlabelled-figure": "Unlabelled figure value",
  "unclear-scope": "Unclear scope or attribution",
  "unreadable-source": "Source detail unreadable",
};

function reviewNotes(source) {
  const notes = source.analysis?.reviewNotes ?? [];
  if (!notes.length) return [];
  return node("details", "review-notes", node("summary", null, `${plural(notes.length, "source review note")}`),
    node("ul", "review-note-list", ...notes.map((item) => {
      const label = reviewCategories[item.category] ?? "Editorial follow-up";
      const href = pdfLink(source.url, item.page, location.href);
      const title = href ? anchor(`PDF page ${item.page}`, href) : node("span", null, `PDF page ${item.page}`);
      const related = [...new Set((item.proof ?? []).map(({ page }) => page))].filter((page) => page !== item.page)
        .map((page) => {
          const other = pdfLink(source.url, page, location.href);
          return other ? anchor(`PDF page ${page}`, other) : node("span", null, `PDF page ${page}`);
        });
      return node("li", null, node("div", "review-note-heading", title, node("strong", null, label)),
        node("p", null, item.note), related.length ? node("div", "review-note-related", ...related) : []);
    })));
}

function barPanel(title, rows, description) {
  const maximum = Math.max(1, ...rows.map(({ count }) => count));
  const chart = node("ul", "dashboard-bars");
  for (const { label, count, href } of rows) {
    const fill = node("span", "dashboard-bar-fill");
    fill.style.width = `${100 * count / maximum}%`;
    const track = node("span", "dashboard-bar-track", fill);
    track.setAttribute("aria-hidden", "true");
    const body = [node("span", "dashboard-bar-label", label), node("span", "dashboard-bar-count", formatNumber(count)), track];
    chart.append(node("li", null, count && href ? anchor(body, href, "dashboard-bar") : node("span", "dashboard-bar", body)));
  }
  return node("section", "dashboard-panel", node("h2", null, title),
    description ? node("p", "dashboard-note", description) : [],
    rows.length ? chart : node("p", "notice", "No matching findings in the supplied documents."));
}

function renderRegionalDashboard() {
  const slot = $("#regional-dashboard");
  const topics = [...dashboard.domains].sort((a, b) => b.findings - a.findings).filter((d) => d.findings).slice(0, 7);
  const counts = hazards.map(({ id, label }) => ({ label, count: dashboard.countries.reduce((sum, c) => sum + (c.byHazard.get(id) ?? 0), 0),
    href: routeLink(["risk"], { hazard: id }) })).sort((a, b) => b.count - a.count);
  slot.replaceChildren(
    barPanel("Findings by domain", topics.map(({ id, findings }) => ({ label: id, count: findings, href: routeLink(["evidence"], { domain: id, source: "anchored-claim" }) })),
      `Top ${topics.length} domains. Findings can span domains.`),
    barPanel("Findings by hazard", counts, "A finding can cover more than one hazard.")
  );
  slot.hidden = false;
}

function countryDashboard(country) {
  const profile = dashboard.byCountry.get(country.id);
  const { rows: [stages] } = compareActionStages([country], index.domains, "all");
  const topicRows = [...profile.byDomain].sort(([, a], [, b]) => b - a).slice(0, 6).map(([domain, count]) => ({
    label: domain, count, href: routeLink(["evidence"], { country: country.id, domain, source: "anchored-claim" }),
  }));
  const stageRows = actionStages.map((stage, i) => ({ label: stageColumns[i], count: stages.counts[stage],
    href: routeLink(["evidence"], { country: country.id, stage, scope: "score-all" }) }));
  return node("div", "dashboard-grid country-dashboard", barPanel("Top domains by findings", topicRows),
    barPanel("Documented action stages", stageRows, stages.actions
      ? `${formatNumber(stages.actions)} staged findings, ${scoreNumber(stages.raw)}% underway or delivered.`
      : "No staged findings in these documents."));
}

function documentInfo(country, source) {
  const title = node("h3", null, source.title);
  const details = node("div", null, title);
  const emptyLabel = source.localUpload ? "No findings returned" : "No findings published for this document";
  const count = source.evidence.length ? evidenceCounts(source.counters) : emptyLabel;
  const meta = [source.kind, source.submitted, source.language, count].filter(Boolean).join(" · ");
  details.append(node("p", "document-meta", meta));
  const review = [];
  if (source.status && (source.evidence.length || source.localUpload)) review.push(node("p", null, source.status));
  if (source.pages && !Number.isInteger(source.analysis?.reviewedPages)) review.push(node("p", null, plural(source.pages, "PDF page")));
  let reviewLabel = "Document details";
  if (Number.isInteger(source.analysis?.reviewedPages)) {
    const { reviewedPages, reviewIssuesPages = [], sourceLimitPages = [] } = source.analysis;
    reviewLabel = "Source review";
    review.push(node("p", null, `${reviewedPages} of ${source.pages} PDF pages reviewed`));
    if (reviewIssuesPages.length) {
      reviewLabel = `Source review (${plural(reviewIssuesPages.length, "open page")})`;
      const pages = node("p", null, `Open questions on PDF ${reviewIssuesPages.length === 1 ? "page" : "pages"} `);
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
      review.push(pages);
    }
    if (sourceLimitPages.length) review.push(node("p", null, `${plural(sourceLimitPages.length, "page")} with source limitations`));
    review.push(...[reviewNotes(source)].flat());
  }
  for (const note of [source.scopeNote, source.sourceNotes].flat().filter(Boolean)) details.append(node("p", "document-meta", note));

  const controls = node("div", "document-links");
  const pdf = pdfLink(source.url, undefined, location.href);
  if (pdf) controls.append(anchor("Original PDF", pdf));
  if (source.evidence.length) controls.append(anchor("View evidence", routeLink(["evidence"], { country: country.id, document: source.id })));
  if (source.sha256) {
    review.push(node("details", "review-notes", node("summary", null, "PDF fingerprint"), node("code", null, source.sha256)));
  }
  if (review.length) details.append(node("details", "document-review", node("summary", null, reviewLabel), review));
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
    anchor("Risk evidence", routeLink(["risk"], { country: country.id }), "button secondary")));
  screen.replaceChildren(breadcrumbs("Country views", [["All countries", "#region"], ["Compare stages", "#compare"]]), intro, breadcrumbs("Country indicators", [
    ["Emissions trends", routeLink(["outcomes"], { country: country.id })],
    ["Disaster risk indicators", routeLink(["risk-index"], { country: country.id })],
  ]));
  screen.append(node("h2", null, "Policy documents"));
  if (country.documents.length) {
    const items = country.documents.map((source) => documentInfo(country, source));
    screen.append(node("ul", "document-list", ...items));
    if (!documentId && recordCount) screen.append(countryDashboard(country));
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
  const { rows, reference } = compareActionStages(index.countries, index.domains, scope, domain);
  const requestedSort = params.get("sort");
  const sort = requestedSort === "stage" || (requestedSort === "regional" && reference.enabled) ? requestedSort : "country";
  optionList(compareForm.elements.domain, "All domains", categoryPairs(index.domains), domain);
  compareForm.elements.scope.value = scope;
  compareForm.elements.sort.querySelector('[value="regional"]').disabled = !reference.enabled;
  compareForm.elements.sort.value = sort;
  if (focus || $("#compare").hidden) $("#compare-options").open = scope === "all" || sort !== "country";
  const metric = sort === "regional" ? "regional" : "raw";
  if (sort !== "country") rows.sort((a, b) => (b[metric] ?? -1) - (a[metric] ?? -1) || a.name.localeCompare(b.name, "en"));
  const sources = scope === "latest" ? "Latest NDCs" : "All PDFs";
  const cohort = reference.enabled ? ` · ${plural(reference.size, "eligible country", "eligible countries")} for peer comparison`
    : reference.comparable ? ` · Peer comparison needs ${reference.minimumPeers} eligible countries` : "";
  const summary = $("#comparison-summary");
  summary.replaceChildren(
    node("strong", null, "Underway or delivered"),
    node("span", null, `Share of staged findings · ${sources}${cohort}`));
  const columns = ["Country and sources", ...stageColumns, "Underway or delivered", ...(reference.enabled ? ["Peer position"] : [])];
  const head = node("thead", null, node("tr", null, ...columns.map((label) => {
    const cell = node("th", null, label);
    cell.scope = "col";
    return cell;
  })));
  const results = $("#comparison-results");
  const openCountries = new Set([...results.querySelectorAll(".compact-countries details[open]")].map(({ dataset }) => dataset.country));
  const compact = node("ul", "compact-countries");
  compact.setAttribute("aria-label", "Country comparisons");
  compact.setAttribute("role", "list");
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
    if (row.sourceLimits) notes.push(`${plural(row.sourceLimits, "page")} with source limitations`);
    if (row.unstaged) notes.push(`${plural(row.unstaged, "unstaged finding")}`);
    if (row.conflicting) notes.push(`${plural(row.conflicting, "conflicting stage assignment")}`);
    if (row.actions && row.actions < reference.minimumActions) notes.push("Small evidence set");
    const countryUrl = routeLink(["country", row.id]);
    const source = node("span", "comparison-source", ...hint);
    const sourceNotes = notes.length ? node("span", "comparison-source", notes.join(" · ")) : null;
    const location = node("th", "comparison-country", anchor(row.name, countryUrl), source, sourceNotes ?? []);
    location.scope = "row";
    const stageValues = actionStages.map((stage, i) => {
      if (!row.actions) return "—";
      if (!row.counts[stage]) return "0";
      const count = plural(row.counts[stage], "documented action");
      const link = anchor(formatNumber(row.counts[stage]), routeLink(["evidence"], {
        country: row.id, domain, stage, scope: `score-${scope}`, document: row.documents.length === 1 ? row.documents[0].id : "",
      }));
      link.setAttribute("aria-label", `${count} for ${row.name}, ${stageColumns[i].toLowerCase()}`);
      return link;
    });
    const percent = row.raw === null ? null : `${scoreNumber(row.raw)}%`;
    const fraction = `${formatNumber(row.advanced)} of ${formatNumber(row.actions)}`;
    const sensitivity = row.sensitivity ? `${scoreNumber(row.sensitivity[0])}–${scoreNumber(row.sensitivity[1])}% if one finding changes stage group` : "";
    const peer = row.regional === null ? null : `Percentile ${scoreNumber(row.regional)}`;
    const stages = node("dl", "compact-stages", ...stageValues.map((value, i) => node("div", null,
      node("dt", null, stageColumns[i]), node("dd", null, typeof value === "string" ? value : value.cloneNode(true)))));
    const label = node("summary", null, node("strong", null, row.name), percent === null
      ? node("span", "compact-unavailable", "No staged findings")
      : node("span", "compact-share", node("strong", null, percent), node("small", null, fraction)));
    const details = node("div", "compact-detail", stages,
      node("p", "document-meta", [peer, sensitivity].filter(Boolean).join(" · ")),
      node("div", "compact-source", anchor("Country documents", countryUrl), source.cloneNode(true), sourceNotes?.cloneNode(true) ?? []));
    const disclosure = node("details", null, label, details);
    disclosure.dataset.country = row.id;
    disclosure.open = openCountries.has(row.id);
    compact.append(node("li", null, disclosure));
    const share = percent === null ? "—" : node("span", "comparison-share", percent, node("small", null, fraction), node("small", null, sensitivity));
    return node("tr", null, location, ...stageValues.map((value) => node("td", "comparison-stage", value)),
      node("td", "comparison-average", share), reference.enabled ? node("td", "comparison-regional", peer ?? "—") : []);
  }));
  const table = node("table", "comparison-table", node("caption", "visually-hidden", "Documented action stage by country"), head, body);
  table.setAttribute("role", "table");
  for (const [selector, role] of [["thead, tbody", "rowgroup"], ["tr", "row"], ["thead th", "columnheader"], ["tbody th", "rowheader"], ["td", "cell"]]) {
    for (const item of table.querySelectorAll(selector)) item.setAttribute("role", role);
  }
  results.replaceChildren(table, compact);
  show("compare", "compare", "Compare policy stages", focus);
}

function renderRisk(params, focus) {
  const country = dashboard.byCountry.has(params.get("country")) ? params.get("country") : "";
  const hazard = hazards.some(({ id }) => id === params.get("hazard")) ? params.get("hazard") : "";
  const type = ["Concern", "Projection"].includes(params.get("type")) ? params.get("type") : "";
  $("#risk-index-link").href = routeLink(["risk-index"], { country });
  optionList(riskForm.elements.country, "All countries", dashboard.countries.map(({ id, name }) => [id, name]), country);
  optionList(riskForm.elements.hazard, "All hazards", hazards.map(({ id, label }) => [id, label]), hazard);
  optionList(riskForm.elements.type, "All types", categoryPairs(["Concern", "Projection"]), type);
  if (focus || $("#risk").hidden) $("#risk-options").open = Boolean(type);
  if (focus) $(".risk-breakdown").open = false;
  $("#risk-filter-count").textContent = type ? " (1)" : "";
  $("#risk-reset").hidden = !(country || hazard || type);
  const results = filterRiskEvidence(dashboard, { country, hazard, type });
  const byHazard = new Map();
  const byCountry = new Map();
  for (const match of filterRiskEvidence(dashboard, { country, type })) {
    for (const id of match.hazards) byHazard.set(id, (byHazard.get(id) ?? 0) + 1);
  }
  for (const { entry } of filterRiskEvidence(dashboard, { hazard, type })) {
    byCountry.set(entry.country.id, (byCountry.get(entry.country.id) ?? 0) + 1);
  }
  const topicRows = hazards.map(({ id, label }) => ({ label, count: byHazard.get(id) ?? 0,
    href: routeLink(["risk"], { country, type, hazard: id }) })).sort((a, b) => b.count - a.count);
  const countryRows = dashboard.countries.map(({ id, name }) => ({ label: name, count: byCountry.get(id) ?? 0,
    href: routeLink(["risk"], { hazard, type, country: id }) })).filter(({ count }) => count).sort((a, b) => b.count - a.count);
  $("#risk-dashboard").replaceChildren(
    barPanel("Hazards", topicRows, "A finding can cover more than one hazard."),
    barPanel("Top countries by findings", countryRows.slice(0, 7))
  );
  const total = Math.max(1, Math.ceil(results.length / pageSize));
  const current = Math.min(total, Math.max(1, Number.parseInt(params.get("page"), 10) || 1));
  const first = (current - 1) * pageSize;
  const last = Math.min(first + pageSize, results.length);
  $("#risk-status").textContent = results.length > pageSize
    ? `${formatNumber(first + 1)}–${formatNumber(last)} of ${plural(results.length, "risk finding")}`
    : plural(results.length, "risk finding");
  $("#download-risk").disabled = !results.length;
  const context = new URLSearchParams({ country, hazard, type, scope: "risk", page: current > 1 ? current : "" });
  $("#risk-list").replaceChildren(...results.slice(first, last).map(({ entry }) => evidenceItem(entry, context)));
  if (!results.length) $("#risk-list").append(node("p", "notice", "No findings match. Try a different filter or clear all filters."));
  const pages = $("#risk-pages");
  const link = (n, label) => anchor(label, routeLink(["risk"], { country, hazard, type, page: n > 1 ? n : "" }), "button secondary");
  pages.hidden = total <= 1;
  pages.replaceChildren(...(current > 1 ? [link(current - 1, "Previous page")] : []),
    node("span", "muted", `Page ${current} of ${total}`), ...(current < total ? [link(current + 1, "Next page")] : []));
  show("risk", "risk", "Climate risk evidence", focus);
}

function renderIndicators(view, params, focus) {
  const emissions = view === "outcomes";
  const title = emissions ? "Greenhouse gas emissions trends" : "Disaster risk indicators";
  $("#indicators-heading").textContent = title;
  const back = $("#indicator-back");
  back.textContent = emissions ? "Compare policy stages" : "Browse climate risk evidence";
  back.href = routeLink([emissions ? "compare" : "risk"], { country: params.get("country") });
  show("indicators", emissions ? "compare" : "risk", title, focus);
  if (!indicatorData) {
    $("#indicator-status").textContent = indicatorFailed ? "The indicator data could not be loaded. Reload to try again." : "Loading indicator data…";
    indicatorRequest ??= fetch(new URL("./indicators.json", import.meta.url)).then((response) => {
      if (!response.ok) throw new Error(`Indicator request returned HTTP ${response.status}`);
      return response.json();
    }).then((data) => { indicatorData = data; }).catch(() => { indicatorFailed = true; }).finally(() => {
      if (["outcomes", "risk-index"].includes(readRoute(location.hash).path[0])) renderRoute();
    });
    return;
  }
  const dataset = indicatorData[emissions ? "emissions" : "risk"];
  const countries = index.countries;
  const country = countries.find((row) => row.id === params.get("country"));
  const metric = dataset.metrics.find((row) => row.id === params.get("metric")) ?? dataset.metrics[0];
  indicatorForm.hidden = false;
  optionList(indicatorForm.elements.country, "Regional summary", countries.map(({ id, name }) => [id, name]), country?.id);
  const metricSelect = indicatorForm.elements.metric;
  metricSelect.replaceChildren(...dataset.metrics.map(({ id, label }) => new Option(label, id, false, id === metric.id)));
  const { years } = dataset;
  const missing = years.map(() => null);
  const seriesFor = ({ id }) => dataset.countries[id]?.series[metric.id] ?? missing;
  const regional = regionalSeries(countries.map(seriesFor), emissions ? "sum" : "mean");
  const series = country ? seriesFor(country) : regional.values;
  const chartSeries = emissions ? indexedSeries(series, years, 2015) : series;
  const latest = (values) => values.at(-1);
  const display = (value) => Number.isFinite(value) ? scoreNumber(value) : "—";
  $("#indicator-status").textContent = country
    ? (series.some(Number.isFinite) ? country.name : `No comparable series for ${country.name} in this edition.`)
    : `${regional.coverage} of ${countries.length} countries have a complete series. The regional ${emissions ? "total" : "mean"} uses these same countries each year.`;
  const last = latest(chartSeries);
  const chartTitle = `${metric.label} · ${emissions ? "2015 = 100" : "0–10"}`;
  const maximum = emissions ? Math.max(100, ...chartSeries.filter(Number.isFinite)) : 10;
  const trend = node("ol", "indicator-trend");
  for (const [i, year] of years.entries()) {
    const value = chartSeries[i];
    if (emissions && year < 2015) continue;
    const fill = node("span", "indicator-bar");
    fill.style.height = `${Number.isFinite(value) ? 100 * value / maximum : 0}%`;
    trend.append(node("li", null, node("span", "indicator-value", display(value)), node("span", "indicator-track", fill), node("span", "indicator-year", String(year))));
  }
  const alternate = country?.id === "XKX" && !chartSeries.some(Number.isFinite)
    ? [" ", emissions
        ? anchor("Kosovo’s official emissions inventory, Table 5", "https://www.ammk-rks.net/assets/cms/uploads/files/Raporti%20vjetor%20i%20gjendjes%20se%20mjedisit%202024%20eng.pdf#page=40")
        : anchor("Kosovo’s cited hazard evidence", routeLink(["risk"], { country: country.id }))]
    : [];
  $("#indicator-chart").replaceChildren(node("h2", null, chartTitle),
    chartSeries.some(Number.isFinite) ? trend : node("p", "notice", "The source provides no series on this basis.", ...alternate));
  const reported = country && dataset.countries[country.id]?.latest?.[metric.id];
  const detail = Number.isFinite(reported) ? ` Mid-2026 release for ${country.name} gives ${display(reported)} out of 10.`
    : emissions && Number.isFinite(latest(series)) && Number.isFinite(last) ? ` ${years.at(-1)} emissions were ${display(latest(series))} Mt CO₂e.` : "";
  $("#indicator-source").replaceChildren(`${dataset.note}${detail} `, anchor(dataset.label, dataset.url));
  const table = node("table", "comparison-table indicator-table");
  const headings = ["Country", String(years[0]), String(years.at(-1)), emissions ? "Change since 2015" : "Change in points"];
  const cell = (tag, label, content) => {
    const element = node(tag, null, content);
    element.dataset.label = label;
    if (tag === "th") element.scope = "row";
    return element;
  };
  table.append(node("thead", null, node("tr", null, ...headings.map((label) => node("th", null, label)))));
  const rows = countries.map((row) => {
    const values = seriesFor(row);
    const start = values[0], end = latest(values);
    const change = Number.isFinite(start) && Number.isFinite(end) && (!emissions || start > 0)
      ? (emissions ? (end / start - 1) * 100 : end - start) : null;
    return node("tr", null,
      cell("th", headings[0], anchor(row.name, routeLink([view], { country: row.id, metric: metric.id }))),
      cell("td", headings[1], display(start)), cell("td", headings[2], display(end)),
      cell("td", headings[3], change === null ? "—" : `${change > 0 ? "+" : ""}${display(change)}${emissions ? "%" : ""}`));
  });
  table.append(node("tbody", null, ...rows));
  $("#indicator-countries").replaceChildren(node("h2", null, emissions ? "Country emissions in Mt CO₂e" : "Country risk scores out of 10"), table);
}

function entryMetadata(entry) {
  const { claim, domains, source } = entry;
  const labels = [];
  if (source !== "anchored-claim") labels.push(node("span", "record-label", sourceLabels[source]));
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
  const item = node("article", "evidence-item", node("h2", null, title), description, entryMetadata(entry));
  const quote = claim.english || claim.quote || claim.evidence?.[0]?.englishExcerpt || claim.evidence?.[0]?.originalExcerpt;
  if (quote && (entry.source === "source-passage" || params.get("q"))) {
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
  optionList(form.elements.source, "All record types", sourceOptions, source);
  const advanced = ["type", "stage", "source"].filter((name) => form.elements[name].value).length;
  $("#advanced-filter-count").textContent = advanced ? ` (${advanced})` : "";
  $("#advanced-filters").open = advanced > 0;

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
  const sourceSet = params.get("scope");
  if (sourceSet === "score-latest" || sourceSet === "score-all") {
    const broader = new URLSearchParams(params);
    broader.delete("scope");
    broader.delete("document");
    broader.delete("page");
    scoped.append(sourceSet === "score-latest" ? "Score evidence from latest NDCs " : "Score evidence from supplied PDFs ",
      anchor("Browse all matching evidence", routeLink(["evidence"], broader)));
  }
  if (activeDocument) {
    const broader = new URLSearchParams(params);
    broader.delete("document");
    broader.delete("page");
    broader.delete("scope");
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
  show("evidence", "evidence", "Evidence", focus);
}

function sourceQuote(evidence) {
  const source = evidence.document;
  const pdf = pdfLink(source.url, evidence.page, location.href);
  const original = evidence.originalExcerpt;
  const citation = evidence.page ? `${source.title}, PDF page ${evidence.page}` : source.title;
  const quote = node("div", "source-quote", node("h3", null, "Original quotation"),
    node("p", "source-link", pdf ? anchor(citation, pdf) : citation));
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
  return quote;
}

function renderRecord(entry, params, focus) {
  const screen = $("#record");
  const { country, document: source } = entry;
  const title = entryTitle(entry);
  const citations = citationsForEntry(index, entry);
  const back = params.get("scope") === "risk" ? "risk" : "evidence";
  const filters = new URLSearchParams(params);
  if (back === "risk") filters.delete("scope");
  screen.replaceChildren(
    breadcrumbs("Finding navigation", [[back === "risk" ? "Back to risk evidence" : "Back to evidence", routeLink([back], filters)], [country.name, routeLink(["country", country.id, source.id])]]),
    node("article", "record-body", entryMetadata(entry), labelledScreen(screen, title),
      node("h2", null, citations.length > 1 ? "Source evidence" : "Source"),
      ...citations.map(sourceQuote)),
  );
  show("record", back, title, focus);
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
  if (view === "risk") {
    renderRisk(params, focus);
    return;
  }
  if (view === "outcomes" || view === "risk-index") {
    renderIndicators(view, params, focus);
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

riskForm.addEventListener("submit", (event) => event.preventDefault());
riskForm.addEventListener("change", () => {
  const params = new URLSearchParams(new FormData(riskForm));
  history.replaceState(null, "", routeLink(["risk"], params));
  renderRisk(params, false);
});

indicatorForm.addEventListener("submit", (event) => event.preventDefault());
indicatorForm.addEventListener("change", () => {
  const [view] = readRoute(location.hash).path;
  const params = new URLSearchParams(new FormData(indicatorForm));
  history.replaceState(null, "", routeLink([view], params));
  renderIndicators(view, params, false);
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const params = new URLSearchParams(new FormData(form));
  params.set("q", params.get("q").trim());
  const current = readRoute(location.hash).params;
  if (current.get("country") === params.get("country") && current.get("document")) params.set("document", current.get("document"));
  if (["score", "score-latest", "score-all"].includes(current.get("scope")) && params.get("stage")) params.set("scope", current.get("scope"));
  const next = routeLink(["evidence"], params);
  if (location.hash === next) renderEvidence(params, false);
  else location.hash = next;
});

function downloadEvidence(results, filename) {
  const csv = evidenceCsv(index, results, location.href);
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const download = anchor("", url);
  download.download = filename;
  document.body.append(download);
  download.click();
  download.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$("#download-results").addEventListener("click", () => downloadEvidence(
  findEvidence(index, readRoute(location.hash).params), "policy-tracker-evidence.csv"));
$("#download-risk").addEventListener("click", () => {
  const { params } = readRoute(location.hash);
  downloadEvidence(filterRiskEvidence(dashboard, Object.fromEntries(params)).map(({ entry }) => entry), "policy-tracker-risk-evidence.csv");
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
    const { reviewedPages, physicalPages, editionsReviewComplete, editionsFullyExamined = editionsReviewComplete, documents, flaggedPages, resolvedReviewPages, sourceLimitedPages = 0 } = catalog.coverage;
    const resolved = resolvedReviewPages ? ` Focused review resolved questions on ${plural(resolvedReviewPages, "page")}.` : "";
    const limits = sourceLimitedPages ? ` ${plural(sourceLimitedPages, "page")} reached a documented source limitation.` : "";
    const open = flaggedPages ? ` ${plural(flaggedPages, "page")} still need${flaggedPages === 1 ? "s" : ""} editorial follow-up.` : "";
    $("#review-coverage").textContent = `Page-by-page review has examined ${reviewedPages.toLocaleString()} of ${physicalPages.toLocaleString()} PDF pages across ${editionsFullyExamined} of ${documents} complete editions.${resolved}${limits}${open}`;
  }
  initialiseCatalog();
  renderRoute();
} catch (error) {
  console.error("Unable to load the policy catalogue", error);
  loadFailed = true;
  $("#region-status").replaceChildren("The catalogue could not be loaded. ", anchor("Reload this page", location.href), ".");
  renderRoute();
}
