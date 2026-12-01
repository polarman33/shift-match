// A tiny stand-in for Supabase, for trying SHIFT MATCH on this PC without a real database or Groq key.
//   node tests/fake_supabase.js [port]      then open http://127.0.0.1:<port>/
// It serves docs/ with config.js pointed at itself. Each browser profile/tab origin signs in as a new phone.
// The fake picture reader returns made-up shifts: names starting A-M get one week, others another.
"use strict";
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const DOCS = path.join(__dirname, "..", "docs"), PORT = +(process.argv[2] || 5631);
const id = () => crypto.randomUUID();
const db = { groups: [], people: [], group_members: [], shifts: [] };
const tokens = new Map();   // access token -> user id ; "r:"+refresh -> user id
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };
const member = (uid, gid) => db.group_members.some((m) => m.user_id === uid && m.group_id === gid);
const myGroups = (uid) => new Set(db.group_members.filter((m) => m.user_id === uid).map((m) => m.group_id));

function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "Content-Type": type, "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS", "Cache-Control": "no-store" });
  res.end(body === undefined ? "" : typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function session(res, uid) {
  const at = id(), rt = id(); tokens.set(at, uid); tokens.set("r:" + rt, uid);
  send(res, 200, { access_token: at, refresh_token: rt, expires_in: 3600, user: { id: uid, is_anonymous: true } });
}
// PostgREST-style filters this app uses: col=eq.x, col=gte.x, col=in.(a,b), order=a.asc,b.desc
function filter(rows, params) {
  let out = rows.slice();
  for (const [k, v] of params) {
    if (["select", "order", "limit"].includes(k)) continue;
    const i = v.indexOf("."), op = v.slice(0, i), val = v.slice(i + 1);
    out = out.filter((row) => {
      const x = String(row[k]);
      if (op === "eq") return x === val;
      if (op === "gte") return x >= val;
      if (op === "in") return val.replace(/^\(|\)$/g, "").split(",").includes(x);
      return true;
    });
  }
  const order = params.get("order");
  if (order) { const keys = order.split(",").map((s) => s.split(".")); out.sort((a, b) => { for (const [k, dir] of keys) { const c = String(a[k]).localeCompare(String(b[k])); if (c) return dir === "desc" ? -c : c; } return 0; }); }
  return out;
}
const CODE_ABC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => { let c; do { c = Array.from({ length: 6 }, () => CODE_ABC[Math.floor(Math.random() * CODE_ABC.length)]).join(""); } while (db.groups.some((g) => g.code === c)); return c; };

function fakeRead(name) {
  const base = new Date(); base.setDate(base.getDate() + 1);
  const d = (n) => { const x = new Date(base); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
  const early = /^[a-m]/i.test(name);
  const shifts = early
    ? [{ date: d(0), start: "09:00", end: "17:00" }, { date: d(1), start: "14:00", end: "22:00" }, { date: d(3), start: "10:00", end: "18:00" }]
    : [{ date: d(0), start: "12:00", end: "20:00" }, { date: d(1), start: "08:00", end: "13:00" }, { date: d(3), start: "", end: "" }, { date: d(4), start: "9am", end: "5pm" }];
  return JSON.stringify({ person_found: true, shifts: shifts.map((s) => Object.assign({ note: "" }, s)), notes: early ? "" : "One day had no times." });
}

http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.method === "OPTIONS") return send(res, 204);
    const json = () => { try { return JSON.parse(body || "{}"); } catch (_) { return {}; } };
    // ---------------- auth: every sign-up is a new anonymous phone
    if (u.pathname === "/auth/v1/signup") return session(res, id());
    if (u.pathname === "/auth/v1/token") { const t = tokens.get("r:" + json().refresh_token); return t ? session(res, t) : send(res, 400, { error: "invalid_grant" }); }
    const uid = tokens.get(String(req.headers.authorization || "").replace(/^Bearer /, ""));
    // ---------------- the picture reader
    if (u.pathname === "/functions/v1/read-schedule") {
      if (!uid) return send(res, 401, { ok: false, error: "Sign in first." });
      if (!myGroups(uid).size) return send(res, 403, { ok: false, error: "Join a group first." });
      const b = json();
      return setTimeout(() => send(res, 200, { ok: true, text: fakeRead(String(b.name || "")) }), 700);
    }
    // ---------------- rpc
    const rpc = /^\/rest\/v1\/rpc\/(\w+)$/.exec(u.pathname);
    if (rpc) {
      if (!uid) return send(res, 401, { message: "JWT expired" });
      const b = json();
      if (rpc[1] === "create_group") {
        const name = String(b.p_name || "").trim();
        if (!name) return send(res, 400, { code: "P0001", message: "Give the group a name (up to 40 letters)." });
        const g = { id: id(), name, code: newCode(), created_by: uid };
        db.groups.push(g); db.group_members.push({ group_id: g.id, user_id: uid, person_id: null });
        return send(res, 200, g);
      }
      if (rpc[1] === "join_group") {
        const code = String(b.p_code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
        const g = db.groups.find((x) => x.code === code);
        if (!g) return send(res, 400, { code: "P0001", message: "No group has that code. Check it and try again." });
        if (!member(uid, g.id)) db.group_members.push({ group_id: g.id, user_id: uid, person_id: null });
        return send(res, 200, g);
      }
      return send(res, 404, { message: "Could not find the function" });
    }
    // ---------------- rest (row rules like supabase/01_setup.sql: only your groups)
    const m = /^\/rest\/v1\/(\w+)$/.exec(u.pathname);
    if (m) {
      if (!uid) return send(res, 401, { message: "JWT expired" });
      const t = m[1]; if (!db[t]) return send(res, 404, { message: `relation "public.${t}" does not exist` });
      const mine = myGroups(uid), gidOf = (row) => (t === "groups" ? row.id : row.group_id);
      const visible = () => db[t].filter((row) => mine.has(gidOf(row)));
      if (req.method === "GET") return send(res, 200, filter(visible(), u.searchParams));
      const b = json();
      if (req.method === "POST") {
        const rows = (Array.isArray(b) ? b : [b]).map((r) => Object.assign({ id: id() }, t === "shifts" ? { start_t: "", end_t: "", note: "" } : t === "people" ? { color: 0, created_at: new Date().toISOString() } : {}, r));
        for (const r of rows) {
          if (!mine.has(r.group_id)) return send(res, 403, { message: "new row violates row-level security policy" });
          if (t === "people" && db.people.some((p) => p.group_id === r.group_id && p.name.trim().toLowerCase() === r.name.trim().toLowerCase())) return send(res, 409, { code: "23505", message: "duplicate key" });
          if (t === "shifts" && !db.people.some((p) => p.id === r.person_id && p.group_id === r.group_id)) return send(res, 409, { code: "23503", message: "violates foreign key" });
          if (t === "shifts" && (!r.start_t) !== (!r.end_t)) return send(res, 400, { code: "23514", message: "violates check constraint shifts_both_times" });
        }
        db[t].push(...rows); return send(res, 201, rows);
      }
      const hits = filter(visible(), u.searchParams);
      if (req.method === "PATCH") {
        if (t === "group_members") { const own = hits.filter((h) => h.user_id === uid); own.forEach((h) => Object.assign(h, { person_id: b.person_id })); return send(res, 200, own); }
        hits.forEach((h) => Object.assign(h, b)); return send(res, 200, hits);
      }
      if (req.method === "DELETE") {
        let gone = t === "group_members" ? hits.filter((h) => h.user_id === uid) : hits;
        db[t] = db[t].filter((x) => !gone.includes(x));
        if (t === "people") { const ids = new Set(gone.map((p) => p.id)); db.shifts = db.shifts.filter((s) => !ids.has(s.person_id)); db.group_members.forEach((mm) => { if (ids.has(mm.person_id)) mm.person_id = null; }); }
        return send(res, 204);
      }
    }
    // ---------------- the app's files (config.js pointed here)
    if (u.pathname === "/config.js") return send(res, 200, `window.SM_CONFIG = { url: "http://127.0.0.1:${PORT}", key: "sb_publishable_localtest" };`, "text/javascript");
    if (u.pathname === "/__db") return send(res, 200, db);
    const f = path.join(DOCS, decodeURIComponent(u.pathname === "/" ? "/index.html" : u.pathname));
    if (!f.startsWith(DOCS) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return send(res, 404, "not found", "text/plain");
    send(res, 200, fs.readFileSync(f), TYPES[path.extname(f)] || "application/octet-stream");
  });
}).listen(PORT, "127.0.0.1", () => console.log(`Fake Supabase + SHIFT MATCH on http://127.0.0.1:${PORT}/`));
