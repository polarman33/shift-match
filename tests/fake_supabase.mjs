// A stand-in for Supabase, for trying SHIFT MATCH on this PC: a real Postgres (PGlite) running the real
// supabase/01_setup.sql + 02_trades.sql + 03_other_job.sql, behind a small copy of Supabase's sign-in and REST API (only the parts the app
// uses), and a fake picture reader. Each browser profile/tab origin signs in as a new phone, exactly like the real thing.
//   node tests/fake_supabase.mjs [port]      then open http://127.0.0.1:<port>/  (and http://localhost:<port>/ as a 2nd phone)
import http from "http";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath, pathToFileURL } from "url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, ".."), DOCS = path.join(ROOT, "docs");
const PORT = +(process.argv[2] || 5631);
const nm = [path.join(ROOT, "node_modules"), path.resolve(ROOT, "..", "CG Budgeting", "node_modules")].find((d) => fs.existsSync(path.join(d, "@electric-sql", "pglite")));
if (!nm) { console.log("PGlite not found. Run: npm i -D @electric-sql/pglite"); process.exit(1); }
const pkg = JSON.parse(fs.readFileSync(path.join(nm, "@electric-sql", "pglite", "package.json"), "utf8"));
const entry = (pkg.exports && pkg.exports["."] && (pkg.exports["."].import?.default || pkg.exports["."].import || pkg.exports["."].default)) || pkg.module || pkg.main;
const { PGlite } = await import(pathToFileURL(path.join(nm, "@electric-sql", "pglite", typeof entry === "string" ? entry : "dist/index.js")).href);

const db = new PGlite();
await db.exec(fs.readFileSync(path.join(HERE, "supabase_stubs.sql"), "utf8"));
await db.exec(fs.readFileSync(path.join(ROOT, "supabase", "01_setup.sql"), "utf8"));
await db.exec(fs.readFileSync(path.join(ROOT, "supabase", "02_trades.sql"), "utf8"));
await db.exec(fs.readFileSync(path.join(ROOT, "supabase", "03_other_job.sql"), "utf8"));

const tokens = new Map();   // access token -> user id ; "r:"+refresh -> user id
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };
const name = (s) => { if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw Object.assign(new Error("bad name " + s), { status: 400 }); return s; };

function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "Content-Type": type, "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS", "Cache-Control": "no-store" });
  res.end(body === undefined ? "" : typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
async function session(res) {
  const uid = crypto.randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [uid]);
  return tokens2(res, uid);
}
function tokens2(res, uid) {
  const at = crypto.randomUUID(), rt = crypto.randomUUID(); tokens.set(at, uid); tokens.set("r:" + rt, uid);
  send(res, 200, { access_token: at, refresh_token: rt, expires_in: 3600, user: { id: uid, is_anonymous: true } });
}
// run one request as that phone, the way Supabase does (role authenticated + its user id)
const asUser = (uid, fn) => db.transaction(async (tx) => {
  await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [uid]);
  await tx.exec("set local role authenticated");
  return fn(tx);
});
// PostgREST-style filters: col=eq.x | gte.x | is.true/false/null | in.(a,b)
function where(params, args, pre = "") {
  const parts = [];
  for (const [k, v] of params) {
    if (["select", "order", "limit"].includes(k)) continue;
    const i = v.indexOf("."), op = v.slice(0, i), val = v.slice(i + 1), col = pre + name(k);
    if (op === "eq") { args.push(val); parts.push(`${col}::text = $${args.length}`); }
    else if (op === "gte") { args.push(val); parts.push(`${col}::text >= $${args.length}`); }
    else if (op === "is" && /^(true|false|null)$/.test(val)) parts.push(`${col} is ${val}`);
    else if (op === "in") { args.push(val.replace(/^\(|\)$/g, "").split(",")); parts.push(`${col}::text = any($${args.length}::text[])`); }
    else throw Object.assign(new Error("filter " + op + " not supported"), { status: 400 });
  }
  return parts.length ? " where " + parts.join(" and ") : "";
}
function pgError(e) {
  const code = e.code || "";
  const status = code === "42501" ? 401 : code === "23505" || code === "23503" ? 409 : code === "P0001" || code.startsWith("22") || code.startsWith("23") ? 400 : e.status || 500;
  return [status, { code, message: e.message, details: null, hint: null }];
}

