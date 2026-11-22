# SBC templates, samples and the governing rule

Research date: 2026-11-22. Most PDF bodies could not be read when this was compiled, so cell wording for anything outside the official references below is unverified.

## Official template, sample and rule

| Item | Source | Version / date | Notes |
|---|---|---|---|
| 2021 SBC template, standard DOCX and accessible PDF (English) | https://www.cms.gov/marketplace/resources/forms-reports-other | For plan years beginning on or after 1/1/2021 | Accessible PDF filename suffix 110424 |
| 2021 sample completed SBC (English) | same page | Filename suffix 012825 | Standard `.doc` and accessible PDF versions |
| April 2017 edition template and sample | same page | Plan years starting on or after 4/1/2017 and before 1/1/2021 | Sample PDF: https://www.cms.gov/cciio/resources/forms-reports-and-other-resources/downloads/sbc-sample-completed-mm-508-fixed-4-12-16.pdf (not opened) |
| Earlier 2012 and 2014 templates and samples | same page | Before 2017 | Only needed for testing old formats |
| CMS SBC overview | https://www.cms.gov/marketplace/health-plans-issuers/summary-benefits-coverage | Last modified 03/13/2026 | Package: completed example, uniform glossary, coverage-example scenarios |
| DOL group sample (older) | https://www.dol.gov/sites/dolgov/files/EBSA/laws-and-regulations/laws/affordable-care-act/for-employers-and-advisers/sbc-completed-sample-3.pdf | Undated | Body not readable when checked |
| Regulation | https://www.law.cornell.edu/cfr/text/45/147.200 (eCFR: https://www.ecfr.gov/current/title-45/subtitle-A/subchapter-B/part-147/section-147.200) | Current CFR | 45 CFR 147.200 |

The regulation delegates the form and its completion instructions to the Secretary: the SBC must be provided "in the form, and in accordance with the instructions for completing the SBC" (§ 147.200(a)(3)(i)), including coverage examples specified in guidance (§ 147.200(a)(2)(ii)) and a uniform glossary (§ 147.200(c)(2)). The row labels therefore come from the CMS template for the plan year, not from the regulation text. Pin the template version in each fixture.

The CMS pages state no terms of use. Federal government works are generally not copyrighted (17 U.S.C. 105), but attribute the CMS source in any fixture derived from it.

## Insurer SBCs are copyrighted

SBCs published by insurers and employers are copyrighted by their publishers, and no reuse licence was found. Do not copy, vendor or commit them, including under `public/` or `tests/`. Fixtures should use the CMS sample (attributed) or a synthetic SBC that reuses only the public row labels with invented numbers. Link to a real SBC by URL if you need to refer to it. For private regression runs, keep PDFs in `local/sbc/` (gitignored).

## Insurer and employer SBCs: do not commit

Insurer- and employer-published SBCs found through search are copyrighted. They must never be committed or shipped in this repo, and they are not listed here. If you need to see what real layouts look like, open them in a browser or keep private copies in `local/sbc/` (gitignored).

Medicare Advantage "Summary of Benefits" documents use a different layout and are not SBCs. Do not use them as fixtures.

OPM federal plan brochures (for example https://www.opm.gov/healthcare-insurance/healthcare/plan-information/plans/pdf/2026/brochures/73-828.pdf) are brochures, not SBCs.

## Gaps

- The CMS 2021 template PDF was not opened, so the exact row text of its primary care row is unconfirmed.
- No insurer SBC body was read in full. Cell wording from those documents is unverified.
