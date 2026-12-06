import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { dispositions, facetKinds, instructions, methodVersion, schemas, taxonomy } from "./regional-method.mjs";
import { createRegionalProvider, RegionalExtractionError } from "./regional-provider.mjs";
import { stageFitsInformationType } from "./site/action-scores.mjs";

export { createRegionalProvider, RegionalExtractionError };

const digest = (data) => createHash("sha256").update(typeof data === "string" ? data : JSON.stringify(data)).digest("hex");
const unique = (values) => [...new Set(values)];
const present = (value) => typeof value === "string" && Boolean(value.trim());
const flat = (value) => value.replace(/\s+/gu, " ").trim();
const same = (left, right) => left.length === right.length && left.every((value, index) => value === right[index]);
const modelContract = digest({ methodVersion, schemas, instructions });
const numericFacets = ["quantity", "target_period", "observation_period", "scenario_period", "event_period", "baseline"];
const reviewTopics = [
  ["conditions and scenarios", /\b(condition\w*|scenario\w*|qualifier\w*)\b/i],
  ["dates and timing", /\b(date\w*|deadline\w*|year\w*|timing|period\w*)\b/i],
  ["numbers and units", /\b(number\w*|unit\w*|quantit\w*|percentage\w*|comparat\w*|baseline\w*)\b/i],
  ["source evidence and translation", /\b(quot\w*|citation\w*|translat\w*|excerpt\w*|source page\w*)\b/i],
  ["labels and policy status", /\b(label\w*|domain\w*|classif\w*|stage\w*|status|implementation)\b/i],
  ["scope and attribution", /\b(scope\w*|attribut\w*|actor\w*|authorit\w*|geograph\w*)\b/i],
  ["claim coverage", /\b(omitt\w*|missed|missing claim\w*|coverage|distinct\w*|duplicat\w*)\b/i],
];

class ModelValidationError extends RegionalExtractionError {
  constructor(message) {
    super("INVALID_MODEL_OUTPUT", message);
  }
}

class UnresolvedCoverageError extends RegionalExtractionError {
  constructor(documentId, page, reason) {
    super("COVERAGE_FAILED",
      `Validation remained unresolved for document ${documentId}, physical page ${page}. ${reason} No complete result was written.`);
    this.reason = reason;
  }
}

function requireValid(condition, message, code = "INVALID_MODEL_OUTPUT") {
  if (condition) return;
  if (code === "INVALID_MODEL_OUTPUT") throw new ModelValidationError(message);
  throw new RegionalExtractionError(code, message);
}

function documentPlan(input) {
  requireValid(input && present(input.id) && present(input.title) && present(input.region)
    && Array.isArray(input.pages) && input.pages.length, "Document ID, title, region, and physical pages are required.", "INVALID_INPUT");
  const { id, title, region, country, kind, language, sourceUrl, issuedDate, publisher, sha256 } = input;
  const document = { id, title, region, country, kind, language, sourceUrl, issuedDate, publisher, sha256, pageCount: input.pages.length };
  const segments = [];
  const nontext = [];
  let previousPage = 0;
  for (const page of input.pages) {
    requireValid(Number.isInteger(page?.page) && page.page > previousPage && typeof page.text === "string",
      `Document ${id} requires unique physical page numbers in increasing order and page text.`, "INVALID_INPUT");
    previousPage = page.page;
    if (!page.text.trim() && page.status === "nontext" && present(page.note)) {
      nontext.push({
        documentId: id, page: page.page, segmentId: `${id}:p${page.page}`,
        disposition: "nontext", reason: page.note, claimIds: [],
      });
      continue;
    }
    requireValid(page.text.trim() && !["partial", "unreadable", "nontext"].includes(page.status),
      `Document ${id}, physical page ${page.page}, requires readable or verified nontext source material.`, "PAGE_UNREADABLE");
    let start = 0;
    let number = 1;
    while (start < page.text.length) {
      let end = Math.min(start + 2_500, page.text.length);
      if (end < page.text.length) {
        const paragraph = page.text.lastIndexOf("\n\n", end);
        const line = page.text.lastIndexOf("\n", end);
        const space = page.text.lastIndexOf(" ", end);
        const boundary = [paragraph, line, space].find((candidate) => candidate > start + 1_200);
        if (boundary !== undefined) end = boundary + 1;
        if (/[\uD800-\uDBFF]/u.test(page.text[end - 1])) end -= 1;
      }
      const source = page.text.slice(start, end);
      if (source.trim()) {
        segments.push({ id: `${id}:p${page.page}:s${number}`, page: page.page, start, end, text: source });
        number += 1;
      }
      start = end;
    }
  }
  return { document, segments, nontext };
}

