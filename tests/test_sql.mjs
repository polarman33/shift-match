// Runs supabase/01_setup.sql on PGlite (Postgres in WebAssembly) and checks the group rules, acting as a signed-in phone
// exactly like Supabase does (role "authenticated" + the user's id).   node tests/test_sql.mjs
// PGlite comes from CG BUDGETING's node_modules (or this folder's, after `npm i -D @electric-sql/pglite`).
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "..");
const candidates = [path.join(ROOT, "node_modules"), path.resolve(ROOT, "..", "CG Budgeting", "node_modules")];
const nm = candidates.find((d) => fs.existsSync(path.join(d, "@electric-sql", "pglite")));
if (!nm) { console.log("PGlite not found. Run: npm i -D @electric-sql/pglite"); process.exit(1); }
const pkg = JSON.parse(fs.readFileSync(path.join(nm, "@electric-sql", "pglite", "package.json"), "utf8"));
const entry = (pkg.exports && pkg.exports["."] && (pkg.exports["."].import?.default || pkg.exports["."].import || pkg.exports["."].default)) || pkg.module || pkg.main;
const { PGlite } = await import(pathToFileURL(path.join(nm, "@electric-sql", "pglite", typeof entry === "string" ? entry : "dist/index.js")).href);

let ok = 0, bad = 0;
const check = (label, cond, extra) => { cond ? (ok++, console.log("  PASS", label)) : (bad++, console.log("  FAIL", label, extra === undefined ? "" : JSON.stringify(extra))); };
const db = new PGlite();
await db.exec(fs.readFileSync(path.join(HERE, "supabase_stubs.sql"), "utf8"));
const setup = fs.readFileSync(path.join(ROOT, "supabase", "01_setup.sql"), "utf8");
const U = { james: "11111111-1111-4111-8111-111111111111", sam: "22222222-2222-4222-8222-222222222222", stranger: "33333333-3333-4333-8333-333333333333" };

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

console.log("setup");
try { await db.exec(setup); await db.exec(setup); check("01_setup.sql runs, and runs again safely", true); }
catch (e) { check("01_setup.sql runs: " + e.message, false); process.exit(1); }

console.log("groups");
let r = await as(U.james, "select * from public.create_group('  The Crew ')");
check("James starts a group", r.ok && r.rows[0].name === "The Crew", r);
const G = r.rows[0], code = G.code;
check("the code is 6 easy letters", /^[A-HJ-NP-Z2-9]{6}$/.test(code), code);
check("an empty name is refused", !(await as(U.james, "select public.create_group('  ')")).ok);
check("signed-out can't start a group", !(await as(null, "select public.create_group('x')")).ok);
check("Sam can't see the group before joining", (await as(U.sam, "select * from public.groups")).rows.length === 0);
check("a wrong code is refused nicely", /No group has that code/.test((await as(U.sam, "select public.join_group('ZZZZZZ')")).error || ""));
r = await as(U.sam, "select * from public.join_group($1)", [" " + code.toLowerCase().slice(0, 3) + "-" + code.toLowerCase().slice(3) + " "]);
check("Sam joins with the code typed loosely (lowercase, spaces, dash)", r.ok && r.rows[0].id === G.id, r);
check("joining twice is fine", (await as(U.sam, "select public.join_group($1)", [code])).ok);
check("nobody can add a membership by hand", !(await as(U.stranger, "insert into public.group_members (group_id, user_id) values ($1, $2)", [G.id, U.stranger])).ok);
check("nobody can change a group's code", !(await as(U.sam, "update public.groups set code = 'AAAAAA' where id = $1", [G.id])).ok);
r = await as(U.sam, "update public.groups set name = 'Crew' where id = $1", [G.id]);
check("a member can rename the group", r.ok && r.affected === 1, r);
check("anyone signed out sees nothing", !(await as(null, "select * from public.groups")).ok || (await as(null, "select * from public.groups")).rows.length === 0);

