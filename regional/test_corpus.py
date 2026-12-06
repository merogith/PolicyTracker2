import unittest

from regional.corpus import METHOD, batches, check_pages, merge_findings, numbers, release_edition, verified_claim
from regional.pdf_footnotes import numeric_footnotes


class CorpusTest(unittest.TestCase):
    def test_rejects_a_delivery_stage_on_a_future_policy_intent(self):
        text = "The ministry plans to restore the pasture."
        document = {"id": "sample", "language": "English", "pages": [{"page": 1, "text": text}]}
        labels = {"domains": ["Agriculture"], "types": ["Policy intent"], "stages": ["Planned action", "Delivered"]}
        candidate = {"type": "Policy intent", "domains": ["Agriculture"], "stage": "Delivered", "page": 1,
                     "statement": text, "citations": [{"page": 1, "quote": text, "english": ""}]}
        with self.assertRaisesRegex(ValueError, "stage"):
            verified_claim(document, {1}, labels, candidate)

    def test_merge_keeps_distinct_visual_labels_with_equal_offsets(self):
        first = {"page": 1, "start": 0, "end": 4, "textOrigin": "visual transcription", "originalExcerpt": "2020"}
        second = {**first, "originalExcerpt": "2030"}
        base = {"id": "claim", "domains": ["Climate"], "evidence": [first]}
        again = {**base, "evidence": [first, second, second]}
        self.assertEqual(merge_findings([base, again])[0]["evidence"], [first, second])

    def test_batch_ownership_has_no_gaps_or_sampled_pages(self):
        pages = [{"page": p, "text": "abcdefghij"} for p in range(1, 6)]
        windows = list(batches(pages, max_chars=22))
        self.assertEqual([[p["page"] for p in owned] for owned, _ in windows], [[1, 2], [3, 4], [5]])
        self.assertEqual([p["page"] for p in windows[1][1]], [2, 5])

    def test_coverage_cannot_omit_or_duplicate_pages(self):
        with self.assertRaisesRegex(ValueError, "page"):
            check_pages({1, 2}, [1, 1])
        check_pages({1, 2}, [2, 1])

    def test_numeric_check_normalizes_year_ranges_but_keeps_signs(self):
        self.assertEqual(numbers("Average gains were 0.5 per cent in 1995 -2018."), ["0.5", "1995", "2018"])
        self.assertEqual(numbers("Baseline 2021 -1480 kg; change −0.008."), ["2021", "-1480", "-0.008"])

    def test_numeric_check_keeps_adjacent_decimal_cells_and_years_separate(self):
        self.assertEqual(numbers("2025 299,595 971,247"), ["2025", "299.595", "971.247"])
        self.assertEqual(numbers("1 977,65 577,06 1 400,59"), ["1977.65", "577.06", "1400.59"])
        self.assertEqual(numbers("1,977.65 and 1.400,59"), ["1977.65", "1400.59"])
        self.assertEqual(numbers("from 7,975 hectares in 2022 to10,775 ha"), ["7.975", "2022", "10.775"])

    def test_numeric_check_distinguishes_detached_units_and_temperature_ranges(self):
        self.assertEqual(numbers("448,9 тыс. км 2, всего 2 области"), ["448.9", "2"])
        self.assertEqual(numbers("Change of up to 5.3°C (4.6 -6.0°C) by 2100"), ["5.3", "4.6", "6.0", "2100"])
        self.assertEqual(numbers("Temperatures (-7.0 -6.0°C)"), ["-7.0", "-6.0"])

    def test_numeric_check_preserves_the_visible_superscript_degree(self):
        self.assertEqual(numbers("(0,3-0,43 ⁰С за 10 лет), (0,10-0,14 ⁰С за 10 лет)"),
                         ["0.3", "0.43", "10", "0.10", "0.14", "10"])
        self.assertEqual(numbers("−34,2⁰С; 40 ⁰C (104⁰F); 0°C; 490C"), ["-34.2", "40", "104", "0", "490"])

    def test_numeric_check_preserves_the_written_sign_of_a_temperature(self):
        self.assertEqual(numbers("минус 34,2°С; minus 40 °F; 0°C; 10 minus 4"), ["-34.2", "-40", "0", "10", "4"])

    def test_numeric_check_handles_inline_water_and_precipitation_ranges(self):
        self.assertEqual(numbers("ресурсы сократятся на 7 -8 км3; до 300 -550 мм; up to 2.7 -3.0 m³"),
                         ["7", "8", "300", "550", "2.7", "3.0"])
        self.assertEqual(numbers("Temperature series 7 -8; relative elevation 7 -8 mm"), ["7", "-8", "7", "-8"])

    def test_numeric_check_reads_euro_amounts_with_repeated_grouping(self):
        self.assertEqual(numbers("Rehabilitation: EUR\n20.000.000. Monitoring: EUR 4.000.000"),
                         ["20000000", "4000000"])
        self.assertEqual(numbers("EUR 620.000; version 1.002.003; reading 4.000.000 mm"),
                         ["620.000", "1.002.003", "4.000.000"])

    def test_numeric_check_ignores_ndc_edition_names_and_keeps_real_quantities(self):
        self.assertEqual(numbers("NDC3.0 says 1990"), ["1990"])
        self.assertEqual(numbers("The NDC 3.0 sets a 15% target"), ["15"])
        self.assertEqual(numbers("The NDC targets 3.0 per cent"), ["3.0"])
        self.assertEqual(numbers("NDC 3.0 per cent"), ["3.0"])

    def test_layout_disambiguates_collapsed_finance_columns(self):
        text = "Annual funding in lei\n160 000 320 000"
        doc = {"id": "edition", "language": "English", "pages": [{"page": 1, "text": text}]}
        labels = {"domains": ["Climate"], "types": ["Context"], "stages": []}
        claim = {"type": "Context", "domains": ["Climate"], "stage": "", "page": 1,
                 "statement": "Funding cells show 160 000 and 320 000 lei.",
                 "citations": [{"page": 1, "quote": text, "english": ""}]}
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)
        doc["pdfLayout"] = {1: "Annual funding in lei\n160 000               320 000"}
        self.assertEqual(verified_claim(doc, {1}, labels, claim)["evidence"][0]["originalExcerpt"], text)
        claim["statement"] = "Funding is 160 lei."
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)

    def test_numeric_footnote_requires_a_verified_physical_marker(self):
        text = "The scheme takes effect in 2028.36 and ends in 20307."
        doc = {"id": "edition", "language": "English", "pages": [{"page": 1, "text": text}]}
        labels = {"domains": ["Climate"], "types": ["Context"], "stages": []}
        claim = {"type": "Context", "domains": ["Climate"], "stage": "", "page": 1,
                 "statement": "The scheme takes effect in 2028.",
                 "citations": [{"page": 1, "quote": text, "english": ""}]}
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)
        doc["numericFootnotes"] = {1: {"2028.36": "2028"}}
        self.assertEqual(verified_claim(doc, {1}, labels, claim)["evidence"][0]["originalExcerpt"], text)
        claim["statement"] = "The scheme ends in 2030."
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)

    def test_exact_calendar_date_can_be_written_in_english(self):
        text = "Decision No. 814 of 31.12.2018 approved the policy."
        doc = {"id": "edition", "language": "English", "pages": [{"page": 1, "text": text}]}
        labels = {"domains": ["Forests"], "types": ["Context"], "stages": []}
        claim = {"type": "Context", "domains": ["Forests"], "stage": "", "page": 1,
                 "statement": "Decision No. 814 of 31 December 2018 approved the policy in 2018.",
                 "citations": [{"page": 1, "quote": text, "english": ""}]}
        self.assertEqual(verified_claim(doc, {1}, labels, claim)["evidence"][0]["originalExcerpt"], text)
        claim["statement"] = claim["statement"].replace("31 December", "30 December")
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)

    def test_enumerated_thousands_can_use_english_grouping(self):
        text = "Le budget est de 550 000 lei."
        doc = {"id": "edition", "language": "French", "pages": [{"page": 1, "text": text}]}
        labels = {"domains": ["Finance"], "types": ["Context"], "stages": []}
        claim = {"type": "Context", "domains": ["Finance"], "stage": "", "page": 1,
                 "statement": "The budget is 550,000 lei.",
                 "citations": [{"page": 1, "quote": text, "english": "The budget is 550,000 lei."}]}
        self.assertEqual(verified_claim(doc, {1}, labels, claim)["evidence"][0]["originalExcerpt"], text)
        claim["citations"][0]["english"] = "The budget is 550,001 lei."
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)

    def test_numeric_footnote_geometry_separates_adjacent_columns(self):
        def glyphs(text, x, y=20, size=12):
            return [{"text": ch, "x0": x + i * size / 2, "x1": x + (i + 1) * size / 2,
                     "y0": y, "size": size} for i, ch in enumerate(text)]

        marks = glyphs("444,990", 10) + glyphs("17", 52, 25, 7) + glyphs("423,181", 120) + glyphs("18", 162, 25, 7)
        self.assertEqual(numeric_footnotes(marks, {"17", "18"}), {"444,99017": "444,990", "423,18118": "423,181"})
        self.assertEqual(numeric_footnotes(marks, {"18"}), {"423,18118": "423,181"})

    def test_multiple_numeric_footnotes_require_all_raised_markers(self):
        def glyphs(text, x, y, size):
            return [{"text": ch, "x0": x + i * size / 2, "x1": x + (i + 1) * size / 2,
                     "y0": y, "size": size} for i, ch in enumerate(text)]

        marks = glyphs("1948.", 0, 20, 12) + glyphs("9,10", 30, 25, 7)
        self.assertEqual(numeric_footnotes(marks, {"9", "10"}), {"1948.9,10": "1948"})
        self.assertEqual(numeric_footnotes(marks, {"10"}), {})
        self.assertEqual(numeric_footnotes(glyphs("1948.9,10", 0, 20, 12), {"9", "10"}), {})

    def test_scaled_translation_preserves_the_original_quantity(self):
        text = "Восстановление 10 тыс. га к 2030 году."
        doc = {"id": "edition", "language": "Russian", "pages": [{"page": 1, "text": text}]}
        labels = {"domains": ["Climate"], "types": ["Target"], "stages": []}
        claim = {"type": "Target", "domains": ["Climate"], "stage": "", "page": 1,
                 "statement": "Restore 10,000 hectares by 2030.",
                 "citations": [{"page": 1, "quote": text, "english": "Restoration of 10,000 ha by 2030."}]}
        self.assertEqual(verified_claim(doc, {1}, labels, claim)["evidence"][0]["originalExcerpt"], text)
        claim["citations"][0]["english"] = "Restoration of 10,500 ha by 2030."
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)
        claim["citations"][0]["english"] = "Restoration of 10 ha by 2030."
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)

    def test_exact_quote_can_be_anchored_in_original_table_layout(self):
        plain = "2030  2035\nEnergy savings\nWater savings\n20 41"
        layout = "Energy savings          20           41"
        doc = {"id": "edition", "language": "English", "pages": [{"page": 1, "text": plain}], "pdfLayout": {1: layout}}
        labels = {"domains": ["Energy"], "types": ["Context"], "stages": []}
        claim = {"type": "Context", "domains": ["Energy"], "stage": "", "page": 1,
                 "statement": "Energy savings were reported as 20 and 41.",
                 "citations": [{"page": 1, "quote": "Energy savings 20 41", "english": ""}]}
        span = verified_claim(doc, {1}, labels, claim)["evidence"][0]
        self.assertEqual(span["textOrigin"], "PDF table layout")
        self.assertEqual(layout[span["start"]:span["end"]], span["originalExcerpt"])
        claim["citations"][0]["quote"] = "Energy savings 20 42"
        with self.assertRaisesRegex(ValueError, "Quote differs"):
            verified_claim(doc, {1}, labels, claim)

    def test_exact_aligned_row_preserves_three_digit_cells(self):
        plain, layout = "Energy sector 127,2 134 115 119", "Energy sector     127,2     134     115     119"
        doc = {"id": "edition", "language": "English", "pages": [{"page": 1, "text": plain}], "pdfLayout": {1: layout}}
        labels = {"domains": ["Energy"], "types": ["Projection"], "stages": []}
        claim = {"type": "Projection", "domains": ["Energy"], "stage": "", "page": 1,
                 "statement": "Energy-sector emissions are projected at 115 and 119.",
                 "citations": [{"page": 1, "quote": layout, "english": ""}]}
        span = verified_claim(doc, {1}, labels, claim)["evidence"][0]
        self.assertEqual(span["textOrigin"], "PDF table layout")
        self.assertEqual(layout[span["start"]:span["end"]], span["originalExcerpt"])
        claim["statement"] = "Energy-sector emissions are projected at 115119."
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)

    def test_source_can_span_pages_and_detects_changed_numbers(self):
        doc = {"id": "edition", "language": "English", "pages": [
            {"page": 1, "text": "Reduce emissions by 35 per cent."},
            {"page": 2, "text": "The target is conditional on international support."},
        ]}
        labels = {"domains": ["Climate"], "types": ["Target"], "stages": []}
        claim = {"type": "Target", "domains": ["Climate"], "stage": "", "page": 1,
                 "statement": "Reduce emissions by 35 per cent, conditional on international support.",
                 "citations": [{"page": p["page"], "quote": p["text"], "english": ""} for p in doc["pages"]]}
        checked = verified_claim(doc, {1}, labels, claim)
        self.assertEqual([s["page"] for s in checked["evidence"]], [1, 2])
        claim["statement"] = claim["statement"].replace("35", "36")
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)

    def test_visual_transcription_requires_a_rendered_original(self):
        plain = "Enhanced policy scenario"
        doc = {"id": "edition", "language": "English", "pages": [{"page": 1, "text": plain}]}
        labels = {"domains": ["Climate"], "types": ["Projection"], "stages": []}
        claim = {"type": "Projection", "domains": ["Climate"], "stage": "", "page": 1,
                 "statement": "The scenario shows net emissions of 2,203.", "citations": [
                     {"page": 1, "quote": plain, "english": "", "visual": False},
                     {"page": 1, "quote": "2,203", "english": "", "visual": True},
                 ]}
        with self.assertRaisesRegex(ValueError, "original PDF"):
            verified_claim(doc, {1}, labels, claim)
        doc["renderedPageDigests"] = {1: "verified_png_sha256"}
        span = verified_claim(doc, {1}, labels, claim)["evidence"][1]
        self.assertEqual(span["textOrigin"], "visual transcription")
        self.assertEqual(span["visualDigest"], "verified_png_sha256")
        claim["statement"] = "The scenario shows net emissions of 2,302."
        with self.assertRaisesRegex(ValueError, "number"):
            verified_claim(doc, {1}, labels, claim)

    def test_partial_coverage_preserves_highlights_and_is_visible(self):
        source = {"id": "edition", "sha256": "first", "pages": [{"page": 1, "text": "Cover"}, {"page": 2, "text": "Details"}]}
        edition = {"id": "edition", "sha256": "first", "pages": 2, "claims": [
            {"method": "edition-highlights-v1", "id": "original", "page": 2},
        ]}
        release_edition(edition, source, [{"pages": [1], "claims": [], "issues": [], "key": "abc"}])
        self.assertEqual(edition["status"], "Page-by-page review in progress")
        self.assertEqual(edition["analysis"]["reviewedPages"], 1)
        self.assertEqual(edition["analysis"]["method"], METHOD)
        self.assertEqual(len(edition["claims"]), 1)
        with self.assertRaisesRegex(ValueError, "overlap"):
            release_edition(edition, source, [{"pages": [1], "claims": [], "issues": [], "key": "abc"}] * 2)

    def test_publishes_all_reviewed_findings_and_preserves_old_links(self):
        text = "The policy measures include energy efficiency."
        source = {"id": "edition", "sha256": "first", "pages": [{"page": 1, "text": text}]}
        edition = {"id": "edition", "sha256": "first", "pages": 1, "claims": [
            {"method": "edition-highlights-v1", "id": "old", "page": 1},
        ]}
        span = {"documentId": "edition", "page": 1, "start": 0, "end": len(text), "originalExcerpt": text}
        report = {"pages": [1], "issues": [], "key": "abc", "claims": [
            {"id": str(index), "method": METHOD, "page": 1, "domains": ["Energy"], "evidence": [dict(span)]}
            for index in range(12)
        ]}
        release_edition(edition, source, [report])
        self.assertEqual(len(edition["claims"]), 12)
        self.assertEqual([row["id"] for row in edition["earlierHighlights"]], ["old"])
        self.assertEqual(edition["status"], "Page-by-page review complete")
        report["claims"][0]["evidence"][0]["start"] = 1
        with self.assertRaisesRegex(ValueError, "could not be reproduced"):
            release_edition(edition, source, [report])
