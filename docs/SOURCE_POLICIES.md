# Source policy

Which outside sources this project may use, how their figures may be obtained, and what each publisher asks for in return. The yearly refresh ([DATA_REFRESH.md](DATA_REFRESH.md)) follows these rules exactly.

**This is the maintainers' reading of each publisher's published terms, checked on the dates shown. It is not legal advice.** If a publisher's terms change, the newer terms win; re-read them before the next refresh.

## General principles

1. **Read before fetching.** Before any page or file is requested from a site, a person or tool reads that site's `robots.txt` and its terms, copyright or site-policy page. Data is fetched only if `robots.txt` allows the specific path and the terms do not prohibit automated access or reuse of the figures.
2. **Never work around a block.** An HTTP 403, a login, a CAPTCHA, a click-through or a `robots.txt` disallow is an answer, not an obstacle. No retries, no other user agent, no proxy, no cached copy from a third party. The figure is then read by a person in a browser, or not used.
3. **One request per page, no bulk downloads.** Only the single page or document that holds a figure is fetched. No crawling, no guessed URLs beyond the obvious policy locations, no APIs that need keys.
4. **Facts from the government's own publication.** A tax rate, a threshold or a visit rate is a fact. It is taken from the publishing agency's own page or document, never copied from someone else's compiled table (even when the compiler cites the same agency), and never from a search snippet, a news story or a tax-preparer summary. The one exception to "primary publication only" is principle 9 (labelled unconfirmed state figures); it never admits a compiled third-party table.
5. **Ship figures, not files.** The repository holds individual figures with a link to their source. It does not hold copies of a publisher's pages, tables, PDFs or data files.
6. **Public-domain basis for federal works.** Works prepared by US federal employees as part of their duties are not subject to copyright (17 U.S.C. 105). That covers IRS, CDC/NCHS, CMS, BLS, AHRQ and BEA publications, but not contractor or third-party material inside them, and not state or local government works, which each state governs itself.
7. **Credit as asked.** Every shipped figure carries the attribution text its publisher requests (listed below and in [data/NOTICE.md](../data/NOTICE.md)). Government seals and logos are never used.
8. **Not verifiable means not permitted.** Anything whose terms a reviewer could not open is marked "not read — treat as not permitted until a person reads it".
9. **Unconfirmed state figures ship only when labelled** (owner decision, 2026-12-02). Every state should have figures. A state figure that could not be confirmed from the state's own publication or statute (a prior year's figure, general knowledge, or a researcher's believed value for a flag) may ship when its field group's `confidence` is `unconfirmed`, the entry records its `authority`, `sources` and a short `userNote`, and the app labels it when that state is picked, inviting a correction by pull request. "Verified" (`confidence: state`, and the derived `verified: true`) is reserved for figures read from the state agency or statute. A compiled third-party table is still never a source, not even for an unconfirmed figure.

## The five classes

| Class | Meaning |
| --- | --- |
| **Queried by the user's browser on request; no data shipped** | A public service the app's own code may call from the user's browser, only after the user explicitly starts it, with the page saying exactly what is sent and to whom. Nothing derived from the service is committed to the repository (code, tests, fixtures, docs or defaults); test fixtures use invented numbers. Maintainers' tools never fetch from it. |
| **Ship and fetch** | Public-domain federal source whose terms were read and whose `robots.txt` allows the pages used. Figures may be shipped, and a tool may read the specific page during the refresh. |
| **Ship, but download by hand** | Figures may be shipped (with attribution), but automated retrieval is disallowed or its terms are unread. A maintainer downloads the file in a browser into the gitignored `local/data/` folder and runs the scripts against it. |
| **Primary publication only, read by a person when the site blocks tools** | Figures are facts that may be shipped with a link, taken only from the agency's own publication. Where the site's `robots.txt` or terms block tools, or the terms cannot be read, a person reads the page in a browser and records the figure. |
| **Not used** | No figure, bound, percentage or derived value from these sources is shipped, and they are not fetched. |

## Sources by class

### Queried by the user's browser on request; no data shipped

