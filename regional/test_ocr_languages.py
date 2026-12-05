import json
import unittest
from pathlib import Path

from regional.ocr_languages import COUNTRY_MODELS, select_models


class RegionalOCRTests(unittest.TestCase):
    def test_inventory_and_multiscript_scans(self):
        registry = json.loads(Path(__file__).with_name('sources.json').read_text(encoding='utf-8'))
        self.assertEqual(set(COUNTRY_MODELS), {c['id'] for c in registry['countries']})
        self.assertEqual(select_models('UZB', None, {'uzb_cyrl', 'eng', 'rus'}), 'uzb_cyrl+rus+eng')
        self.assertEqual(select_models('TKM', None, {'script/Latin', 'rus', 'eng'}), 'script/Latin+rus+eng')
        self.assertEqual(select_models('UKR', 'English', {'ukr', 'eng'}), 'eng')
        self.assertEqual(select_models('KAZ', 'ru', {'kaz', 'rus', 'eng'}), 'rus')
        self.assertEqual(select_models('GEO', 'Georgian', {'eng'}), 'kat')