function buildBatches(plan, maxChars) {
  const batches = [];
  let from = 0;
  while (from < plan.segments.length) {
    let to = from;
    let size = 0;
    while (to < plan.segments.length && (size === 0 || size + plan.segments[to].text.length <= maxChars)) {
      size += plan.segments[to].text.length;
      to += 1;
    }
    batches.push({
      document: plan.document,
      segments: plan.segments.slice(from, to),
      neighbors: plan.segments.slice(Math.max(0, from - 2), from).concat(plan.segments.slice(to, to + 2)),
    });
    from = to;
  }
  return batches;
}

function splitBatch(batch) {
  const { document, segments, neighbors } = batch;
  const midpoint = Math.round(segments.length / 2);
  const boundaries = [];
  for (let index = 1; index < segments.length; index += 1) {
    if (segments[index - 1].page !== segments[index].page) boundaries.push(index);
  }
  const boundary = boundaries.sort((a, b) => Math.abs(a - midpoint) - Math.abs(b - midpoint))[0];
  const splitAt = boundary !== undefined && Math.abs(boundary - midpoint) <= Math.floor(segments.length / 4)
    ? boundary : midpoint;
  const context = [...segments, ...neighbors].sort((a, b) => a.page - b.page || a.start - b.start);
  return [segments.slice(0, splitAt), segments.slice(splitAt)].map((owned) => {
    const first = context.indexOf(owned[0]);
    const last = first + owned.length;
    return {
      document, segments: owned,
      neighbors: context.slice(Math.max(0, first - 2), first).concat(context.slice(last, last + 2)),
    };
  });
}

function sourceQuote(segment, quotation) {
  const normalized = flat(quotation);
  const exact = quotation.trim();
  const exactStart = segment.text.indexOf(exact);
  if (exact && exactStart >= 0 && segment.text.indexOf(exact, exactStart + 1) === -1) {
    const end = exactStart + exact.length;
    return { start: segment.start + exactStart, end: segment.start + end, originalExcerpt: segment.text.slice(exactStart, end) };
  }
  const mapping = [];
  let text = "";
  for (const part of segment.text.matchAll(/\s+|[^\s]/gu)) {
    if (/^\s/u.test(part[0])) {
      text += " ";
      mapping.push([part.index, part.index + part[0].length]);
    } else {
      text += part[0];
      for (let offset = 0; offset < part[0].length; offset += 1) {
        mapping.push([part.index + offset, part.index + offset + 1]);
      }
    }
  }
  const at = text.indexOf(normalized);
  requireValid(normalized && at !== -1, `Quote on physical page ${segment.page} does not match its cited segment.`);
  requireValid(text.indexOf(normalized, at + 1) === -1,
    `Quote on physical page ${segment.page} is ambiguous within the cited segment. Use a longer exact span.`);
  const start = mapping[at][0];
  const end = mapping[at + normalized.length - 1][1];
  return { start: segment.start + start, end: segment.start + end, originalExcerpt: segment.text.slice(start, end) };
}

