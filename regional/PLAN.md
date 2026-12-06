# Regional Policy Tracker release plan

The first question the reader should answer is “What does this country’s policy say, and where does it say it?” A claim opens its evidence in the original language and links to the physical PDF page. Country coverage, document coverage and numbers of findings have different meanings. Avoid turning any of these counts into a national performance score.

## Sources and scope

The November handoff identifies the three-country dashboard and the expert taxonomy workbook. The earlier design audit found that parallel domain extraction double-counted Kazakhstan’s planned city forest belts. A quote starting on a continuation page also lost the action it described. These two examples shape the extractor, deduplication rules and verification cases. The public taxonomy guide illustrates the distinctions with original documents. [Worked taxonomy examples](https://merogith.github.io/Climate-policy-taxonomy/climate-policy-taxonomy.html)

The regional register uses the 18 entries in the project inventory. It includes a national, voluntary submission for Kosovo, joint EU submissions relevant to Cyprus, and sectoral adaptation plans for Uzbekistan. Geographic relevance does not transfer a joint target to one country. Each PDF edition keeps its own ID, physical page count, publisher URL and SHA-256 fingerprint. A new edition receives a new identity. [Project inventory](https://github.com/merogith/PolicyTracker) · [Kosovo’s voluntary NDC](https://ammk-rks.net/assets/cms/uploads/files/DECISION%20GRK%20NO.%2020_253%20The%20Nationally%20Determined%20Contribution%20%28NDC%29%20of%20Kosovo.pdf)

## Build sequence and acceptance

| Step | Implementation | Acceptance |
| --- | --- | --- |
| 1. Register the editions | Match original bytes to the inventory. Account for physical pages and inspect thin text layers. | Every listed edition resolves to the intended country or joint scope. An upstream replacement file fails the fingerprint check. |
| 2. Establish the initial public register | Read each short edition or select text windows distributed through a long edition. Extract a small set of important findings per edition, preserving qualifiers. Run a second model pass against the citation and its context. | Each published statement has a supporting original-language quote on its cited page. Failed location or semantic checks exclude a proposal. Readers can distinguish selected findings from exhaustive extraction. |
| 3. Automate document intake | Accept PDF drops and a keyboard-operated file chooser. Identify registered copies, read physical pages, recover difficult pages where possible, extract in batches, translate excerpts, reconcile duplicates, and save source-linked results. | A document can be processed from upload to result with one submission. A failed operation reports the reason, retains the original, and can be retried. |
| 4. Simplify the reader | Start at the region, enter a country in one click or search evidence directly. Use one view for source, translation and citation, with persistent filter URLs and working browser Back. Preserve established links to the earlier dashboard. | All 18 country routes work. Domain and type filters combine, empty results explain how to recover, and finding links reopen the correct record. Keyboard and mobile flows reach the evidence. |
| 5. Release and verify | Publish only the public catalog and reader assets to Pages. Keep model credentials, uploaded originals, local jobs, and unaccepted outputs in the local workspace. | Read the production URL back and compare the public catalog digest with the verified release. Open an original page from a live finding. |

## Taxonomy and evidence decisions

One primary information type answers what a statement asserts. Multiple domains describe its subject. Delivery stage is optional and requires supporting language. Named actors, dates, units, baselines, geographic scope, conditions and uncertainty stay attached to the assertion they qualify. Distinct outcomes and actions can share an excerpt. Equivalent assertions can carry multiple labels and multiple source occurrences.

Keep the English translation alongside the original. A translated phrase cannot establish an original quotation. Use an edition fingerprint, physical page number, contiguous quotation and location within that page to recover the evidence. Human inspection remains important for schedules, footnotes, complicated tables, reported results and changes across editions. [W3C Web Annotation selectors](https://www.w3.org/TR/annotation-model/#selectors)

Use a native file input with drag and drop as a convenience, and expose errors next to the upload. A published reader can be used without installing software. Completed uploads appear automatically in the local country and evidence views. Each citation opens the original PDF on that computer. The public reader uses its own versioned catalog. [GOV.UK file upload guidance](https://design-system.service.gov.uk/components/file-upload/)

When a source segment still fails evidence review after repair, record its physical page, text offsets and reason. Finish processing the other pages. The upload workspace lets the analyst read the verified findings and retry unresolved segments from the same PDF. Only a complete report can replace an edition in the country reader or enter the public release workflow.

## First regional edition

The December 5, 2026 edition contains 321 selected findings from 43 PDFs in all 18 countries. The source files contain 2,778 physical pages. The extraction pass proposed 342 findings. Nine failed the original-quotation check and twelve failed the independent model review. The register includes 46 English translations alongside original-language evidence.

The highlights pass reads complete extracted text for editions within a 70,000-character budget. For longer editions it chooses contiguous windows distributed through the PDF. The separate local extraction mode assigns every supplied source segment a disposition and can recover scanned text with OCR. During release verification, all 43 publisher links opened a PDF in a browser and all 18 country routes opened in the reader.

A local drag-and-drop test used the eight-page English edition of Belarus’s updated first NDC. Intake recognized the PDF by fingerprint. After a retry, 35 findings passed review and all 57 citation spans matched the original PDF text at their recorded offsets. Pages 5–8 still carried review questions about timing, scope or classification. The local workspace retained those findings and flagged the four pages. The public edition kept its separately reviewed selection. [Original Belarus submission](https://unfccc.int/sites/default/files/NDC/2022-06/Belarus_NDC_English.pdf)

## Page-by-page regional extraction

`regional.corpus` reads each fingerprinted PDF in contiguous physical-page batches. It gives the model the adjacent pages for sentences or qualifications that cross a page boundary. Every batch records its owned pages, proposed claims, independent review decisions and any open questions. Claims carry exact original quotations, English translations where applicable, the policy taxonomy and page offsets. The release checks each positive review decision and re-anchors the original evidence. The public catalog reports both the number of pages examined and the number with open review questions. Saved finding links from the first edition remain accessible.

The page-by-page edition of Belarus’s updated first NDC resolves the questions on pages 5–8. The 2018 gas-share finding cites the denominator on page 4 and the percentage on page 5. The assessment finding preserves the December 31, 2024 deadline and the linked submission of the progress report across pages 7 and 8. The future carbon-intensity and reporting-cycle aims retain their stated policy-intent label. [Original Belarus submission](https://unfccc.int/sites/default/files/NDC/2022-06/Belarus_NDC_English.pdf)

Where a PDF's text layer joins adjacent monetary amounts, the verifier can check the original table layout for distinct cells. A separate review confirms that the verified amount belongs to the right action, year and funding column. This recovered additional funding figures from Moldova’s adaptation action plan. [Moldova adaptation action plan](https://unfccc.int/sites/default/files/resource/Action_Plan_Moldova_2024.pdf)

The expanded December 5, 2026 release examined all 2,778 pages of the 43 registered PDFs. It contains 25,513 findings from page-by-page review and 233 separately reviewed findings from the first edition. A fresh extraction from the fingerprinted originals reproduced 36,656 citation spans across the published findings and saved links. Independent review recorded open editorial questions on 1,866 pages. The catalog displays those questions alongside the page coverage totals. Belarus’s updated first NDC has 96 findings and no open review questions.

## Resolving flagged pages

The focused review begins with the original question receipts, the flagged physical pages, adjacent source pages and published findings. One pass proposes missing or corrected claims. A separate pass checks the proposed findings and the disposition of each question. Every new claim must have reproducible original quotations. A question can also close when a verified finding already covers it or when exact source language settles the question. A page closes after all its questions are resolved. Editorial gaps in tables, graphics or scope stay flagged. Saved links for materially corrected findings open the verified replacement.

Follow-up reviews can cite exact PDF table layout where the standard text extraction loses column boundaries. Raised footnotes are checked against the glyph positions and their matching footnote entries. Graphic findings use verbatim visible labels with a separate check against the rendered original page. The release reproduces text offsets and verifies the fingerprint of each rendered page used for visual transcription. Charts with unlabelled values can support only what their labels or accompanying text establish.

Each of the 1,866 initially flagged pages received a second source review. The review ledger records a disposition for each of the 2,329 original questions. Review coverage counts pages with a recorded disposition for every question, including pages that still have an open question. The evidence explorer publishes the supported findings from those pages as soon as they pass review.

## Comparing documented policy stages

The comparison adapts PolicyTracker2's earlier average-action-stage rubric to this reader's 15 domains. A distinct commitment earns 25 points, a plan 50, work underway 75 and reported delivery 100. Only source-anchored targets, policy intentions and implementation reports with an explicit stage count. The domain average uses the distinct actions in that domain. The overall average weights domains with documented actions equally because this catalog uses domain labels. Identical finding statements with the same type and stage count once in a source set. Related but independently reported stages can appear in separate findings.

The default uses the latest available NDC in the catalog for each country. The broader view uses all supplied public policy PDFs. Publication dates, documents and open review questions remain visible. Each benchmark uses one observation per eligible country for the chosen domain and source set. A country is eligible after all selected pages have been examined and at least one scoped action has been documented. Open editorial questions remain visible and can change later scores. The Cyprus entry uses joint EU submissions. Its documentary stages are visible, and the bloc-level figures sit outside the national reference.

Regional scores use the earlier dashboard’s population standard deviation and normal CDF. The regional mean maps to 50. One standard deviation above it maps to approximately 84 and one below to 16. The reference needs at least two countries. Equal observed values receive 50. The rubric rates documented stages. The UNFCCC Enhanced Transparency Framework tracks implementation and achievement through Biennial Transparency Reports. [Earlier score guide](../docs/DASHBOARD-GUIDE.md) · [UNFCCC reporting framework](https://unfccc.int/reporting-and-review) · [OECD/JRC guide to composite indicators](https://doi.org/10.1787/9789264043466-en)

## Next editorial cycle

Track new NDC and NAP editions against the registry, review source replacements explicitly, and publish versioned updates. Before using claims in a comparative study, define the country and document scope, the time window, and a bilingual human-reviewed sample stratified by language and information type. Assess recall with a page-by-page reference sample and evaluate false merges separately from missing merges. The release checks verify reproducibility and grounding. A region-wide measurement of semantic accuracy or recall requires that external reference set.
