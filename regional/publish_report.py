"""Promote a completed single-document run into a registered public catalog edition."""
from __future__ import annotations

import argparse
import hashlib
from datetime import date
from pathlib import Path

from regional.catalog import HERE, anchor_claims, read, write
from regional.prepare import prepare


def import_report(catalog, report, pages, digest):
    if report.get("status") != "complete" or len(report.get("documents",[])) != 1:
        raise ValueError("A completed single-document run is required")
    metadata=report["documents"][0]
    if metadata.get("sha256") != digest:
        raise ValueError("Run fingerprint differs from the original PDF")
    matches=[doc for c in catalog["countries"] for doc in c["documents"] if doc["sha256"] == digest]
    if len(matches) != 1:
        raise ValueError("The PDF fingerprint must identify exactly one registered edition")
    target=matches[0]
    raw_id=metadata["id"]
    coverage=report.get("coverage",[])
    allowed={"covered","out_of_scope","non_substantive","nontext"}
    if any(row.get("documentId") != raw_id or row.get("disposition") not in allowed for row in coverage):
        raise ValueError("Invalid source page coverage")
    page_set={row["page"] for row in coverage}
    if page_set != set(range(1,target["pages"]+1)) or len(pages) != target["pages"]:
        raise ValueError("Incomplete physical page coverage")
    source={"id":target["id"],"pages":pages}
    verified=[]
    seen=set()
    for claim in report["claims"]:
        domains=claim.get("domains") or [claim.get("domain")]
        info=claim["informationType"]
        stage=claim.get("deliveryStage")
        if (info not in catalog["types"] or not domains or not set(domains) <= set(catalog["domains"])
                or stage not in [None, *catalog["stages"]]):
            raise ValueError("Unsupported taxonomy value")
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
            spans.append(checked["evidence"][0])
            if len(spans)==1:
                entry=checked
        entry.update(id=claim["id"],method="full-document-extraction",evidence=spans)
        verified.append(entry)
    method=report.get("method",{})
    target.update(claims=verified,status="Full document extraction",analysis={
        "method":method.get("version"),"model":method.get("model"),"reasoningEffort":method.get("reasoningEffort"),
        "contract":method.get("contract"),"accepted":len(verified),
        "offsets":"Unicode code points in extracted physical-page text, end exclusive",
    })


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf",required=True,type=Path)
    parser.add_argument("--report",required=True,type=Path)
    parser.add_argument("--catalog",default=HERE/"site/catalog.json",type=Path)
    parser.add_argument("--out",required=True,type=Path,help="Write the revised release candidate here")
    parser.add_argument("--updated",default=date.today().isoformat())
    args=parser.parse_args()
    digest=hashlib.sha256(args.pdf.read_bytes()).hexdigest()
    data=read(args.catalog)
    entry=next(((c,d) for c in data["countries"] for d in c["documents"] if d["sha256"]==digest),None)
    if entry is None:
        parser.error("Register this edition’s public publisher URL and PDF fingerprint first.")
    country,document=entry
    notes=read(HERE/"page-review.json").get(digest,{})
    source=prepare(document,country["name"],{digest:args.pdf},False,notes)["documents"][0]
    import_report(data,read(args.report),source["pages"],digest)
    data["updated"]=args.updated
    write(args.out,data)
