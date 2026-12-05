import unittest

from regional.adjudicate import apply_resolution, check_decisions, make_questions


class AdjudicationTest(unittest.TestCase):
    def test_questions_only_include_public_flags_and_deduplicate(self):
        reports = [{"issues": [{"page": 1, "reason": "Check the baseline."}, {"page": 2, "reason": "Already resolved."},
                               {"page": 1, "reason": "Check the baseline."}]}]
        self.assertEqual([(q["page"], q["reason"]) for q in make_questions({1}, reports)], [(1, "Check the baseline.")])
        with self.assertRaisesRegex(ValueError, "missing"):
            make_questions({3}, reports)

    def test_cannot_close_a_question_without_verified_support(self):
        batch = {"questions": [{"id": "Q1", "page": 1, "reason": "Check cost."}], "existing": {}, "document": {
            "id": "doc", "pages": [{"page": 1, "text": "The policy lists planned actions."}],
        }}
        with self.assertRaisesRegex(ValueError, "support"):
            check_decisions(batch, {}, {"decisions": [], "questions": [{"id": "Q1", "status": "resolved", "reason": "Done.",
                             "claims": [], "existing": [], "source": []}]})

    def test_superseded_records_keep_ids_as_redirects_and_flags_are_page_specific(self):
        edition = {"id": "doc", "claims": [{"id": "old", "page": 1, "evidence": []}, {"id": "keep", "page": 2, "evidence": []}], "analysis": {
            "reviewIssuesPages": [1, 2], "remainingPages": [], "method": "regional-corpus-v1",
        }}
        run = {"questions": [{"id": "Q1", "page": 1, "status": "resolved"}, {"id": "Q2", "page": 2, "status": "open"}],
               "claims": [{"id": "new", "page": 1, "method": "regional-corpus-v1", "evidence": []}], "supersedes": {"old": "new"}}
        apply_resolution(edition, [run])
        self.assertEqual({c["id"] for c in edition["claims"]}, {"new", "keep"})
        self.assertEqual(edition["reviewRedirects"], {"old": "new"})
        self.assertEqual(edition["analysis"]["reviewIssuesPages"], [2])
        self.assertEqual(edition["analysis"]["resolvedReviewPages"], [1])
