import unittest

from regional.prepare import verified_pdf

class SourceEditionTests(unittest.TestCase):
    def test_rejects_replaced_pdf_even_if_it_has_a_pdf_header(self):
        with self.assertRaisesRegex(ValueError, "fingerprint"):
            verified_pdf(b"%PDF-1.6 different edition", {"id":"edition-a","sha256":"0"*64})

    def test_an_html_challenge_is_not_a_source_pdf(self):
        with self.assertRaisesRegex(ValueError, "PDF"):
            verified_pdf(b"<html>Service unavailable</html>", {"id":"edition-a","sha256":"0"*64})
