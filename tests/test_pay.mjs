// Checks the pay estimate (docs/pay.js): pay periods, unpaid breaks, and CPP / EI / income tax against sums worked out
// by hand from the CRA's T4127 formulas.   node tests/test_pay.mjs
import { createRequire } from "module";
const PAY = createRequire(import.meta.url)("../docs/pay.js");
let ok = 0, bad = 0;
const check = (label, cond, extra) => { cond ? (ok++, console.log("  PASS", label)) : (bad++, console.log("  FAIL", label, extra === undefined ? "" : JSON.stringify(extra))); };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log("pay periods");
check("Fri Dec 18 2026 pays Mon Nov 23 - Sun Dec 6", eq(PAY.period(0), { n: 0, start: "2026-11-23", end: "2026-12-06", payday: "2026-12-18" }), PAY.period(0));
check("next one: Fri Jan 1 2027 pays Dec 7 - Dec 20", eq(PAY.period(1), { n: 1, start: "2026-12-07", end: "2026-12-20", payday: "2027-01-01" }), PAY.period(1));
check("the one before: Fri Dec 4 pays Nov 9 - Nov 22", eq(PAY.period(-1), { n: -1, start: "2026-11-09", end: "2026-11-22", payday: "2026-12-04" }));
check("on Sat Dec 12 the next pay is Dec 18", PAY.nextPayday("2026-12-12").payday === "2026-12-18");
check("on payday itself it's that day's pay", PAY.nextPayday("2026-12-18").payday === "2026-12-18");
check("the day after payday it's the next one", PAY.nextPayday("2026-12-19").payday === "2027-01-01");
check("Sun Dec 6 is in the Dec 18 pay", PAY.periodOfDay("2026-12-06").payday === "2026-12-18");
check("Mon Dec 7 is in the Jan 1 pay", PAY.periodOfDay("2026-12-07").payday === "2027-01-01");
check("Sun Dec 20 is in the Jan 1 pay", PAY.periodOfDay("2026-12-20").payday === "2027-01-01");
check("every period ends 12 days before its payday", [-3, 0, 1, 9].every((n) => (Date.parse(PAY.period(n).payday) - Date.parse(PAY.period(n).end)) / 864e5 === 12));
check("every payday is a Friday, 14 days apart", [-5, -1, 0, 1, 7, 30].every((n) => new Date(PAY.period(n).payday + "T12:00:00Z").getUTCDay() === 5));

console.log("hours");
const m = (s, e) => PAY.shiftMinutes({ start: s, end: e });
check("9 to 5 (8 hrs) pays 7.5 hrs", m("09:00", "17:00").paid === 450 && m("09:00", "17:00").unpaid === 30);
check("exactly 5 hrs has no unpaid break", m("16:00", "21:00").paid === 300);
check("5 hrs 15 min loses 30 min", m("16:00", "21:15").paid === 285);
check("an overnight shift (10 PM to 6 AM) is 8 hrs, pays 7.5", m("22:00", "06:00").worked === 480 && m("22:00", "06:00").paid === 450);
check("a shift with no times isn't counted", PAY.shiftMinutes({ start: "", end: "" }) === null);