function numbers(value) {
  const yearRange = /(?<![\p{L}\p{N}.,+−-])([12]\d{3})\s*-\s*([12]\d{3})(?![\p{L}\p{N}]|[.,]\d)/gu;
  const quantityUnit = /^[ \t]*(?:[%‰°\p{Sc}]|(?:kg|g|ha|km|[kmg]?t(?:co2e)?|[kmg]?wh|ton(?:ne)?s?|toneladas?)\b)/iu;
  const normalized = value.replace(/﹣/gu, "−").normalize("NFKC")
    .replace(/[٠-٩۰-۹]/gu, (digit) => String(digit.charCodeAt(0) % 16))
    .replace(/٫/gu, ".").replace(/٬/gu, ",")
    .replace(yearRange, (range, first, last, offset, source) =>
      first <= last && !quantityUnit.test(source.slice(offset + range.length)) ? `${first}-${last}` : range)
    .replace(/−/gu, "-");
  return [...normalized.matchAll(/(?<![\p{L}\p{N}])[-+]?\d+(?:(?:[.,]\d+)|(?:[ \u00a0\u202f]\d{3}(?!\d)))*/gu)]
    .map(([quantity]) => quantity.replace(/[\s]/gu, "").replace(/(?<=\d)[,.](?=\d{3}(?:[,. ]|$))/gu, "")
      .replace(/,/gu, "."));
}

function verifyEnglishTranslation(original, english) {
  requireValid(same(numbers(original).sort(), numbers(english).sort()), "An English excerpt changed or omitted source numbers.");
  return flat(original) === flat(english) ? original : flat(english);
}

function ingest(response, batch) {
  requireValid(Array.isArray(response?.items) && Array.isArray(response.coverage),
    "Return both the extracted items and the per-segment coverage records.");
  const documentId = batch.document.id;
  const englishSource = /^(?:english|en(?:[-_].+)?)$/i.test(batch.document.language ?? "");
  const owned = new Map(batch.segments.map((segment) => [segment.id, segment]));
  const allowed = new Map([...batch.segments, ...batch.neighbors].map((segment) => [segment.id, segment]));
  const covered = new Set();
  const reviewItems = [];
  const items = response.items.map((item) => {
    requireValid(item && owned.has(item.ownerSegmentId) && present(item.statement) && taxonomy.types.includes(item.informationType),
      "Each item needs an owned segment, English statement, and valid information type.");
    requireValid(Array.isArray(item.domains) && item.domains.length && item.domains.every((domain) => taxonomy.domains.includes(domain))
      && item.domains.length === unique(item.domains).length, "Each item needs valid, unique domain labels.");
    requireValid(item.domains.includes("Other - specify") ? present(item.otherDomain) : item.otherDomain === null,
      "Supply a specific otherDomain only when using Other - specify.");
    requireValid(item.deliveryStage === null || taxonomy.stages.includes(item.deliveryStage), "Use a listed delivery stage or null.");
    requireValid(stageFitsInformationType(item.informationType, item.deliveryStage), "Use a delivery stage consistent with the information type.");
    requireValid(Array.isArray(item.evidence) && item.evidence.length && item.evidence.some((entry) => entry?.segmentId === item.ownerSegmentId),
      "Each item needs evidence from its owned segment.");
    const evidence = item.evidence.map((entry) => {
      const segment = allowed.get(entry?.segmentId);
      requireValid(segment && present(entry.original) && (englishSource || present(entry.english)),
        "Use supplied segment IDs, exact original excerpts, and English translations where required.");
      const quote = sourceQuote(segment, entry.original);
      const englishExcerpt = englishSource
        ? quote.originalExcerpt : verifyEnglishTranslation(quote.originalExcerpt, entry.english);
      covered.add(segment.id);
      return {
        id: `ev-${digest([documentId, segment.page, quote.start, quote.end]).slice(0, 20)}`,
        documentId, page: segment.page, segmentId: segment.id, ...quote, englishExcerpt,
      };
    });
    if (englishSource) {
      reviewItems.push({
        ...item,
        evidence: evidence.map(({ segmentId, originalExcerpt }) => ({
          segmentId, original: originalExcerpt, english: originalExcerpt,
        })),
      });
    }
    const supportedNumbers = new Set(evidence.flatMap((entry) => numbers(entry.originalExcerpt)));
    requireValid(numbers(item.statement).every((number) => supportedNumbers.has(number)),
      "The claim contains a number absent from its original evidence.");
    requireValid(Array.isArray(item.facets), "Return an array of grounded facets (it may be empty).");
    const facets = item.facets.map((facet) => {
      const entry = Number.isInteger(facet?.evidenceIndex) && evidence[facet.evidenceIndex];
      requireValid(entry && facetKinds.includes(facet.kind) && present(facet.value) && present(facet.sourceValue)
        && flat(entry.originalExcerpt).includes(flat(facet.sourceValue)), "A facet lacks exact source wording in its cited evidence.");
      const sourceNumbers = numbers(facet.sourceValue);
      requireValid(numbers(facet.value).every((value) => sourceNumbers.includes(value))
        && sourceNumbers.every((value) => numbers(entry.originalExcerpt).includes(value)),
        "A facet contains a number absent from its original wording.");
      return { kind: facet.kind, value: flat(facet.value), sourceValue: facet.sourceValue, evidenceId: entry.id };
    });
    const statement = flat(item.statement);
    const owner = evidence.find((entry) => entry.segmentId === item.ownerSegmentId);
    const sortedEvidence = [owner, ...evidence.filter((entry) => entry.id !== owner.id)];
    const identifyingEvidence = sortedEvidence.map((entry) => entry.id).sort();
    return {
      id: `claim-${digest([documentId, item.informationType, item.deliveryStage, item.otherDomain, statement, identifyingEvidence]).slice(0, 20)}`,
      documentId, region: batch.document.region, country: batch.document.country, informationType: item.informationType,
      domains: item.domains, otherDomain: item.otherDomain, deliveryStage: item.deliveryStage,
      statement, evidence: sortedEvidence, facets,
    };
  });
  const seen = new Set();
  const coverage = response.coverage.map((record) => {
    const segment = owned.get(record?.segmentId);
    requireValid(segment && !seen.has(segment.id) && dispositions.includes(record.disposition),
      "Each owned segment requires exactly one valid coverage disposition.");
    requireValid(typeof record.reason === "string" && (record.disposition === "covered" ? covered.has(segment.id) : present(record.reason)),
      "A covered segment needs cited evidence. Other dispositions need a reason.");
    seen.add(segment.id);
    return {
      documentId, page: segment.page, segmentId: segment.id, start: segment.start,
      end: segment.end, disposition: record.disposition, reason: flat(record.reason),
    };
  });
  requireValid(seen.size === owned.size, "One or more owned source segments lack a coverage disposition.");
  return { items, coverage, candidate: englishSource ? { ...response, items: reviewItems } : response };
}

