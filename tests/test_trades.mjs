// Runs supabase/01_setup.sql + 02_trades.sql on PGlite and checks every rule of shift trading, acting as each phone the
// way Supabase does (role "authenticated" + the user's id).   node tests/test_trades.mjs
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "..");
const nm = [path.join(ROOT, "node_modules"), path.resolve(ROOT, "..", "CG Budgeting", "node_modules")].find((d) => fs.existsSync(path.join(d, "@electric-sql", "pglite")));
if (!nm) { console.log("PGlite not found. Run: npm i -D @electric-sql/pglite"); process.exit(1); }
const pkg = JSON.parse(fs.readFileSync(path.join(nm, "@electric-sql", "pglite", "package.json"), "utf8"));
const entry = (pkg.exports && pkg.exports["."] && (pkg.exports["."].import?.default || pkg.exports["."].import || pkg.exports["."].default)) || pkg.module || pkg.main;
const { PGlite } = await import(pathToFileURL(path.join(nm, "@electric-sql", "pglite", typeof entry === "string" ? entry : "dist/index.js")).href);

let ok = 0, bad = 0;
const check = (label, cond, extra) => { cond ? (ok++, console.log("  PASS", label)) : (bad++, console.log("  FAIL", label, extra === undefined ? "" : JSON.stringify(extra))); };
const db = new PGlite();
await db.exec(fs.readFileSync(path.join(HERE, "supabase_stubs.sql"), "utf8"));
const sqlFile = (f) => fs.readFileSync(path.join(ROOT, "supabase", f), "utf8");

async function as(uid, q, params = []) {
  try {
    return await db.transaction(async (tx) => {
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [uid || ""]);
      await tx.exec(`set local role ${uid ? "authenticated" : "anon"}`);
      const r = await tx.query(q, params);
      return { ok: true, rows: r.rows, affected: r.affectedRows };
    });
  } catch (e) { return { ok: false, error: e.message }; }
}
const one = async (uid, q, params) => { const r = await as(uid, q, params); return r.ok ? r.rows[0] : r; };
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

console.log("setup");
try { for (let i = 0; i < 2; i++) { await db.exec(sqlFile("01_setup.sql")); await db.exec(sqlFile("02_trades.sql")); } check("01 + 02 run, and run again safely", true); }
catch (e) { check("setup runs: " + e.message, false); process.exit(1); }

// a group: James (A), Sam (B), Jo (C) each on their own phone; Zed is in another group; Nemo joined but hasn't picked a name
const U = { A: "11111111-1111-4111-8111-111111111111", B: "22222222-2222-4222-8222-222222222222", C: "33333333-3333-4333-8333-333333333333",
  Z: "44444444-4444-4444-8444-444444444444", N: "55555555-5555-4555-8555-555555555555" };
const G = (await one(U.A, "select * from public.create_group('Crew')"));
for (const u of [U.B, U.C, U.N]) await as(u, "select public.join_group($1)", [G.code]);
const ppl = (await as(U.A, "insert into public.people (group_id, name, color) values ($1,'James',0),($1,'Sam',1),($1,'Jo',2) returning id, name", [G.id])).rows;
const P = Object.fromEntries(ppl.map((p) => [p.name, p.id]));
for (const [u, n] of [[U.A, "James"], [U.B, "Sam"], [U.C, "Jo"]]) await as(u, "update public.group_members set person_id = $1 where group_id = $2 and user_id = $3", [P[n], G.id, u]);
const G2 = await one(U.Z, "select * from public.create_group('Other')");
const zed = (await one(U.Z, "insert into public.people (group_id, name) values ($1,'Zed') returning id", [G2.id])).id;
await as(U.Z, "update public.group_members set person_id = $1 where group_id = $2", [zed, G2.id]);
const zedShift = (await one(U.Z, "insert into public.shifts (group_id, person_id, day, start_t, end_t) values ($1,$2,$3,'09:00','17:00') returning id", [G2.id, zed, day(3)])).id;

async function shift(person, d, s = "", e = "") {
  return (await one(U.A, "insert into public.shifts (group_id, person_id, day, start_t, end_t) values ($1,$2,$3,$4,$5) returning id", [G.id, person, d, s, e])).id;
}
const owner = async (id) => (await one(U.A, "select p.name from public.shifts s join public.people p on p.id = s.person_id where s.id = $1", [id]))?.name;
const tradeRow = async (id) => one(U.A, "select * from public.trades where id = $1", [id]);
const create = (u, kind, s, o = null, note = "") => one(u, "select * from public.trade_create($1,$2,$3,$4)", [kind, s, o, note]);
const take = (u, t) => one(u, "select * from public.trade_take($1)", [t]);
const answer = (u, t, yes) => one(u, "select * from public.trade_answer($1,$2)", [t, yes]);
const cancel = (u, t) => one(u, "select * from public.trade_cancel($1)", [t]);
const err = (r) => (r && r.ok === false ? r.error : "");

