"""Choose installed Tesseract models for scanned regional policy editions."""

import subprocess
from functools import lru_cache


COUNTRY_MODELS = {
    'ALB': ('sqi',), 'ARM': ('hye',), 'BLR': ('bel', 'rus'),
    'BIH': ('bos', 'hrv', 'srp'), 'CYP': ('ell', 'tur'), 'GEO': ('kat',),
    'KAZ': ('kaz', 'rus'), 'XKX': ('sqi', 'srp', 'srp_latn'), 'KGZ': ('kir', 'rus'),
    'MDA': ('ron', 'rus'), 'MNE': ('srp_latn', 'srp'), 'MKD': ('mkd', 'sqi'),
    'SRB': ('srp', 'srp_latn'), 'TJK': ('tgk', 'rus'), 'TUR': ('tur',),
    'TKM': ('script/Latin', 'rus'), 'UKR': ('ukr', 'rus'), 'UZB': ('uzb', 'uzb_cyrl', 'rus'),
}

SOURCE_MODELS = {
    'english': 'eng', 'en': 'eng', 'russian': 'rus', 'ru': 'rus',
    'albanian': 'sqi', 'sq': 'sqi', 'armenian': 'hye', 'hy': 'hye',
    'belarusian': 'bel', 'be': 'bel', 'bosnian': 'bos', 'bs': 'bos',
    'croatian': 'hrv', 'hr': 'hrv', 'serbian': 'srp', 'sr': 'srp', 'sr-latn': 'srp_latn',
    'greek': 'ell', 'el': 'ell', 'turkish': 'tur', 'tr': 'tur', 'georgian': 'kat', 'ka': 'kat',
    'kazakh': 'kaz', 'kk': 'kaz', 'kyrgyz': 'kir', 'ky': 'kir', 'romanian': 'ron', 'ro': 'ron',
    'macedonian': 'mkd', 'mk': 'mkd', 'tajik': 'tgk', 'tg': 'tgk', 'turkmen': 'script/Latin',
    'tk': 'script/Latin', 'ukrainian': 'ukr', 'uk': 'ukr', 'uzbek': 'uzb', 'uz': 'uzb', 'uz-cyrl': 'uzb_cyrl',
}


@lru_cache(maxsize=8)
def installed_models(executable):
    if not executable:
        return frozenset()
    try:
        result = subprocess.run([executable, '--list-langs'], capture_output=True, text=True, timeout=10, check=True)
    except (OSError, subprocess.SubprocessError):
        return frozenset()
    return frozenset(line.strip().replace('\\', '/') for line in result.stdout.splitlines()[1:] if line.strip())


def select_models(country, language, available):
    label = (language or '').strip().lower().replace('_', '-')
    source = SOURCE_MODELS.get(label) or SOURCE_MODELS.get(label.split('-')[0])
    if source:
        return source
    if language and language in available:
        return language
    candidates = (*COUNTRY_MODELS.get(country, ()), 'eng')
    installed = [model for model in candidates if model in available]
    return '+'.join(installed or candidates)
