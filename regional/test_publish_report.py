import unittest

from regional.publish_report import import_report

class PublishReportTests(unittest.TestCase):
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