**RateCommons (www.ratecommons.org).** Negotiated prices compiled from insurers' Transparency in Coverage files and hospitals' price files, used by the optional "Network prices" lookup (`lib/networkPrices/`). The owner decided to call this API from the app with a clear on-page disclosure. What is known, as recorded on 2026-11-23:
- Public API: `GET /api/status`, `POST /api/tool/list_products`, `POST /api/tool/market_distribution`, `POST /api/tool/hospital_market` on `https://www.ratecommons.org`. CORS is open to any origin; no key or sign-up is needed. The service's site invites API use and asks callers to cache.
- No named data licence was found. The figures it returns are shown to the user and stored only in that user's browser (and in workspace files the user exports); they are never committed here. Asking the maintainer for a named data licence is in TODO.md.
- It is one volunteer maintainer's service on small hosting, and its hosts have changed before. The app is gentle: nothing on page load, at most 2 requests in flight, one retry, a 60-second timeout, a 30-day cache in the user's browser, and plans on the same insurer + network + state reuse answers.
- Some DNS filters block the domain as newly registered; the app's error message says so.
- What the browser sends: the plan's insurer (as the service's payer id), the network the user picked from the service's own list, the user's state and a list of billing codes with specialty filters. Never the household, premiums, income or anything else.
- Rule: **no RateCommons-derived data is committed** to this repository. Tests use `tests/fixtures/ratecommons-mock.ts`, whose numbers are invented. No test, script or maintainer tool contacts the service; the e2e guard aborts any request to its host that a test has not mocked.
- Open question: the app sends and shows bare procedure-code numbers (CPT codes such as 99213, and HCPCS codes such as S9083) with labels written by this project, never the code set's descriptor text. Whether bare CPT numbers alone raise any licensing question for an open-source project has not been confirmed; until it is, only bare numbers are used and no AMA descriptor text appears anywhere.
- Attribution shown in the app and in data/NOTICE.md: "Network prices from RateCommons (ratecommons.org), compiled from insurers' Transparency in Coverage files and hospitals' price files."

### Ship and fetch

