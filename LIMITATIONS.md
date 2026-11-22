# Limitations

This tool produces estimates. Read this list before relying on a number, and check anything that matters against the plan documents.

## The population estimate (the default)

- **Real years, binned.** Each simulated year draws one survey year per covered person from the 2024 MEPS (AHRQ), privately insured people under 65, in eight age groups (under 2, 2 to 5, 6 to 12, 13 to 17, 18 to 29, 30 to 44, 45 to 54 and 55 to 64) chosen by each person's age. Everyone in a group is drawn from the same pool: a 30- and a 44-year-old get the same picture. People 65 and over are outside the survey population (under 65 with private coverage) and are drawn from the 55 to 64 group, which probably understates their costs. An adult child on a parent's plan is drawn by age (18 to 29), not as a child. To keep survey records out of the app, people with similar total spending are grouped in bins of at least 11 and each bin's weighted average year is used. Averaging smooths lumpy events: a bin can hold, say, 0.3 of a hospital stay, so per-stay and per-day copays are charged as fractions (a fraction of a stay pays that fraction of one average stay's copays, with days per stay = nights ÷ stays, at least 1). In the top fifth of each adult group, people with and without a hospital stay are binned separately where there are at least 11 of each (the child groups have too few stays for that).
- **Few infants and young children.** Only 146 infants under 2 were surveyed (9 bins) and 394 children aged 2 to 5 (16 bins). Those years are the least certain part of the estimate; newborns' routine birth costs sit on the mother's childbirth stay in the survey. The child groups 6 to 12 and 13 to 17 have 803 and 580 people; the adult groups 1,280 to 2,351.
- **Ages that were never entered.** Workspaces saved before ages existed load with assumed ages (adults 40, children 9, infants 0) and a one-time prompt to enter real ones.
- **Family members are independent.** Each person's year is drawn on its own. Real family members' costs are somewhat correlated, so years in which several people need a lot of care are probably a little more common than shown.
- **Expected care is a percentile range, not a forecast.** "Less than most" draws from the lighter half of people that age by spending, "more than most" the heavier half, "much more" the heaviest fifth. It says nothing about which care.
- **Category mapping approximations** (`lib/populationSim.ts`, `CATEGORY_RULES`): check-ups, well-child exams, shots and prenatal visits are priced at no charge; office visits to providers other than primary care and specialist doctors, and hospital outpatient visits other than surgery, use the specialist rule (many plans charge a facility coinsurance for hospital outpatient care, so copay plans may look a little cheaper than they are for heavy outpatient users); prescriptions are split by cost into low, middle and high bands (up to the 80th weighted percentile of payment per fill, $69.50; to the 95th, $1,120; above), standing in for generic, preferred brand and specialty tiers; tests done without a doctor seen use the lab/X-ray rule, while tests during a visit are inside that visit's bill. Urgent care has no separate survey setting.
- **Prices.** Bills are 2024 payments from all sources (insurer and patient), in 2024 dollars, not inflated to the plan year. Visit, emergency, surgery, scan and hospital bills are scaled by the region's mean ÷ the national mean where both cells are reliable; prescriptions, tests and other outpatient care stay national. A plan's looked-up network prices scale that plan's matching categories by network price ÷ the survey's national median.
- **Not included:** dental, vision exams, home health, medical equipment and supplies, over-the-counter purchases, out-of-network care.
- **One survey year.** Rare very heavy years rest on few people; pooling several survey years would firm them up.

## Scope of the cost model

- **In-network care only.** Out-of-network benefits are not priced. The SBC importer reads the out-of-network deductible, limit, column and typical coinsurance into the plan's informational `sbc` block so "About this estimate" can show them, but no total uses them.
- **Even-spread deductible approximation.** Each person's deductible-eligible bills are treated as spread evenly through the year, so the share of each bill that falls before or after the deductible is the same for every service. Real claims arrive in an order, and the order changes who pays what when services with different after-deductible rules are mixed. With a single after-deductible rule the result matches any order.
- **Assumed prices.** Where a plan charges the full price before the deductible, or a percentage after it, the cost depends on the allowed price. Flat copays ignore it. The assumed prices are survey figures (AHRQ MEPS 2024, privately insured people under 65, total payments from all sources), not your insurer's negotiated rates, unless you look up a plan's network prices, answer the optional "regular doctor visit" question or type your own figures.
- **Two price levels, not a range (detailed estimate).** Each price has a typical value (usually the survey median) and a high value (usually the mean, or the hospital-outpatient figure for scans; for hospital stays the mean stay ÷ the median nights; for specialists the mean without oncology and hematology visits). Real bills can fall outside both. The rule per price is in `lib/priceBasis.ts`.
- **Survey limits.** Regional figures use the census region of the state chosen under Taxes; a region with too few cases (under 60, or a relative standard error of the mean or the median above 30%) falls back to national, and the label says whether the region was suppressed or never estimated by region; a price that mixes a regional and a national cell is labelled "mixed". Childbirth and prescription prices are national only. Scan prices are for a whole visit where the scan was the only service, so they include the visit itself and, in an office, may leave out a separately billing radiologist. Prescription prices are cost bands (cheapest 80% of fills, 80th to 95th percentile), because the survey has no generic, brand or tier flag. Urgent care, lab tests and X-rays, non-preferred brand and specialty drugs have no survey figure and keep labelled unsourced defaults.
- **2024 dollars.** Survey prices are not adjusted for inflation to the plan year, so real bills are probably somewhat higher.

