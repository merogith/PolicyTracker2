"""Record checked limitations of an original source without treating them as findings."""

from collections import defaultdict

from regional.adjudicate import source_matches
from regional.catalog import compact


SOURCE_LIMITS = {
    "contradictory-source": "Conflicting source values",
    "detail-not-reported": "Detail absent from the source",
    "unlabelled-figure": "Unlabelled figure value",
    "unclear-scope": "Unclear scope or attribution",
    "unreadable-source": "Source detail unreadable",
}


def apply_source_limits(edition, outstanding_questions, records, original, pdf=None):
    """Close only pages whose remaining questions all have evidenced source limits."""
    analysis = edition["analysis"]
    flagged = set(analysis["reviewIssuesPages"])
    expected = {q["id"]: q for q in outstanding_questions if q["page"] in flagged}
    by_page = defaultdict(set)
    for q in expected.values():
        by_page[q["page"]].add(q["id"])

    checked = {}
    for row in records:
        qid = row.get("id")
        question = expected.get(qid)
        if not question or qid in checked or row.get("page") != question["page"]:
            raise ValueError("Missing, duplicate or out-of-scope review question")
        status = row.get("status")
        category = row.get("category")
        note = compact(row.get("note", ""))
        proof = row.get("proof", [])
        if status not in {"source-limit", "follow-up"} or not note or not isinstance(proof, list):
            raise ValueError("Invalid review disposition")
        if status == "source-limit" and (category not in SOURCE_LIMITS or not proof):
            raise ValueError("A source limitation requires a category and original source proof")
        if status == "follow-up" and category:
            raise ValueError("A follow-up cannot carry a final source limitation category")
        for item in proof:
            if (not isinstance(item, dict) or type(item.get("page")) is not int or not isinstance(item.get("quote"), str)
                    or not source_matches(original, item, pdf)):
                raise ValueError("The review note has no reproducible original source proof")
        checked[qid] = {"id": qid, "page": question["page"], "status": status, "category": category,
                        "question": question["reason"], "note": note, "proof": proof}

    limited = {page for page, questions in by_page.items() if all(
        checked.get(qid, {}).get("status") == "source-limit" for qid in questions)}
    prior = {r["id"]: r for r in analysis.get("reviewNotes", [])}
    prior.update(checked)
    analysis["reviewNotes"] = sorted(prior.values(), key=lambda row: (row["page"], row["id"]))
    analysis["sourceLimitPages"] = sorted(set(analysis.get("sourceLimitPages", [])) | limited)
    analysis["reviewIssuesPages"] = sorted(flagged - limited)
    if limited and not analysis["reviewIssuesPages"] and not analysis.get("remainingPages", []):
        edition["status"] = "Review complete with source limitations"
    return limited
