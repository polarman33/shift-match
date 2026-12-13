// Runs supabase/01 + 02 + 03 on PGlite and checks the second-job rules (Best Buy shifts).   node tests/test_job2.mjs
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
try { for (let i = 0; i < 2; i++) { for (const f of ["01_setup.sql", "02_trades.sql", "03_other_job.sql"]) await db.exec(sqlFile(f)); } check("01 + 02 + 03 run, and run again safely", true); }
catch (e) { check("setup runs: " + e.message, false); process.exit(1); }

const U = { A: "11111111-1111-4111-8111-111111111111", B: "22222222-2222-4222-8222-222222222222" };
const G = await one(U.A, "select * from public.create_group('Tims')");
await as(U.B, "select public.join_group($1)", [G.code]);
const ppl = (await as(U.A, "insert into public.people (group_id, name, color) values ($1,'James',0),($1,'Omar',1) returning id, name", [G.id])).rows;
const P = Object.fromEntries(ppl.map((p) => [p.name, p.id]));
await as(U.A, "update public.group_members set person_id = $1 where group_id = $2 and user_id = $3", [P.James, G.id, U.A]);
await as(U.B, "update public.group_members set person_id = $1 where group_id = $2 and user_id = $3", [P.Omar, G.id, U.B]);
const shift = async (pid, d, s, e, j2 = false) => (await one(U.A, "insert into public.shifts (group_id, person_id, day, start_t, end_t, job2) values ($1,$2,$3,$4,$5,$6) returning id", [G.id, pid, d, s, e, j2])).id;
const err = (r) => (r && r.ok === false ? r.error : "");
const create = (u, kind, s, o = null) => one(u, "select * from public.trade_create($1,$2,$3,$4)", [kind, s, o, ""]);

console.log("other job");
check("a phone in the group can name Omar's other job", (await as(U.B, "update public.people set job2 = 'Best Buy' where id = $1", [P.Omar])).ok);
check("other job names are 30 letters at most", !(await as(U.B, "update public.people set job2 = $2 where id = $1", [P.Omar, "x".repeat(31)])).ok);
check("new shifts are at the group's job unless marked", (await one(U.A, "select job2 from public.shifts where id = $1", [await shift(P.James, day(9), "09:00", "17:00")])).job2 === false);
const bb = await shift(P.Omar, day(3), "10:00", "18:00", true);
check("Omar's Best Buy shift is saved as other-job", (await one(U.B, "select job2 from public.shifts where id = $1", [bb])).job2 === true);
check("he can't put a Best Buy shift up for grabs", /another job/.test(err(await create(U.B, "giveaway", bb))));
check("James can't ask for it", /another job/.test(err(await create(U.A, "pickup", bb))));
const j1 = await shift(P.James, day(4), "09:00", "17:00");
check("...or swap for it", /another job/.test(err(await create(U.A, "swap", j1, bb))));
const j2 = await shift(P.James, day(3), "12:00", "20:00");
const t = await create(U.A, "giveaway", j2);
check("James's Tims shift can still go up for grabs", t.status === "open", t);
check("Omar can't take it: he's at Best Buy then", /already work then/.test(err(await one(U.B, "select * from public.trade_take($1)", [t.id]))));
const o1 = await shift(P.Omar, day(5), "09:00", "17:00");
const t2 = await create(U.B, "giveaway", o1);
await as(U.B, "update public.shifts set job2 = true where id = $1", [o1]);
check("moving a shift to the other job closes its open trade", (await one(U.A, "select status from public.trades where id = $1", [t2.id])).status === "expired");

console.log(`\n${ok} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
