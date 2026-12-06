import unittest

from regional.adjudicate import apply_resolution, check_decisions, follow_up_decisions, make_questions, referenced_pages, remaining_questions


class AdjudicationTest(unittest.TestCase):
    def test_follow_up_can_retrieve_several_referenced_physical_pages(self):
        questions = [{"reason": "Check PDF pp. 6–8 and 13.", "previousReview": "Physical pages 21 and 23 were missing."}]
        self.assertEqual(referenced_pages(questions), {6, 7, 8, 13, 21, 23})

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

    def test_follow_up_can_keep_one_valid_answer_when_another_proof_is_wrong(self):
        questions = [{"id": "Q1", "page": 1, "reason": "Check cost."}, {"id": "Q2", "page": 1, "reason": "Check actor."}]
        batch = {"questions": questions, "existing": {}, "document": {"id": "doc", "pages": [{"page": 1, "text": "The ministry funds the plan."}]}}
        audit = {"decisions": [], "questions": [
            {"id": "Q1", "status": "resolved", "reason": "A cost was specified.", "claims": [], "existing": [], "source": [{"page": 1, "quote": "5 million."}]},
            {"id": "Q2", "status": "resolved", "reason": "The actor is the ministry.", "claims": [], "existing": [], "source": [{"page": 1, "quote": "The ministry funds the plan."}]},
        ]}
        safe = check_decisions(batch, {}, follow_up_decisions(batch, {}, audit))
        self.assertEqual([q["status"] for q in safe["questions"]], ["open", "resolved"])
        self.assertEqual([q["id"] for q in remaining_questions(questions, [safe])], ["Q1"])

    def test_page_stays_flagged_until_all_original_questions_are_present(self):
        edition = {"id": "doc", "claims": [], "analysis": {"reviewIssuesPages": [1], "remainingPages": []}}
        expected = [{"id": "Q1", "page": 1}, {"id": "Q2", "page": 1}]
        run = {"questions": [{"id": "Q1", "page": 1, "status": "resolved"}], "claims": [], "supersedes": {}}
        apply_resolution(edition, [run], expected)
        self.assertEqual(edition["analysis"]["reviewIssuesPages"], [1])
        self.assertEqual(edition["analysis"]["reviewRecheckedPages"], [])
