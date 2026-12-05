"use strict";

const country = document.querySelector("#country");
const kind = document.querySelector("#kind");
const sourceUrl = document.querySelector("#source-url");
const files = document.querySelector("#files");
const choose = document.querySelector("#choose");
const dropZone = document.querySelector("#drop-zone");
const notice = document.querySelector("#intake-notice");
const queueSummary = document.querySelector("#queue-summary");
const jobsList = document.querySelector("#jobs");
const evidence = document.querySelector("#evidence");
const evidenceTitle = document.querySelector("#evidence-title");
const evidenceCoverage = document.querySelector("#evidence-coverage");
const evidenceReview = document.createElement("details");
evidenceReview.className = "evidence-review";
evidenceReview.hidden = true;
evidenceCoverage.after(evidenceReview);
const claimsList = document.querySelector("#claims");
const more = document.querySelector("#more");

const statusNames = {
  queued: "Queued", processing: "Processing", complete: "Ready", needs_review: "Needs review", failed: "Failed",
};
const kindNames = { NDC: "Nationally determined contribution", NAP: "National adaptation plan", Other: "Other policy document" };
const phaseNames = {
  reading: "Reading PDF pages",
  ocr: "Recovering page text",
  start: "Starting analysis",
  extract: "Extracting and classifying statements",
  review: "Reviewing source support and translation",
  repair: "Rechecking source evidence",
  validated: "Checked source evidence",
  processed: "Processed evidence batches",
  needs_review: "Recording evidence that needs review",
  reconcile: "Reconciling matching statements",
  extracting: "Extracting and classifying statements",
  classify: "Classifying statements",
  page: "Analyzing pages",
  verifying: "Checking source evidence",
  verification: "Checking source evidence",
  translate: "Translating quotations",
  deduplicate: "Reconciling matching statements",
};
const pendingBatches = [];
let ready = false;
let processingBatches = false;
let refreshing = false;
let lastJobs = "";
let visibleReport = null;
let previousEvidenceTrigger = null;
const findingsPerPage = 20;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function link(text, href, fileName) {
  const element = node("a", text);
  element.href = href;
  if (fileName) {
    element.download = fileName;
  } else {
    element.target = "_blank";
    element.rel = "noopener";
  }
  return element;
}

function action(text, handler, key) {
  const button = node("button", text, "secondary");
  button.type = "button";
  button.dataset.focusKey = key;
  button.addEventListener("click", () => handler(button));
  return button;
}

function announce(message, error = false) {
  notice.dataset.error = String(error);
  notice.textContent = message;
}

async function request(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || "Intake could not complete this request.");
  return { data, status: response.status };
}

function resultText(job) {
  if (job.status === "complete") {
    const findings = job.claimCount === 1 ? "finding" : "findings";
    const pages = job.pageCount === 1 ? "page" : "pages";
    const ocr = job.ocrPages ? ` · OCR on ${job.ocrPages} ${job.ocrPages === 1 ? "page" : "pages"}` : "";
    return `${job.claimCount} ${findings} · ${job.pageCount} PDF ${pages}${ocr}`;
  }
  if (job.status === "needs_review") {
    const findings = job.reviewClaimCount === 1 ? "finding" : "findings";
    return `${job.reviewClaimCount} verified ${findings} available`;
  }
  if (job.status !== "processing") return "";
  const label = phaseNames[job.phase] || "Analyzing and checking evidence";
  const progress = job.progress;
  if (progress?.completed >= 0 && progress?.total > 0) {
    return `${label} (${progress.completed} of ${progress.total})`;
  }
  return progress?.page > 0 ? `${label} (PDF page ${progress.page})` : label;
}

function reviewNotice(job) {
  const pages = job.reviewPages ?? [];
  const notice = node("p", null, "job-review");
  if (job.status !== "needs_review") notice.append("Earlier verified findings are still available. ");
  notice.append(pages.length === 1 ? "Review required on PDF page " : "Review required on PDF pages ");
  pages.forEach((page, index) => {
    if (index) notice.append(", ");
    const anchor = link(String(page), `${job.originalUrl}#page=${page}`);
    anchor.setAttribute("aria-label", `Review PDF page ${page}`);
    notice.append(anchor);
  });
  notice.append(".");
  return notice;
}

