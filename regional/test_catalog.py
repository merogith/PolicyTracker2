import unittest

from regional.catalog import anchor_claims, reviewed_findings, select_windows


class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.document = {"id":"A", "country":"Albania", "pages":[
            {"page":1, "text":"The ministry will restore\n 300 hectares if financing is secured."},
            {"page":2, "text":"Annual reporting will begin in 2030."}]}
        self.finding = {"statement":"The ministry plans to restore 300 hectares if financing is secured.",
                        "quote":"The ministry will restore 300 hectares if financing is secured.",
                        "english":"", "page":1, "domains":["Agriculture"], "type":"Policy intent", "stage":"Planned action"}

    def test_pdf_whitespace_keeps_original_quote_and_one_identity(self):
        entries = anchor_claims(self.document, [self.finding, self.finding])
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["evidence"][0]["originalExcerpt"], self.document["pages"][0]["text"])
        self.assertEqual(entries[0]["sourceKind"], "anchored-claim")

    def test_wrong_page_fails_closed(self):
        with self.assertRaisesRegex(ValueError, "page"):
            anchor_claims(self.document, [dict(self.finding, page=2)])

    def test_changed_number_fails_closed(self):
        with self.assertRaisesRegex(ValueError, "page"):
            anchor_claims(self.document, [dict(self.finding, quote=self.finding["quote"].replace("300","310"))])

    def test_shared_source_does_not_merge_different_statements(self):
        entries = anchor_claims(self.document, [self.finding, dict(self.finding, statement="Restoration depends on financing.")])
        self.assertEqual(len(entries), 2)

    def test_windows_include_last_page(self):
        parts=select_windows(self.document)
        self.assertIn("Annual reporting will begin in 2030.", parts)

    def test_release_cannot_publish_an_unreviewed_proposal(self):
        with self.assertRaisesRegex(ValueError, "review"):
            reviewed_findings(self.document, {"documentId":"A","findings":[self.finding],"decisions":[]})