function validateReview(review, batch) {
  const owned = new Set(batch.segments.map((segment) => segment.id));
  requireValid(Array.isArray(review?.inspected) && review.inspected.length === owned.size
    && unique(review.inspected).length === owned.size && review.inspected.every((id) => owned.has(id)),
  "Coverage review did not account for every owned segment.");
  requireValid(Array.isArray(review.issues) && ["pass", "repair"].includes(review.verdict)
    && (review.verdict === "pass") === (review.issues.length === 0)
    && review.issues.every((issue) => owned.has(issue?.segmentId) && present(issue.message)),
  "Coverage review requires a consistent verdict and specific repair issues.");
  return review.issues;
}

async function writeAtomic(file, data) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(data), { encoding: "utf8", mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function invoke(provider, phase, payload, signal) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      if (signal?.aborted) throw new RegionalExtractionError("CANCELLED", "The extraction was cancelled.");
      return await provider.run({ phase, instructions: instructions[phase], payload, schema: schemas[phase], signal });
    } catch (error) {
      if (error.code !== "PROVIDER_RETRY" || attempt === 2) throw error;
      await new Promise((release) => setTimeout(release, 2_000 * (attempt + 1)));
    }
  }
}

async function readCheckpoint(file, key) {
  try {
    const entry = JSON.parse(await readFile(file, "utf8"));
    if (entry?.key === key && entry.result !== undefined && entry.checksum === digest(entry.result)) return entry.result;
  } catch (error) {
    if (!(error instanceof SyntaxError) && error.code !== "ENOENT") throw error;
  }
}

async function fromCheckpoint(checkpointDir, key, create, validate) {
  if (!checkpointDir) return validate(await create());
  const file = join(checkpointDir, `${key}.json`);
  const saved = await readCheckpoint(file, key);
  if (saved !== undefined) {
    try {
      return validate(saved);
    } catch (error) {
      if (!(error instanceof ModelValidationError)) throw error;
    }
  }
  const result = await create();
  const validated = validate(result);
  await writeAtomic(file, { key, checksum: digest(result), result });
  return validated;
}