function jobRow(job) {
  const row = node("li", null, "job");
  const heading = node("div", null, "job-head");
  const label = node("span", statusNames[job.status] || job.status, "job-status");
  label.dataset.state = job.status;
  heading.append(node("h3", job.title), label);
  row.append(heading, node("p", `${job.countryName} · ${job.kind} · ${job.filename}`, "job-meta"));
  const detail = resultText(job);
  if (detail) row.append(node("p", detail, "job-detail"));
  if (job.error) row.append(node("p", job.error.message, "job-error"));
  if (job.reportStatus === "needs_review" && job.reviewPages?.length) row.append(reviewNotice(job));
  const actions = node("div", null, "actions");
  actions.append(link("Original PDF", job.originalUrl));
  if (job.pagesUrl) actions.append(link("Download page text", job.pagesUrl, `${job.documentId}-pages.json`));
  if (job.reportUrl) {
    actions.append(
      action("Read evidence", (button) => openEvidence(job, button), `evidence-${job.id}`),
      link(
        job.reportStatus === "needs_review" ? "Download review report" : "Download report",
        job.reportUrl, `${job.documentId}-${job.reportStatus === "needs_review" ? "review-" : ""}report.json`,
      ),
    );
  }
  if (job.trackerUrl) {
    const tracker = node("a", "Open in tracker");
    tracker.href = job.trackerUrl;
    actions.append(tracker);
  }
  if (job.status === "failed" || job.status === "needs_review") {
    actions.append(action("Retry", async (button) => {
      button.disabled = true;
      try {
        await request(`/api/jobs/${job.id}/retry`, { method: "POST" });
        announce(`Queued ${job.filename} for another attempt.`);
        await refresh();
      } catch (error) {
        announce(error.message, true);
        button.disabled = false;
      }
    }, `retry-${job.id}`));
  }
  row.append(actions);
  return row;
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const { data } = await request("/api/jobs");
    if (!ready) {
      for (const [id, name] of Object.entries(data.countries)) country.add(new Option(name, id));
      for (const value of data.kinds) kind.add(new Option(kindNames[value] || value, value));
      choose.disabled = false;
      ready = true;
    }
    const serialized = JSON.stringify(data.jobs);
    if (serialized !== lastJobs) {
      const focused = document.activeElement?.dataset.focusKey;
      lastJobs = serialized;
      jobsList.replaceChildren(...data.jobs.map(jobRow));
      if (focused) jobsList.querySelector(`[data-focus-key="${CSS.escape(focused)}"]`)?.focus();
    }
    const complete = data.jobs.filter((job) => job.status === "complete").length;
    const working = data.jobs.filter((job) => ["queued", "processing"].includes(job.status)).length;
    const review = data.jobs.filter((job) => job.status === "needs_review").length;
    const failed = data.jobs.filter((job) => job.status === "failed").length;
    const text = data.jobs.length ? [
      complete ? `${complete} ready` : "",
      working ? `${working} waiting or processing` : "",
      review ? `${review} need review` : "",
      failed ? `${failed} failed` : "",
    ].filter(Boolean).join(" · ") : "No PDFs added yet.";
    if (queueSummary.textContent !== text) queueSummary.textContent = text;
  } catch {
    queueSummary.textContent = "The local processor is unavailable. Restart intake to reconnect.";
  } finally {
    refreshing = false;
  }
}

function addBatch(list) {
  if (!ready || !list.length || !sourceUrl.reportValidity()) return;
  if (sourceUrl.value.trim() && list.length > 1) {
    announce("Clear the source URL for a batch, or add its PDF on its own.", true);
    return;
  }
  pendingBatches.push({ files: Array.from(list), country: country.value, kind: kind.value, sourceUrl: sourceUrl.value.trim() });
  void uploadBatches();
}

async function uploadBatches() {
  if (processingBatches) return;
  processingBatches = true;
  while (pendingBatches.length) {
    const batch = pendingBatches.shift();
    const outcomes = [];
    for (const file of batch.files) {
      announce(`Adding ${file.name}…`);
      try {
        const query = new URLSearchParams({ filename: file.name, country: batch.country, kind: batch.kind, sourceUrl: batch.sourceUrl });
        const { status } = await request(`/api/jobs?${query}`, {
          method: "POST", headers: { "Content-Type": "application/pdf" }, body: file,
        });
        outcomes.push({ text: `${file.name} ${status === 202 ? "queued" : "already saved"}.` });
      } catch (error) {
        outcomes.push({ text: `${file.name} — ${error.message}`, error: true });
      }
    }
    if (batch.sourceUrl && outcomes.some((item) => !item.error) && sourceUrl.value.trim() === batch.sourceUrl) sourceUrl.value = "";
    announce(outcomes.map((item) => item.text).join(" "), outcomes.some((item) => item.error));
    await refresh();
  }
  processingBatches = false;
}