console.log("deductions, 2026 (worked by hand from T4127)");
// $1,000: CPP .0595 x (1000 - 134.61) = 51.49; EI .0163 x 1000 = 16.30
// A = 26 x (1000 - 51.49 x .01/.0595) = 25,775.00
// federal: .14A - .14(16,452) - .14(26 x 51.49 x .0495/.0595) - .14(26 x 16.30) - .14(1,501) = 879.82 a year -> 33.84
// Ontario: .0505A - .0505(12,989) - .0505(1,113.75 + 423.80) = 568.05; reduction 2(300) - 568.05 = 31.95; health premium .06(5,775) capped 300
//          -> 836.10 a year -> 32.16;  tax 66.00
let d = PAY.deductions(1000, "2026-12-18");
check("$1,000: CPP 51.49", d.cpp === 51.49, d);
check("$1,000: EI 16.30", d.ei === 16.3, d);
check("$1,000: federal tax 33.84, Ontario 32.16, total 66.00", d.federal === 33.84 && d.ontario === 32.16 && d.tax === 66, d);
check("$1,000: take-home 866.21", d.net === 866.21, d);
// $700: A = 18,053; federal credits wipe the federal tax; Ontario 204.0 is fully cancelled by the Ontario tax reduction
d = PAY.deductions(700, "2026-12-18");
check("$700: CPP 33.64, EI 11.41, no income tax", d.cpp === 33.64 && d.ei === 11.41 && d.tax === 0, d);
check("$700: take-home 654.95", d.net === 654.95, d);
d = PAY.deductions(700, "2026-12-18", { under18: true });
check("under 18: no CPP", d.cpp === 0 && d.ei === 11.41 && d.net === 688.59, d);
d = PAY.deductions(1000, "2026-12-18", { taxExempt: true });
check("TD1 exempt: no income tax, CPP and EI still taken", d.tax === 0 && d.cpp === 51.49 && d.ei === 16.3, d);
d = PAY.deductions(100, "2026-12-18");
check("$100: CPP can't go below 0 under the exemption", d.cpp === 0 && d.ei === 1.63 && d.net === 98.37, d);
d = PAY.deductions(0, "2026-12-18");
check("no pay, no deductions", d.cpp === 0 && d.ei === 0 && d.tax === 0 && d.net === 0, d);
d = PAY.deductions(1000, "2027-01-01");
check("a Jan 1 2027 pay uses 2027's numbers (CPP 5.75%, EI 1.64%)", d.year === 2027 && d.cpp === 49.76 && d.ei === 16.4, d);

console.log("a whole cheque");
const shifts = [
  { id: "a", date: "2026-11-22", start: "09:00", end: "17:00" },   // before the period
  { id: "b", date: "2026-11-23", start: "09:00", end: "17:00" },   // 7.5
  { id: "c", date: "2026-11-25", start: "16:00", end: "21:00" },   // 5
  { id: "d", date: "2026-11-28", start: "22:00", end: "06:00" },   // 7.5 (overnight)
  { id: "e", date: "2026-12-01", start: "", end: "" },             // no times
  { id: "f", date: "2026-12-06", start: "06:00", end: "14:30" },   // 8.5 - .5 = 8
  { id: "g", date: "2026-12-07", start: "09:00", end: "17:00" },   // next period
];
const c = PAY.paycheque(shifts, PAY.period(0), { rate: 17.95 });
check("only that period's shifts with times count", eq(c.rows.map((r) => r.id), ["b", "c", "d", "f"]), c.rows.map((r) => r.id));
check("28 hours paid", c.hours === 28, c.hours);
check("28 x $17.95 = $502.60", c.gross === 502.6, c.gross);
check("the shift with no times is reported", c.noTimes.length === 1 && c.noTimes[0].id === "e");
check("take-home = pay - CPP - EI - tax", Math.abs(c.net - (c.gross - c.cpp - c.ei - c.tax)) < 0.001, c);
check("$502.60: CPP 21.90, EI 8.19", c.cpp === 21.9 && c.ei === 8.19, c);

console.log("rounding to the cent");
const half2 = PAY.paycheque([{ date: "2026-12-08", start: "09:00", end: "12:30" }, { date: "2026-12-09", start: "09:00", end: "17:00" }, { date: "2026-12-10", start: "09:00", end: "17:00" }, { date: "2026-12-11", start: "08:30", end: "17:00" }], PAY.period(1), { rate: 17.95 });
check("3.5 + 7.5 + 7.5 + 8 = 26.5 hrs x $17.95 = $475.675 rounds up to $475.68 (not down by float error)", half2.hours === 26.5 && half2.gross === 475.68, half2.gross);
check("$475.68 on Jan 1 2027: CPP 0.0575 x 341.07 = 19.61", half2.cpp === 19.61, half2.cpp);
d = PAY.deductions(234.61, "2026-12-18");
check("CPP on exactly $100 over the exemption: $5.95", d.cpp === 5.95, d);
d = PAY.deductions(100.5, "2026-12-18");
check("EI on $100.50: 1.63815 rounds to 1.64", d.ei === 1.64, d);

console.log(`\n${ok} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
