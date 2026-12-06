import json
import tempfile
import unittest
from pathlib import Path

from regional.publish_report import import_report, intake_job_files

class PublishReportTests(unittest.TestCase):
    def test_publication_inputs_require_a_complete_intake_job(self):
        with tempfile.TemporaryDirectory() as root:
            workspace = Path(root)
            job_id = 'a' * 64
            sample = workspace / job_id
            sample.mkdir()
            for name in ('original.pdf', 'report.json'):
                (sample / name).touch()
            status = sample / 'job.json'
            status.write_text(json.dumps({'id': job_id, 'status': 'needs_review'}), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'completed'):
                intake_job_files(workspace, job_id)
            with self.assertRaisesRegex(ValueError, 'fingerprint'):
                intake_job_files(workspace, '../outside')
            status.write_text(json.dumps({'id': job_id, 'status': 'complete'}), encoding='utf-8')
            self.assertEqual(intake_job_files(workspace, job_id), (sample / 'original.pdf', sample / 'report.json'))

    def setUp(self):
        self.catalog={"countries":[{"id":"ALB","name":"Albania","documents":[
            {"id":"edition-a","sha256":"a"*64,"pages":2,"claims":[],"url":"https://example.org/a.pdf"}]}],
            "domains":["Agriculture"],"types":["Policy intent"],"stages":["Planned action"]}
        self.pages=[{"page":1,"text":"The ministry will restore pasture."},{"page":2,"text":"Subject to co-financing."}]
        self.report={"status":"complete","documents":[{"id":"uploaded-a","sha256":"a"*64}],
            "coverage":[{"documentId":"uploaded-a","page":1,"disposition":"covered"},{"documentId":"uploaded-a","page":2,"disposition":"covered"}],
            "claims":[{"id":"restore","documentId":"uploaded-a","informationType":"Policy intent","domains":["Agriculture"],
                       "deliveryStage":"Planned action","statement":"The ministry plans to restore pasture, subject to co-financing.",
                       "evidence":[{"documentId":"uploaded-a","page":1,"originalExcerpt":"The ministry will restore pasture.","englishExcerpt":""},
                          {"documentId":"uploaded-a","page":2,"originalExcerpt":"Subject to co-financing.","englishExcerpt":""}]}]}

    def test_keeps_both_pages_and_registered_identity_on_repeat(self):
        import_report(self.catalog,self.report,self.pages,"a"*64)
        import_report(self.catalog,self.report,self.pages,"a"*64)
        rows=self.catalog["countries"][0]["documents"][0]["claims"]
        self.assertEqual(len(rows),1)
        self.assertEqual([(e["documentId"],e["page"]) for e in rows[0]["evidence"]],[("edition-a",1),("edition-a",2)])

    def test_rerun_preserves_public_record_ids_and_existing_editorial_questions(self):
        document = self.catalog["countries"][0]["documents"][0]
        import_report(self.catalog, self.report, self.pages, "a" * 64)
        document["analysis"]["reviewIssuesPages"] = [2]
        document["analysis"]["reviewRecheckedPages"] = [2]
        old = document["claims"][0]["id"]
        document["reviewRedirects"] = {"older": old}
        self.report["claims"][0]["id"] = "regenerated-id"
        import_report(self.catalog, self.report, self.pages, "a" * 64)
        self.assertEqual([c["id"] for c in document["claims"]], [old])
        self.assertEqual(document["reviewRedirects"], {"older": old, "regenerated-id": old})
        self.assertEqual(document["analysis"]["reviewIssuesPages"], [2])
        self.assertEqual(document["analysis"]["reviewedPages"], 2)

    def test_rejects_missing_qualification_without_replacing_existing_register(self):
        self.report["claims"][0]["evidence"][1]["originalExcerpt"]="Always funded."
        self.catalog["countries"][0]["documents"][0]["claims"]=[{"id":"prior"}]
        with self.assertRaisesRegex(ValueError,"page"):
            import_report(self.catalog,self.report,self.pages,"a"*64)
        self.assertEqual(self.catalog["countries"][0]["documents"][0]["claims"],[{"id":"prior"}])

    def test_refuses_missing_coverage(self):
        self.report["coverage"].pop()
        with self.assertRaisesRegex(ValueError,"coverage"):
            import_report(self.catalog,self.report,self.pages,"a"*64)

    def test_refuses_changed_original(self):
        with self.assertRaisesRegex(ValueError,"fingerprint"):
            import_report(self.catalog,self.report,self.pages,"b"*64)

    def test_public_import_refuses_a_retained_review_report(self):
        self.report["status"] = "needs_review"
        self.report["coverage"][1].update(disposition="needs_review", start=0, end=20, reason="Scope is unclear.")
        with self.assertRaisesRegex(ValueError, "completed"):
            import_report(self.catalog, self.report, self.pages, "a"*64)
        self.assertEqual(self.catalog["countries"][0]["documents"][0]["claims"], [])

    def test_reads_utf16_offsets_and_keeps_distinct_repeated_occurrences(self):
        self.pages[0] = {"page": 1, "text": "🌳 Restore pasture. 🌿 Restore pasture.", "textOrigin": "Tesseract OCR"}
        self.report["claims"][0]["evidence"] = [{
            "id": f"occurrence-{index}", "documentId": "uploaded-a", "page": 1,
            "originalExcerpt": "Restore pasture.", "englishExcerpt": "Restore pasture.",
            "start": start, "end": end,
        } for index, (start, end) in enumerate(((3, 19), (23, 39)))]
        import_report(self.catalog, self.report, self.pages, "a"*64)
        document = self.catalog["countries"][0]["documents"][0]
        evidence = document["claims"][0]["evidence"]
        self.assertEqual([(item["start"], item["end"]) for item in evidence], [(2, 18), (21, 37)])
        self.assertEqual([item["id"] for item in evidence], ["occurrence-0", "occurrence-1"])
        self.assertTrue(all(item["textOrigin"] == "Tesseract OCR" for item in evidence))
