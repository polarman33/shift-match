/* SHIFT MATCH pay estimate: the paycheque for one pay period, worked out on the phone from that person's own shifts.
   Nothing here is saved to the database or shown to anyone else.

   Pay rules (from the group, Dec 2026)
    * Paid every 2 weeks on a Friday. Each cheque pays the 2 weeks (Monday to Sunday) that ended 12 days before:
      Fri Dec 18 2026 pays Mon Nov 23 - Sun Dec 6 2026, then every 14 days after that (and before).
      (Was Nov 30 - Dec 13 until v2.2.2; the real Dec 18 cheque, $549.96, showed that was a week too late.)
    * A shift longer than 5 hours has a 30 minute unpaid break (Ontario's eating period).
    * Hours x the hourly rate = pay before deductions.

   Deductions: the CRA's payroll formulas (T4127, "option 1") for an Ontario employee paid every 2 weeks (26 pays a year),
   TD1 claim code 1 (basic personal amounts only), using the tax year of the pay date (a Jan 1 2027 cheque uses 2027).
   2026 values: T4127 122nd edition / the 2026 tables in the 124th edition. 2027 values: T4127 124th edition (Jan 1 2027).
   Students: under 18 pays no CPP; someone whose TD1 says they'll earn less than the basic personal amount this year
   has no income tax taken off. Year-to-date maximums (CPP, EI) are far above part-time pay and are left out. */
