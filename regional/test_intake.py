import gzip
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

from regional.intake import IntakeServer, existing_intake, intake_origin_allowed, trusted_intake_origin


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
text = pages[0]['text']
evidence = []
cursor = text.find(quote)
while cursor >= 0:
    evidence.append({
        'documentId': document['id'], 'page': 1, 'originalExcerpt': quote,
        'englishExcerpt': 'Authorities set up flood warnings.',
        'start': cursor, 'end': cursor + len(quote),
    })
    cursor = text.find(quote, cursor + len(quote))
print(json.dumps({'phase': 'page', 'completed': 1, 'total': 1}))
status = 'complete'
coverage = [{'documentId': document['id'], 'page': 1, 'disposition': 'covered'}]
if document['kind'] == 'NAP supporting output':
    assert '--retain-reviewed' in sys.argv
    marker = output.with_suffix('.reviewed-once')
    if not marker.exists():
        marker.touch()
        status = 'needs_review'
        coverage.append({
            'documentId': document['id'], 'page': 1, 'segmentId': 'review-segment',
            'start': len(quote) + 1, 'end': len(text), 'disposition': 'needs_review',
            'reason': 'Cannot establish the scope of the qualification.', 'claimIds': [],
        })
    elif 'Simulate provider retry failure' in text:
        print(json.dumps({'phase': 'error', 'code': 'provider_error', 'message': 'Provider unavailable.'}))
        raise SystemExit(2)
    if 'Unverifiable retained result' in text:
        evidence[0]['originalExcerpt'] = 'An unsupported quotation.'