async function processBatch(batch, provider, opts, inheritedIssues = []) {
  const identityParts = [modelContract, provider.name, provider.model, provider.reasoningEffort, batch];
  if (inheritedIssues.length) identityParts.push(inheritedIssues);
  const identity = digest(identityParts);
  const leaf = batch.segments.length === 1;
  const draftFile = leaf && opts.checkpointDir ? join(opts.checkpointDir, `${identity}.repair.json`) : null;
  const resolution = await fromCheckpoint(opts.checkpointDir, identity, async () => {
    const saved = draftFile ? await readCheckpoint(draftFile, identity) : undefined;
    let repair = saved?.repair ?? (inheritedIssues.length ? { issues: inheritedIssues } : undefined);
    let diagnostic = saved?.diagnostic;
    const attempts = leaf ? 3 : 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      let candidate;
      try {
        opts.progress(diagnostic ? "repair" : "extract", batch, diagnostic);
        candidate = await invoke(provider, "extract", { ...batch, repair }, opts.signal);
        candidate = ingest(candidate, batch).candidate;
        opts.progress("review", batch);
        const review = await invoke(provider, "review", { ...batch, ...candidate }, opts.signal);
        const issues = validateReview(review, batch);
        if (issues.length === 0) return { result: candidate, review };
        const problemSegments = new Set(issues.map((issue) => issue.segmentId));
        const topics = reviewTopics.filter(([, pattern]) => issues.some(({ message }) => pattern.test(message)))
          .map(([topic]) => topic);
        const details = topics.length ? ` involving ${topics.join(", ")}` : "";
        diagnostic = {
          reason: `Source review requested ${issues.length} correction${issues.length === 1 ? "" : "s"}${details}.`,
          affectedPages: unique(batch.segments.filter((segment) => problemSegments.has(segment.id)).map(({ page }) => page)),
        };
        repair = { issues, previous: candidate };
      } catch (error) {
        if (!(error instanceof ModelValidationError)) throw error;
        diagnostic = { reason: error.message };
        const sourceIssues = (repair?.issues ?? inheritedIssues).filter(({ segmentId }) => segmentId);
        repair = { issues: [...sourceIssues, { message: error.message }], previous: candidate };
      }
      if (draftFile) {
        const draft = { repair, diagnostic };
        const encoded = JSON.stringify(draft);
        if (Buffer.byteLength(encoded) <= 128 * 1024) {
          await writeAtomic(draftFile, { key: identity, checksum: digest(encoded), result: draft });
        }
      }
    }
    if (!leaf) return { split: diagnostic, childIssues: repair.issues.filter(({ segmentId }) => segmentId) };
    throw new UnresolvedCoverageError(batch.document.id, batch.segments[0].page, diagnostic.reason);
  }, ({ result, review, split, childIssues }) => {
    if (split) {
      requireValid(batch.segments.length > 1 && present(split.reason) && Array.isArray(childIssues), "Invalid adaptive batch checkpoint.");
      return { split, childIssues };
    }
    requireValid(validateReview(review, batch).length === 0, "Checkpoint source review requires a passing verdict.");
    const { items, coverage } = ingest(result, batch);
    return { items, coverage, validatedBatches: 1, batchSplits: 0 };
  }).catch((error) => {
    if (!leaf || !opts.retainReviewed || !(error instanceof UnresolvedCoverageError)) throw error;
    const { id: segmentId, page, start, end } = batch.segments[0];
    opts.progress("needs_review", batch, { reason: error.reason });
    return {
      items: [], validatedBatches: 0, batchSplits: 0,
      coverage: [{
        documentId: batch.document.id, page, segmentId, start, end, disposition: "needs_review", reason: error.reason,
      }],
    };
  });
  if (!resolution.split) {
    if (draftFile && resolution.validatedBatches) await rm(draftFile, { force: true });
    return resolution;
  }

  opts.progress("split", batch, resolution.split);
  const [first, second] = splitBatch(batch);
  const issuesFor = ({ segments }) => resolution.childIssues
    .filter(({ segmentId }) => segments.some(({ id }) => id === segmentId));
  const left = await processBatch(first, provider, opts, issuesFor(first));
  const right = await processBatch(second, provider, opts, issuesFor(second));
  return {
    items: [...left.items, ...right.items],
    coverage: [...left.coverage, ...right.coverage],
    validatedBatches: left.validatedBatches + right.validatedBatches,
    batchSplits: left.batchSplits + right.batchSplits + 1,
  };
}

