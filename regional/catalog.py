"""Build the public evidence reader from edition-specific, page-anchored results."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def write(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temp.replace(path)


def compact(text):
    return " ".join(text.split())


def select_windows(document, limit=70000):
    """Cover the edition in page order. Longer editions contribute contiguous source windows."""
    pages = [(p["page"], compact(p["text"])) for p in document["pages"] if p["text"].strip()]
    if sum(len(text) for _, text in pages) > limit:
        # Keep adjacent sentences together, including conditions or footnotes.
        priority = re.compile(r"\b(target|conditional|unconditional|aims?|commit|adaptation|objective|financ|implement|reduce|projected|цель|снижени|адаптаци|финанс)", re.I)
        spans = []
        groups = min(24, len(pages))
        for index in range(groups):
            group = pages[index*len(pages)//groups:(index+1)*len(pages)//groups]
            windows = []
            for page, text in group:
                for start in range(0, len(text), 1400):
                    window = text[start:start + limit//groups]
                    score = len(set(match.group().lower() for match in priority.finditer(window)))
                    score += 1 if re.search(r"20[2354]\d", window) else 0
                    windows.append((score, page, start, window))
            _, page, _, window = max(windows, key=lambda x:x[0])
            spans.append((page, window))
        pages = spans
    return "\n\n".join(f"[PDF page {page}]\n{text}" for page, text in pages)


def anchor_claims(document, findings):
    pages = {p["page"]:p["text"] for p in document["pages"]}
    accepted = {}
    for item in findings:
        page = item["page"]
        norm = compact(item["quote"])
        if not norm or page not in pages:
            raise ValueError(f"Missing evidence on page {page}")
        pattern = r"\s+".join(re.escape(word) for word in norm.split(" "))
        match = re.search(pattern, pages[page])
        if not match:
            raise ValueError(f"Quote differs from text on page {page}")
        original = match.group()
        statement = compact(item["statement"])
        if not statement or not item["domains"]:
            raise ValueError("Missing statement or domain")
        identity = "\0".join([document["id"],statement.casefold(),str(page),norm])
        key = hashlib.sha256(identity.encode()).hexdigest()[:20]
        english = item.get("english") or ""
        accepted[key] = {"id": key, "statement":statement, "type":item["type"],
                         "domain":item["domains"][0], "domains":list(dict.fromkeys(item["domains"])),
                         "stage":item.get("stage") or None, "page":page, "quote":norm, "english":english,
                         "sourceKind":"anchored-claim", "method":"edition-highlights-v1",
                         "evidence":[{"documentId":document["id"],"page":page,"originalExcerpt":original,
                                      "englishExcerpt":english,"start":match.start(),"end":match.end()}]}
    return list(accepted.values())


def reviewed_findings(doc, report):
    claims = anchor_claims(doc, report["findings"])
    accepted = {d["id"] for d in report.get("decisions",[]) if d.get("accept") is True}
    if report.get("documentId") != doc["id"] or accepted != {c["id"] for c in claims}:
        raise ValueError(f"Independent review is missing or inconsistent for {doc['id']}")
    return claims


def catalog(registry, taxonomy, inputs, reports, updated, allow_incomplete=False):
    countries = {c["id"]:{**c, "documents":[]} for c in registry["countries"]}
    seen = set()
    for source in registry["documents"]:
        doc_id = source["id"]
        if doc_id in seen:
            raise ValueError(f"Duplicate document ID: {doc_id}")
        seen.add(doc_id)
        doc = read(inputs / (doc_id + ".json"))["documents"][0]
        if doc.get("sha256") != source["sha256"] or len(doc["pages"]) != source["pages"]:
            raise ValueError(f"Source edition changed: {doc_id}")
        report_path = reports / (doc_id + ".json")
        claims = []
        analysis = None
        if report_path.exists():
            report = read(report_path)
            if report["sha256"] != source["sha256"]:
                raise ValueError(f"Findings from another edition: {doc_id}")
            claims = reviewed_findings(doc, report)
            analysis = {
                "method": report["selection"], "model": report["model"], "reasoningEffort": "xhigh",
                "review": "Independent model review of source quotation and surrounding page text",
                "proposalReceipt": report["inputHash"], "reviewed": report["reviewedCount"],
                "accepted": len(claims), "rejectedBeforeReview": report["rejectedCount"],
                "offsets": "Unicode code points in extracted physical-page text, end exclusive",
            }
            for c in claims:
                if c["type"] not in taxonomy["types"] or not set(c["domains"]) <= set(taxonomy["domains"]) or c["stage"] not in [None, *taxonomy["stages"]]:
                    raise ValueError(f"Unknown taxonomy label: {doc_id}")
        if not claims and not allow_incomplete:
            raise ValueError(f"No reviewed findings available for {doc_id}")
        countries[source["countryId"]]["documents"].append({**source, "claims":claims, "analysis":analysis,
            "status":"Selected edition findings" if claims else "Source available"})
    return {"updated":updated, **taxonomy, "countries":list(countries.values())}


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs", type=Path, required=True)
    parser.add_argument("--reports", type=Path, required=True)
    parser.add_argument("--updated", required=True, help="ISO date of this verified release")
    parser.add_argument("--out", type=Path, default=HERE/"site/catalog.json")
    parser.add_argument("--allow-incomplete", action="store_true", help="Build a development preview with missing editions")
    args=parser.parse_args()
    output=catalog(read(HERE/"sources.json"),read(HERE/"reader-taxonomy.json"),args.inputs,args.reports,args.updated,args.allow_incomplete)
    write(args.out, output)