## Network prices (optional lookup)

- **A typical range, not your doctors.** Each figure is the median of the rates the network has published across providers in your state for a few representative billing codes. Your own doctors may charge more or less. Practices owned by hospitals can charge more.
- **Representative codes.** A primary care visit is the mean of a level-3 and a level-4 office visit for family-medicine clinicians; a specialist visit is a level-4 visit averaged over three specialties; lab tests, X-rays and scans are means of a few common codes. Real visits vary.
- **Tests and scans depend on where you go.** Hospital-posted rates are often two to three times independent lab and imaging-centre rates. You choose one; both are shown. Hospital figures are the facility charge; a radiologist's or pathologist's fee may be billed separately and is not added.
- **Only some services.** Telehealth, hospital stays, outpatient surgery, childbirth and all prescriptions stay assumptions. The emergency room is shown for reference only (a facility fee and an emergency doctor's fee for one visit level, before tests and scans) and the assumed emergency-room price is never replaced.
- **Sanity rules.** A figure based on fewer than 5 provider groups (3 hospitals), an empty answer, or a median outside 0.5x to 6x Medicare's amount (0.15x to 15x for scans and echocardiograms) is not applied; the assumption stays and the reason is shown.
- **This year's rates.** The published files describe current contracts; your plan year's rates may differ.
- **Network names.** The service labels networks in its own words, which rarely match the name on a plan document. The app ranks them against the plan's network text and preselects the best match, but you confirm it.
- **Availability.** The service is run by one volunteer on small hosting and may be slow, down, or blocked by some DNS filters (as a newly registered domain). The calculator works the same without it.
- **Planned care plus independent chance events.** Planned care is certain every year. Everything else comes from chance or rate events that the simulation treats as independent. Real care is correlated (one event often leads to others), and the model does not capture that.
- **Family deductibles.** Embedded and aggregate accumulation are modeled. Other accumulator rules are not.
- **Not modeled:** out-of-network care and balance billing, dental and vision, durable medical equipment, ambulance, home health and skilled nursing, preventive-drug lists, surcharges such as a spouse or tobacco surcharge, pre-authorization penalties, mid-year coverage changes, newborn costs, wellness incentives, and any benefit that is not in the service list in `lib/schema.ts`. Preventive care is assumed free on every plan and is not entered.
- **Pregnancy** is a single delivery bundle at an editable price with a fixed number of hospital days. Prenatal visits and tests are not included unless you enter them separately.

## What the cost-share schema cannot express

These come from the SBC importer's design (`lib/sbc/README.md`):

- A copay plus coinsurance after the deductible, or a per-day copay after the deductible. Each is modeled without the deductible and flagged for review.
- Separate medical and pharmacy out-of-pocket limits. The engine has one combined limit; the importer raises a warning.
- More than one preferred-provider tier. Only a Tier 1 office-visit copay for primary care and specialist is supported, and only when it is written inside the SBC cell.
- Services the calculator has no key for. They are listed as unmatched rows on import.
- "Not covered" services are modeled as 100% coinsurance and flagged.

## SBC importer

- It was developed against a small number of real SBC layouts plus synthetic fixtures. Other layouts may be misread or partly missed.
- Scanned PDFs have no text layer and are rejected. Run OCR first.
- Five-tier formularies, drug rows labeled only by tier number, and unusual wording are matched at low confidence or not at all.
- Tables with no ruling lines that are also tightly packed with vertically centered cells may be grouped wrongly. A warning is shown.
- A three-column "Tier 1 / Tier 2 / out-of-network" layout is read as in-network from the first column only.
- Premiums and employer HSA amounts are never on an SBC and are left at 0. Plan type and HSA eligibility are always guesses. Plan ids may collide.
- The informational `sbc` block (out-of-network terms, unmodeled rows, exclusion lists, caps) is rule-based too: lists printed in an unusual layout, drug-row limitation cells (skipped, because they are usually one merged cell split across rows) and caps worded without a number may be missing. Visit caps and penalties are shown but never applied to the totals.
- **Every import must be reviewed** against the document, using the source text shown beside each field.

## Taxes

- Household income is treated as one earner's wages under the chosen filing status. No tax return is computed: no credits, itemized deductions or other income.
- Savings on premiums, HSA contributions and FSA elections are worked out exactly: tax on the income minus tax on the income less the pre-tax amounts, with the full federal schedule and the state's own schedule and deduction, so amounts that cross a bracket edge, the Social Security wage base or the additional-Medicare threshold are priced correctly. The "Federal / State" rates shown in the tax step are the marginal rates at that income, for orientation.
- Phase-outs of state deductions and exemptions (Connecticut, Maryland, Alabama, Illinois, Maine, Minnesota, Rhode Island, Wisconsin), surtaxes (Massachusetts 4% and Maine 2% over about $1 million) and recaptures (Connecticut, New York) are ignored; each state's note says which. Per-dependent exemptions use each covered person beyond the filer(s).
- Local income taxes count only through the optional local rate you enter, applied flat to all three pre-tax amounts. Some local taxes (for example some Pennsylvania local earned income taxes) do not exempt these amounts; enter 0 then. School-district surtaxes figured on state tax (Iowa, Ohio) are not wage rates.
- Every state has figures, but not all are confirmed from the state's own publication. Field groups marked `unconfirmed` in docs/STATE_TAX_SOURCES.md are labelled in the tax step: 2 states' rates (Colorado's 2027 graduated schedule, which rests on the voter-approved measure and should be confirmed with the state, previously a flat 4.4%; Maine's bracket thresholds, 2025 figures), 7 deductions (Michigan's exemption is the 2025 amount; Montana and North Dakota are assumed to use the federal deduction; Louisiana, Mississippi, New York and Virginia head-of-household amounts are from general knowledge) and the HSA, premium and FSA treatment of about 24 states, which is assumed to follow federal rules (California's HSA treatment is assumed taxable).
- Several entries carry an earlier year's figures because the newer ones were not published or not readable: 2026 schedules for many states, 2025 for Idaho, Missouri, North Dakota and Vermont, Nebraska's 2027 schedule from a draft state form. The app counts these.
- Head of household uses the single schedule (or single deduction) where the state data has no head-of-household figure; Hawaii, New York, Vermont, Idaho and California have their own schedules that are not bundled.
- Research disagreements recorded in the data: Maryland's 2026 standard deduction ($3,350 from the estimated-tax worksheet that was read versus $3,400 in an unread withholding guide); New Mexico's withholding tables use lower zero bands than the federal deduction used on the return (return figure used); DC's 2025 standard deduction ($15,000) may have been raised later; Arkansas 3.9% (2025 return) versus 3.7% (2026 withholding), different years.
- Federal figures come from irs.gov. The 2027 Social Security wage base is from the IRS draft Publication 15 and is flagged unverified until the final version.
- Manual mode applies the rates you type (plus any local rate) flat to every amount; the wage base is not checked.
- Healthcare FSA money not spent on out-of-pocket costs is counted as forfeited. Carryovers and grace periods are not modeled.

## Risk defaults (detailed estimate)

- The everyday odds come from AHRQ MEPS 2024 for privately insured people, national figures by age band (under 2, 2 to 17, 18 to 64): problem visits to a primary care doctor (doctor visits only; nurse practitioner and physician assistant visits cannot be told apart from specialty-clinic care in the survey), emergency visits that did not end in an admission, hospital stays not related to childbirth per person (repeat stays count; with the median 3 nights), and for adults the chance of a hospital outpatient surgery. Infant cells with too few cases use the child figure, and the app labels it. These are population averages, not a prediction for any one person.
- Urgent care odds and every care pattern's odds are round, unsourced, editable defaults, marked "default" in the app. Treat them as placeholders for your own judgment.
- The expected-care levels multiply the everyday odds by 0.5 (less than most), 1, 2 (more than most) or 3 (much more); the multipliers are unsourced.
- The odds view describes the assumptions you entered. It is not a prediction.

## Not advice

Nothing here is insurance, tax, legal or medical advice.
