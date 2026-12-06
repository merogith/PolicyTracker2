"""Promote a completed single-document run into a registered public catalog edition."""
from __future__ import annotations

import argparse
import hashlib
import re
import unicodedata
from datetime import date
from pathlib import Path

from regional.catalog import HERE, anchor_claims, read, write
from regional.corpus import merge_findings, stage_fits_information_type
from regional.prepare import prepare


def exact_report_span(item, fallback, page, encoded_pages):
    span = dict(fallback)
    if "start" in item or "end" in item:
        start, end = item.get("start"), item.get("end")
        if type(start) is not int or type(end) is not int or not 0 <= start < end:
            raise ValueError(f"Invalid evidence offsets on page {item['page']}")
        if item["page"] not in encoded_pages:
            encoded_pages[item["page"]] = page["text"].encode("utf-16-le")
        encoded = encoded_pages[item["page"]]
        try:
            original = encoded[start * 2:end * 2].decode("utf-16-le")
            character_start = len(encoded[:start * 2].decode("utf-16-le"))
        except UnicodeDecodeError as error:
            raise ValueError(f"Misaligned evidence offsets on page {item['page']}") from error
        if end * 2 > len(encoded) or original != item["originalExcerpt"]:
            raise ValueError(f"Quote differs from its cited offsets on page {item['page']}")
        span.update(originalExcerpt=original, start=character_start, end=character_start + len(original))
    for key in ("id", "segmentId"):
        if key in item:
            span[key] = item[key]
    if page.get("textOrigin"):
        span["textOrigin"] = page["textOrigin"]
    return span


def verify_report(catalog, report, pages, target, *, status):
    if report.get("status") != status or len(report.get("documents",[])) != 1:
        raise ValueError("Unexpected status for a single-document report")
    metadata=report["documents"][0]
    if metadata.get("sha256") != target["sha256"]:
        raise ValueError("Run fingerprint differs from the original PDF")
    raw_id=metadata["id"]
    coverage=report.get("coverage",[])
    allowed={"covered","out_of_scope","non_substantive","nontext"}
    if status == "needs_review":
        allowed.add("needs_review")
    if any(row.get("documentId") != raw_id or row.get("disposition") not in allowed for row in coverage):
        raise ValueError("Invalid source page coverage")
    page_set={row["page"] for row in coverage}
    expected_pages = list(range(1,target["pages"]+1))
    if (page_set != set(expected_pages) or [page.get("page") for page in pages] != expected_pages
            or any(page.get("status") in {"unreadable", "partial"} for page in pages)):
        raise ValueError("Incomplete physical page coverage")
    source={"id":target["id"],"pages":pages}
    encoded_pages = {}
    unresolved = []
    for row in coverage:
        if row["disposition"] != "needs_review":
            continue
        number, start, end = row["page"], row.get("start"), row.get("end")
        encoded = pages[number - 1]["text"].encode("utf-16-le")
        reason = row.get("reason")
        if (type(start) is not int or type(end) is not int or not 0 <= start < end <= len(encoded) // 2
                or not isinstance(reason, str) or not reason.strip() or row.get("claimIds")):
            raise ValueError(f"Invalid unresolved segment on page {number}")
        try:
            encoded[start * 2:end * 2].decode("utf-16-le")
        except UnicodeDecodeError as error:
            raise ValueError(f"Misaligned unresolved segment on page {number}") from error
        unresolved.append(number)
    if status == "needs_review" and not unresolved:
        raise ValueError("A needs-review report must identify unresolved pages")
    verified=[]
    seen=set()
    for claim in report["claims"]:
        domains=claim.get("domains") or [claim.get("domain")]
        info=claim["informationType"]
        stage=claim.get("deliveryStage")
        if (info not in catalog["types"] or not domains or not set(domains) <= set(catalog["domains"])
                or stage not in [None, *catalog["stages"]]):
            raise ValueError("Unsupported taxonomy value")
        if not stage_fits_information_type(info, stage):
            raise ValueError("Delivery stage conflicts with the information type")
        if claim["id"] in seen or claim["documentId"] != raw_id or not claim.get("evidence"):
            raise ValueError("Invalid claim identity or missing evidence")
        seen.add(claim["id"])
        spans=[]
        for item in claim["evidence"]:
            if item["documentId"] != raw_id:
                raise ValueError("Source evidence belongs to another edition")
            candidate={"statement":claim["statement"],"domains":domains,"type":info,"stage":stage,
                       "quote":item["originalExcerpt"],"english":item.get("englishExcerpt") or "","page":item["page"]}
            checked=anchor_claims(source,[candidate])[0]
            spans.append(exact_report_span(item, checked["evidence"][0], pages[item["page"] - 1], encoded_pages))
            if len(spans)==1:
                entry=checked
        entry.update(id=claim["id"],method="full-document-extraction",evidence=spans)
        if "facets" in claim:
            entry["facets"] = claim["facets"]
        verified.append(entry)
    return verified, sorted(set(unresolved))


def verify_retained_review(catalog, report, pages, target):
    verified, unresolved = verify_report(catalog, report, pages, target, status="needs_review")
    return len(verified), unresolved


