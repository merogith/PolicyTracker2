import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch

from regional.adjudicate import apply_resolution, check_decisions, follow_up_decisions, make_questions, physical_layout, referenced_pages, remaining_questions, resolve_batch


class AdjudicationTest(unittest.TestCase):
    def test_layout_reads_serialize_access_to_a_shared_pdf_reader(self):
        order = []
        entered = Event()
        second_requested = Event()
        second_entered = Event()

        def first_page(**_):
            entered.set()
            second_requested.wait(2)
            second_entered.wait(.2)
            order.append("first done")
            return "first page"

        def second_page(**_):
            order.append("second entered")
            second_entered.set()
            return "second page"

        def request_second():
            second_requested.set()
            return physical_layout(Path("shared-reader-fixture.pdf"), 2)

        reader = SimpleNamespace(pages=[SimpleNamespace(extract_text=first_page), SimpleNamespace(extract_text=second_page)])
        physical_layout.cache_clear()
        try:
            with patch("regional.adjudicate.open_original", return_value=reader), ThreadPoolExecutor(max_workers=2) as pool:
                first = pool.submit(physical_layout, Path("shared-reader-fixture.pdf"), 1)
                self.assertTrue(entered.wait(2))
                second = pool.submit(request_second)
                self.assertEqual([first.result(3), second.result(3)], ["first page", "second page"])
            self.assertEqual(order, ["first done", "second entered"])
        finally:
            physical_layout.cache_clear()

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

    def test_follow_up_retains_valid_link_and_quote_when_another_quote_fails(self):
        text = "The ministry funds the plan."
        question = {"id": "Q1", "page": 1, "reason": "Check the actor and budget."}
        batch = {"questions": [question], "existing": {"E1": {"id": "actor"}},
                 "document": {"id": "doc", "pages": [{"page": 1, "text": text}]}}
        audit = {"decisions": [], "questions": [
            {"id": "Q1", "status": "resolved", "reason": "The ministry funds the plan.",
             "claims": [], "existing": ["E1"], "source": [{"page": 1, "quote": text}, {"page": 1, "quote": "5 million."}]},
        ]}
        result = check_decisions(batch, {}, follow_up_decisions(batch, {}, audit))["questions"][0]
        self.assertEqual(result["status"], "open")
        self.assertEqual(result["findings"], ["actor"])
        self.assertEqual(result["source"], [{"page": 1, "quote": text}])

    def test_page_stays_flagged_until_all_original_questions_are_present(self):
        edition = {"id": "doc", "claims": [], "analysis": {"reviewIssuesPages": [1], "remainingPages": []}}
        expected = [{"id": "Q1", "page": 1}, {"id": "Q2", "page": 1}]
        run = {"questions": [{"id": "Q1", "page": 1, "status": "resolved"}], "claims": [], "supersedes": {}}
        apply_resolution(edition, [run], expected)
        self.assertEqual(edition["analysis"]["reviewIssuesPages"], [1])
        self.assertEqual(edition["analysis"]["reviewRecheckedPages"], [])

    def test_follow_up_resolution_removes_the_stale_note_and_keeps_source_limit_status(self):
        analysis = {"reviewIssuesPages": [1], "sourceLimitPages": [2], "remainingPages": [], "reviewNotes": [
            {"id": "Q1", "page": 1, "status": "follow-up"}, {"id": "Q2", "page": 2, "status": "source-limit"},
        ]}
        edition = {"id": "doc", "claims": [], "analysis": analysis}
        apply_resolution(edition, [{"questions": [{"id": "Q1", "page": 1, "status": "resolved"}], "claims": [], "supersedes": {}}])
        self.assertEqual([note['id'] for note in analysis['reviewNotes']], ['Q2'])
        self.assertEqual(edition['status'], 'Review complete with source limitations')

    def test_seeded_proposal_still_requires_independent_source_review(self):
        text = "Reduce greenhouse gas emissions by 15 per cent."
        doc = {"id": "doc", "sha256": "fixture", "title": "NDC", "country": "Example", "kind": "NDC", "language": "English",
               "pages": [{"page": 1, "text": text}]}
        edition = {"id": "doc", "claims": []}
        questions = [{"id": "Q1", "page": 1, "reason": "Record the target.", "previousReview": "Still missing."}]
        taxonomy = {"domains": ["Climate"], "stages": ["Commitment"], "types": ["Target"], "definitions": {}}
        item = {"page": 1, "statement": "The NDC 3.0 sets a 15 per cent emissions reduction target.", "type": "Target",
                "domains": ["Climate"], "stage": "Commitment", "replacement": "",
                "citations": [{"page": 1, "quote": text, "english": ""}]}
        seed = {"questions": [{"id": "Q1", "claims": [item], "note": "An earlier proposal."}]}
        independent = {"decisions": [{"id": "C0001", "accept": False, "replace": "", "reason": "The edition label needs review."}],
                       "questions": [{"id": "Q1", "status": "open", "reason": "Check the edition label.", "claims": [], "existing": [], "source": []}]}
        with tempfile.TemporaryDirectory() as folder, patch("regional.adjudicate.call_model", return_value=independent) as call:
            run = resolve_batch(doc, edition, questions, taxonomy, Path(folder), proposal_seed=seed)
        self.assertEqual(call.call_count, 1)
        self.assertEqual(call.call_args.args[1]["candidates"][0]["id"], "C0001")
        self.assertEqual(run["claims"], [])
        self.assertEqual(run["questions"][0]["status"], "open")