function fakeRead(who) {
  const base = new Date(); base.setDate(base.getDate() + 1);
  const d = (n) => { const x = new Date(base); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
  const early = /^[a-m]/i.test(who);
  const shifts = early
    ? [{ date: d(0), start: "09:00", end: "17:00" }, { date: d(1), start: "14:00", end: "22:00" }, { date: d(3), start: "10:00", end: "18:00" }]
    : [{ date: d(0), start: "12:00", end: "20:00" }, { date: d(2), start: "08:00", end: "13:00" }, { date: d(4), start: "16:00", end: "23:00" }];
  return JSON.stringify({ person_found: true, shifts: shifts.map((s) => Object.assign({ note: "" }, s)), notes: "" });
}

http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    try {
      if (req.method === "OPTIONS") return send(res, 204);
      const json = () => { try { return JSON.parse(body || "{}"); } catch (_) { return {}; } };
      if (u.pathname === "/auth/v1/signup") return await session(res);
      // test only: act like the database moved to a new Supabase project (data copied, every phone's sign-in gone)
      if (u.pathname === "/__move") { tokens.clear(); await db.exec("delete from public.group_members"); return send(res, 200, { ok: true }); }
      if (u.pathname === "/auth/v1/token") { const t = tokens.get("r:" + json().refresh_token); return t ? tokens2(res, t) : send(res, 400, { error: "invalid_grant" }); }
      const uid = tokens.get(String(req.headers.authorization || "").replace(/^Bearer /, ""));
      if (u.pathname === "/functions/v1/read-schedule") {
        if (!uid) return send(res, 401, { ok: false, error: "Sign in first." });
        const q = await asUser(uid, (tx) => tx.query("select public.read_quota_take() as q"));
        if (!q.rows[0].q.ok) return send(res, 403, { ok: false, error: q.rows[0].q.error });
        return setTimeout(() => send(res, 200, { ok: true, text: fakeRead(String(json().name || "")) }), 600);
      }
      const rpc = /^\/rest\/v1\/rpc\/(\w+)$/.exec(u.pathname);
      const tbl = /^\/rest\/v1\/(\w+)$/.exec(u.pathname);
      if (!rpc && !tbl) {
        if (u.pathname === "/config.js") return send(res, 200, `window.SM_CONFIG = { url: "http://127.0.0.1:${PORT}", key: "sb_publishable_localtest" };`, "text/javascript");
        const f = path.join(DOCS, decodeURIComponent(u.pathname === "/" ? "/index.html" : u.pathname));
        if (!f.startsWith(DOCS) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return send(res, 404, "not found", "text/plain");
        return send(res, 200, fs.readFileSync(f), TYPES[path.extname(f)] || "application/octet-stream");
      }
      if (!uid) return send(res, 401, { message: "JWT expired" });
      if (rpc) {
        const b = json(), keys = Object.keys(b), args = keys.map((k) => b[k]);
        const sql = `select to_jsonb(public.${name(rpc[1])}(${keys.map((k, i) => `${name(k)} => $${i + 1}`).join(", ")})) as r`;
        const r = await asUser(uid, (tx) => tx.query(sql, args));
        return send(res, 200, r.rows[0].r);
      }
      const t = "public." + name(tbl[1]), args = [], w = () => where(u.searchParams, args);
      const rep = /return=representation/.test(req.headers.prefer || "");
      let sql;
      if (req.method === "GET") {
        const cols = (u.searchParams.get("select") || "*").split(",").map((c) => (c === "*" ? "*" : name(c))).join(", ");
        const order = (u.searchParams.get("order") || "").split(",").filter(Boolean).map((o) => { const [c, d] = o.split("."); return `${name(c)} ${d === "desc" ? "desc" : "asc"}`; }).join(", ");
        sql = `select coalesce(json_agg(x), '[]'::json) as r from (select ${cols} from ${t}${w()}${order ? " order by " + order : ""}) x`;
      } else if (req.method === "POST") {
        const rows = Array.isArray(json()) ? json() : [json()], cols = Object.keys(rows[0]).map(name).join(", ");
        args.push(JSON.stringify(rows));
        sql = `with x as (insert into ${t} (${cols}) select ${cols} from json_populate_recordset(null::${t}, $1::json) returning *) select coalesce(json_agg(x), '[]'::json) as r from x`;
      } else if (req.method === "PATCH") {
        const b = json(), sets = Object.keys(b).map((c) => `${name(c)} = j.${c}`).join(", ");
        args.push(JSON.stringify(b));
        const filt = where(u.searchParams, args, t + ".").replace(" where ", "");
        sql = `with x as (update ${t} set ${sets} from json_populate_record(null::${t}, $1::json) j${filt ? " where " + filt : ""} returning ${t}.*) select coalesce(json_agg(x), '[]'::json) as r from x`;
      } else if (req.method === "DELETE") {
        sql = `with x as (delete from ${t}${w()} returning *) select coalesce(json_agg(x), '[]'::json) as r from x`;
      } else return send(res, 405, { message: "method" });
      const r = await asUser(uid, (tx) => tx.query(sql, args));
      return req.method === "GET" || rep ? send(res, req.method === "POST" ? 201 : 200, r.rows[0].r) : send(res, 204);
    } catch (e) {
      const [status, b] = pgError(e);
      if (status >= 500) console.error(e);
      send(res, status, b);
    }
  });
}).listen(PORT, "127.0.0.1", () => console.log(`Fake Supabase (real SQL on PGlite) + SHIFT MATCH on http://127.0.0.1:${PORT}/`));
