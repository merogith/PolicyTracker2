import unittest

from regional.finish_review import apply_source_limits


class SourceLimitTests(unittest.TestCase):
    def setUp(self):
        self.edition = {"id": "d", "analysis": {"reviewIssuesPages": [1, 2, 3], "resolvedReviewPages": [4], "remainingPages": []}}
        self.questions = [{"id": qid, "page": page, "reason": "Check the printed detail."}
                          for qid, page in [("a", 1), ("b", 1), ("c", 2), ("d", 3)]]
        self.source = {"pages": [{"text": "The graph shows a range, with a legend and an axis."} for _ in range(4)]}

    def limit(self, qid, page):
        return {"id": qid, "page": page, "status": "source-limit", "category": "unlabelled-figure",
                "note": "The figure leaves the requested endpoint unlabelled.", "proof": [{"page": page, "quote": "The graph shows a range"}]}

    def test_limit_is_documented_and_does_not_count_as_resolved(self):
        pending = {"id": "b", "page": 1, "status": "follow-up", "category": "", "note": "The second panel needs a closer read.", "proof": []}
        result = apply_source_limits(self.edition, self.questions, [self.limit("a", 1), pending, self.limit("c", 2)], self.source)
        self.assertEqual(result, {2})
        self.assertEqual(self.edition["analysis"]["sourceLimitPages"], [2])
        self.assertEqual(self.edition["analysis"]["resolvedReviewPages"], [4])
        self.assertEqual(self.edition["analysis"]["reviewIssuesPages"], [1, 3])
        self.assertEqual([r["status"] for r in self.edition["analysis"]["reviewNotes"]], ["source-limit", "follow-up", "source-limit"])

    def test_rejects_source_limit_without_reproducible_original_evidence(self):
        unsupported = self.limit("a", 1)
        unsupported["proof"][0]["quote"] = "The imagined source says something else"
        with self.assertRaisesRegex(ValueError, "source proof"):
            apply_source_limits(self.edition, self.questions, [unsupported], self.source)
        self.assertEqual(self.edition["analysis"]["reviewIssuesPages"], [1, 2, 3])

    def test_rejects_an_unknown_question_and_duplicate_outcome(self):
        with self.assertRaisesRegex(ValueError, "question"):
            apply_source_limits(self.edition, self.questions, [self.limit("never", 1)], self.source)
        with self.assertRaisesRegex(ValueError, "question"):
            apply_source_limits(self.edition, self.questions, [self.limit("a", 1)] * 2, self.source)