console.log("up for grabs");
const a1 = await shift(P.James, day(2), "09:00", "17:00");
let t = await create(U.A, "giveaway", a1, null, "  dentist  ");
check("James puts his shift up for grabs", t.status === "open" && t.kind === "giveaway" && t.from_person === P.James && t.to_person === null, t);
check("the note is kept, trimmed", t.note === "dentist");
check("...and it remembers the shift's day and hours", t.s_day && t.s_start === "09:00" && t.s_end === "17:00");
check("putting it up twice is refused", /already up for grabs/.test(err(await create(U.A, "giveaway", a1))));
check("Sam can't put James's shift up for grabs", /only offer your own/.test(err(await create(U.B, "giveaway", a1))));
check("James can't take his own shift", /your own shift/.test(err(await take(U.A, t.id))));
check("a phone that hasn't picked a name can't take it", /Pick who you are/.test(err(await take(U.N, t.id))));
check("someone from another group can't see it", (await as(U.Z, "select * from public.trades")).rows.length === 0);
check("...or take it", /gone/.test(err(await take(U.Z, t.id))));
const b1 = await shift(P.Sam, day(2), "12:00", "20:00");
check("Sam can't take it: he'd be double-booked", /already work then/.test(err(await take(U.B, t.id))));
check("...and it stays up for grabs", (await tradeRow(t.id)).status === "open");
let r = await take(U.C, t.id);
check("Jo takes it", r.status === "done" && r.closed_by === P.Jo, r);
check("...and the shift is now Jo's on the calendar", (await owner(a1)) === "Jo");
r = await take(U.B, t.id);
check("someone taking it after Jo just sees it's done (no second winner)", r.status === "done" && r.closed_by === P.Jo && (await owner(a1)) === "Jo", r);
check("phones can't write trades directly", !(await as(U.B, "update public.trades set status = 'open' where id = $1", [t.id])).ok &&
  !(await as(U.B, "insert into public.trades (group_id, kind, from_person, s_day) values ($1,'giveaway',$2,$3)", [G.id, P.Sam, day(2)])).ok);

console.log("asking for someone's shift");
const a2 = await shift(P.James, day(4), "10:00", "18:00");
t = await create(U.B, "pickup", a2, null, "need hours");
check("Sam asks James for his shift", t.status === "open" && t.kind === "pickup" && t.from_person === P.Sam && t.to_person === P.James, t);
check("asking twice is refused", /already asked/.test(err(await create(U.B, "pickup", a2))));
check("James can't ask for his own shift", /already your shift/.test(err(await create(U.A, "pickup", a2))));
check("Jo can't answer a request meant for James", /Only James can answer/.test(err(await answer(U.C, t.id, true))));
check("Sam can't approve his own request", /Only James can answer/.test(err(await answer(U.B, t.id, true))));
check("Up-for-grabs can't be 'answered'", /taken, not answered/.test(err(await answer(U.A, (await create(U.A, "giveaway", a2)).id, true))));
r = await answer(U.A, t.id, true);
check("James says yes", r.status === "done" && r.closed_by === P.James, r);
check("...the shift is Sam's now", (await owner(a2)) === "Sam");
const gv = (await as(U.A, "select * from public.trades where shift_id = $1 and kind = 'giveaway'", [a2])).rows[0];
check("...and James's up-for-grabs post for that same shift closed itself", gv.status === "expired" && /someone else/.test(gv.reason), gv);
check("...so nobody can take it from Sam now", (await take(U.C, gv.id)).status === "expired" && (await owner(a2)) === "Sam");
const a3 = await shift(P.James, day(5), "10:00", "18:00");
t = await create(U.C, "pickup", a3);
r = await answer(U.A, t.id, false);
check("James says no to Jo", r.status === "declined" && (await owner(a3)) === "James", r);
check("answering again changes nothing", (await answer(U.A, t.id, true)).status === "declined" && (await owner(a3)) === "James");
const c5 = await shift(P.Jo, day(5), "07:00", "11:00");
check("asking for a shift you'd be double-booked on is refused up front", /already work then/.test(err(await create(U.C, "pickup", a3))));
await as(U.A, "delete from public.shifts where id = $1", [c5]);

console.log("swaps");
const a6 = await shift(P.James, day(6), "09:00", "17:00"), b7 = await shift(P.Sam, day(7), "12:00", "20:00");
t = await create(U.A, "swap", a6, b7, "concert");
check("James offers his shift for Sam's", t.status === "open" && t.to_person === P.Sam && t.other_shift_id === b7 && t.o_start === "12:00", t);
check("swapping with your own shift is refused", /someone else/.test(err(await create(U.A, "swap", a6, a3))));
check("offering someone else's shift is refused", /only offer your own/.test(err(await create(U.C, "swap", a6, b7))));
check("swapping with another group's shift is refused", /Pick the shift you want/.test(err(await create(U.A, "swap", a6, zedShift))));
check("Jo can't accept a swap meant for Sam", /Only Sam/.test(err(await answer(U.C, t.id, true))));
r = await answer(U.B, t.id, true);
check("Sam accepts", r.status === "done", r);
check("...James's shift is Sam's and Sam's is James's", (await owner(a6)) === "Sam" && (await owner(b7)) === "James");
// a swap that would double-book the person who asked
const a8 = await shift(P.James, day(8), "09:00", "13:00"), a8b = await shift(P.James, day(9), "09:00", "17:00"), b9 = await shift(P.Sam, day(9), "12:00", "20:00");
check("James can't ask for a swap that clashes with his own day", /already work then/.test(err(await create(U.A, "swap", a8, b9))));
check("...but giving that same day's shift in return is fine", (await create(U.A, "swap", a8b, b9)).status === "open");
const b8 = await shift(P.Sam, day(8), "10:00", "11:00");
const sw = await create(U.A, "swap", a8, (await shift(P.Sam, day(10), "09:00", "12:00")));
check("Sam can't accept a swap that double-books him", /You already work then/.test(err(await answer(U.B, sw.id, true))));
check("...the swap stays open and nothing moved", (await tradeRow(sw.id)).status === "open" && (await owner(a8)) === "James");
await as(U.A, "delete from public.shifts where id = $1", [b8]);
check("once he's free, he can accept", (await answer(U.B, sw.id, true)).status === "done" && (await owner(a8)) === "Sam");