output.write_text(json.dumps({
    'status': status,
    'documents': [document],
    'claims': [{
        'id': 'claim-fixture', 'documentId': document['id'], 'sourcePage': 1,
        'statement': quote, 'sourceExcerpt': quote, 'englishExcerpt': quote,
        'informationType': 'Policy intent', 'domains': ['Water'], 'deliveryStage': 'Planned action',
        'evidence': evidence,
    }],
    'coverage': coverage,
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
    def test_authenticated_https_gateway_origin_is_exact(self):
        gateway = trusted_intake_origin("https://workspace-8765.app.github.dev")
        self.assertTrue(intake_origin_allowed("workspace-8765.app.github.dev", gateway, 8765, gateway))
        self.assertTrue(intake_origin_allowed("127.0.0.1:8765", gateway, 8765, gateway))
        self.assertFalse(intake_origin_allowed("workspace-8765.app.github.dev", "https://elsewhere.test", 8765, gateway))
        self.assertFalse(intake_origin_allowed("spoofed.test", gateway, 8765, gateway))
        self.assertFalse(intake_origin_allowed("workspace-8765.app.github.dev", gateway, 8765, None))
        for invalid in ("http://outside.test", "https://outside.test/path", "https://@outside.test", "https://*.test"):
            with self.assertRaises(ValueError):
                trusted_intake_origin(invalid)

    def test_reader_compression_is_negotiated(self):
        plain = self.request("/reader/catalog.json")[1]
        for encoding, expected in (("gzip, br", "gzip"), ("br, gzip;q=0", None)):
            request = Request(self.base + "/reader/catalog.json", headers={"Accept-Encoding": encoding})
            with urlopen(request, timeout=3) as response:
                self.assertEqual(response.headers.get("Content-Encoding"), expected)
                self.assertEqual(response.headers.get("Vary"), "Accept-Encoding")
                data = response.read()
            self.assertEqual(json.loads(gzip.decompress(data) if expected else data), plain)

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
        self.pdf = fixture_pdf("The policy establishes flood warnings. The policy establishes flood warnings.")
        self.failing_known = self.pdf + b"\n% registered NAP edition\n"
        self.partial = fixture_pdf("The policy establishes flood warnings. Conditions remain unclear.")
        catalog = root / "catalog.json"
        catalog.write_text(json.dumps({
            "domains": ["Water"], "types": ["Policy intent"], "stages": ["Planned action"],
            "countries": [{"id": "GEO", "name": "Georgia", "documents": [{
                "id": "GEO-NDC-fixture", "sha256": hashlib.sha256(self.pdf).hexdigest(),
                "title": "Climate policy", "kind": "Voluntary NDC", "pages": 1,
                "url": "https://example.org/ndc.pdf", "claims": [{"id": "public-ndc"}],
            }, {
                "id": "GEO-NAP-fixture", "sha256": hashlib.sha256(self.failing_known).hexdigest(),
                "title": "Adaptation policy", "kind": "NAP", "pages": 1,
                "url": "https://example.org/nap.pdf", "claims": [{"id": "public-nap"}],
            }]}, {"id": "ARM", "name": "Armenia", "documents": [{
                "id": "ARM-review-fixture", "sha256": hashlib.sha256(self.partial).hexdigest(),
                "title": "Armenia adaptation policy", "kind": "NAP supporting output", "pages": 1,
                "url": "https://example.org/armenia.pdf", "claims": [{"id": "public-armenia"}],
            }]}],
        }), encoding="utf-8")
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
            if job["status"] in {"complete", "needs_review", "failed"}:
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

    def test_local_reader_serves_bundled_assets_and_replaces_known_edition(self):
        for resource in ("", "reader.css", "reader.mjs", "catalog-reader.mjs", "catalog.json"):
            self.assertEqual(self.request(f"/reader/{resource}")[0], 200)
        self.assertEqual(self.request("/reader/../intake.py")[0], 404)
        local = self.request("/reader/catalog.json")[1]
        self.assertTrue(local["localWorkspace"])
        self.assertEqual(local["countries"][0]["documents"][0]["url"], "https://example.org/ndc.pdf")
        accepted = self.upload("")[1]
        job = self.wait(accepted["id"], "complete")
        self.assertEqual(job["trackerUrl"], "/reader/#country/GEO/GEO-NDC-fixture")
        documents = self.request("/reader/catalog.json")[1]["countries"][0]["documents"]
        self.assertEqual(len(documents), 2)
        document = next(item for item in documents if item["id"] == "GEO-NDC-fixture")
        self.assertEqual(document["url"], job["originalUrl"])
        self.assertEqual(document["status"], "Local extraction complete")
        citations = document["claims"][0]["evidence"]
        self.assertEqual([item["start"] for item in citations], [0, 39])
        self.assertEqual([item["page"] for item in citations], [1, 1])
        self.assertTrue(all(item["englishExcerpt"] == "Authorities set up flood warnings." for item in citations))
        self.assertTrue(all(item["textOrigin"] == "native PDF text" for item in citations))

    def test_reader_keeps_public_evidence_when_local_run_fails(self):
        accepted = self.upload("", self.failing_known)[1]
        job = self.wait(accepted["id"], "failed")
        self.assertIsNone(job["trackerUrl"])
        documents = self.request("/reader/catalog.json")[1]["countries"][0]["documents"]
        document = next(item for item in documents if item["id"] == "GEO-NAP-fixture")
        self.assertEqual(document["url"], "https://example.org/nap.pdf")
        self.assertEqual(document["claims"], [{"id": "public-nap"}])

    def test_partial_report_keeps_published_evidence_and_can_complete_on_retry(self):
        uploaded = self.upload("", self.partial)[1]
        job = self.wait(uploaded["id"], "needs_review")
        self.assertIsNone(job["trackerUrl"])
        self.assertEqual(job["reviewPages"], [1])
        report = self.request(job["reportUrl"])[1]
        self.assertEqual(report["status"], "needs_review")
        self.assertEqual(report["claims"][0]["evidence"][0]["originalExcerpt"], "The policy establishes flood warnings.")
        self.assertEqual(report["coverage"][1]["reason"], "Cannot establish the scope of the qualification.")
        catalog = self.request("/reader/catalog.json")[1]
        self.assertEqual(catalog["countries"][1]["documents"][0]["claims"], [{"id": "public-armenia"}])
        self.assertEqual(self.request(f"/api/jobs/{job['id']}/retry", b"")[0], 202)
        done = self.wait(job["id"], "complete")
        self.assertEqual(done["attempt"], 2)
        self.assertEqual(done["reviewPages"], [])
        self.assertEqual(self.request(done["reportUrl"])[1]["status"], "complete")
        self.assertEqual(done["trackerUrl"], "/reader/#country/ARM/ARM-review-fixture")

    def test_failed_retry_preserves_prior_verified_report_and_its_receipt(self):
        raw = fixture_pdf("The policy establishes flood warnings. Simulate provider retry failure.")
        uploaded = self.upload("&country=GEO&kind=NAP%20supporting%20output", raw)[1]
        retained = self.wait(uploaded["id"], "needs_review")
        prior_pages = self.request(retained["pagesUrl"])[1]
        self.assertEqual(self.request(f"/api/jobs/{retained['id']}/retry", b"")[0], 202)
        failed = self.wait(retained["id"], "failed")
        self.assertEqual(failed["error"]["code"], "provider_error")
        self.assertIsNone(failed["trackerUrl"])
        self.assertEqual(self.request(failed["reportUrl"])[1]["status"], "needs_review")
        self.assertEqual(self.request(failed["pagesUrl"])[1], prior_pages)

    def test_unanchored_retained_claim_creates_no_review_report(self):
        raw = fixture_pdf("The policy establishes flood warnings. Unverifiable retained result.")
        uploaded = self.upload("&country=GEO&kind=NAP%20supporting%20output", raw)[1]
        failed = self.wait(uploaded["id"], "failed")
        self.assertIn("Quote differs", failed["error"]["message"])
        self.assertIsNone(failed["reportUrl"])
        self.assertEqual(self.request(f"/api/jobs/{failed['id']}/report.json")[0], 404)

    def test_retained_review_artifacts_are_restored_on_reopen(self):
        uploaded = self.upload("", self.partial)[1]
        job = self.wait(uploaded["id"], "needs_review")
        root = self.server.workspace.parent
        with IntakeServer(self.server.workspace, 0, [], root / "catalog.json", page_review=root / "visual.json") as reopened:
            restored = reopened.public_job(reopened.job(job["id"]))
            self.assertEqual(restored["status"], "needs_review")
            self.assertEqual(restored["reviewPages"], [1])
            self.assertEqual(restored["reportUrl"], job["reportUrl"])
            self.assertIsNone(restored["trackerUrl"])

    def test_reader_adds_new_completed_pdf_once(self):
        accepted = self.upload(data=self.reviewed)[1]
        job = self.wait(accepted["id"], "complete")
        self.assertEqual(self.upload(data=self.reviewed)[0], 200)
        documents = self.request("/reader/catalog.json")[1]["countries"][0]["documents"]
        self.assertEqual(len(documents), 3)
        document = next(item for item in documents if item["id"] == job["documentId"])
        self.assertEqual(document["countryId"], "GEO")
        self.assertEqual(document["sha256"], job["id"])
        self.assertEqual(document["claims"][0]["domains"], ["Water"])
        self.assertEqual(document["claims"][0]["evidence"][0]["textOrigin"], "visual transcription")

    def test_detect_resolves_unregistered_country_and_kind_from_clear_filename(self):
        body = self.pdf + b"\n% new Georgia edition\n"
        status, job = self.request("/api/jobs?filename=Georgia%20Second%20NDC.pdf", body,
                                   {"Content-Type": "application/pdf"})
        self.assertEqual(status, 202)
        self.assertEqual((job["country"], job["kind"]), ("GEO", "NDC"))
        self.wait(job["id"], "complete")

    def test_detect_rejects_joint_titles_and_incidental_body_country_names(self):
        body = fixture_pdf("Georgia and Armenia share flood monitoring information.")
        for title in ("Georgia%20joint%20NDC.pdf", "Georgia%20Armenia%20NDC.pdf", "Policy.pdf"):
            status, details = self.request(f"/api/jobs?filename={title}", body,
                                           {"Content-Type": "application/pdf"})
            self.assertEqual(status, 422)
            self.assertEqual(details["error"]["code"], "COUNTRY_REQUIRED")

    def test_completed_reader_document_is_restored_on_reopen(self):
        uploaded = self.upload(data=self.reviewed)[1]
        job = self.wait(uploaded["id"], "complete")
        root = self.server.workspace.parent
        with IntakeServer(self.server.workspace, 0, [], root / "catalog.json", page_review=root / "visual.json") as reopened:
            restored = json.loads(reopened.reader_json())
            document = next(item for item in restored["countries"][0]["documents"] if item["id"] == job["documentId"])
            self.assertEqual(document["url"], job["originalUrl"])
            self.assertEqual(document["claims"][0]["evidence"][0]["textOrigin"], "visual transcription")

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
