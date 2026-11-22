// Invented survey tables in the shape of data/prices/<year>.json and data/utilization/<year>.json.
// Every number here is made up for hand-checkable arithmetic; none comes from the survey.

import type { PriceCell, PriceMeasure, PriceTable, RateCell, Regional, SuppressedCell, UtilizationTable } from '../../lib/surveyTables';

const S = (why = 'fewer than 60 events or persons'): SuppressedCell => ({ suppressed: why });
const pc = (median: number | null, mean: number, n = 100): PriceCell => ({ mean, median, p25: null, p75: null, n, reliability: 'reliable' });
const rc = (estimate: number, n = 500): RateCell => ({ estimate, se: null, n, reliability: 'reliable' });

/** National cell plus optional Midwest cell; other regions suppressed. */
function m(national: PriceCell | SuppressedCell, midwest: PriceCell | SuppressedCell = S()): PriceMeasure {
  return { national, byRegion: { Northeast: S(), Midwest: midwest, South: S(), West: S() }, description: 'invented', mepsDomain: 'invented' };
}

/** A national-only measure: every region "not estimated" (never broken down by region). */
function mN(national: PriceCell | SuppressedCell): PriceMeasure {
  const ne = S('not estimated');
  return { national, byRegion: { Northeast: ne, Midwest: ne, South: ne, West: ne }, description: 'invented', mepsDomain: 'invented' };
}

const header = {
  dataYear: 2020,
  population: 'invented',
  fileIds: ['x1'],
  downloadedOn: '2020-01-01',
  source: 'invented',
  citation: 'Invented citation.',
  computedBy: 'invented',
  suppression: 'invented',
  dollars: 'invented',
  generatedBy: 'invented',
};

export const fixturePriceTable: PriceTable = {
  ...header,
  units: 'invented',
  measures: {
    pcpVisit: m(pc(100, 160), pc(120, 200)),
    specialistVisit: m(pc(200, 500), pc(240, 600)),
    // High level without oncology and hematology: national only (Midwest too uncertain).
    specialistVisitExclOncHem: m(pc(190, 400), S('median too uncertain (relative standard error above 30%)')),
    telehealthVisit: m(pc(80, 120)),
    mentalHealthVisit: m(pc(110, 130)),
    physicalTherapyVisit: m(pc(90, 140)),
    chiropractorVisit: m(pc(50, 70)),
    officeUltrasound: m(pc(300, 450), pc(320, 470)),
    hospitalOutpatientUltrasound: m(pc(600, 900)),
    officeMriCt: m(pc(400, 900), pc(1500, 2000)),
    hospitalOutpatientMriCt: m(pc(800, 1200)),
    erVisitNotAdmitted: m(pc(1000, 2000)),
    outpatientSurgery: m(pc(3000, 6000)),
    inpatientStayNonChildbirth: m(pc(12000, 24000), pc(15000, 27000)),
    inpatientNightsPerStay: mN(pc(3, 4)),
    inpatientPaymentPerNight: m(pc(null, 6000), S()),
    deliveryStay: m(S()),
    rxFillLowCost: mN(pc(10, 14)),
    rxFillMidCost: mN(pc(200, 300)),
  },
};

function r(national: RateCell | SuppressedCell): Regional<RateCell> {
  return { national, byRegion: { Northeast: S(), Midwest: S(), South: S(), West: S() } };
}

export const fixtureUtilizationTable: UtilizationTable = {
  ...header,
  ageBands: { infant: 'under 2', child: '2 to 17', adult: '18 to 64' },
  note: 'invented',
  descriptions: { primaryCareSickVisits: 'x', pcpSickVisitsDoctor: 'x', erVisitsNotAdmitted: 'x', shareWithNonChildbirthStay: 'x', staysNonChildbirth: 'x', shareWithOutpatientSurgery: 'x' },
  bands: {
    adult: { primaryCareSickVisits: r(rc(0.8)), pcpSickVisitsDoctor: r(rc(0.5)), erVisitsNotAdmitted: r(rc(0.12)), shareWithNonChildbirthStay: r(rc(0.03)), staysNonChildbirth: r(rc(0.04)), shareWithOutpatientSurgery: r(rc(0.05)) },
    child: { primaryCareSickVisits: r(rc(0.6)), pcpSickVisitsDoctor: r(rc(0.4)), erVisitsNotAdmitted: r(rc(0.1)), shareWithNonChildbirthStay: r(rc(0.02)), staysNonChildbirth: r(rc(0.025)), shareWithOutpatientSurgery: r(S()) },
    // Infant: sick visits present, ER and hospital suppressed (fall back to child), surgery not used.
    infant: { primaryCareSickVisits: r(rc(1.5, 80)), pcpSickVisitsDoctor: r(rc(1.2, 80)), erVisitsNotAdmitted: r(S('relative standard error above 30%')), shareWithNonChildbirthStay: r(S()), staysNonChildbirth: r(S()) },
  },
  stays: { nightsPerNonChildbirthStay: pc(2, 3.5), description: 'invented' },
};

/** A utilization table with every cell suppressed (everything falls back to the unsourced defaults). */
export const emptyUtilizationTable: UtilizationTable = {
  ...fixtureUtilizationTable,
  bands: { adult: {}, child: {}, infant: {} },
  stays: { nightsPerNonChildbirthStay: S(), description: 'invented' },
};