console.log("shifts that change underneath a trade");
const a11 = await shift(P.James, day(11), "09:00", "17:00");
t = await create(U.A, "giveaway", a11);
await as(U.B, "update public.shifts set start_t = '10:00' where id = $1", [a11]);
r = await tradeRow(t.id);
check("editing the shift's hours closes its open trade, with a reason", r.status === "expired" && /changed/.test(r.reason), r);
check("...so nobody takes a shift that's not what was posted", (await take(U.C, t.id)).status === "expired" && (await owner(a11)) === "James");
t = await create(U.A, "giveaway", a11);
await as(U.A, "update public.shifts set note = 'till' where id = $1", [a11]);
check("changing just the note keeps it open", (await tradeRow(t.id)).status === "open");
await as(U.A, "delete from public.shifts where id = $1", [a11]);
r = await tradeRow(t.id);
check("deleting the shift closes it too", r.status === "expired" && /deleted/.test(r.reason) && r.shift_id === null, r);
check("...and it still remembers which day it was", !!r.s_day);
const a12 = await shift(P.James, day(12), "09:00", "17:00");
const g12 = await create(U.A, "giveaway", a12), p12 = await create(U.B, "pickup", a12), s12 = await create(U.C, "swap", (await shift(P.Jo, day(13), "09:00", "17:00")), a12);
check("three open trades on one shift", [g12, p12, s12].every((x) => x.status === "open"), [g12, p12, s12]);
r = await take(U.C, g12.id);
check("the first one to finish wins (Jo takes it)...", r.status === "done" && (await owner(a12)) === "Jo");
check("...and the other two close themselves", (await tradeRow(p12.id)).status === "expired" && (await tradeRow(s12.id)).status === "expired");
check("James can't then say yes to Sam's request (it's not his shift any more)", (await answer(U.A, p12.id, true)).status === "expired" && (await owner(a12)) === "Jo");

console.log("cancelling");
const a14 = await shift(P.James, day(14), "09:00", "17:00");
t = await create(U.A, "giveaway", a14);
check("only the person who posted it can cancel it", /Only James can cancel/.test(err(await cancel(U.B, t.id))));
check("James cancels it", (await cancel(U.A, t.id)).status === "cancelled");
check("a cancelled post can't be taken", (await take(U.C, t.id)).status === "cancelled" && (await owner(a14)) === "James");
t = await create(U.B, "pickup", a14);
check("Sam can take back his own request", (await cancel(U.B, t.id)).status === "cancelled");

console.log("edges");
const old = await shift(P.James, day(-3), "09:00", "17:00");
check("a shift from last week can't be traded", /already over/.test(err(await create(U.A, "giveaway", old))));
const night = await shift(P.James, day(15), "22:00", "06:00");
await shift(P.Sam, day(16), "04:00", "10:00");
check("an overnight shift (10 PM–6 AM) clashes with one starting 4 AM the next day", /already work then/.test(err(await create(U.B, "pickup", night))));
const notimes = await shift(P.James, day(17));
await shift(P.Jo, day(17), "09:00", "17:00");
check("a shift with no hours can't go to someone already working that day", /already work then/.test(err(await create(U.C, "pickup", notimes))));
check("Sam (free that day) can ask for it", (await create(U.B, "pickup", notimes)).status === "open");
check("Nemo (no name picked) can't make trades", /Pick who you are/.test(err(await create(U.N, "pickup", notimes))));
check("signed-out phones can't do anything", !(await as(null, "select public.trade_create('giveaway', $1)", [notimes])).ok && !(await as(null, "select * from public.trades")).ok);
check("the helper functions aren't callable by phones", !(await as(U.A, "select public.my_person($1)", [G.id])).ok && !(await as(U.A, "select public.shift_clash($1, current_date, '', '', null)", [P.Sam])).ok);
await as(U.A, "delete from public.people where id = $1", [P.Jo]);
check("removing a person removes their trades with them", (await as(U.A, "select * from public.trades where from_person = $1 or to_person = $1", [P.Jo])).rows.length === 0);

console.log(`\n${ok} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