const ignoredWords = new Set("a an and as at be by for from in is of on or that the to will with aims plan plans planned shall should this country government policy action climate change national measure ministry".split(" "));
function terms(statement) {
  return new Set((statement.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
    .map((word) => word.length > 4 ? word.replace(/s$/u, "") : word)
    .filter((word) => !ignoredWords.has(word)));
}

function canReconcile(left, right) {
  if (left.region !== right.region || left.country !== right.country || left.informationType !== right.informationType
    || left.deliveryStage !== right.deliveryStage || left.otherDomain !== right.otherDomain) return false;
  const numberGroups = numericFacets.map((kind) => [left, right].map((item) =>
    unique(item.facets.filter((facet) => facet.kind === kind).flatMap((facet) => numbers(facet.sourceValue))).sort()));
  return numberGroups.every(([first, second]) => !first.length || !second.length || same(first, second));
}

function reconciliationCandidates(items) {
  const pairs = [];
  const wordIndex = new Map();
  const maximumNeighbors = 8;
  for (const right of items) {
    const rightTerms = terms(right.statement);
    const candidates = new Map();
    for (const word of rightTerms) {
      for (const left of wordIndex.get(word) ?? []) {
        candidates.set(left, (candidates.get(left) ?? 0) + 1);
      }
    }
    for (const [left, overlap] of [...candidates].filter(([left, overlap]) => overlap >= 2 && canReconcile(left, right))
      .sort(([, first], [, second]) => second - first).slice(0, maximumNeighbors)) {
      const smaller = Math.min(rightTerms.size, terms(left.statement).size);
      if (overlap / smaller >= 0.45) pairs.push({ left, right });
    }
    for (const word of rightTerms) {
      if (!wordIndex.has(word)) wordIndex.set(word, []);
      wordIndex.get(word).push(right);
    }
  }
  return pairs;
}

function mergeKey(left, right) {
  return [left, right].sort().join("/");
}

function reconcilePayload(item) {
  return {
    id: item.id, documentId: item.documentId, statement: item.statement,
    informationType: item.informationType, domains: item.domains, deliveryStage: item.deliveryStage,
    facets: item.facets.map(({ kind, value }) => ({ kind, value })),
    evidence: item.evidence.map(({ page, englishExcerpt }) => ({ page, englishExcerpt })),
  };
}

async function mergeItems(items, provider, opts) {
  const distinct = new Map();
  for (const item of items) {
    const previous = distinct.get(item.id);
    distinct.set(item.id, previous ? {
      ...previous,
      domains: unique([...previous.domains, ...item.domains]),
      facets: [...new Map([...previous.facets, ...item.facets].map((facet) => [JSON.stringify(facet), facet])).values()],
    } : item);
  }
  const pairs = reconciliationCandidates([...distinct.values()]);
  const equivalent = new Set();
  let batch = [];
  let size = 0;
  async function runBatch() {
    const payload = { pairs: batch };
    const expected = new Set(batch.map(({ left, right }) => `${left.id}/${right.id}`));
    const check = (result) => {
      requireValid(Array.isArray(result?.decisions) && result.decisions.length === expected.size, "Reconciliation must decide every supplied pair.");
      const seen = new Set();
      for (const decision of result.decisions) {
        const key = `${decision?.left}/${decision?.right}`;
        requireValid(expected.has(key) && !seen.has(key) && ["same_claim", "distinct"].includes(decision.relation),
          "Invalid reconciliation pair decision.");
        seen.add(key);
      }
      return result.decisions;
    };
    const key = digest([modelContract, provider.name, provider.model, provider.reasoningEffort, "reconcile", payload]);
    const decisions = await fromCheckpoint(opts.checkpointDir, key, async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const result = await invoke(provider, "reconcile", payload, opts.signal);
        try {
          check(result);
          return result;
        } catch (error) {
          if (error.code !== "INVALID_MODEL_OUTPUT" || attempt === 2) throw error;
        }
      }
    }, check);
    for (const decision of decisions) {
      if (decision.relation === "same_claim") equivalent.add(mergeKey(decision.left, decision.right));
    }
  }
  for (const pair of pairs) {
    const value = { left: reconcilePayload(pair.left), right: reconcilePayload(pair.right) };
    const length = JSON.stringify(value).length;
    if (batch.length && (batch.length >= 40 || size + length > 35_000)) {
      await runBatch();
      batch = [];
      size = 0;
    }
    batch.push(value);
    size += length;
  }
  if (batch.length) await runBatch();

  const groups = [];
  for (const item of distinct.values()) {
    const group = groups.find((candidate) => candidate.every((member) => equivalent.has(mergeKey(item.id, member.id))));
    if (group) group.push(item);
    else groups.push([item]);
  }
  return groups.map((group) => {
    const primary = [...group].sort((a, b) => b.facets.length - a.facets.length || b.evidence.length - a.evidence.length)[0];
    const ordered = [primary, ...group.filter((item) => item !== primary)];
    const evidence = [...new Map(ordered.flatMap((item) => item.evidence).map((entry) => [entry.id, entry])).values()];
    const facets = [...new Map(ordered.flatMap((item) => item.facets)
      .map((facet) => [JSON.stringify(facet), facet])).values()];
    return {
      ...primary, id: group[0].id, domain: primary.domains[0], domains: unique(ordered.flatMap((item) => item.domains)),
      evidence, facets, sourcePage: evidence[0].page, sourceExcerpt: evidence[0].originalExcerpt,
      englishExcerpt: evidence[0].englishExcerpt, documentIds: unique(evidence.map((entry) => entry.documentId)),
      sourceItemIds: group.map((item) => item.id),
    };
  });
}