def publication_key(claim):
    statement = " ".join(unicodedata.normalize("NFC", claim["statement"]).casefold().split()).rstrip(".!?")
    return statement, claim["type"], claim.get("stage")


def import_report(catalog, report, pages, digest):
    if report.get("status") != "complete" or len(report.get("documents",[])) != 1:
        raise ValueError("A completed single-document run is required")
    if report["documents"][0].get("sha256") != digest:
        raise ValueError("Run fingerprint differs from the original PDF")
    matches=[doc for c in catalog["countries"] for doc in c["documents"] if doc["sha256"] == digest]
    if len(matches) != 1:
        raise ValueError("The PDF fingerprint must identify exactly one registered edition")
    target=matches[0]
    verified, _ = verify_report(catalog, report, pages, target, status="complete")
    existing = target["claims"]
    canonical = {publication_key(c): c["id"] for c in reversed(existing) if c.get("sourceKind") == "anchored-claim"}
    owners = {c["id"]: publication_key(c) for c in existing if c.get("sourceKind") == "anchored-claim"}
    occupied = {c["id"] for c in existing}
    redirects = dict(target.get("reviewRedirects", {}))
    additions = []
    for c in verified:
        key = publication_key(c)
        claim_id = c["id"]
        if claim_id in occupied and owners.get(claim_id) != key:
            raise ValueError("An imported finding ID already identifies a different published record")
        keeper = canonical.setdefault(key, claim_id)
        if claim_id != keeper and claim_id not in occupied:
            if claim_id in redirects and redirects[claim_id] != keeper:
                raise ValueError("An imported finding ID already redirects to a different record")
            redirects[claim_id] = keeper
        elif claim_id in redirects:
            raise ValueError("An imported finding cannot reuse a redirected ID")
        additions.append({**c, "id": keeper if claim_id not in occupied else claim_id})
        occupied.add(claim_id)
        owners[claim_id] = key
    claims = merge_findings([*existing, *additions])
    method = report.get("method", {})
    analysis = {**target.get("analysis", {}), "reviewedPages": target["pages"], "remainingPages": [],
                "accepted": sum(c.get("sourceKind") == "anchored-claim" and c.get("method") != "edition-highlights-v1" for c in claims),
                "lastIntakeMethod": method, "offsets": "Unicode code points in extracted physical-page text, end exclusive"}
    if not analysis.get("method"):
        analysis["method"] = method.get("version")
    status = ("Full document extraction with open review questions" if analysis.get("reviewIssuesPages")
              else "Review complete with source limitations" if analysis.get("sourceLimitPages") else "Full document extraction")
    target.update(claims=claims, reviewRedirects=redirects, status=status, analysis=analysis)


def intake_job_files(workspace, job_id):
    if not re.fullmatch(r"[0-9a-f]{64}", job_id):
        raise ValueError("An intake job ID must be the PDF fingerprint")
    workspace = workspace.resolve()
    folder = (workspace / job_id).resolve()
    if folder.parent != workspace or folder.name != job_id:
        raise ValueError("The intake job must be inside the workspace")
    status = read(folder / "job.json")
    if status.get("id") != job_id or status.get("status") != "complete":
        raise ValueError("Publication requires a completed intake job")
    files = folder / "original.pdf", folder / "report.json"
    if any(not path.is_file() or path.resolve().parent != folder for path in files):
        raise ValueError("The completed job is missing its original PDF or report")
    return files


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    inputs = parser.add_mutually_exclusive_group(required=True)
    inputs.add_argument("--pdf", type=Path)
    inputs.add_argument("--job", help="Completed intake job fingerprint")
    parser.add_argument("--report", type=Path)
    parser.add_argument("--workspace", default=HERE.parent / "output/regional-intake", type=Path)
    parser.add_argument("--catalog",default=HERE/"site/catalog.json",type=Path)
    parser.add_argument("--out",required=True,type=Path,help="Write the revised release candidate here")
    parser.add_argument("--updated",default=date.today().isoformat())
    args=parser.parse_args()
    if bool(args.pdf) != bool(args.report):
        parser.error("Use --pdf with --report or supply --job.")
    try:
        pdf, report = intake_job_files(args.workspace, args.job) if args.job else (args.pdf, args.report)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    digest=hashlib.sha256(pdf.read_bytes()).hexdigest()
    if args.job and digest != args.job:
        parser.error("The saved original PDF differs from the intake fingerprint.")
    data=read(args.catalog)
    entry=next(((c,d) for c in data["countries"] for d in c["documents"] if d["sha256"]==digest),None)
    if entry is None:
        parser.error("Register this edition’s public publisher URL and PDF fingerprint first.")
    country,document=entry
    notes=read(HERE/"page-review.json").get(digest,{})
    source=prepare(document,country["name"],{digest:pdf},False,notes)["documents"][0]
    import_report(data,read(report),source["pages"],digest)
    if "coverage" in data:
        editions = [e for c in data["countries"] for e in c["documents"]]
        data["coverage"]["reviewedFindings"] = sum(e.get("analysis", {}).get("accepted", 0) for e in editions)
    data["updated"]=args.updated
    write(args.out,data)