(function (root) {
  "use strict";

  const PERIOD_DAYS = 14;
  const ANCHOR = Date.UTC(2026, 10, 23);   // Mon Nov 23 2026: first day of the period paid on Fri Dec 18 2026
  const PAYDAY_AFTER_START = 25;           // start (Monday) + 25 days = the Friday 12 days after the period ends
  const BREAK_AFTER = 5 * 60, BREAK = 30;  // minutes
  const P = 26;                            // pays a year

  const YEARS = {
    2026: {
      fed: { A: [0, 58523, 117045, 181440, 258482], R: [0.14, 0.205, 0.26, 0.29, 0.33], K: [0, 3804, 10241, 15685, 26024], bpaMax: 16452, bpaMin: 14829, cea: 1501 },
      on: { A: [0, 53891, 107785, 150000, 220000], V: [0.0505, 0.0915, 0.1116, 0.1216, 0.1316], KP: [0, 2210, 4376, 5876, 8076], bpa: 12989, s2: 300, v1: [5818, 7446] },
      cpp: { rate: 0.0595, base: 0.0495, max: 4230.45, baseMax: 3519.45 },
      ei: { rate: 0.0163, max: 1123.07 },
    },
    2027: {
      fed: { A: [0, 60044, 120088, 186157, 265203], R: [0.14, 0.205, 0.26, 0.29, 0.33], K: [0, 3903, 10508, 16092, 26701], bpaMax: 16879, bpaMin: 15214, cea: 1540 },
      on: { A: [0, 55023, 110049, 150000, 220000], V: [0.0505, 0.0915, 0.1116, 0.1216, 0.1316], KP: [0, 2256, 4468, 5968, 8168], bpa: 13261, s2: 306, v1: [5940, 7603] },
      cpp: { rate: 0.0575, base: 0.0475, max: 4209.0, baseMax: 3477.0 },
      ei: { rate: 0.0164, max: 1161.12 },
    },
  };
  const CPP_EXEMPT_PER_PAY = 134.61;   // $3,500 / 26, third decimal dropped (T4127 table 6.1)

  const pad = (n) => String(n).padStart(2, "0");
  const toUTC = (s) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
  const fromUTC = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const DAY = 864e5;
  // round to the cent, halves up (CRA rule). toFixed(6) first clears float noise: 26.5 x 17.95 is 475.67499999... in
  // floating point, which a plain Math.round would wrongly take down to 475.67 instead of 475.68.
  const r2 = (x) => Math.round(Number((x * 100).toFixed(6))) / 100;

  // ------------------------------------------------------------------ pay periods
  // n = 0 is the period paid Fri Dec 18 2026 (Nov 23 - Dec 6); n = 1 is paid Jan 1 2027 (Dec 7 - Dec 20); negative go back
  function period(n) {
    n = n || 0;   // no -0
    const start = ANCHOR + n * PERIOD_DAYS * DAY;
    return { n, start: fromUTC(start), end: fromUTC(start + (PERIOD_DAYS - 1) * DAY), payday: fromUTC(start + PAYDAY_AFTER_START * DAY) };
  }
  // the period a work day belongs to
  const periodOfDay = (ymd) => period(Math.floor((toUTC(ymd) - ANCHOR) / (PERIOD_DAYS * DAY)));
  // the next cheque on or after this day (on payday itself, that day's cheque)
  const nextPayday = (ymd) => period(Math.ceil((toUTC(ymd) - ANCHOR - PAYDAY_AFTER_START * DAY) / (PERIOD_DAYS * DAY)));

  // ------------------------------------------------------------------ hours
  const mins = (t) => { if (!/^\d{2}:\d{2}$/.test(t || "")) return null; const [h, m] = t.split(":").map(Number); return h * 60 + m; };
  // minutes worked and paid for one shift; null when the shift has no times
  function shiftMinutes(sh) {
    const s = mins(sh.start), e = mins(sh.end);
    if (s == null || e == null) return null;
    const worked = (e <= s ? e + 1440 : e) - s;
    const unpaid = worked > BREAK_AFTER ? BREAK : 0;
    return { worked, unpaid, paid: worked - unpaid };
  }

  // ------------------------------------------------------------------ deductions (CRA T4127 option 1)
  const yearOf = (ymd) => Number(ymd.slice(0, 4));
  const params = (year) => YEARS[year] || YEARS[Math.max(...Object.keys(YEARS).map(Number).filter((y) => y <= year))] || YEARS[2026];
  const bracket = (A, xs) => { let i = 0; while (i + 1 < xs.length && A > xs[i + 1]) i++; return i; };

  function deductions(gross, payday, opt) {
    opt = opt || {};
    const Y = params(yearOf(payday));
    const I = gross;
    // CPP (none under 18) and EI, rounded to the cent
    const C = opt.under18 ? 0 : Math.max(0, r2(Math.min(Y.cpp.max, Y.cpp.rate * (I - CPP_EXEMPT_PER_PAY))));
    const EI = Math.max(0, r2(Math.min(Y.ei.max, Y.ei.rate * I)));
    let tax = 0, fedYear = 0, onYear = 0;
    if (!opt.taxExempt && I > 0) {
      const F5A = C * (0.01 / Y.cpp.rate);            // the enhanced CPP part is a deduction from income
      const A = Math.max(0, P * (I - F5A));            // annual taxable income
      const cppBase = Math.min(P * C * (Y.cpp.base / Y.cpp.rate), Y.cpp.baseMax);
      const eiYear = Math.min(P * EI, Y.ei.max);
      // federal
      const f = Y.fed, i = bracket(A, f.A);
      const NI = A;
      const bpaf = NI <= f.A[3] ? f.bpaMax : NI >= f.A[4] ? f.bpaMin : f.bpaMax - (NI - f.A[3]) * ((f.bpaMax - f.bpaMin) / (f.A[4] - f.A[3]));
      const K1 = 0.14 * bpaf, K2 = 0.14 * cppBase + 0.14 * eiYear, K4 = Math.min(0.14 * A, 0.14 * f.cea);
      fedYear = Math.max(0, f.R[i] * A - f.K[i] - K1 - K2 - K4);
      // Ontario
      const o = Y.on, j = bracket(A, o.A);
      const K1P = 0.0505 * o.bpa, K2P = 0.0505 * cppBase + 0.0505 * eiYear;
      const T4 = Math.max(0, o.V[j] * A - o.KP[j] - K1P - K2P);
      const V1 = T4 <= o.v1[0] ? 0 : 0.2 * (T4 - o.v1[0]) + (T4 > o.v1[1] ? 0.36 * (T4 - o.v1[1]) : 0);
      const V2 = A <= 20000 ? 0 : A <= 36000 ? Math.min(300, 0.06 * (A - 20000)) : A <= 48000 ? Math.min(450, 300 + 0.06 * (A - 36000))
        : A <= 72000 ? Math.min(600, 450 + 0.25 * (A - 48000)) : A <= 200000 ? Math.min(750, 600 + 0.25 * (A - 72000)) : Math.min(900, 750 + 0.25 * (A - 200000));
      const S = Math.max(0, Math.min(T4 + V1, 2 * o.s2 - (T4 + V1)));
      onYear = Math.max(0, T4 + V1 - S + V2);
      tax = r2((fedYear + onYear) / P);
    }
    return { cpp: C, ei: EI, tax, federal: r2(fedYear / P), ontario: r2(onYear / P), net: r2(I - C - EI - tax), year: yearOf(payday), knownYear: !!YEARS[yearOf(payday)] };
  }

  // ------------------------------------------------------------------ one cheque
  // shifts: [{ date, start, end, ... }] for one person and one job; opt: { rate, under18, taxExempt }
  function paycheque(shifts, per, opt) {
    opt = opt || {};
    const rate = Number(opt.rate) || 0;
    const rows = [], noTimes = [];
    let paid = 0;
    for (const sh of shifts) {
      if (sh.date < per.start || sh.date > per.end) continue;
      const m = shiftMinutes(sh);
      if (!m) { noTimes.push(sh); continue; }
      rows.push(Object.assign({}, sh, m));
      paid += m.paid;
    }
    rows.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    const hours = paid / 60;
    const gross = Math.round(paid * Math.round(rate * 100) / 60) / 100;   // whole cents: minutes x cents an hour / 60
    return Object.assign({ period: per, rows, noTimes, hours, rate, gross }, deductions(gross, per.payday, opt));
  }

  const api = { period, periodOfDay, nextPayday, shiftMinutes, deductions, paycheque, YEARS };
  if (typeof module === "object" && module.exports) module.exports = api; else root.SM_PAY = api;
})(typeof window !== "undefined" ? window : globalThis);