export async function extractRegionalEvidence({
  documents, provider, onProgress = () => {}, signal, checkpointDir, retainReviewed = false,
  batchChars = Number(process.env.REGIONAL_BATCH_CHARS || 6_000),
  concurrency = Number(process.env.REGIONAL_BATCH_CONCURRENCY || 1),
} = {}) {
  requireValid(Array.isArray(documents) && documents.length > 0, "At least one document is required.", "INVALID_INPUT");
  requireValid(Number.isInteger(batchChars) && batchChars >= 2_500 && batchChars <= 80_000
    && Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 16,
  "Batch size must be 2500–80000 characters. Batch concurrency must be 1–16.", "INVALID_INPUT");
  const plans = documents.map(documentPlan);
  requireValid(unique(plans.map(({ document }) => document.id)).length === plans.length,
    "Every selected document ID must be unique.", "INVALID_INPUT");
  const service = provider ?? createRegionalProvider();
  const abort = new AbortController();
  const runSignal = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
  const batches = plans.flatMap((plan) => buildBatches(plan, batchChars));
  let completed = 0;
  const progress = (phase, batch, diagnostic) => {
    onProgress({
      phase, documentId: batch?.document.id, page: batch?.segments[0].page, endPage: batch?.segments.at(-1).page,
      completed, total: batches.length, ...diagnostic,
    });
  };
  const opts = { checkpointDir, signal: runSignal, progress, retainReviewed: retainReviewed === true };
  progress("start");
  const results = new Array(batches.length);
  let next = 0;
  let error;
  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, async () => {
    while (next < batches.length && !runSignal.aborted) {
      const index = next;
      next += 1;
      try {
        results[index] = await processBatch(batches[index], service, opts);
        completed += 1;
        const hasUnresolved = results[index].coverage.some(({ disposition }) => disposition === "needs_review");
        progress(hasUnresolved ? "processed" : "validated", batches[index]);
      } catch (failure) {
        error ??= failure;
        abort.abort();
      }
    }
  }));
  if (error) throw error;
  requireValid(!runSignal.aborted, "The extraction was cancelled.", "CANCELLED");
  progress("reconcile");
  const sourceItems = results.flatMap((result) => result.items);
  const claims = await mergeItems(sourceItems, service, opts);
  const claimIndex = new Map();
  for (const claim of claims) {
    for (const segmentId of unique(claim.evidence.map((entry) => entry.segmentId))) {
      if (!claimIndex.has(segmentId)) claimIndex.set(segmentId, []);
      claimIndex.get(segmentId).push(claim.id);
    }
  }
  const coverage = [
    ...results.flatMap((result) => result.coverage),
    ...plans.flatMap((plan) => plan.nontext),
  ].map((record) => ({
    ...record, claimIds: record.disposition === "needs_review" ? [] : claimIndex.get(record.segmentId) ?? [],
  }))
    .sort((a, b) => a.documentId.localeCompare(b.documentId) || a.page - b.page || (a.start ?? 0) - (b.start ?? 0));
  const unresolved = coverage.filter(({ disposition }) => disposition === "needs_review");
  const coverageSummary = {
    totalSegments: coverage.length,
    reviewedSegments: coverage.length - unresolved.length,
    needsReviewSegments: unresolved.length,
    needsReviewPages: unique(unresolved.map(({ documentId, page }) => JSON.stringify([documentId, page]))).length,
  };
  const status = unresolved.length ? "needs_review" : "complete";
  progress("complete", undefined, { status, coverageSummary });
  return {
    status, documents: plans.map(({ document }) => document), claims, coverage, coverageSummary, sourceItems,
    method: {
      version: methodVersion, contract: modelContract, provider: service.name, model: service.model,
      reasoningEffort: service.reasoningEffort, batchChars,
      batches: results.reduce((sum, result) => sum + result.validatedBatches, 0),
      batchSplits: results.reduce((sum, result) => sum + result.batchSplits, 0),
      scope: "Supplied physical pages with explicit source-segment coverage and automated evidence review.",
      offsets: "Zero-based UTF-16 code unit offsets within the supplied physical-page text, end exclusive.",
      limitations: "Automated review can miss policy details. Candidate reconciliation is limited to plausible textual matches.",
    },
  };
}

