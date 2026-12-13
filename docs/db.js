/* SHIFT MATCH data layer: talks straight to Supabase (sign-in, the REST API, the read-schedule function), the same way
   CG BUDGETING's db.js does. Each phone signs in on its own with no password (Supabase anonymous sign-in); being in a
   group (joined with its code) is what lets it see that group's people and shifts.
   Only the PUBLISHABLE key is ever here (public by design; row level security protects the data). */
"use strict";
(function () {
  const C = window.SM_CONFIG || {};
  const SB = String(C.url || "").replace(/\/+$/, ""), KEY = String(C.key || "");
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { } },
  };

  class DbError extends Error { constructor(msg, kind) { super(msg); this.kind = kind || "error"; } }
  const offline = () => new DbError("You're offline. Check your internet connection and try again.", "offline");

  let session = LS.get("sm_session", null);

  // ------------------------------------------------------------------ sign-in (no password: one sign-in per phone)
  function takeSession(j) {
    session = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Math.floor(Date.now() / 1000) + (j.expires_in || 3600),
      uid: (j.user && j.user.id) || (session && session.uid) || "" };
    LS.set("sm_session", session);
  }
  async function authPost(path, body) {
    try { return await fetch(SB + path, { method: "POST", headers: { apikey: KEY, "Content-Type": "application/json" }, body: JSON.stringify(body) }); }
    catch (e) { throw offline(); }
  }
  let starting = null;
  function signInNew() {
    if (!starting) starting = (async () => {
      try {
        const r = await authPost("/auth/v1/signup", { data: {} });
        const t = await r.text();
        if (r.status === 422 || /anonymous/i.test(t) && !r.ok) throw new DbError("Sign-in is switched off in Supabase: turn on \"Allow anonymous sign-ins\" (see SETUP.md).");
        if (r.status === 429) throw new DbError("Too many tries. Wait a minute and try again.");
        if (!r.ok) throw new DbError("Couldn't sign in (" + r.status + ").");
        takeSession(JSON.parse(t));
      } finally { starting = null; }
    })();
    return starting;
  }
  let refreshing = null;
  function refresh() {
    if (!session) return signInNew();
    if (!refreshing) refreshing = (async () => {
      try {
        const r = await authPost("/auth/v1/token?grant_type=refresh_token", { refresh_token: session.refresh_token });
        if ([400, 401, 403].includes(r.status)) {
          // this phone's sign-in is gone (e.g. deleted in Supabase): start a fresh one; the group has to be joined again
          session = null; LS.del("sm_session");
          await signInNew();
          throw new DbError("This phone was signed out. Join your group again with its code.", "rejoin");
        }
        if (!r.ok) throw new DbError("Couldn't reach the database (" + r.status + ").");
        takeSession(await r.json());
      } finally { refreshing = null; }
    })();
    return refreshing;
  }
  async function token() {
    if (!session) await signInNew();
    if (session.expires_at - 60 < Date.now() / 1000) await refresh();
    return session.access_token;
  }

  // ------------------------------------------------------------------ REST
  async function call(method, path, { params, body, prefer, retry = true } = {}) {
    if (!configured()) throw new DbError("This copy of the app isn't connected to a database yet (docs/config.js is empty).");
    const h = { apikey: KEY, Authorization: "Bearer " + (await token()), "Content-Type": "application/json" };
    if (prefer) h.Prefer = prefer;
    const q = params ? "?" + new URLSearchParams(params).toString() : "";
    let r;
    try { r = await fetch(SB + path + q, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }); }
    catch (e) { throw offline(); }
    if (r.status === 401 && retry) { await refresh(); return call(method, path, { params, body, prefer, retry: false }); }
    const txt = await r.text();
    let j = null; try { j = txt ? JSON.parse(txt) : null; } catch (e) { j = txt; }
    if (r.status >= 400) {
      const m = (j && (j.message || j.msg || j.error_description || j.error)) || ("HTTP " + r.status);
      if (/relation .* does not exist|Could not find the (table|function)/i.test(m)) throw new DbError("The database isn't set up yet. Run supabase/01_setup.sql in Supabase (see SETUP.md).");
      if (j && j.code === "23505") throw new DbError("That name is already in the group.", "duplicate");
      if (j && j.code === "23503") throw new DbError("That person was removed. Pull down to refresh.", "gone");
      if (r.status === 403 || /row-level security/i.test(m)) throw new DbError("You're not in this group any more.", "forbidden");
      if (j && j.code === "P0001") throw new DbError(m);   // our own messages from create_group / join_group
      throw new DbError("The database said: " + m);
    }
    return j;
  }
  const one = (rows) => (Array.isArray(rows) ? rows[0] : rows);
  const rep = "return=representation";
  const rpc = (fn, args) => call("POST", "/rest/v1/rpc/" + fn, { body: args || {} });

  // database rows <-> the app's shape
  const toShift = (s) => ({ id: s.id, pid: s.person_id, date: s.day, start: s.start_t || "", end: s.end_t || "", note: s.note || "", job2: !!s.job2 });
  const fromShift = (gid, s) => ({ group_id: gid, person_id: s.pid, day: s.date, start_t: s.start || "", end_t: s.end || "", note: String(s.note || "").slice(0, 80), job2: !!s.job2 });
  const toPerson = (p) => ({ id: p.id, name: p.name, color: p.color, job2: p.job2 || "" });
  const toTrade = (t) => ({
    id: t.id, kind: t.kind, status: t.status, from: t.from_person, to: t.to_person || null, shift: t.shift_id || null, other: t.other_shift_id || null,
    s: { date: t.s_day, start: t.s_start || "", end: t.s_end || "" }, o: t.o_day ? { date: t.o_day, start: t.o_start || "", end: t.o_end || "" } : null,
    note: t.note || "", created: t.created_at, closed: t.closed_at || null, closedBy: t.closed_by || null, reason: t.reason || "",
  });
  const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  // ------------------------------------------------------------------ the data the app uses
  const createGroup = async (name) => one(await rpc("create_group", { p_name: name }));
  const joinGroup = async (code) => one(await rpc("join_group", { p_code: code }));
  const renameGroup = (gid, name) => call("PATCH", "/rest/v1/groups", { params: { id: "eq." + gid }, body: { name } });
  async function leaveGroup(gid) { await token(); return call("DELETE", "/rest/v1/group_members", { params: { group_id: "eq." + gid, user_id: "eq." + session.uid } }); }

  // everything for one group: shifts from 60 days ago on (older ones stay in the database, just aren't downloaded)
  async function load(gid) {
    await token();
    const from = new Date(); from.setDate(from.getDate() - 60);
    const [groups, people, shifts, mine] = await Promise.all([
      call("GET", "/rest/v1/groups", { params: { select: "id,name,code", id: "eq." + gid } }),
      call("GET", "/rest/v1/people", { params: { select: "id,name,color,job2", group_id: "eq." + gid, order: "created_at.asc" } }),
      call("GET", "/rest/v1/shifts", { params: { select: "id,person_id,day,start_t,end_t,note,job2", group_id: "eq." + gid, day: "gte." + isoDay(from), order: "day.asc,start_t.asc" } }),
      call("GET", "/rest/v1/group_members", { params: { select: "person_id", group_id: "eq." + gid, user_id: "eq." + session.uid } }),
    ]);
    if (!groups.length || !mine.length) throw new DbError("You're not in this group any more.", "forbidden");
    return { group: groups[0], people: people.map(toPerson), shifts: shifts.map(toShift), me: mine[0].person_id || null, trades: await loadTrades(gid) };
  }
  // trades for shifts from two weeks ago on (open ones, and recent history). null = this database has no trades yet
  // (02_trades.sql not run): the rest of the app keeps working and the Trades page says so.
  async function loadTrades(gid) {
    const from = new Date(); from.setDate(from.getDate() - 14);
    try {
      return (await call("GET", "/rest/v1/trades", { params: { select: "*", group_id: "eq." + gid, s_day: "gte." + isoDay(from), order: "created_at.desc" } })).map(toTrade);
    } catch (e) {
      if (/isn't set up yet/.test(e.message)) return null;
      throw e;
    }
  }
  const tradeCreate = async (kind, shiftId, otherId, note) => toTrade(one(await rpc("trade_create", { p_kind: kind, p_shift: shiftId, p_other: otherId || null, p_note: String(note || "").slice(0, 120) })));
  const tradeAnswer = async (id, accept) => toTrade(one(await rpc("trade_answer", { p_trade: id, p_accept: !!accept })));
  const tradeTake = async (id) => toTrade(one(await rpc("trade_take", { p_trade: id })));
  const tradeCancel = async (id) => toTrade(one(await rpc("trade_cancel", { p_trade: id })));
  async function setMe(gid, pid) { await token(); return call("PATCH", "/rest/v1/group_members", { params: { group_id: "eq." + gid, user_id: "eq." + session.uid }, body: { person_id: pid } }); }

  const addPerson = async (gid, name, color) => toPerson(one(await call("POST", "/rest/v1/people", { body: { group_id: gid, name: String(name).trim().slice(0, 40), color: color | 0 }, prefer: rep })));
  const updatePerson = (id, v) => call("PATCH", "/rest/v1/people", { params: { id: "eq." + id }, body: Object.assign({ name: String(v.name).trim().slice(0, 40), color: v.color | 0 }, v.job2 === undefined ? {} : { job2: String(v.job2).trim().slice(0, 30) }) });
  const deletePerson = (id) => call("DELETE", "/rest/v1/people", { params: { id: "eq." + id } });

  async function saveShift(gid, s) {
    if (s.id) return toShift(one(await call("PATCH", "/rest/v1/shifts", { params: { id: "eq." + s.id }, body: fromShift(gid, s), prefer: rep })));
    return toShift(one(await call("POST", "/rest/v1/shifts", { body: fromShift(gid, s), prefer: rep })));
  }
  const deleteShift = (id) => call("DELETE", "/rest/v1/shifts", { params: { id: "eq." + id } });
  // a new picture wins for its days: that person's old shifts on those days go, the new ones come in.
  // job2 = the picture is of their other job: only that job's shifts are replaced (and the other way round)
  async function replaceShifts(gid, pid, rows, job2) {
    const days = [...new Set(rows.map((r) => r.date))];
    if (days.length) await call("DELETE", "/rest/v1/shifts", { params: { person_id: "eq." + pid, day: "in.(" + days.join(",") + ")", job2: "is." + !!job2 } });
    if (!rows.length) return [];
    return (await call("POST", "/rest/v1/shifts", { body: rows.map((r) => fromShift(gid, Object.assign({}, r, { pid, job2: !!job2 }))), prefer: rep })).map(toShift);
  }

  // one picture -> the AI's answer (text with JSON in it), through the read-schedule Edge Function
  async function readSchedule(image, name, today, retry = true) {
    if (!configured()) throw new DbError("This copy of the app isn't connected to a database yet.");
    let r;
    try {
      r = await fetch(SB + "/functions/v1/read-schedule", { method: "POST", headers: { apikey: KEY, Authorization: "Bearer " + (await token()), "Content-Type": "application/json" }, body: JSON.stringify({ image, name, today }) });
    } catch (e) { if (e instanceof DbError) throw e; throw offline(); }
    if (r.status === 401 && retry) { await refresh(); return readSchedule(image, name, today, false); }
    let j = null; try { j = await r.json(); } catch (e) { }
    if (r.status === 404 && !(j && j.error)) throw new DbError("Picture reading isn't set up yet: the read-schedule function isn't in Supabase (see SETUP.md).");
    if (!r.ok || !j || !j.ok) throw new DbError((j && j.error) || "Couldn't read the picture (" + r.status + "). Try again.", (j && j.code) || "error");
    return j.text;
  }

  function configured() { return /^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(SB) && KEY.length > 10; }

  window.SM_DB = {
    configured, DbError, uid: () => (session && session.uid) || "",
    createGroup, joinGroup, renameGroup, leaveGroup, load, setMe,
    addPerson, updatePerson, deletePerson, saveShift, deleteShift, replaceShifts, readSchedule,
    tradeCreate, tradeAnswer, tradeTake, tradeCancel,
  };
})();
