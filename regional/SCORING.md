# Scoring quality and interpretation

The tracker measures **documented stages**. Its implementation share is meaningful for describing a specified collection of cited policy findings. The unit is a distinct staged finding. A finding can be a detailed measure or a narrower piece of evidence within a programme. A policy document’s reports of delivery need separate outcome data for a national performance assessment. Under the Enhanced Transparency Framework, parties track NDC progress using reported indicator values and reference points in biennial transparency reports. [UNFCCC guidance](https://unfccc.int/FAQ-moving-towards-the-ETF)

## Audit of the previous score

The audit used the deployed catalogue at `2029e47`. It found four material issues in the earlier weighted average and normal-curve transformation.

| Check | Observed issue |
| --- | --- |
| Small denominators | One disaster-management finding for Ukraine yielded about 99 out of 100 in latest-NDC comparison. Two Türkiye water findings yielded about 94. |
| Unequal documents | Water counts ranged from 1 to 54 eligible records for latest NDCs and from 1 to 404 when all PDFs were included. Source selection changed the set of countries and their relative positions. |
| Different domains | The all-domain score compared averages across different mixes of available domains. The 25, 50, 75 and 100 stage weights also assumed equal distances between ordinal labels. |
| Evidence link and stage integrity | Cross-document duplicates could appear in the evidence explorer despite being counted once. Some findings combined an early-stage claim type with an underway stage. |

The revised implementation uses comparable source sets, makes denominators visible, and exposes classification sensitivity. The selection, normalization and robustness checks follow the principles of the [OECD and JRC composite indicators handbook](https://doi.org/10.1787/9789264043466-en).

## Published measures

- **Stage profile.** Counts show commitment, planned action, underway and reported delivery. Contributing claims require an exact source span and an information type consistent with the stage. Repeated normalized statements count once in each view. Statements with incompatible stage assignments are excluded and disclosed. Paraphrases can still refer to the same programme.
- **Reported implementation share.** Divide the published underway and delivered counts by all four staged counts. Zero means an eligible source set has staged evidence and every such record is at an earlier stage. An empty set has no share. The range in the interface changes one finding between earlier and active or delivered stages and recalculates the share with the same denominator. It is a sensitivity check on the supplied data.
- **Peer position.** Available only for a selected domain within the latest national NDCs in the catalogue. A country needs at least five distinct staged findings and all of its selected PDF pages reviewed. The reference needs at least five eligible countries. Percentile equals the share of peers below the country plus half the share tied with it. Joint submissions appear separately. Open editorial questions and source limitations remain visible for each edition. The minimum sizes are presentation safeguards. They cannot correct reporting bias or make the supplied sources representative.
- **Risk evidence.** The dashboard extracts hazard topics from cited concerns and projections and shows which countries and documents mention them. One finding can cover multiple hazards. Evidence volume measures documentation. Assessing risk severity also requires comparable exposure and vulnerability information. [IPCC risk framing](https://www.ipcc.ch/report/ar6/wg2/chapter/chapter-1/)

The same audit snapshot yielded 10 comparable countries for Water, 11 for Disaster management and 17 for Climate. Tourism and heritage had two eligible countries, so it received no peer positions. Country totals and all-PDF views show the four stage counts and implementation share without a regional league table.

## Independent indicator series

The emissions view shows Climate Watch’s eight selected sector series via Our World in Data from 2015 to 2023. The index divides each annual estimate by its positive 2015 value and multiplies by 100. The regional index uses summed estimates from countries with a complete series. The country table also shows actual estimates in Mt CO₂e. Emissions trends measure change in emissions under common sector definitions. Evaluating an NDC target requires its own reference period, sector and gas coverage, and accounting rules. [Climate Watch data](https://ourworldindata.org/grapher/ghg-emissions-by-sector) · [UNFCCC guidance](https://unfccc.int/FAQ-moving-towards-the-ETF)

The risk view uses the Joint Research Centre’s 2017–2026 INFORM trend workbook and gives a separate Mid-2026 snapshot where available. The regional chart averages the same countries for every time point. The overall index includes natural and human hazards. Readers can select the natural hazards, drought and flood components. Country coverage is shown explicitly in both views. [INFORM release data](https://drmkc.jrc.ec.europa.eu/inform-index/INFORM-Risk/Results-and-data)