async function main() {
  const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
  try {
    const { values } = parseArgs({ options: {
      input: { type: "string" }, output: { type: "string" }, "checkpoint-dir": { type: "string" },
      "batch-chars": { type: "string" }, concurrency: { type: "string" },
      "retain-reviewed": { type: "boolean" }, help: { type: "boolean" },
    } });
    if (values.help) {
      process.stdout.write("node regional/extractor.mjs --input source-pages.json --output report.json [--checkpoint-dir DIRECTORY] [--batch-chars N] [--concurrency N] [--retain-reviewed]\n");
      return;
    }
    requireValid(values.input && values.output, "Supply --input and --output files.", "INVALID_INPUT");
    requireValid(resolve(values.input) !== resolve(values.output), "Use different input and output files.", "INVALID_INPUT");
    let input;
    try {
      input = JSON.parse((await readFile(values.input, "utf8")).replace(/^\uFEFF/u, ""));
    } catch {
      throw new RegionalExtractionError("INVALID_INPUT", "The input file must contain valid source-page JSON.");
    }
    const report = await extractRegionalEvidence({
      documents: input?.documents, checkpointDir: values["checkpoint-dir"], retainReviewed: values["retain-reviewed"],
      batchChars: values["batch-chars"] === undefined ? undefined : Number(values["batch-chars"]),
      concurrency: values.concurrency === undefined ? undefined : Number(values.concurrency),
      onProgress: (event) => { if (event.phase !== "complete") emit(event); },
    });
    await writeAtomic(values.output, report);
    emit({
      phase: "complete", status: report.status, claims: report.claims.length, documents: report.documents.length,
      coverageSummary: report.coverageSummary,
    });
  } catch (error) {
    emit({
      phase: "error", code: error instanceof RegionalExtractionError ? error.code : "EXTRACTION_FAILED",
      message: error instanceof RegionalExtractionError ? error.message : "The extraction could not complete. Check the input and output paths.",
    });
    process.exitCode = 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
