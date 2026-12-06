"""Build the regional indicator data from published source editions."""

import argparse
import csv
import hashlib
import math
from collections import defaultdict
from pathlib import Path

from regional.catalog import HERE, read, write


RISK = {
    'INFORM': ('Overall INFORM risk', 'INFORM RISK'),
    'HA': ('Hazards and exposure', 'HAZARD & EXPOSURE'),
    'HA.NAT': ('Natural hazards', 'Natural'),
    'HA.NAT.FL': ('River flood exposure', 'River Flood'),
    'HA.NAT.CFL': ('Coastal flood exposure', 'Coastal flood'),
    'HA.NAT.DR': ('Drought hazard', 'Drought'),
    'VU': ('Vulnerability', 'VULNERABILITY'),
    'CC': ('Lack of coping capacity', 'LACK OF COPING CAPACITY'),
}
EMISSIONS = {
    'electricity_and_heat': 'Electricity and heat',
    'transport': 'Transport',
    'agriculture': 'Agriculture',
    'manufacturing_and_construction': 'Manufacturing and construction',
    'industry': 'Industrial processes',
    'buildings': 'Buildings',
    'fugitive': 'Fugitive emissions',
    'waste': 'Waste',
}


def risk_data(latest_path, trend_path, country_ids):
    from openpyxl import load_workbook

    latest = load_workbook(latest_path, read_only=True, data_only=True)['INFORM Risk 2026 (a-z)']
    rows = latest.iter_rows(min_row=2, values_only=True)
    headings = next(rows)
    columns = {key: headings.index(label) for key, (_, label) in RISK.items()}
    snapshot = {}
    for row in rows:
        code = row[1]
        if code in country_ids:
            snapshot[code] = {key: row[column] for key, column in columns.items()}

    trend = load_workbook(trend_path, read_only=True, data_only=True)['INFORM2026Trend']
    rows = iter(trend.values)
    assert tuple(next(rows)) == ('Iso3', 'IndicatorId', 'IndicatorName', 'IndicatorScore', 'SurveyYear',
                                'Indicator Type', 'INFORMYear', 'Data reference year')
    years = list(range(2017, 2027))
    values = defaultdict(dict)
    for code, key, _, score, _, kind, year, _ in rows:
        if code not in country_ids or key not in RISK or kind != 'INFORM Index' or year not in years:
            continue
        if type(score) not in (int, float):
            continue
        if not (0 <= score <= 10) or (key, year) in values[code]:
            raise ValueError(f'Unexpected INFORM value for {code} {key} {year}')
        values[code][key, year] = round(score, 4)
    if set(values) != set(snapshot) or not values:
        raise ValueError('INFORM sources disagree on country coverage')
    return {
        'url': 'https://drmkc.jrc.ec.europa.eu/inform-index/INFORM-Risk/Results-and-data',
        'label': 'European Commission Joint Research Centre · INFORM Risk',
        'note': 'The comparable JRC trend series covers 2017–2026. Higher scores indicate greater risk or vulnerability. The Mid-2026 snapshot uses refreshed inputs and is shown separately where available.',
        'sources': {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in (latest_path, trend_path)},
        'years': years,
        'metrics': [{'id': key, 'label': label} for key, (label, _) in RISK.items()],
        'countries': {code: {'latest': snapshot[code], 'series': {key: [points.get((key, y)) for y in years] for key in RISK}}
                      for code, points in sorted(values.items())},
    }


def emissions_data(source, country_ids):
    years = list(range(2015, 2024))
    countries = defaultdict(dict)
    with source.open(encoding='utf-8-sig', newline='') as stream:
        rows = csv.DictReader(stream)
        for row in rows:
            code, year = row['code'], int(row['year'])
            if code not in country_ids or year not in years:
                continue
            if year in countries[code]:
                raise ValueError(f'Duplicate Climate Watch row for {code} {year}')
            values = {key: row[f'{key}_ghg_emissions'] for key in EMISSIONS}
            points = {key: float(value) / 1_000_000 if value else None for key, value in values.items()}
            if any(value is not None and (not math.isfinite(value) or value < 0) for value in points.values()):
                raise ValueError(f'Invalid Climate Watch value for {code} {year}')
            countries[code][year] = points
    if not countries:
        raise ValueError('No countries overlap the Climate Watch source')
    return {
        'url': 'https://ourworldindata.org/grapher/ghg-emissions-by-sector',
        'label': 'Climate Watch (WRI), via Our World in Data · CC BY 4.0',
        'note': 'Harmonised annual emissions estimates by sector, converted from tonnes to megatonnes of CO₂ equivalent. The 2015 index shows relative change. Evaluating a policy or NDC target requires its own reference period, scope and indicators.',
        'sources': {source.name: hashlib.sha256(source.read_bytes()).hexdigest()},
        'years': years,
        'metrics': [{'id': key, 'label': label} for key, label in EMISSIONS.items()],
        'countries': {code: {'series': {key: [points.get(y, {}).get(key) for y in years] for key in EMISSIONS}}
                      for code, points in sorted(countries.items())},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inform-latest', type=Path, required=True)
    parser.add_argument('--inform-trend', type=Path, required=True)
    parser.add_argument('--emissions', type=Path, required=True)
    parser.add_argument('--out', type=Path, default=HERE / 'site/indicators.json')
    args = parser.parse_args()
    countries = {c['id'] for c in read(HERE / 'site/catalog.json')['countries']}
    emissions = emissions_data(args.emissions, countries)
    risk = risk_data(args.inform_latest, args.inform_trend, countries)
    write(args.out, {'risk': risk, 'emissions': emissions})
    print(f"INFORM covers {len(risk['countries'])} countries. Climate Watch covers {len(emissions['countries'])} countries.")


if __name__ == '__main__':
    main()