**Internal Revenue Service (irs.gov).** Federal tax brackets, standard deductions, HSA/HDHP limits, health FSA and dependent-care limits, Medicare rates and thresholds, and the Social Security wage base (the IRS publishes it in Publication 15 and Topic no. 751).
- Verdict rests on: "Content on this website that was created or maintained by federal employees in the course of their duties is not subject to copyright and may be freely copied. Credit is requested." — <https://www.irs.gov/about-irs/use-of-content-from-irsgov>, checked 2026-11-22.
- 2026-12-03 preventive-medicine list: `robots.txt` read first (unchanged; `/pub/irs-drop/` not disallowed), then Notice 2019-45 (https://www.irs.gov/pub/irs-drop/n-19-45.pdf) with one request. Its Appendix's medicine classes define the profile table's preventive-medicine list (`build_profiles.py` `PREVENTIVE_RX_GROUPS`, strict codes); Notice 2024-75 was not read.
- Terms page and `robots.txt` re-read 2026-12-03 (unchanged for the paths used); that day's federal re-check read Rev. Proc. 2026-24, Rev. Proc. 2026-35, the newsroom release IR-2026-133, the draft Publication 15 (2027), Publications 15 (still the 2026 edition), 15-B and 969, and Topics 751 and 560, one request each.
- `robots.txt` (<https://www.irs.gov/robots.txt>, read 2026-11-22) disallows, among others, `/*/downloads/`, `/*/draft-tax-forms`, `/*/internal-revenue-bulletins` and `/*/forms-instructions-and-publications`; it does not disallow `/pub/irs-drop/`, `/pub/irs-dft/`, `/newsroom/`, `/taxtopics/` or `/publications/`. Do not fetch disallowed paths.
- Attribution: "Source: Internal Revenue Service, [revenue procedure or publication], [URL] (accessed [date])." Recommended: "This project is not affiliated with or endorsed by the IRS." The IRS seal and names may not be used to imply endorsement (18 U.S.C. 701).

**CDC / National Center for Health Statistics (cdc.gov).** Emergency-visit rates (NCHS Data Brief No. 503), now a research note only: the app's emergency odds come from MEPS (privately insured people), because the all-payer NCHS rates overstate their use several-fold.
- Verdict rests on: "is in the public domain, and may be freely used or reproduced without obtaining copyright permission." and "Attribution to the agency that developed the material must be provided" — <https://www.cdc.gov/other/agencymaterials.html>, checked 2026-11-22. Contractor-developed and third-party material is excluded.
- `robots.txt` blocks only a few named bots; no rule affects the data-brief pages.
- Attribution (required, with CDC's own non-endorsement wording): "Source: National Center for Health Statistics, Centers for Disease Control and Prevention, NCHS Data Brief No. 503, https://www.cdc.gov/nchs/products/databriefs/db503.htm (accessed 2026-11-22). This project is not endorsed by CDC, ATSDR, HHS or the United States Government."

**Centers for Medicare & Medicaid Services (cms.gov).** Used for two shipped figures: the medical trend from the survey year to the plan year (National Health Expenditure projections, `data/trend/<release>.json`, downloaded by hand: see the 2026-12-03 entry below) and the ACA maximum annual limitation on cost sharing (`data/tax/<year>.json` `costSharing`). Still a candidate source for prices and the official SBC template.
- 2026-12-01 check for inflation factors: `robots.txt` (read that day) disallows `/core/`, `/profiles/`, `/node/`, `/media/`, `/admin/`, `/user/`, `/es/`, `/index.php/` and query strings; it allows the projections page. The page (https://www.cms.gov/data-research/statistics-trends-and-reports/national-health-expenditure-data/projected) has no HTML table; Table 18 (price indexes) is only inside `/files/zip/nhe-projections-tables.zip`, a bundle of every projections table. Under principle 3 a tool does not take that bulk download (and cannot read an .xlsx inside a ZIP), so no factor was applied and the app says its prices are in 2024 dollars. A maintainer may download the ZIP by hand into `local/data/cms-nhe/<year>/` and run `data/research/scripts/inflation.py`.
- 2026-12-03, NHE projections now used (class: ship, but download by hand): a maintainer downloaded the projections ZIP (2026 release, projections 2025-2034) in a browser into the gitignored `local/data/cms-nhe/2026/` and ran `data/research/scripts/trend.py` (which supersedes `inflation.py`), which reads Tables 6, 7, 9 and 11 (private health insurance spending by type of service), Table 17 (private health insurance enrollment) and Table 18 (price indexes) and writes only the figures and derived levels to `data/trend/2026.json`. No tool fetched the ZIP and no CMS file is committed.
- 2026-12-03 check for the ACA maximum annual limitation on cost sharing (now shipped as `costSharing` in `data/tax/2027.json`): `robots.txt` and the link-to-us page re-read that day (unchanged); the marketplace guidance listing (https://www.cms.gov/marketplace/resources/regulations-guidance) links the 2027 parameters guidance, https://www.cms.gov/files/document/2027-papi-parameters-guidance-2026-01-29.pdf (dated January 29, 2026), which was read with one request each.
- Verdict rests on: "It is a public domain web site." — <https://www.cms.gov/about-cms/web-policies-important-links/about-website/link-to-us>, checked 2026-11-22 and 2026-12-03.
- `robots.txt` disallows URLs with query strings (`/*?`). Fetch direct file URLs only.
- Attribution: "Source: Centers for Medicare & Medicaid Services, [dataset, year], [URL] (accessed [date])." Physician Fee Schedule files carrying CPT descriptors also need the AMA notice (wording not read — treat as not permitted until a person reads it); numeric values without CPT text do not. Insurer-published SBCs are copyrighted and are never shipped.

**Bureau of Labor Statistics web pages (bls.gov).** Not used for any shipped figure yet; candidate for medical-care price indexes.
- Verdict rests on: "everything that we publish, both in hard copy and electronically, is in the public domain, except for previously copyrighted photographs and illustrations." and "we do ask that you cite the Bureau of Labor Statistics as the source." — <https://www.bls.gov/opub/copyright-information.htm>, checked 2026-11-22.
- Web pages only. The BLS Public Data API needs a registered key and its terms were not read in full: not read — treat as not permitted until a person reads it.
- Attribution: "Source: U.S. Bureau of Labor Statistics, [series ID and title], [URL], accessed [date]."

### Ship, but download by hand

**AHRQ Medical Expenditure Panel Survey (meps.ahrq.gov).** Public-use files and published tables and briefs. The 2024 files (HC-256, HC-254A, HC-254D, HC-254E, HC-254F, HC-254G), downloaded by hand by the maintainer on 2026-12-01, are the source of the population estimate's year profiles (`data/profiles/2024.json`), the assumed prices (`data/prices/2024.json`) and the detailed estimate's everyday odds (`data/utilization/2024.json`); Statistical Brief 560 is cited in the research notes.
- Verdict rests on: AHRQ "requests that users cite AHRQ and the Medical Expenditure Panel Survey as the data source", and "No one is to use the data in this data set in any way except for statistical reporting and analysis." — <https://meps.ahrq.gov/data_stats/data_use.jsp>, checked 2026-11-22. Any attempt to identify a respondent is prohibited by law.
- `robots.txt` (<https://meps.ahrq.gov/robots.txt>) disallows `/mepsweb/data_files/pufs/`, `/mepsweb/MEPSDATA/`, `/mepsweb/Data_Pub/`, `/mepsweb/CompendiumTables/`, `/mepsweb/data_stats/MEPSnetHC/` and any `.zip`, `.csv`, `.xls` or `.xlsx` URL. A person downloads the files in a browser (list in [data/research/scripts/README.md](../data/research/scripts/README.md)); only derived numbers are committed. Do not publish small cells that could identify anyone: `export_tables.py` ships only aggregate estimates (means, medians, quartiles, rates, shares) over at least 60 events or persons and suppresses any cell whose mean or median has a relative standard error above 30%. `build_profiles.py` ships only weighted aggregates over bins of at least 11 people (a common small-cell threshold): per category the share of the bin's people who had any such care is published only when at least 3 of them had it, else the bin average; with no person identifiers, and stops rather than write a smaller bin; zero-spending people get their own bin only when there are at least 11 of them.
- Attribution: "Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS), [brief or file], [URL]." For computed numbers add: "Estimates computed by this project from MEPS public-use data."

**Bureau of Economic Analysis (bea.gov).** Candidate only (regional price parities).
- Verdict rests on: "Unless stated otherwise, the information posted on the BEA web site is in the public domain and may be used or reproduced without specific permission." and "A citation such as 'Source: U.S. Bureau of Economic Analysis' would be appreciated." — <https://www.bea.gov/help/faq/145>, checked 2026-11-22.
- The BEA API terms (PDF) could not be read and `robots.txt` was not read: not read — treat as not permitted until a person reads it. Download tables by hand from the human-facing page.
- Attribution: "Source: U.S. Bureau of Economic Analysis, [table, year], [URL] (accessed [date])."

**Any other site whose `robots.txt` disallows automated retrieval of the needed path** falls in this class (or the next) automatically.

### Primary publication only, read by a person when the site blocks tools

**State revenue departments (51 entries).** State works are not covered by 17 U.S.C. 105; each state sets its own rules. Individual tax rates and thresholds are facts and are shipped with a link to the state's own publication or statute; page text and tables are not copied. Every entry now has figures; field groups not confirmed from the state's own publication are marked `unconfirmed` under principle 9. Results of the 2026-11-22 policy checks (the 2026-12-02 research pass is summarised below the table):

| State site | `robots.txt` | Terms read | Result |
| --- | --- | --- | --- |
| Alaska (tax.alaska.gov) | disallows all (`Disallow: /`) | — | not fetched; "no wage tax" read from the statute on akleg.gov |
| California (ftb.ca.gov) | HTTP 403 (policy review) | not read — treat as not permitted until a person reads it | earlier FTB figures kept; future reads by a person |
| California EDD (edd.ca.gov) | allows | Conditions of Use prohibit "Employing bots, spiders or other automated tools to scrape data ... unless explicitly allowed" | not fetched |
| Colorado (tax.colorado.gov) | HTTP 403 (policy review) | CDOR open-data terms read: redistributed data must carry "The data made available here may have been modified for use from its original source, which is the State of Colorado." | not fetched; 2027 figures from the measure text and Blue Book (leg.colorado.gov) and the certified abstract (coloradosos.gov); rates marked unconfirmed by owner decision |
| District of Columbia (otr.cfo.dc.gov) | allows | dc.gov terms: content "licensed under a Creative Commons Attribution 3.0 License"; data CC0 | fetched; attribution in data/NOTICE.md |
| Florida (floridarevenue.com) | allows | conditions-of-use page returned 404: not read — treat as not permitted until a person reads it | person reads |
| Georgia, Maryland, Nebraska, Oregon, Alabama | allow | no terms page linked from the site. Maintainer decision, 2026-12-02: where a state revenue site's `robots.txt` allows the path and the site publishes no terms, reading its rate publications under the fetching protocol is acceptable | tool may read rate publications, one request per document |
| Maine (maine.gov), Vermont (tax.vermont.gov) | HTTP 403 (policy review) | not read — treat as not permitted until a person reads it | person reads |
| Massachusetts (mass.gov) | HTTP 403 | — | person reads |
| Michigan (michigan.gov) | allows | prohibits access "through any automated means (including, but not limited to, use of scripts, web crawlers or screen scrapers)" and commercial use of derived data without a written agreement | not fetched; Michigan figures come from the statutes on legislature.mi.gov, whose Automated Data Collection Policy (read 2026-12-02) permits automated requests at no more than one per second |
| New York (tax.ny.gov) | allows the rate pages | not read — treat as not permitted until a person reads it | statute text (nysenate.gov) used |
| North Carolina (ncdor.gov) | allows | nc.gov terms grant copying of documents "for non-commercial use" with citation; they do not restrict facts | fetched; only the rate figure shipped |
| Iowa, Kansas, Kentucky, Idaho, Arkansas, Connecticut, Delaware, Missouri, Minnesota, Montana, New Jersey, New Mexico, North Dakota, Nevada, Oklahoma | allow | site policy pages read; no prohibition on automated access or on reusing figures | fetched where a page was found (see docs/STATE_TAX_SOURCES.md) |

New Jersey re-check, 2026-12-03: `robots.txt` (<https://www.nj.gov/robots.txt>) disallows `/treasury/treasdocuments/` but not `/treasury/taxation/`; the Legal Statement (<https://www.nj.gov/nj/legal.shtml>, section F) says "anyone may view, copy or distribute State information found here without obligation to the State". The NJ-1040 instructions and the NJ-WT withholding instructions (linked from the Division's payroll filing page) were read, one request each.

The per-state outcome, source link and date are in [STATE_TAX_SOURCES.md](STATE_TAX_SOURCES.md). Attribution: "Source: [state agency], [publication], [URL] (accessed [date])."

2026-12-02 research pass (merged into `data/tax/2027.json`): one request per URL with a pause, `robots.txt` read per host, no retries after a 403 or 404, no figure resting on a search snippet, no compiled table (the Federation of Tax Administrators table was permitted but is for tax year 2024; the Tax Policy Center returned 403). It read documents from the Georgia, Maryland, Nebraska, Oregon and Alabama revenue sites, which link no terms page but whose `robots.txt` allows the paths; **a maintainer should confirm that reading** (until then those sites stay "not read" in the list below). Two requests (California's leginfo and New York's nysenate.gov) were sent in the same command as a `robots.txt` that returned 403; both returned 403 and were not retried. Figures that could not be read from a state source (Maine's bracket thresholds, a few head-of-household deductions, Michigan's indexed exemption, believed flag values) ship as `unconfirmed`.

**Social Security Administration (ssa.gov).** Every ssa.gov policy page and `robots.txt` returned HTTP 403 to automated clients on 2026-11-22: not read — treat as not permitted until a person reads it. The Social Security wage base is also published by the IRS (Publication 15, Topic no. 751), which is the source used.

### Not used

| Source | Reason |
| --- | --- |
| Tax Foundation | Compiled tables are licensed CC BY-NC 4.0 ("All materials on these pages, excepting unmodified government-issued datasets, are copyrighted by the Tax Foundation", <https://taxfoundation.org/copyright-notice/>); non-commercial terms conflict with MIT. Figures are taken from the states and the IRS instead. |
| KFF | Site content is CC BY-NC-ND 4.0 and some indicators may not be reproduced without permission (<https://www.kff.org/about-us/terms-of-use/>); conflicts with MIT. |
| RAND | "Permission is required from RAND to reproduce, or reuse in another form, any of its publications." (<https://www.rand.org/pubs/permissions.html>). |
| Health Care Cost Institute (HCCI) | Terms page could not be read; reports reported as CC BY-NC-ND and data licensed for non-commercial research only. Not read — treat as not permitted. |
| FAIR Health | Terms prohibit reproduction and "any robot, spider, site search/retrieval application" (<https://www.fairhealth.org/terms-and-conditions>). |
| PolicyEngine data | Code is AGPL-3.0; the parameter-data licence could not be read. Not read — treat as not permitted. |
| HCUP query tool (HCUPnet) and HCUP microdata | Require a signed data use agreement that bars posting data on a website and publishing values of 1-10 (<https://hcup-us.ahrq.gov/team/StateDUA.jsp>). Published HCUP statistical-brief figures would be permitted with attribution, but none is shipped. |

Commercial tax-news services, accounting firms, tax-software vendors, news outlets and statistics aggregators are not sources of figures under principle 4.

## Pages a reviewer could not read

Treat each as not permitted until a person reads it: ssa.gov policies and `robots.txt`; ftb.ca.gov API terms and `robots.txt`; tax.vermont.gov and vermont.gov policies; maine.gov `robots.txt`; tax.colorado.gov `robots.txt`; mass.gov `robots.txt`; the MyFlorida conditions of use; Georgia, Maryland, Nebraska, Oregon and Alabama revenue-site terms (none linked); tax.ny.gov terms; the BEA API terms PDF and bea.gov `robots.txt`; the full BLS API terms; the CMS public-use-file disclaimer PDF and the AMA CPT notice; the HCUP Nationwide DUA PDF and hcup-us `robots.txt`. (Pages for sources in the not-used list are covered there.)
