import hashlib
import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from regional.intake import IntakeServer, existing_intake


EXTRACTOR = """
import json
import sys
from pathlib import Path

source = Path(sys.argv[sys.argv.index('--input') + 1])
output = Path(sys.argv[sys.argv.index('--output') + 1])
document, = json.loads(source.read_text(encoding='utf-8'))['documents']
if document['kind'] == 'NAP' and not output.with_suffix('.attempt').exists():
    output.with_suffix('.attempt').touch()
    print(json.dumps({'phase': 'error', 'code': 'provider_error', 'message': 'Provider unavailable.'}))
    raise SystemExit(2)
pages = document.pop('pages')
assert pages[0]['page'] == 1
quote = 'The policy establishes flood warnings.'
assert quote in pages[0]['text']
print(json.dumps({'phase': 'page', 'completed': 1, 'total': 1}))
output.write_text(json.dumps({
    'status': 'complete',
    'documents': [document],
    'claims': [{
        'id': 'claim-fixture', 'documentId': document['id'], 'sourcePage': 1,
        'statement': quote, 'sourceExcerpt': quote, 'englishExcerpt': quote
    }],
    'coverage': [{'documentId': document['id'], 'page': 1}],
    'method': {'fixture': True}
}), encoding='utf-8')
"""


def fixture_pdf(quote="The policy establishes flood warnings."):
    from io import BytesIO

    writer = PdfWriter()
    page = writer.add_blank_page(612, 792)
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({
            NameObject("/F1"): DictionaryObject({
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            }),
        }),
    })
    stream = DecodedStreamObject()
    stream.set_data(
        f"BT /F1 14 Tf 50 700 Td ({quote}) Tj ET".encode("ascii") if quote else b"0 0 612 792 re f"
    )
    page[NameObject("/Contents")] = writer._add_object(stream)
    out = BytesIO()
    writer.write(out)
    return out.getvalue()


