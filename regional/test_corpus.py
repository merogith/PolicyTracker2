import unittest

from regional.corpus import METHOD, batches, check_pages, numbers, release_edition, verified_claim


class CorpusTest(unittest.TestCase):
    def test_batch_ownership_has_no_gaps_or_sampled_pages(self):
        pages = [{"page": p, "text": "abcdefghij"} for p in range(1, 6)]
        windows = list(batches(pages, max_chars=22))
        self.assertEqual([[p["page"] for p in owned] for owned, _ in windows], [[1, 2], [3, 4], [5]])
        self.assertEqual([p["page"] for p in windows[1][1]], [2, 5])

    def test_coverage_cannot_omit_or_duplicate_pages(self):
        with self.assertRaisesRegex(ValueError, "page"):
            check_pages({1, 2}, [1, 1])
        check_pages({1, 2}, [2, 1])

    def test_numeric_check_normalizes_year_ranges_but_keeps_signs(self):
        self.assertEqual(numbers("Average gains were 0.5 per cent in 1995 -2018."), ["0.5", "1995", "2018"])
        self.assertEqual(numbers("Baseline 2021 -1480 kg; change −0.008."), ["2021", "-1480", "-0.008"])

    def test_layout_disambiguates_collapsed_finance_columns(self):
        text = "Annual funding in lei\n160 000 320 000"
        doc = {"id": "edition", "language": "English", "pages": [{"page": 1, "text": text}]}
        labels = {"domains": ["Climate"], "types": ["Context"], "stages": []}
        claim = {"type": "Context", "domains": ["Climate"], "stage": "", "page": 1,
                 "statement": "Funding cells show 160 000 and 320 000 lei.",
                 "citations": [{"page": 1, "quote": text, "english": ""}]}
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)
        doc["pdfLayout"] = {1: "Annual funding in lei\n160 000               320 000"}
        self.assertEqual(verified_claim(doc, {1}, labels, claim)["evidence"][0]["originalExcerpt"], text)
        claim["statement"] = "Funding is 160 lei."
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)

    def test_source_can_span_pages_and_detects_changed_numbers(self):
        doc = {"id": "edition", "language": "English", "pages": [
            {"page": 1, "text": "Reduce emissions by 35 per cent."},
            {"page": 2, "text": "The target is conditional on international support."},
        ]}
        labels = {"domains": ["Climate"], "types": ["Target"], "stages": []}
        claim = {"type": "Target", "domains": ["Climate"], "stage": "", "page": 1,
                 "statement": "Reduce emissions by 35 per cent, conditional on international support.",
                 "citations": [{"page": p["page"], "quote": p["text"], "english": ""} for p in doc["pages"]]}
        checked = verified_claim(doc, {1}, labels, claim)
        self.assertEqual([s["page"] for s in checked["evidence"]], [1, 2])
        claim["statement"] = claim["statement"].replace("35", "36")
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)

    def test_partial_coverage_preserves_highlights_and_is_visible(self):
        source = {"id": "edition", "sha256": "first", "pages": [{"page": 1, "text": "Cover"}, {"page": 2, "text": "Details"}]}
        edition = {"id": "edition", "sha256": "first", "pages": 2, "claims": [
            {"method": "edition-highlights-v1", "id": "original", "page": 2},
        ]}
        release_edition(edition, source, [{"pages": [1], "claims": [], "issues": [], "key": "abc"}])
        self.assertEqual(edition["status"], "Page-by-page review in progress")
        self.assertEqual(edition["analysis"]["reviewedPages"], 1)
        self.assertEqual(edition["analysis"]["method"], METHOD)
        self.assertEqual(len(edition["claims"]), 1)
        with self.assertRaisesRegex(ValueError, "overlap"):
            release_edition(edition, source, [{"pages": [1], "claims": [], "issues": [], "key": "abc"}] * 2)

    def test_publishes_all_reviewed_findings_and_preserves_old_links(self):
        text = "The policy measures include energy efficiency."
        source = {"id": "edition", "sha256": "first", "pages": [{"page": 1, "text": text}]}
        edition = {"id": "edition", "sha256": "first", "pages": 1, "claims": [
            {"method": "edition-highlights-v1", "id": "old", "page": 1},
        ]}
        span = {"documentId": "edition", "page": 1, "start": 0, "end": len(text), "originalExcerpt": text}
        report = {"pages": [1], "issues": [], "key": "abc", "claims": [
            {"id": str(index), "method": METHOD, "page": 1, "domains": ["Energy"], "evidence": [dict(span)]}
            for index in range(12)
        ]}
        release_edition(edition, source, [report])
        self.assertEqual(len(edition["claims"]), 12)
        self.assertEqual([row["id"] for row in edition["earlierHighlights"]], ["old"])
        self.assertEqual(edition["status"], "Page-by-page review complete")
        report["claims"][0]["evidence"][0]["start"] = 1
        with self.assertRaisesRegex(ValueError, "could not be reproduced"):
            release_edition(edition, source, [report])