async function openEvidence(job, trigger) {
  const selection = { job, claims: [], next: 0 };
  visibleReport = selection;
  previousEvidenceTrigger = trigger.dataset.focusKey;
  evidenceTitle.textContent = job.title;
  evidenceCoverage.textContent = "Reading saved report…";
  evidenceReview.hidden = true;
  evidenceReview.replaceChildren();
  claimsList.replaceChildren();
  more.hidden = true;
  evidence.showModal();
  try {
    const { data } = await request(job.reportUrl);
    if (visibleReport !== selection) return;
    selection.claims = data.claims;
    if (data.status === "needs_review") {
      const count = data.claims.length;
      const unresolved = data.coverage.filter(({ disposition }) => disposition === "needs_review");
      evidenceCoverage.textContent = count
        ? `${count} verified ${count === 1 ? "finding" : "findings"}. Some sections still need review.`
        : "Some sections still need review. The verified sections returned no findings.";
      const list = node("ul", null, "review-segments");
      for (const { page, reason } of unresolved) {
        const segment = node("li");
        segment.append(link(`PDF page ${page}`, `${job.originalUrl}#page=${page}`), " ", reason);
        list.append(segment);
      }
      evidenceReview.append(node("summary", "Pages needing review"), list);
      evidenceReview.hidden = false;
    } else {
      evidenceCoverage.textContent = data.claims.length
        ? `${resultText({ ...job, status: "complete", claimCount: data.claims.length })}. Open a finding to compare its evidence with the original PDF.`
        : "This completed run returned no findings.";
    }
    showMoreFindings();
  } catch (error) {
    if (visibleReport === selection) evidenceCoverage.textContent = error.message;
  }
}

function claimRow(claim, job) {
  const item = node("li", null, "claim");
  item.append(node("h3", claim.statement || claim.title));
  const domains = Array.isArray(claim.domains) ? claim.domains : [claim.domain];
  const metadata = [claim.informationType, ...domains, claim.deliveryStage].filter(Boolean).join(" · ");
  if (metadata) item.append(node("p", metadata, "help"));
  const references = claim.evidence?.length ? claim.evidence : [{
    page: claim.sourcePage, originalExcerpt: claim.sourceExcerpt, englishExcerpt: claim.englishExcerpt,
  }];
  const details = node("details");
  details.append(node("summary", "Source evidence"));
  for (const reference of references) {
    const citation = node("cite");
    citation.append(link(`Original PDF, page ${reference.page}`, `${job.originalUrl}#page=${reference.page}`));
    details.append(citation, node("blockquote", reference.originalExcerpt));
    if (reference.englishExcerpt && reference.englishExcerpt !== reference.originalExcerpt) {
      details.append(node("p", "English translation", "help"), node("blockquote", reference.englishExcerpt));
    }
  }
  item.append(details);
  return item;
}

function showMoreFindings() {
  if (!visibleReport) return;
  const { claims, job, next } = visibleReport;
  const cutoff = Math.min(next + findingsPerPage, claims.length);
  claimsList.append(...claims.slice(next, cutoff).map((claim) => claimRow(claim, job)));
  visibleReport.next = cutoff;
  more.hidden = cutoff >= claims.length;
}

choose.addEventListener("click", () => files.click());
files.addEventListener("change", () => {
  addBatch(files.files);
  files.value = "";
});
dropZone.addEventListener("dragover", (event) => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  dropZone.dataset.active = "true";
});
dropZone.addEventListener("dragleave", (event) => {
  if (!dropZone.contains(event.relatedTarget)) delete dropZone.dataset.active;
});
dropZone.addEventListener("drop", (event) => {
  event.preventDefault();
  delete dropZone.dataset.active;
  addBatch(event.dataTransfer.files);
});
document.addEventListener("dragover", (event) => {
  if (event.dataTransfer.types.includes("Files")) event.preventDefault();
});
document.addEventListener("drop", (event) => {
  if (event.dataTransfer.types.includes("Files")) event.preventDefault();
});
more.addEventListener("click", showMoreFindings);
evidence.addEventListener("close", () => {
  visibleReport = null;
  if (previousEvidenceTrigger) {
    jobsList.querySelector(`[data-focus-key="${CSS.escape(previousEvidenceTrigger)}"]`)?.focus();
  }
});
void refresh();
setInterval(refresh, 1500);