class IntakeTest(unittest.TestCase):
    def test_running_workspace_can_be_reopened(self):
        response = self.request("/api/jobs")[1]
        self.assertEqual(response.get("application"), "regional-policy-tracker")
        self.assertEqual(response.get("workspaceId"), hashlib.sha256(str(self.server.workspace.resolve()).encode()).hexdigest())
        self.assertTrue(existing_intake(self.server.server_port, self.server.workspace))
        self.assertFalse(existing_intake(self.server.server_port, self.server.workspace/"another"))

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        fixture = root / "extractor.py"
        fixture.write_text(EXTRACTOR, encoding="utf-8")
        self.pdf = fixture_pdf()
        catalog = root / "catalog.json"
        catalog.write_text(json.dumps({"countries": [{"id": "GEO", "name": "Georgia", "documents": [{
            "id": "GEO-NDC-fixture", "sha256": hashlib.sha256(self.pdf).hexdigest(),
            "title": "Climate policy", "kind": "Voluntary NDC",
        }]}]}), encoding="utf-8")
        notes = root / "visual.json"
        self.reviewed = fixture_pdf(None)
        notes.write_text(json.dumps({hashlib.sha256(self.reviewed).hexdigest(): {"1": {
            "kind": "cover", "transcription": "The policy establishes flood warnings.",
        }}}), encoding="utf-8")
        self.server = IntakeServer(root / "jobs", 0, [sys.executable, str(fixture)], catalog,
                                   page_review=notes, renderer="", tesseract="")
        worker = threading.Thread(target=self.server.serve_forever, daemon=True)
        worker.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def request(self, path, body=None, headers=None):
        request = Request(self.base + path, data=body, headers=headers or {})
        try:
            response = urlopen(request, timeout=3)
        except HTTPError as exc:
            response = exc
        with response:
            data = response.read()
            if response.headers.get_content_type() == "application/json":
                data = json.loads(data)
            return response.status, data

    def upload(self, query="&country=GEO", data=None, headers=None):
        return self.request(
            "/api/jobs?filename=policy.pdf" + query,
            self.pdf if data is None else data,
            {"Content-Type": "application/pdf", **(headers or {})},
        )

    def wait(self, job_id, status):
        for _ in range(100):
            _, job = self.request(f"/api/jobs/{job_id}")
            if job["status"] in {"complete", "failed"}:
                self.assertEqual(job["status"], status, job)
                return job
            time.sleep(.025)
        self.fail(f"Timed out waiting for {status}: {job}")

    def test_upload_retains_original_and_numbered_page_and_exports_report(self):
        status, accepted = self.upload("")
        self.assertEqual(status, 202)
        job = self.wait(accepted["id"], "complete")
        self.assertEqual(job["country"], "GEO")
        self.assertEqual(job["title"], "Climate policy")
        self.assertEqual(job["kind"], "Voluntary NDC")
        self.assertEqual(self.request(job["originalUrl"]), (200, self.pdf))
        page = self.request(job["pagesUrl"])[1]["documents"][0]["pages"][0]
        self.assertEqual(page["page"], 1)
        self.assertIn("The policy establishes flood warnings.", page["text"])
        report = self.request(job["reportUrl"])[1]
        self.assertEqual(report["claims"][0]["sourcePage"], 1)
        self.assertEqual(report["documents"][0]["id"], "GEO-NDC-fixture")
        self.assertEqual(report["documents"][0]["sha256"], hashlib.sha256(self.pdf).hexdigest())

    def test_duplicate_upload_reuses_original_job(self):
        original = self.upload()[1]
        duplicate_status, duplicate = self.upload()
        self.assertEqual(duplicate_status, 200)
        self.assertEqual(duplicate["id"], original["id"])
        self.assertEqual(len(self.request("/api/jobs")[1]["jobs"]), 1)
        self.wait(original["id"], "complete")

    def test_failed_provider_has_no_report_and_can_be_retried(self):
        accepted = self.upload("&country=GEO&kind=NAP", fixture_pdf() + b"\n% distinct revision\n")[1]
        failed = self.wait(accepted["id"], "failed")
        self.assertEqual(failed["error"]["code"], "provider_error")
        self.assertEqual(self.request(f"/api/jobs/{failed['id']}/report.json")[0], 404)
        self.assertEqual(self.request(f"/api/jobs/{failed['id']}/retry", b"")[0], 202)
        done = self.wait(failed["id"], "complete")
        self.assertEqual(done["attempt"], 2)

    def test_retry_rejects_replaced_original_bytes(self):
        edition = self.pdf + b"\n% new edition\n"
        uploaded = self.upload("&country=GEO&kind=NAP", edition)[1]
        failed = self.wait(uploaded["id"], "failed")
        original = self.server.workspace / failed["id"] / "original.pdf"
        original.write_bytes(self.pdf + b"\n% replaced\n")
        self.assertEqual(self.request(f"/api/jobs/{failed['id']}/retry", b"")[0], 202)
        retried = self.wait(failed["id"], "failed")
        self.assertEqual(retried["error"]["code"], "PDF_CHANGED")
        status, restored = self.upload("&country=GEO&kind=NAP", edition)
        self.assertEqual(status, 202)
        self.assertEqual(restored["id"], failed["id"])
        self.wait(restored["id"], "complete")

    def test_unknown_country_and_non_pdf_create_no_jobs(self):
        self.assertEqual(self.upload("", fixture_pdf("Other policy."))[0], 422)
        self.assertEqual(self.upload(data=b"plain text")[0], 415)
        self.assertEqual(self.request("/api/jobs")[1]["jobs"], [])

    def test_cross_origin_post_cannot_enqueue_work(self):
        self.assertEqual(self.upload(data=b"", headers={"Origin": "https://other.example"})[0], 403)
        self.assertEqual(self.request("/api/jobs")[1]["jobs"], [])

    def test_hash_matched_visual_transcription_recovers_original_physical_page(self):
        uploaded = self.upload(data=self.reviewed)[1]
        job = self.wait(uploaded["id"], "complete")
        page = self.request(job["pagesUrl"])[1]["documents"][0]["pages"][0]
        self.assertEqual(page["textOrigin"], "visual transcription")
        self.assertEqual(page["page"], 1)
        self.assertEqual(page["text"], "The policy establishes flood warnings.")

    def test_unmatched_visual_page_with_no_ocr_fails_without_losing_source(self):
        unreviewed = self.reviewed + b"\n% distinct revision\n"
        uploaded = self.upload(data=unreviewed)[1]
        job = self.wait(uploaded["id"], "failed")
        self.assertEqual(job["error"]["code"], "PAGE_UNREADABLE")
        self.assertIn("OCR", job["error"]["message"])
        self.assertIsNone(job["reportUrl"])
        self.assertEqual(self.request(job["originalUrl"]), (200, unreviewed))


class CatalogIntakeTest(unittest.TestCase):
    def test_registered_source_metadata_resolves_every_edition(self):
        catalog = Path(__file__).parent / "site" / "catalog.json"
        countries = json.loads(catalog.read_text(encoding="utf-8"))["countries"]
        with tempfile.TemporaryDirectory() as workspace, IntakeServer(workspace, 0, [], catalog) as server:
            for country in countries:
                for document in country["documents"]:
                    with self.subTest(document=document["id"]):
                        checked = server.document_metadata(document["sha256"], {"filename": "source.pdf"})
                        self.assertEqual(checked["documentId"], document["id"])
                        self.assertEqual(checked["kind"], document["kind"])
                        self.assertEqual(checked["country"], country["id"])
                        self.assertEqual(checked["sourceUrl"], document["url"])


if __name__ == "__main__":
    unittest.main()