console.log("people and shifts");
r = await as(U.james, "insert into public.people (group_id, name, color) values ($1, 'James', 0), ($1, 'Sam', 1) returning id, name", [G.id]);
check("James adds people", r.ok && r.rows.length === 2, r);
const P = Object.fromEntries(r.rows.map((x) => [x.name, x.id]));
check("the same name twice is refused", !(await as(U.sam, "insert into public.people (group_id, name) values ($1, ' james ')", [G.id])).ok);
r = await as(U.sam, "insert into public.shifts (group_id, person_id, day, start_t, end_t) values ($1, $2, '2026-11-27', '09:00', '17:00'), ($1, $3, '2026-11-27', '12:00', '20:00') returning *", [G.id, P.James, P.Sam]);
check("Sam adds shifts", r.ok && r.rows.length === 2, r);
check("updated_by is whoever saved it", r.ok && r.rows[0].updated_by === U.sam);
check("James sees Sam's shifts", (await as(U.james, "select * from public.shifts")).rows.length === 2);
check("a stranger sees no people or shifts", (await as(U.stranger, "select * from public.shifts")).rows.length === 0 && (await as(U.stranger, "select * from public.people")).rows.length === 0);
check("a stranger can't add a shift to the group", !(await as(U.stranger, "insert into public.shifts (group_id, person_id, day) values ($1, $2, '2026-11-28')", [G.id, P.Sam])).ok);
check("a stranger can't delete the group's shifts", (await as(U.stranger, "delete from public.shifts")).affected === 0);
check("a shift with only a start time is refused", !(await as(U.sam, "insert into public.shifts (group_id, person_id, day, start_t) values ($1, $2, '2026-11-28', '09:00')", [G.id, P.Sam])).ok);
check("a bad time is refused", !(await as(U.sam, "insert into public.shifts (group_id, person_id, day, start_t, end_t) values ($1, $2, '2026-11-28', '25:00', '26:00')", [G.id, P.Sam])).ok);
check("a shift with no times is fine", (await as(U.sam, "insert into public.shifts (group_id, person_id, day) values ($1, $2, '2026-11-29')", [G.id, P.Sam])).ok);

// a second group, so cross-group mix-ups can be tried
r = await as(U.stranger, "select * from public.create_group('Other')");
const G2 = r.rows[0];
r = await as(U.stranger, "insert into public.people (group_id, name) values ($1, 'Zed') returning id", [G2.id]);
const zed = r.rows[0].id;
check("a shift can't point at a person from another group", !(await as(U.stranger, "insert into public.shifts (group_id, person_id, day) values ($1, $2, '2026-11-28')", [G2.id, P.Sam])).ok);
check("...or be put in my group for their person", !(await as(U.sam, "insert into public.shifts (group_id, person_id, day) values ($1, $2, '2026-11-28')", [G.id, zed])).ok);

console.log("who am I");
r = await as(U.sam, "update public.group_members set person_id = $1 where group_id = $2 and user_id = $3", [P.Sam, G.id, U.sam]);
check("Sam says which person they are", r.ok && r.affected === 1, r);
check("Sam can't change James's membership", (await as(U.sam, "update public.group_members set person_id = $1 where user_id = $2", [P.Sam, U.james])).affected === 0);
check("Sam can't pick a person from another group", !(await as(U.sam, "update public.group_members set person_id = $1 where group_id = $2 and user_id = $3", [zed, G.id, U.sam])).ok);
check("Sam can't move their membership to another group", !(await as(U.sam, "update public.group_members set group_id = $1 where user_id = $2", [G2.id, U.sam])).ok);
check("members see each other", (await as(U.james, "select * from public.group_members where group_id = $1", [G.id])).rows.length === 2);

console.log("removing");
r = await as(U.james, "delete from public.people where id = $1", [P.Sam]);
check("removing Sam (the person) works", r.ok && r.affected === 1, r);
check("...takes their shifts with them", (await as(U.james, "select * from public.shifts where person_id = $1", [P.Sam])).rows.length === 0);
check("...and Sam's phone just forgets who it is", (await as(U.sam, "select person_id from public.group_members where group_id = $1 and user_id = $2", [G.id, U.sam])).rows[0]?.person_id === null);
r = await as(U.sam, "delete from public.group_members where group_id = $1 and user_id = $2", [G.id, U.sam]);
check("Sam leaves the group", r.ok && r.affected === 1, r);
check("...and can't see it any more", (await as(U.sam, "select * from public.shifts")).rows.length === 0);
check("nobody can delete a whole group", !(await as(U.james, "delete from public.groups where id = $1", [G.id])).ok || (await as(U.james, "select * from public.groups where id = $1", [G.id])).rows.length === 1);

console.log("picture reads allowance");
r = await as(U.sam, "select public.read_quota_take() as q");
check("not in any group: no reads", r.ok && r.rows[0].q.ok === false, r);
let last;
for (let i = 0; i < 40; i++) last = (await as(U.james, "select public.read_quota_take() as q")).rows[0].q;
check("40 reads a day are fine", last.ok === true && last.used === 40, last);
last = (await as(U.james, "select public.read_quota_take() as q")).rows[0].q;
check("the 41st is refused with a reason", last.ok === false && last.limit_reached === true, last);
check("nobody can read the allowance table directly", !(await as(U.james, "select * from public.read_quota")).ok);
check("signed out can't use the allowance", !(await as(null, "select public.read_quota_take()")).ok);

console.log(`\n${ok} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
