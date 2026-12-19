/* SHIFT MATCH
   A group of friends upload pictures of their work schedules, an AI reads the shifts, and the calendar shows the days
   you all work together. The group's people and shifts live in Supabase (db.js); each phone remembers which person it
   is, and gets notifications only for that person's shifts. */
(function () {
  "use strict";
  const VERSION = "2.2.3";
  const COLORS = 8;
  const REDUCE = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const DB = window.SM_DB;
  const PAY = window.SM_PAY;

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  };

  // ------------------------------------------------------------------ the group's data (a copy is kept on the phone for offline)
  let groupId = LS.get("sm_group", null);
  const blank = () => ({ group: null, people: [], shifts: [], me: null });
  let data = blank();
  { const c = LS.get("sm_cache", null); if (groupId && c && c.group && c.group.id === groupId) data = Object.assign(blank(), c); }
  const saveCache = () => LS.set("sm_cache", data);
  let off = new Set(LS.get("sm_off", []));           // people switched off in "Compare" (this phone only)
  const saveOff = () => LS.set("sm_off", [...off].filter((id) => person(id)));

  const person = (id) => data.people.find((p) => p.id === id);
  const pc = (p) => `--pc:var(--p${(p ? p.color : 0) % COLORS})`;
  const initial = (p) => esc((p.name.trim()[0] || "?").toUpperCase());
  // a second job (people.job2, like Omar's Best Buy): the same colour, greyed out
  const pc2 = (p) => `--pc:color-mix(in srgb, var(--p${(p ? p.color : 0) % COLORS}) 40%, #9CA3AF)`;
  const badge = (p, sm, j2) => `<span class="pb${sm ? " sm" : ""}${j2 ? " j2" : ""}" style="${j2 ? pc2(p) : pc(p)}" aria-hidden="true">${initial(p)}</span>`;
  const jobName = () => (data.group && data.group.name) || "Work";            // the group's job (Tims)
  const job2Name = (p) => (p && p.job2) || "Other job";
  const jobLabel = (sh) => (sh && sh.job2 ? job2Name(person(sh.pid)) : "");
  const selected = () => data.people.filter((p) => !off.has(p.id));
  function nextColor() {
    const used = data.people.map((p) => p.color);
    for (let i = 0; i < COLORS; i++) if (!used.includes(i)) return i;
    return data.people.length % COLORS;
  }
  function findPersonByName(name) { const n = name.trim().toLowerCase(); return data.people.find((p) => p.name.trim().toLowerCase() === n); }
  const me = () => person(data.me);
  const isMe = (p) => !!p && p.id === data.me;

  // ------------------------------------------------------------------ dates + times
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseYmd = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const todayStr = () => ymd(new Date());
  const validYmd = (s) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) return false; const d = parseYmd(s); return ymd(d) === s; };
  const fmtDay = (s, opts) => parseYmd(s).toLocaleDateString(undefined, opts || { weekday: "short", month: "short", day: "numeric" });
  const mins = (t) => { if (!t) return null; const [h, m] = t.split(":").map(Number); return h * 60 + m; };
  function fmtTime(t) {
    if (!t) return "";
    let [h, m] = t.split(":").map(Number); const ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12;
    return m ? `${h}:${pad(m)} ${ap}` : `${h} ${ap}`;
  }
  function fmtRange(a, b) {
    if (!a || !b) return "Time not known";
    const A = fmtTime(a), B = fmtTime(b);
    if (A.slice(-2) === B.slice(-2) && mins(b) > mins(a)) return `${A.slice(0, -3)} – ${B}`;   // "9 – 11 AM"
    return `${A} – ${B}`;
  }
  // "9", "9am", "9:30 pm", "21:00", "2130" -> "HH:MM"
  function normTime(v) {
    if (v == null) return "";
    const s = String(v).trim().toLowerCase().replace(/\./g, "");
    if (!s) return "";
    if (/^(noon|12 ?noon)$/.test(s)) return "12:00";
    if (/^midnight$/.test(s)) return "00:00";
    const m = s.match(/^(\d{1,2})(?::?(\d{2}))?\s*(a|am|p|pm)?$/);
    if (!m) return "";
    let h = +m[1]; const mi = m[2] ? +m[2] : 0; const ap = m[3];
    if (ap) { if (h === 12) h = 0; if (ap[0] === "p") h += 12; }
    if (h > 23 || mi > 59) return "";
    return `${pad(h)}:${pad(mi)}`;
  }
  // a shift as minutes from that day's midnight; ends after midnight run past 1440
  function span(sh) {
    const s = mins(sh.start), e = mins(sh.end);
    if (s == null || e == null) return null;
    return [s, e <= s ? e + 1440 : e];
  }

  // ------------------------------------------------------------------ who works when
  // shifts by day. Working together only counts the group's job; other-job shifts (job2) are kept apart in DAYS2
  function byDate(job2) {
    const m = new Map();
    for (const sh of data.shifts) { if (!person(sh.pid) || !!sh.job2 !== !!job2) continue; if (!m.has(sh.date)) m.set(sh.date, []); m.get(sh.date).push(sh); }
    for (const list of m.values()) list.sort((a, b) => (mins(a.start) ?? 9999) - (mins(b.start) ?? 9999));
    return m;
  }
  let DAYS = byDate(), DAYS2 = byDate(true);
  // for one day: which of the compared people work, and whether it's everyone together / some
  function status(date) {
    const sel = selected(), list = DAYS.get(date) || [];
    const working = sel.filter((p) => list.some((sh) => sh.pid === p.id));
    let kind = "", apart = false;
    if (sel.length >= 2 && working.length >= 2) {
      kind = "some";
      if (working.length === sel.length) {
        // everyone works: it only counts as "together" when the hours overlap (or a time is missing, so it might)
        const ov = overlap(date, working);
        if (ov === null || ov.length) kind = "all"; else apart = true;
      }
    }
    return { kind, apart, working, list };
  }
  // the hours when all these people are at work at once (null = a time is missing on someone's schedule)
  function overlap(date, people) {
    const list = DAYS.get(date) || [];
    let acc = null;
    for (const p of people) {
      const spans = list.filter((sh) => sh.pid === p.id).map(span);
      if (spans.some((x) => !x)) return null;
      if (acc == null) { acc = spans; continue; }
      const next = [];
      for (const a of acc) for (const b of spans) { const s = Math.max(a[0], b[0]), e = Math.min(a[1], b[1]); if (e > s) next.push([s, e]); }
      acc = next;
    }
    return acc || [];
  }
  const fromMins = (m) => { m = ((m % 1440) + 1440) % 1440; return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; };
  function overlapText(ov) {
    if (ov == null) return { main: "Working the same day", sub: "Someone's schedule has no times for this day" };
    if (!ov.length) return { main: "Working, but not at the same time", sub: "Your shifts don't overlap this day" };
    return { main: "Together " + ov.map((o) => fmtRange(fromMins(o[0]), fromMins(o[1]))).join(", "), sub: "" };
  }
  const names = (ps) => { const n = ps.map((p) => p.name); return n.length <= 1 ? n.join("") : n.slice(0, -1).join(", ") + " & " + n[n.length - 1]; };

  // ------------------------------------------------------------------ small UI helpers
  let toastT;
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg; t.classList.remove("out"); t.hidden = false;
    t.style.animation = "none"; void t.offsetWidth; t.style.animation = "";
    clearTimeout(toastT);
    toastT = setTimeout(() => { t.classList.add("out"); toastT = setTimeout(() => { t.hidden = true; t.classList.remove("out"); }, 170); }, 3400);
  }
  function banner(msg) { const b = $("#banner"); b.textContent = msg || ""; b.hidden = !msg; }
  function openDlg(d) { d.classList.remove("closing"); if (!d.open) d.showModal(); }
  function closeDlg(d) {
    if (!d || !d.open || d.classList.contains("closing")) return;
    if (REDUCE) { d.close(); return; }
    d.classList.add("closing");
    setTimeout(() => { d.classList.remove("closing"); d.close(); }, 270);
  }
  $$("dialog").forEach((d) => {
    d.addEventListener("cancel", (ev) => { ev.preventDefault(); closeDlg(d); });
    d.addEventListener("click", (ev) => { if (ev.target === d) closeDlg(d); });
  });
  // a button shows it's working while a save is on its way, and can't be pressed twice
  async function busy(btn, fn) {
    if (btn && btn.disabled) return;
    const label = btn && btn.textContent;
    if (btn) { btn.disabled = true; if (btn.dataset.busy) btn.textContent = btn.dataset.busy; }
    try { return await fn(); } finally { if (btn) { btn.disabled = false; if (btn.dataset.busy) btn.textContent = label; } }
  }

  // ------------------------------------------------------------------ theme (same as CG BUDGETING)
  let themeT;
  const theme = () => { const t = LS.get("sm_theme", "system"); return t === "light" || t === "dark" ? t : "system"; };
  const isDark = (t) => t === "dark" || (t === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  function applyTheme(t, animate) {
    const root = document.documentElement;
    if (animate && !REDUCE) { root.classList.add("theme-anim"); clearTimeout(themeT); themeT = setTimeout(() => root.classList.remove("theme-anim"), 520); }
    if (t === "system") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", t);
    LS.set("sm_theme", t);
    showTheme(animate);
  }
  function showTheme(spin) {
    const t = theme(), dark = isDark(t);
    $$('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", dark ? "#0B0D12" : "#F4F5F7"));
    const btn = $("#themeBtn");
    btn.innerHTML = `<svg class="ic${spin && !REDUCE ? " spin" : ""}"><use href="#i-${dark ? "sun" : "moon"}"/></svg>`;
    btn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
    btn.title = btn.getAttribute("aria-label");
    $$('#themeSeg input').forEach((i) => { i.checked = i.value === t; });
  }
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => showTheme(false));

  // ------------------------------------------------------------------ screens: welcome (join / start a group) -> who are you -> the app
  let whoBack = false;   // "Who are you?" opened from Settings (has a way back)
  function screen() {
    if (!groupId) return "welcome";
    if (!data.group) return "loading";
    if (!data.me || !person(data.me) || whoBack) return "whoami";
    return "app";
  }
  function route() {
    const s = screen();
    $("#welcome").hidden = s !== "welcome";
    $("#whoami").hidden = s !== "whoami";
    $("#app").hidden = s !== "app" && s !== "loading";
    $("#skeleton").hidden = s !== "loading";
    $$(".tab").forEach((t) => { if (s === "loading") t.hidden = true; });
    if (s === "welcome") renderWelcome();
    else if (s === "whoami") renderWhoami();
    else if (s === "app") showTab(tab, true);
  }

  // old version (1.x) kept everything on the phone: offer to bring it into a new group
  const oldData = () => { const d = LS.get("sm_data", null); return d && Array.isArray(d.people) && Array.isArray(d.shifts) && d.shifts.length ? d : null; };
  function renderWelcome() {
    const ok = DB.configured();
    $("#welcomeOff").hidden = ok;
    $$("#welcome input, #welcome button").forEach((x) => { x.disabled = !ok; });
    const old = oldData();
    $("#bringOld").hidden = !old;
    if (old) $("#bringOldText").textContent = `Add the ${old.shifts.length} ${old.shifts.length === 1 ? "shift" : "shifts"} already on this phone to the new group`;
    const code = new URLSearchParams(location.search).get("join");
    if (code && !$("#joinForm").elements.code.value) $("#joinForm").elements.code.value = code.toUpperCase();
  }
  function renderWhoami() {
    $("#whoGroup").textContent = data.group ? data.group.name : "your group";
    const cur = data.me;
    $("#whoPick").innerHTML = data.people.map((p) =>
      `<label><input type="radio" name="who" value="${p.id}"${p.id === cur ? " checked" : ""}><span><i class="dot" style="background:var(--p${p.color % COLORS})"></i>${esc(p.name)}</span></label>`).join("");
    $("#whoPickWrap").hidden = !data.people.length;
    $("#whoNameLabel").firstChild.textContent = data.people.length ? "Not on the list? Type your name " : "Your name ";
    $("#whoBack").hidden = !whoBack;
  }
  function inGroup(g) {
    groupId = g.id; LS.set("sm_group", g.id);
    data = Object.assign(blank(), { group: { id: g.id, name: g.name, code: g.code } });
    saveCache();
    if (new URLSearchParams(location.search).has("join")) history.replaceState(null, "", location.pathname);
  }
  function leaveLocal(msg) {
    groupId = null; LS.del("sm_group"); LS.del("sm_cache"); LS.del("sm_sent");
    data = blank(); whoBack = false;
    route();
    if (msg) { const m = $("#welcomeMsg"); m.className = "msg"; m.textContent = msg; }
  }
  $("#joinForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const code = ev.target.elements.code.value.trim(), m = $("#welcomeMsg");
    m.textContent = "";
    if (!code) { m.textContent = "Type the code your friend sent you."; return; }
    busy(ev.target.querySelector("button"), async () => {
      try { inGroup(await DB.joinGroup(code)); route(); await pull(); }
      catch (e) { m.textContent = e.message; }
    });
  });
  $("#createForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const name = ev.target.elements.name.value.trim(), m = $("#welcomeMsg"), bring = !$("#bringOld").hidden && ev.target.elements.bring.checked;
    m.textContent = "";
    if (!name) { m.textContent = "Give your group a name, like \"Work friends\"."; ev.target.elements.name.focus(); return; }
    busy(ev.target.querySelector("button"), async () => {
      try {
        const g = await DB.createGroup(name);
        inGroup(g);
        if (bring) await bringOld(g.id);
        route(); await pull();
        toast("Group started. Send your friends the code from Settings.");
      } catch (e) { m.textContent = e.message; }
    });
  });
  // copies 1.x's on-phone people and shifts into the new group (and who "you" were)
  async function bringOld(gid) {
    const old = oldData(); if (!old) return;
    const map = {};
    for (const p of old.people) { try { map[p.id] = (await DB.addPerson(gid, p.name, p.color)).id; } catch (e) { /* duplicate name: skip */ } }
    const byP = {};
    for (const s of old.shifts) if (map[s.pid] && validYmd(s.date)) (byP[s.pid] = byP[s.pid] || []).push({ date: s.date, start: normTime(s.start), end: normTime(s.end), note: s.note || "" });
    for (const pid in byP) await DB.replaceShifts(gid, map[pid], byP[pid].filter((s) => !!s.start === !!s.end));
    if (old.me && map[old.me]) await DB.setMe(gid, map[old.me]);
    LS.set("sm_data_moved", old); LS.del("sm_data");
  }
  $("#whoForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const m = $("#whoMsg"), typed = ev.target.elements.name.value.trim();
    const picked = (ev.target.querySelector('input[name="who"]:checked') || {}).value;
    m.textContent = "";
    if (!typed && !person(picked)) { m.textContent = data.people.length ? "Tap your name, or type it." : "Type your name."; return; }
    busy(ev.target.querySelector('button[type="submit"]'), async () => {
      try {
        let pid = picked;
        if (typed) { const same = findPersonByName(typed); pid = same ? same.id : (await DB.addPerson(groupId, typed, nextColor())).id; }
        await DB.setMe(groupId, pid);
        data.me = pid; whoBack = false; ev.target.elements.name.value = "";
        saveCache(); await pull(true); route();
        toast("Hi " + (person(pid) ? person(pid).name : typed) + "!");
      } catch (e) { m.textContent = e.message; }
    });
  });
  $("#whoPick").addEventListener("change", () => { $("#whoForm").elements.name.value = ""; });
  $("#shiftWho").addEventListener("change", (ev) => { const j = $('#shiftJob input[value="2"]'); renderShiftJob(ev.target.value, !!(j && j.checked)); });

  // ------------------------------------------------------------------ getting the group's latest data
  let lastPull = 0, pulling = null;
  // this phone's sign-in was reset (e.g. the database moved to another Supabase project): join the same group again
  // with the code this phone remembers. Same group id afterwards = same group, so nothing else changes.
  async function rejoin() {
    const code = data.group && data.group.id === groupId ? data.group.code : "";
    if (!code) return false;
    try { const g = await DB.joinGroup(code); return !!g && g.id === groupId; } catch (e) { return false; }
  }
  async function loadOrRejoin() {
    try { return await DB.load(groupId); }
    catch (e) {
      if ((e.kind === "forbidden" || e.kind === "rejoin") && await rejoin()) return DB.load(groupId);
      throw e;
    }
  }
  function pull(quiet) {
    if (!groupId || !DB.configured()) return Promise.resolve();
    if (pulling) return pulling;
    pulling = (async () => {
      try {
        const d = await loadOrRejoin();
        data = d; saveCache(); lastPull = Date.now(); banner("");
        // rejoined the group: this phone still remembers who it was, so say so again
        const was = LS.get("sm_me_" + groupId, null);
        if (!data.me && was && person(was)) { data.me = was; saveCache(); DB.setMe(groupId, was).catch(() => {}); }
        if (data.me) LS.set("sm_me_" + groupId, data.me);
        tradeEvents();
      } catch (e) {
        if (e.kind === "forbidden" || e.kind === "rejoin") { leaveLocal(e.message.includes("signed out") ? e.message : "You're not in that group any more. Join again with its code."); return; }
        if (e.kind === "offline") banner(data.group ? "You're offline. Showing the schedules saved on this phone." : e.message);
        else if (quiet) banner(e.message); else toast(e.message);
      } finally { pulling = null; }
      DAYS = byDate(); DAYS2 = byDate(true); route(); render(); checkReminders();
    })();
    return pulling;
  }
  // after a change: save it, then get the group's latest (so friends' changes show up too)
  async function change(fn, okMsg) {
    try { const r = await fn(); if (okMsg) toast(okMsg); await pull(true); return r === undefined ? true : r; }
    catch (e) {
      if (e.kind === "forbidden" || e.kind === "rejoin") {
        if (await rejoin()) { await pull(true); throw new Error("Reconnected to your group. Try that again."); }
        leaveLocal("You're not in that group any more. Join again with its code."); return false;
      }
      throw e;
    }
  }

  // ------------------------------------------------------------------ tabs
  let tab = LS.get("sm_tab", "calendar");
  function showTab(t, keepScroll) {
    if (!["calendar", "schedules", "trades", "settings"].includes(t)) t = "calendar";
    tab = t; LS.set("sm_tab", t);
    $$(".tab").forEach((s) => { s.hidden = s.id !== "tab-" + t; });
    $$(".tabs button").forEach((b) => { if (b.dataset.tab === t) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    if (!keepScroll) window.scrollTo(0, 0);
    render();
  }

  // ------------------------------------------------------------------ calendar tab
  const now = new Date();
  let viewY = now.getFullYear(), viewM = now.getMonth();
  let calAnim = true;
  function renderCalendar() {
    const has = data.shifts.length > 0;
    $("#calEmpty").hidden = has; $("#calMain").hidden = !has;
    if (!has) return;
    const sel = selected(), today = todayStr();
    renderMeNext();
    renderPayCard();

    $("#whoPills").innerHTML = data.people.map((p) =>
      `<label><input type="checkbox" value="${p.id}"${off.has(p.id) ? "" : " checked"}><span><i class="dot" style="background:var(--p${p.color % COLORS})"></i>${esc(p.name)}</span></label>`).join("");

    // month grid (weeks start on Sunday)
    const first = new Date(viewY, viewM, 1), last = new Date(viewY, viewM + 1, 0);
    $("#monthLabel").textContent = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    const start = new Date(viewY, viewM, 1 - first.getDay());
    const cells = [];
    const wd = []; for (let i = 0; i < 7; i++) wd.push(new Date(2024, 8, 1 + i).toLocaleDateString(undefined, { weekday: "narrow" }));
    wd.forEach((w) => cells.push(`<div class="wd" aria-hidden="true">${esc(w)}</div>`));
    const total = Math.ceil((first.getDay() + last.getDate()) / 7) * 7;
    for (let i = 0; i < total; i++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i), ds = ymd(d);
      const st = status(ds), l2 = DAYS2.get(ds) || [];
      const who = data.people.filter((p) => st.list.some((sh) => sh.pid === p.id));
      const who2 = data.people.filter((p) => l2.some((sh) => sh.pid === p.id));
      const cls = ["cd", d.getMonth() !== viewM ? "other" : "", ds === today ? "today" : "", st.kind].filter(Boolean).join(" ");
      const label = d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }) +
        (who.length ? ": " + names(who) + " working" : ": nobody working") + (st.kind === "all" ? ", everyone together" : "") +
        who2.map((p) => `, ${p.name} at ${job2Name(p)}`).join("");
      cells.push(`<button type="button" class="${cls}" data-day="${ds}" aria-label="${esc(label)}" style="animation-delay:${Math.min(i, 41) * 8}ms">` +
        `<span class="n">${d.getDate()}</span><span class="dots">${who.slice(0, 6).map((p) => `<i style="${pc(p)}"></i>`).join("")}${who2.slice(0, Math.max(0, 6 - who.length)).map((p) => `<i class="j2" style="${pc2(p)}"></i>`).join("")}</span></button>`);
    }
    const cal = $("#cal");
    cal.innerHTML = cells.join("");
    cal.classList.toggle("in", calAnim && !REDUCE); calAnim = false;

    const monthDays = [];
    for (let d = 1; d <= last.getDate(); d++) {
      const ds = ymd(new Date(viewY, viewM, d)), st = status(ds);
      if (st.kind) monthDays.push({ ds, st });
    }
    const allN = monthDays.filter((x) => x.st.kind === "all").length, someN = monthDays.length - allN;
    if (sel.length < 2) {
      $("#heroLabel").textContent = data.people.length < 2 ? "Add a friend's schedule to compare" : "Pick at least 2 people to compare";
      $("#heroCount").innerHTML = "–";
      $("#heroSub").textContent = data.people.length < 2 ? "Send your friends the group code (Settings), or upload their schedule yourself." : "Tap names under Compare.";
      $("#nextUp").hidden = true;
    } else {
      $("#heroLabel").textContent = sel.length === data.people.length ? "Days you all work together" : "Days " + names(sel) + " work together";
      $("#heroCount").innerHTML = `${allN}<small>${allN === 1 ? "day" : "days"} in ${esc(first.toLocaleDateString(undefined, { month: "long" }))}</small>`;
      $("#heroSub").textContent = someN ? `Plus ${someN} ${someN === 1 ? "day" : "days"} when some of you work, or work at different times.` : "";
      const nxt = [...DAYS.keys()].filter((ds) => ds >= today).sort().find((ds) => status(ds).kind === "all");
      $("#nextUp").hidden = !nxt;
      if (nxt) {
        const t = overlapText(overlap(nxt, sel));
        $("#nextUpText").textContent = (nxt === today ? "Today" : "Next: " + fmtDay(nxt, { weekday: "long", month: "short", day: "numeric" })) + " · " + t.main;
      }
    }
    $("#togetherList").innerHTML = monthDays.length ? monthDays.map(({ ds, st }) => {
      const t = overlapText(overlap(ds, st.working)), d = parseYmd(ds);
      return `<li class="click dated" data-day="${ds}"><span class="date-badge"><b>${d.getDate()}</b><span>${esc(d.toLocaleDateString(undefined, { weekday: "short" }))}</span></span>` +
        `<div class="grow"><div class="title">${esc(names(st.working))}</div><div class="sub">${esc(t.main)}</div></div>` +
        `<span class="together-tag${st.kind === "all" ? " all" : ""}">${st.kind === "all" ? "Everyone" : st.apart ? "Different times" : st.working.length + " of " + sel.length}</span></li>`;
    }).join("") : `<li class="empty">${sel.length < 2 ? "Compare 2 or more people to see days together." : "No days together this month."}</li>`;
  }

  // ------------------------------------------------------------------ one day
  let dayOpen = null;
  function openDay(ds) { dayOpen = ds; renderDay(); openDlg($("#dayDialog")); }
  function renderDay() {
    const ds = dayOpen; if (!ds) return;
    $("#dayTitle").textContent = fmtDay(ds, { weekday: "long", month: "long", day: "numeric" });
    const st = status(ds), sel = selected();
    let ov = "";
    if (st.kind) {
      const t = overlapText(overlap(ds, st.working));
      const who = (st.kind === "all" || st.apart) && sel.length === data.people.length ? "Everyone's working" : names(st.working) + " are working";
      ov = `<div class="overlap${st.kind === "all" ? "" : " soft"}">` +
        `<div class="stack">${st.working.map((p) => badge(p, true)).join("")}</div><div>${esc(t.main)}<small>${esc(who)}${t.sub ? " · " + esc(t.sub) : ""}</small></div></div>`;
    }
    $("#dayOverlap").innerHTML = ov;
    const all = st.list.concat(DAYS2.get(ds) || []).sort((a, b) => (mins(a.start) ?? 9999) - (mins(b.start) ?? 9999));
    const rows = all.map((sh) => {
      const p = person(sh.pid), sp = span(sh), j2 = !!sh.job2;
      const bar = sp ? `<div class="timeline"><i${j2 ? ' class="j2"' : ""} style="${j2 ? pc2(p) : pc(p)};left:${(sp[0] / 1440) * 100}%;width:${(Math.min(sp[1], 1440) - sp[0]) / 1440 * 100}%"></i></div>` : "";
      return `<li class="click${j2 ? " job2-row" : ""}" data-shift="${sh.id}">${badge(p, false, j2)}<div class="grow"><div class="title">${esc(p.name)}${isMe(p) ? " (you)" : ""}${j2 ? `<span class="job-tag">${esc(job2Name(p))}</span>` : ""}</div>` +
        `<div class="sub">${esc(fmtRange(sh.start, sh.end))}${sh.note ? " · " + esc(sh.note) : ""}</div>${bar}</div>` +
        `${!j2 && tradesOn() && grabOf(sh.id) ? '<span class="together-tag grab">Up for grabs</span>' : '<span class="edit">Edit</span>'}</li>`;
    });
    const offPeople = data.people.filter((p) => !all.some((sh) => sh.pid === p.id));
    if (offPeople.length && st.list.length) rows.push(`<li><span class="muted small">Off: ${esc(names(offPeople))}</span></li>`);
    $("#dayList").innerHTML = rows.join("") || `<li class="empty">Nobody is working this day.</li>`;
  }

  // ------------------------------------------------------------------ schedules tab
  function renderSchedules() {
    const today = todayStr();
    const summary = (mine) => {
      const next = mine.filter((sh) => sh.date >= today).sort((a, b) => (a.date + (a.start || "")).localeCompare(b.date + (b.start || "")))[0];
      const last = mine.reduce((m, sh) => (sh.date > m ? sh.date : m), "");
      return mine.length ? `${mine.length} ${mine.length === 1 ? "shift" : "shifts"}` + (next ? ` · next ${fmtDay(next.date)}${next.start ? " " + fmtTime(next.start) : ""}` : last ? ` · last one ${fmtDay(last)}` : "") : "No shifts yet";
    };
    $("#peopleList").innerHTML = data.people.length ? data.people.map((p) => {
      const sub = summary(data.shifts.filter((sh) => sh.pid === p.id && !sh.job2));
      let h = `<li class="click" data-person="${p.id}">${badge(p)}<div class="grow"><div class="title">${esc(p.name)}${isMe(p) ? ' <span class="together-tag all">You</span>' : ""}</div><div class="sub">${esc(sub)}</div></div><span class="edit">Edit</span></li>`;
      // their other job, joined to their row in the greyed colour
      if (p.job2) h += `<li class="click job2-row" data-person="${p.id}">${badge(p, false, true)}<div class="grow"><div class="title">${esc(p.name)}<span class="job-tag">${esc(p.job2)}</span></div><div class="sub">${esc(summary(data.shifts.filter((sh) => sh.pid === p.id && sh.job2)))}</div></div><span class="edit">Hours</span></li>`;
      return h;
    }).join("") : `<li class="empty">No one yet. Upload a schedule to add someone.</li>`;

    const up = data.shifts.filter((sh) => sh.date >= today && person(sh.pid))
      .sort((a, b) => (a.date + (a.start || "99")).localeCompare(b.date + (b.start || "99"))).slice(0, 12);
    $("#upcomingList").innerHTML = up.length ? up.map((sh) => {
      const p = person(sh.pid), d = parseYmd(sh.date);
      return `<li class="click dated${sh.job2 ? " job2-row" : ""}" data-shift="${sh.id}"><span class="date-badge"><b>${d.getDate()}</b><span>${esc(d.toLocaleDateString(undefined, { weekday: "short" }))}</span></span>` +
        `${badge(p, true, sh.job2)}<div class="grow"><div class="title">${esc(p.name)}${sh.job2 ? `<span class="job-tag">${esc(job2Name(p))}</span>` : ""}</div><div class="sub">${esc(fmtRange(sh.start, sh.end))}${sh.note ? " · " + esc(sh.note) : ""}</div></div>` +
        `${!sh.job2 && tradesOn() && grabOf(sh.id) ? '<span class="together-tag grab">Up for grabs</span>' : ""}</li>`;
    }).join("") : `<li class="empty">No shifts coming up.</li>`;
  }

  // ------------------------------------------------------------------ settings tab
  const inviteLink = () => location.origin + location.pathname + "?join=" + (data.group ? data.group.code : "");
  function renderSettings() {
    const g = data.group || {};
    $("#groupName").textContent = g.name || "";
    $("#groupCode").textContent = g.code ? g.code.slice(0, 3) + " " + g.code.slice(3) : "";
    $("#groupCount").textContent = `${data.people.length} ${data.people.length === 1 ? "person" : "people"} on the calendar`;
    $("#meNow").textContent = me() ? me().name : "nobody yet";
    $("#appVersion").textContent = VERSION;
    renderNotif();
  }
  async function invite() {
    const g = data.group; if (!g) return;
    const text = `Join "${g.name}" on Shift Match to see the days we work together. Code: ${g.code}`;
    if (navigator.share) { try { await navigator.share({ title: "Shift Match", text, url: inviteLink() }); return; } catch (e) { if (e && e.name === "AbortError") return; } }
    try { await navigator.clipboard.writeText(text + "\n" + inviteLink()); toast("Invite copied. Paste it in a message to your friends."); }
    catch (e) { prompt("Copy this and send it to your friends:", text + " " + inviteLink()); }
  }

  function render() {
    DAYS = byDate(); DAYS2 = byDate(true);
    if (screen() !== "app") return;
    if (tab === "calendar") renderCalendar();
    else if (tab === "schedules") renderSchedules();
    else if (tab === "trades") renderTrades();
    else renderSettings();
    if ($("#dayDialog").open) renderDay();
    renderTradeBadge();
  }

  // ------------------------------------------------------------------ reading pictures with the AI (through the group's server)
  function shrink(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const MAX = 2000, s = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
        const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL("image/jpeg", 0.86));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That file isn't a picture this phone can open. Try a screenshot or a JPG/PNG.")); };
      img.src = url;
    });
  }
  function parseAI(content) {
    const s = String(content).replace(/<think>[\s\S]*?<\/think>/gi, "");
    const a = s.indexOf("{"), b = s.lastIndexOf("}");
    if (a < 0 || b < a) throw new Error("The AI couldn't make out a schedule in that picture.");
    let j; try { j = JSON.parse(s.slice(a, b + 1)); } catch (e) { throw new Error("The AI's answer was garbled. Try again."); }
    const shifts = (Array.isArray(j.shifts) ? j.shifts : []).map((x) => ({
      date: String(x.date || "").trim(), start: normTime(x.start), end: normTime(x.end), note: String(x.note || "").trim().slice(0, 80),
    })).filter((x) => validYmd(x.date));
    return { found: j.person_found !== false, shifts, notes: String(j.notes || "").trim() };
  }
  async function readPicture(file, name) {
    const img = await shrink(file);
    try { return parseAI(await DB.readSchedule(img, name, todayStr())); }
    catch (e) {
      if (e.kind !== "busy") throw e;
      // Groq's free plan sometimes says "busy" for a moment: wait a few seconds and try once more
      $("#readingText").textContent = "The AI is busy, trying again...";
      await new Promise((r) => setTimeout(r, 5000));
      return parseAI(await DB.readSchedule(img, name, todayStr()));
    }
  }

  // ------------------------------------------------------------------ upload flow
  let up = null;   // { files, urls, step: "who"|"reading"|"review", pid, name }
  function startUpload(files) {
    files = Array.from(files || []).filter((f) => /^image\//.test(f.type) || /\.(heic|heif|jpe?g|png|webp|gif)$/i.test(f.name));
    if (!files.length) { toast("Pick a picture of a schedule"); return; }
    if (up) up.urls.forEach((u) => URL.revokeObjectURL(u));
    up = { files, urls: files.map((f) => URL.createObjectURL(f)), step: "who", pid: LS.get("sm_lastWho", ""), job2: false };
    if (!person(up.pid)) up.pid = me() ? data.me : "new";
    $("#thumbs").innerHTML = up.urls.map((u, i) => `<img src="${u}" alt="Schedule picture ${i + 1}">`).join("");
    $("#uploadForm").elements.newName.value = "";
    renderUpload();
    openDlg($("#uploadDialog"));
  }
  function renderUpload() {
    if (!up) return;
    $("#stepWho").hidden = up.step !== "who";
    $("#stepReading").hidden = up.step !== "reading";
    $("#stepReview").hidden = up.step !== "review";
    $("#uploadMsg").textContent = up.msg || ""; $("#uploadMsg").className = "msg";
    const go = $("#uploadGo");
    go.disabled = up.step === "reading" || !!up.saving;
    if (up.step === "who") {
      $("#uploadTitle").textContent = "Whose schedule is this?";
      $("#uploadWho").innerHTML = data.people.map((p) =>
        `<label><input type="radio" name="who" value="${p.id}"${up.pid === p.id ? " checked" : ""}><span><i class="dot" style="background:var(--p${p.color % COLORS})"></i>${esc(p.name)}${isMe(p) ? " (you)" : ""}</span></label>`).join("") +
        `<label><input type="radio" name="who" value="new"${up.pid === "new" ? " checked" : ""}><span>+ New person</span></label>`;
      $("#newPersonField").hidden = up.pid !== "new";
      const p2 = person(up.pid);
      if (!(p2 && p2.job2)) up.job2 = false;
      $("#uploadJobWrap").hidden = !(p2 && p2.job2);
      if (p2 && p2.job2) $("#uploadJob").innerHTML = jobSeg("upjob", p2, up.job2);
      go.textContent = "Read schedule";
    } else if (up.step === "reading") {
      $("#uploadTitle").textContent = "Reading " + up.name + "'s " + (up.job2 ? job2Name(person(up.pid)) + " " : "") + "schedule";
      go.textContent = "Reading...";
    } else {
      $("#uploadTitle").textContent = up.name + "'s " + (up.job2 ? job2Name(person(up.pid)) + " " : "") + "shifts";
      const n = $$("#reviewList li").filter((li) => $(".tick", li).checked).length;
      go.textContent = up.saving ? "Saving..." : n ? `Save ${n} ${n === 1 ? "shift" : "shifts"}` : "Save";
    }
  }
  function reviewRow(sh) {
    const day = validYmd(sh.date) ? fmtDay(sh.date, { weekday: "short" }) : "";
    return `<li><input type="checkbox" class="tick" checked aria-label="Keep this shift">` +
      `<div class="row" style="gap:8px;flex-wrap:nowrap"><input class="mini" type="date" name="d" value="${esc(sh.date)}" aria-label="Date" style="flex:1"><span class="small muted" style="min-width:30px">${esc(day)}</span></div>` +
      `<div class="times"><input class="mini" type="time" name="s" value="${esc(sh.start)}" aria-label="Starts"><span class="dash">–</span><input class="mini" type="time" name="e" value="${esc(sh.end)}" aria-label="Ends"></div>` +
      `<input type="hidden" name="n" value="${esc(sh.note || "")}"></li>`;
  }
  async function uploadGo() {
    const msg = $("#uploadMsg");
    if (up.step === "who") {
      const f = $("#uploadForm").elements;
      let name;
      if (up.pid === "new") {
        name = f.newName.value.trim();
        if (!name) { msg.textContent = "Type their name the way it's written on the schedule."; f.newName.focus(); return; }
        const same = findPersonByName(name); if (same) { up.pid = same.id; name = same.name; }
      } else if (person(up.pid)) name = person(up.pid).name;
      else { msg.textContent = "Pick whose schedule it is."; return; }
      up.name = name; up.step = "reading"; up.msg = ""; renderUpload();
      const found = [], notes = []; let missing = 0;
      try {
        for (let i = 0; i < up.files.length; i++) {
          $("#readingText").textContent = up.files.length > 1 ? `Reading picture ${i + 1} of ${up.files.length}...` : "Reading the schedule...";
          const r = await readPicture(up.files[i], name);
          if (!r.found) missing++;
          found.push(...r.shifts); if (r.notes) notes.push(r.notes);
        }
      } catch (e) {
        if (!up) return;
        up.step = "who"; up.msg = e.message; renderUpload(); return;
      }
      if (!up || !$("#uploadDialog").open) return;
      const seen = new Set(), rows = [];
      found.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)).forEach((s) => { const k = s.date + s.start; if (!seen.has(k)) { seen.add(k); rows.push(s); } });
      up.step = "review";
      $("#reviewList").innerHTML = rows.map(reviewRow).join("");
      const note = [];
      if (!rows.length) note.push(missing ? `Couldn't find "${name}" on ${up.files.length > 1 ? "these pictures" : "this picture"}. Check the name matches the schedule, or add the days by hand.` : "No shifts were found. You can add the days by hand.");
      else if (missing) note.push(`"${name}" wasn't found on one of the pictures.`);
      if (notes.length) note.push("AI: " + notes.join(" "));
      $("#aiNote").hidden = !note.length; $("#aiNote").textContent = note.join(" ");
      renderUpload();
      return;
    }
    if (up.step === "review" && !up.saving) {
      const rows = $$("#reviewList li").filter((li) => $(".tick", li).checked).map((li) => ({
        date: $('[name="d"]', li).value, start: $('[name="s"]', li).value, end: $('[name="e"]', li).value, note: $('[name="n"]', li).value,
      }));
      if (rows.some((r) => !validYmd(r.date))) { msg.textContent = "One of the days has no date. Fix it or untick it."; return; }
      if (rows.some((r) => !!r.start !== !!r.end)) { msg.textContent = "Give each shift both times, or leave both empty."; return; }
      if (!rows.length) { msg.textContent = "Nothing ticked to save."; return; }
      up.saving = true; renderUpload();
      const u = up;
      try {
        await change(async () => {
          let pid = u.pid !== "new" && person(u.pid) ? u.pid : (findPersonByName(u.name) || {}).id;
          if (!pid) pid = (await DB.addPerson(groupId, u.name, nextColor())).id;
          await DB.replaceShifts(groupId, pid, rows, u.job2 && !!(person(pid) || {}).job2);
          off.delete(pid); saveOff(); LS.set("sm_lastWho", pid);
        });
      } catch (e) { u.saving = false; if (up === u) { up.msg = e.message; renderUpload(); } return; }
      const fd = parseYmd(rows.map((r) => r.date).sort()[0]);
      viewY = fd.getFullYear(); viewM = fd.getMonth(); calAnim = true;
      closeDlg($("#uploadDialog"));
      toast(`Saved ${rows.length} ${rows.length === 1 ? "shift" : "shifts"} for ${u.name}${u.job2 ? " at " + job2Name(person(u.pid)) : ""}`);
      showTab("calendar");
    }
  }

  // ------------------------------------------------------------------ shift + person dialogs
  // the two-button "which job" picker, for someone with a second job
  const jobSeg = (name, p, j2) => `<label><input type="radio" name="${name}" value="1"${j2 ? "" : " checked"}><span>${esc(jobName())}</span></label>` +
    `<label><input type="radio" name="${name}" value="2"${j2 ? " checked" : ""}><span>${esc(job2Name(p))}</span></label>`;
  function renderShiftJob(pid, j2) {
    const p = person(pid), on = !!(p && p.job2);
    $("#shiftJobWrap").hidden = !on;
    $("#shiftJob").innerHTML = on ? jobSeg("job", p, j2) : "";
  }
  let editShift = null;
  function openShift(sh, date, pre) {
    if (!data.people.length) { toast("Add a person first"); openPerson(null); return; }
    pre = pre || {};
    editShift = sh || null;
    const f = $("#shiftForm").elements;
    const pid = sh ? sh.pid : person(pre.pid) ? pre.pid : (me() ? data.me : data.people[0].id);
    const j2 = sh ? !!sh.job2 : !!pre.job2;
    $("#shiftTitle").textContent = (sh ? "Edit " : "Add ") + (j2 ? job2Name(person(pid)) + " hours" : "a shift").replace(/^Edit a shift$/, "Edit shift");
    $("#shiftWho").innerHTML = data.people.map((p) =>
      `<label><input type="radio" name="pid" value="${p.id}"${p.id === pid ? " checked" : ""}><span><i class="dot" style="background:var(--p${p.color % COLORS})"></i>${esc(p.name)}</span></label>`).join("");
    renderShiftJob(pid, j2);
    f.date.value = sh ? sh.date : (date || todayStr());
    f.start.value = sh ? sh.start : ""; f.end.value = sh ? sh.end : ""; f.note.value = sh ? sh.note || "" : "";
    $("#shiftDelete").hidden = !sh; $("#shiftMsg").textContent = "";
    renderShiftTrade(sh);
    openDlg($("#shiftDialog"));
  }
  // one-tap trading from the shift itself
  function renderShiftTrade(sh) {
    const box = $("#shiftTrade");
    if (!sh || sh.job2 || !tradesOn() || !me() || started(sh)) { box.hidden = true; box.innerHTML = ""; return; }
    const grab = grabOf(sh.id), pending = openFor(sh.id), mine = sh.pid === data.me;
    let h = "";
    if (grab && grab.from !== data.me) h = `<p><b>Up for grabs</b> from ${esc(pname(grab.from))}${grab.note ? ": “" + esc(grab.note) + "”" : ""}</p><div class="row"><button type="button" class="btn primary" data-action="tradeTake" data-trade="${grab.id}" data-busy="Taking...">Take this shift</button></div>`;
    else if (grab) h = `<p><b>Your shift is up for grabs.</b> It's still yours until someone takes it.</p><div class="row"><button type="button" class="btn" data-action="tradeCancel" data-trade="${grab.id}" data-busy="...">Take it back</button></div>`;
    else if (mine) h = `<div class="row"><button type="button" class="btn" data-action="tradeFromShift" data-kind="giveaway"><svg class="ic"><use href="#i-give"/></svg>Give away</button><button type="button" class="btn" data-action="tradeFromShift" data-kind="swap"><svg class="ic"><use href="#i-swap"/></svg>Swap</button></div>`;
    else h = `<div class="row"><button type="button" class="btn" data-action="tradeFromShift" data-kind="pickup"><svg class="ic"><use href="#i-ask"/></svg>Ask for it</button><button type="button" class="btn" data-action="tradeFromShift" data-kind="swap"><svg class="ic"><use href="#i-swap"/></svg>Swap for one of mine</button></div>`;
    if (pending.length) h += `<p class="hint small">Changing the date or hours of this shift (or deleting it) cancels its ${pending.length === 1 ? "open trade" : pending.length + " open trades"}.</p>`;
    box.innerHTML = h; box.hidden = false;
  }
  $("#shiftForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const f = ev.target.elements, pid = (ev.target.querySelector('input[name="pid"]:checked') || {}).value;
    const m = $("#shiftMsg");
    if (!person(pid)) { m.textContent = "Pick who works this shift."; return; }
    if (!validYmd(f.date.value)) { m.textContent = "Pick a date."; return; }
    if (!!f.start.value !== !!f.end.value) { m.textContent = "Add both times, or leave both empty."; return; }
    const p = person(pid), j2 = !!(p && p.job2) && (ev.target.querySelector('input[name="job"]:checked') || {}).value === "2";
    const v = { id: editShift ? editShift.id : undefined, pid, date: f.date.value, start: f.start.value, end: f.end.value, note: f.note.value.trim().slice(0, 80), job2: j2 };
    const was = editShift;
    busy(ev.target.querySelector('button[type="submit"]'), async () => {
      try { await change(() => DB.saveShift(groupId, v)); closeDlg($("#shiftDialog")); toast((was ? "Shift updated" : "Shift added") + (j2 ? " (" + job2Name(p) + ")" : "")); }
      catch (e) { m.textContent = e.message; }
    });
  });

  let editPerson = null;
  function openPerson(p) {
    editPerson = p || null;
    const f = $("#personForm").elements;
    $("#personTitle").textContent = p ? "Edit " + p.name : "Add a person";
    f.name.value = p ? p.name : "";
    f.job2.value = p ? p.job2 || "" : "";
    const color = p ? p.color : nextColor();
    $("#colorPicker").innerHTML = Array.from({ length: COLORS }, (_, i) =>
      `<label><input type="radio" name="color" value="${i}"${i === color % COLORS ? " checked" : ""} aria-label="Colour ${i + 1}"><span style="--pc:var(--p${i})"></span></label>`).join("");
    const n = p ? data.shifts.filter((sh) => sh.pid === p.id && !sh.job2).length : 0;
    $("#personShifts").textContent = (isMe(p) ? "This is you. Shift notifications on this phone are for your shifts. " : "") +
      (p ? `${n} ${n === 1 ? "shift" : "shifts"} coming up or recent. To add more, upload another picture of ${isMe(p) ? "your" : "their"} schedule.` : "Then upload their schedule picture, or add shifts by tapping a day on the calendar.");
    $("#personDelete").hidden = !p || isMe(p); $("#personMsg").textContent = "";
    renderPersonJob2();
    openDlg($("#personDialog"));
  }
  // their other job's hours, right on their profile (greyed colour)
  function renderPersonJob2() {
    const p = editPerson, box = $("#personJob2");
    if (!p || !p.job2) { box.hidden = true; box.innerHTML = ""; return; }
    const today = todayStr();
    const list = data.shifts.filter((sh) => sh.pid === p.id && sh.job2 && sh.date >= today).sort((a, b) => (a.date + (a.start || "")).localeCompare(b.date + (b.start || "")));
    box.setAttribute("style", pc2(p));
    box.innerHTML = `<h3>${esc(p.job2)} hours</h3>` +
      (list.length ? `<ul>${list.slice(0, 14).map((sh) => `<li data-shift="${sh.id}"><b>${esc(fmtDay(sh.date))}</b><span>${esc(fmtRange(sh.start, sh.end))}</span></li>`).join("")}</ul>`
        : `<p class="hint small">No ${esc(p.job2)} hours coming up.</p>`) +
      `<div class="row"><button type="button" class="btn" data-action="addJob2Shift"><svg class="ic"><use href="#i-plus"/></svg>Add ${esc(p.job2)} hours</button></div>` +
      `<p class="hint small">${esc(p.job2)} shifts show on the calendar in a greyed colour. They don't count as working together and aren't in pay.</p>`;
    box.hidden = false;
  }
  $("#personForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const f = ev.target.elements, name = f.name.value.trim(), color = +((ev.target.querySelector('input[name="color"]:checked') || {}).value || 0), job2 = f.job2.value.trim().slice(0, 30);
    const same = findPersonByName(name), m = $("#personMsg"), was = editPerson;
    if (!name) { m.textContent = "Type a name."; return; }
    if (same && same !== editPerson) { m.textContent = name + " is already in the group."; return; }
    busy(ev.target.querySelector('button[type="submit"]'), async () => {
      try {
        await change(async () => {
          if (was) return DB.updatePerson(was.id, { name, color, job2 });
          const np = await DB.addPerson(groupId, name, color);
          if (job2) await DB.updatePerson(np.id, { name, color, job2 });
        });
        closeDlg($("#personDialog")); toast(was ? "Saved" : name + " added");
      } catch (e) { m.textContent = e.message; }
    });
  });

  // ------------------------------------------------------------------ backup (a file with the group's people and shifts)
  function exportData() {
    const blob = new Blob([JSON.stringify({ app: "shift-match", version: VERSION, saved: new Date().toISOString(), group: data.group && data.group.name, people: data.people, shifts: data.shifts }, null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `shift-match-backup-${todayStr()}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast("Backup saved to your downloads.");
  }

  // ------------------------------------------------------------------ your shifts: who you're working with
  function withWhom(sh) {
    const mine = span(sh), together = [], sameDay = [];
    for (const p of data.people) {
      if (p.id === sh.pid) continue;
      const theirs = data.shifts.filter((o) => o.pid === p.id && o.date === sh.date && !o.job2);
      if (!theirs.length) continue;
      const parts = [];
      let unknown = false;
      for (const o of theirs) {
        const s = span(o);
        if (!mine || !s) { unknown = true; continue; }
        const a = Math.max(mine[0], s[0]), b = Math.min(mine[1], s[1]);
        if (b > a) parts.push(a <= mine[0] && b >= mine[1] ? "whole shift" : fmtRange(fromMins(a), fromMins(b)));
      }
      if (parts.length) together.push({ p, when: parts.join(", ") });
      else if (unknown) sameDay.push(p);
    }
    return { together, sameDay };
  }
  function withText(sh, long) {
    if (sh.job2) return "At " + jobLabel(sh) + ".";
    const w = withWhom(sh);
    if (!w.together.length && !w.sameDay.length) return "No one else in the group is working then.";
    let t = w.together.length ? "With " + names(w.together.map((x) => x.p)) : "";
    if (long && w.together.length) t = "With " + w.together.map((x) => `${x.p.name} (${x.when})`).join(", ");
    if (w.sameDay.length) t += (t ? ". " : "") + names(w.sameDay) + (w.sameDay.length === 1 ? " also works" : " also work") + " that day";
    return t + ".";
  }
  const shiftStart = (sh) => { const d = parseYmd(sh.date); d.setMinutes(mins(sh.start) || 0); return d.getTime(); };
  function myNextShift() {
    const nowT = Date.now(), today = todayStr();
    return data.shifts.filter((sh) => sh.pid === data.me && (sh.start ? shiftStart(sh) + ((span(sh) || [0, 0])[1] - (span(sh) || [0, 0])[0]) * 60000 > nowT : sh.date >= today))
      .sort((a, b) => (a.date + (a.start || "")).localeCompare(b.date + (b.start || "")))[0];
  }
  function renderMeNext() {
    const sh = myNextShift(), box = $("#meNext");
    box.hidden = !sh;
    if (!sh) return;
    const st = sh.start ? shiftStart(sh) : 0;
    const label = (sh.start && st <= Date.now() ? "You're working now" : sh.date === todayStr() ? "Your shift today" : "Your next shift") + (sh.job2 ? " · " + jobLabel(sh) : "");
    box.dataset.day = sh.date;
    box.setAttribute("style", sh.job2 ? pc2(me()) : `--pc:var(--p${(me() ? me().color : 0) % COLORS})`);
    $("#meNextLabel").textContent = label;
    $("#meNextWhen").textContent = (sh.date === todayStr() ? "Today" : fmtDay(sh.date, { weekday: "long", month: "short", day: "numeric" })) + " · " + fmtRange(sh.start, sh.end);
    $("#meNextWith").textContent = withText(sh, true);
  }

  // ------------------------------------------------------------------ notifications (only for this phone's person, while the app is open)
  const LEAD_DEFAULT = 60;
  const canNotify = () => "Notification" in window && "serviceWorker" in navigator;
  const standalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const notifOn = () => LS.get("sm_notify", false) && canNotify() && Notification.permission === "granted";
  const lead = () => +LS.get("sm_lead", LEAD_DEFAULT) || LEAD_DEFAULT;
  function inText(ms) {
    const m = Math.max(1, Math.round(ms / 60000));
    if (m < 60) return `in ${m} min`;
    const h = Math.floor(m / 60), r = m % 60;
    return `in ${h} hr${h > 1 ? "s" : ""}${r >= 5 ? " " + r + " min" : ""}`;
  }
  async function showNote(title, body, tag) {
    const opts = { body, tag, icon: "icon-192.png", badge: "icon-192.png", data: { url: "./" } };
    const reg = await navigator.serviceWorker.getRegistration().catch(() => null);
    if (reg && reg.showNotification) return reg.showNotification(title, opts);
    return new Notification(title, opts);
  }
  function shiftNote(sh) {
    const ms = shiftStart(sh) - Date.now();
    return {
      title: `${sh.job2 ? jobLabel(sh) : "Work"} ${ms > 0 ? inText(ms) : "now"} · ${fmtTime(sh.start)}`,
      body: `${sh.date === todayStr() ? "Today" : fmtDay(sh.date)} · ${fmtRange(sh.start, sh.end)}${sh.note ? " (" + sh.note + ")" : ""}\n${withText(sh, true)}`,
    };
  }
  let notifT;
  async function checkReminders() {
    clearTimeout(notifT);
    if (!notifOn() || !data.me) return;
    const nowT = Date.now(), L = lead() * 60000, sent = LS.get("sm_sent", {});
    let nextAt = Infinity;
    for (const sh of data.shifts) {
      if (sh.pid !== data.me || !sh.start) continue;
      const st = shiftStart(sh), at = st - L, key = [sh.id, sh.date, sh.start, lead()].join("|");
      if (nowT >= st) continue;
      if (nowT >= at) {
        if (!sent[key]) { const n = shiftNote(sh); try { await showNote(n.title, n.body, "shift-" + sh.id); sent[key] = nowT; } catch (e) {} }
      } else nextAt = Math.min(nextAt, at);
    }
    for (const k in sent) if (nowT - sent[k] > 14 * 864e5) delete sent[k];
    LS.set("sm_sent", sent);
    if (nextAt < Infinity) notifT = setTimeout(checkReminders, Math.min(nextAt - nowT + 500, 2147483000));
  }
  function renderNotif() {
    const on = notifOn(), m = $("#notifMsg");
    $("#notifBtn").textContent = on ? "Turn off" : "Turn on";
    $("#notifBtn").classList.toggle("primary", !on);
    $("#notifTest").hidden = !on;
    $("#leadSelect").value = String(lead());
    $("#meName2").textContent = me() ? me().name : "your";
    m.className = "msg" + (on ? " ok" : "");
    if (on) m.textContent = "On. You'll get a notification " + $("#leadSelect").selectedOptions[0].textContent.toLowerCase() + " each of your shifts.";
    else if (!canNotify() && isIOS() && !standalone()) m.textContent = "On iPhone: open this in Safari, tap Share > Add to Home Screen, then open the app from your Home Screen to turn notifications on.";
    else if (!canNotify()) m.textContent = "This browser can't show notifications.";
    else if (Notification.permission === "denied") m.textContent = "Notifications are blocked. Turn them on in your phone's Settings > Notifications > Shift Match.";
    else m.textContent = "";
  }
  async function toggleNotif() {
    if (notifOn()) { LS.set("sm_notify", false); clearTimeout(notifT); renderNotif(); toast("Notifications off"); return; }
    if (!canNotify()) { renderNotif(); return; }
    let perm = Notification.permission;
    if (perm === "default") { try { perm = await Notification.requestPermission(); } catch (e) { perm = "denied"; } }
    if (perm !== "granted") { renderNotif(); return; }
    LS.set("sm_notify", true);
    renderNotif(); toast("Notifications on");
    checkReminders();
  }
  async function testNotif() {
    const sh = myNextShift();
    if (sh && sh.start) { const n = shiftNote(sh); await showNote(n.title, n.body, "test"); }
    else await showNote("Shift Match test", "Notifications work. Upload your schedule to get reminders before your shifts.", "test");
  }
  $("#leadSelect").addEventListener("change", (ev) => { LS.set("sm_lead", +ev.target.value); renderNotif(); checkReminders(); });

  // ------------------------------------------------------------------ trades: swap, give away (up for grabs), ask for a shift
  // The database does the real work (supabase/02_trades.sql): it checks who's allowed, refuses double-bookings, moves the
  // shifts and closes the trade in one go, and lets only the first taker win. The app shows the result, then refreshes.
  const tradesOn = () => Array.isArray(data.trades);
  const trades = () => data.trades || [];
  const shiftById = (id) => data.shifts.find((s) => s.id === id);
  const KIND_WORD = { swap: "swap", giveaway: "up-for-grabs post", pickup: "request" };
  // a shift can be traded until it starts (one with no hours: until its day is over)
  const started = (x) => !x || (x.start ? shiftStart(x) : parseYmd(x.date).getTime() + 864e5) <= Date.now();
  const pname = (id) => (person(id) ? person(id).name : "Someone");
  const shiftLine = (x) => `${fmtDay(x.date, { weekday: "short", month: "short", day: "numeric" })} · ${fmtRange(x.start, x.end)}`;
  // an open trade whose shift(s) already started can't happen any more: show it as missed
  const live = (t) => t.status === "open" && !started(t.s) && !(t.o && started(t.o));
  const openFor = (shiftId) => trades().filter((t) => live(t) && (t.shift === shiftId || t.other === shiftId));
  // the database's messages say "12:00–20:00"; say it the way the rest of the app does
  const nice = (msg) => String(msg || "").replace(/(\d{2}:\d{2})–(\d{2}:\d{2})/g, (_, a, b) => fmtRange(a, b));
  // would this person be double-booked by working shift x? (same rule as the database's shift_clash; skip = shifts they'd give up)
  function clashFor(pid, x, skip) {
    const base = parseYmd(x.date).getTime();
    const rng = (s) => { const sp = span(s); if (!sp) return null; const off = Math.round((parseYmd(s.date).getTime() - base) / 6e4); return [sp[0] + off, sp[1] + off]; };
    const r = rng(x);
    return data.shifts.find((s) => {
      if (s.pid !== pid || s.id === x.id || (skip || []).includes(s.id) || Math.abs(parseYmd(s.date).getTime() - base) > 1.5 * 864e5) return false;
      const q = rng(s);
      return (r && q && q[0] < r[1] && r[0] < q[1]) || ((!x.start || !s.start) && s.date === x.date);
    });
  }
  const grabOf = (shiftId) => trades().find((t) => live(t) && t.kind === "giveaway" && t.shift === shiftId);
  function tradeLists() {
    const all = trades(), mine = data.me;
    return {
      forMe: all.filter((t) => live(t) && t.to === mine),
      grabs: all.filter((t) => live(t) && t.kind === "giveaway").sort((a, b) => (a.s.date + a.s.start).localeCompare(b.s.date + b.s.start)),
      mine: all.filter((t) => live(t) && t.kind !== "giveaway" && t.from === mine),
      past: all.filter((t) => !live(t)).sort((a, b) => String(b.closed || b.created).localeCompare(String(a.closed || a.created))).slice(0, 20),
    };
  }
  function renderTradeBadge() {
    const b = $("#tradeBadge"); if (!b) return;
    const l = tradesOn() && data.me ? tradeLists() : null;
    const n = l ? l.forMe.length + l.grabs.filter((t) => t.from !== data.me).length : 0;
    b.textContent = n > 9 ? "9+" : String(n); b.hidden = !n;
  }
  const quote = (t) => (t.note ? `<p class="trade-note">“${esc(t.note)}”</p>` : "");
  const row = (label, x, cls) => `<div class="trade-row${cls ? " " + cls : ""}"><span>${label}</span><b>${esc(shiftLine(x))}</b></div>`;
  function tradeCard(t, mode) {
    const from = person(t.from), to = person(t.to);
    let head = "", body = "", acts = "";
    if (mode === "forme" && t.kind === "swap") {
      head = `${esc(pname(t.from))} wants to swap with you`;
      body = row("You give", t.o, "give") + row("You get", t.s, "get");
      acts = `<button type="button" class="btn" data-action="tradeDecline" data-trade="${t.id}" data-busy="...">Decline</button><button type="button" class="btn primary" data-action="tradeAccept" data-trade="${t.id}" data-busy="Swapping...">Accept swap</button>`;
    } else if (mode === "forme") {
      head = `${esc(pname(t.from))} is asking for your shift`;
      body = row("Your shift", t.s, "give");
      acts = `<button type="button" class="btn" data-action="tradeDecline" data-trade="${t.id}" data-busy="...">Decline</button><button type="button" class="btn primary" data-action="tradeAccept" data-trade="${t.id}" data-busy="Giving...">Give it to ${esc(pname(t.from))}</button>`;
    } else if (mode === "grab") {
      const mineToo = t.from === data.me;
      head = mineToo ? "Your shift is up for grabs" : `${esc(pname(t.from))}'s shift is up for grabs`;
      body = row(mineToo ? "Waiting for someone to take it" : "Shift", t.s, mineToo ? "" : "get");
      acts = mineToo ? `<button type="button" class="btn danger-ghost" data-action="tradeCancel" data-trade="${t.id}" data-busy="...">Take it back</button>`
        : `<button type="button" class="btn primary" data-action="tradeTake" data-trade="${t.id}" data-busy="Taking...">Take it</button>`;
    } else {
      head = t.kind === "swap" ? `Swap with ${esc(pname(t.to))}` : `Asked ${esc(pname(t.to))} for their shift`;
      body = t.kind === "swap" ? row("You give", t.s, "give") + row("You get", t.o, "get") : row("You'd get", t.s, "get");
      acts = `<span class="waiting">Waiting for ${esc(pname(t.to))}</span><button type="button" class="btn danger-ghost" data-action="tradeCancel" data-trade="${t.id}" data-busy="...">Cancel</button>`;
    }
    const who = [from, mode === "grab" ? null : to].filter(Boolean);
    return `<div class="card trade m" data-kind="${t.kind}"><div class="trade-head"><div class="stack">${who.map((p) => badge(p, true)).join("")}</div><b>${head}</b></div>${body}${quote(t)}<div class="trade-acts">${acts}</div></div>`;
  }
  function pastText(t) {
    const f = pname(t.from), to = pname(t.to), by = pname(t.closedBy);
    if (t.status === "open") return { title: `Missed: the shift started before anyone answered`, cls: "" };
    if (t.status === "done") {
      if (t.kind === "giveaway") return { title: `${by} took ${f}'s shift`, cls: "pos" };
      if (t.kind === "pickup") return { title: `${to} gave ${f} their shift`, cls: "pos" };
      return { title: `${f} and ${to} swapped shifts`, cls: "pos" };
    }
    if (t.status === "declined") return { title: `${to} said no to ${f}'s ${KIND_WORD[t.kind]}`, cls: "neg" };
    if (t.status === "cancelled") return { title: `${f} cancelled their ${KIND_WORD[t.kind]}`, cls: "" };
    return { title: `${f}'s ${KIND_WORD[t.kind]} closed: ${t.reason || "it can't happen any more"}`, cls: "" };
  }
  function renderTrades() {
    const on = tradesOn();
    $("#tradesOff").hidden = on; $("#tradesMain").hidden = !on;
    if (!on) return;
    const l = tradeLists();
    $("#tradesForMe").innerHTML = l.forMe.length ? `<div class="section-head m"><h2>Waiting for your answer</h2></div>` + l.forMe.map((t) => tradeCard(t, "forme")).join("") : "";
    $("#tradesGrabs").innerHTML = l.grabs.length ? l.grabs.map((t) => tradeCard(t, "grab")).join("")
      : `<p class="hint">Nothing up for grabs right now. Can't make a shift? Tap <b>Give one away</b> and anyone in the group can take it.</p>`;
    $("#tradesMineWrap").hidden = !l.mine.length;
    $("#tradesMine").innerHTML = l.mine.map((t) => tradeCard(t, "mine")).join("");
    $("#tradesPastWrap").hidden = !l.past.length;
    $("#tradesPast").innerHTML = l.past.map((t) => {
      const p = pastText(t);
      const lines = t.kind === "swap" && t.o ? `${shiftLine(t.s)} ⇄ ${shiftLine(t.o)}` : shiftLine(t.s);
      return `<li><span class="status-dot ${p.cls}" aria-hidden="true"></span><div class="grow"><div class="title wrap">${esc(p.title)}</div><div class="sub">${esc(lines)}</div></div></li>`;
    }).join("");
  }

  // the "make a trade" sheet
  let tr = null;   // { kind, mine, theirs }
  function openTrade(kind, pre) {
    if (!tradesOn()) { toast("Trading isn't switched on yet."); return; }
    if (!me()) { toast("Pick who you are first (Settings)."); return; }
    tr = Object.assign({ kind, mine: null, theirs: null }, pre || {});
    $("#tradeForm").elements.note.value = "";
    $$('#tradeKind input').forEach((i) => { i.checked = i.value === kind; });
    renderTradeSheet();
    openDlg($("#tradeDialog"));
  }
  const upcoming = (pred) => data.shifts.filter((s) => person(s.pid) && !s.job2 && !started(s) && pred(s))
    .sort((a, b) => (a.date + (a.start || "99")).localeCompare(b.date + (b.start || "99")));
  function pickItem(name, sh, checked, extra, blocked) {
    const p = person(sh.pid);
    return `<li><label${blocked ? ' class="blocked"' : ""}><input type="radio" name="${name}" value="${sh.id}"${checked && !blocked ? " checked" : ""}${blocked ? " disabled" : ""}>${badge(p, true)}<span class="grow"><b>${esc(shiftLine(sh))}</b><small>${esc(p.name)}${sh.note ? " · " + esc(sh.note) : ""}${extra ? " · " + esc(extra) : ""}${blocked ? " · you already work then" : ""}</small></span></label></li>`;
  }
  function renderTradeSheet() {
    const k = tr.kind, mineList = upcoming((s) => s.pid === data.me), theirList = upcoming((s) => s.pid !== data.me);
    if (tr.mine && !mineList.some((s) => s.id === tr.mine)) tr.mine = null;
    if (tr.theirs && !theirList.some((s) => s.id === tr.theirs)) tr.theirs = null;
    $("#tradeHelp").textContent = k === "swap" ? "Pick your shift, then the one you'd like instead. They get a request to accept."
      : k === "giveaway" ? "Pick your shift. Anyone in the group can take it: first come, first served. It's yours until someone does."
      : "Pick the shift you'd like. Its owner gets a request to accept.";
    $("#tradeMineWrap").hidden = k === "pickup";
    $("#tradeTheirsWrap").hidden = k === "giveaway";
    $("#tradeMineLabel").textContent = k === "swap" ? "1. Your shift" : "Your shift";
    $("#tradeTheirsLabel").textContent = k === "swap" ? "2. The shift you want" : "The shift you want";
    $("#tradeMine").innerHTML = mineList.length ? mineList.map((s) => pickItem("mine", s, s.id === tr.mine, grabOf(s.id) ? "up for grabs" : "")).join("")
      : `<li class="empty">You have no upcoming shifts. Upload your schedule first.</li>`;
    // shifts I can't take because I'd be double-booked (for a swap, my offered shift doesn't count: I'd be giving it up)
    const skip = k === "swap" && tr.mine ? [tr.mine] : [];
    const blocked = (s) => !!clashFor(data.me, s, skip);
    if (tr.theirs && shiftById(tr.theirs) && blocked(shiftById(tr.theirs))) tr.theirs = null;
    $("#tradeTheirs").innerHTML = theirList.length ? theirList.map((s) => pickItem("theirs", s, s.id === tr.theirs, grabOf(s.id) ? "up for grabs" : "", blocked(s))).join("")
      : `<li class="empty">Nobody else has upcoming shifts yet.</li>`;
    $("#tradeSend").textContent = k === "swap" ? "Send swap request" : k === "giveaway" ? "Put it up for grabs" : "Send request";
    $("#tradeMsg").textContent = "";
  }
  $("#tradeKind").addEventListener("change", (ev) => { tr.kind = ev.target.value; renderTradeSheet(); });
  $("#tradeMine").addEventListener("change", (ev) => { tr.mine = ev.target.value; if (tr.kind === "swap") renderTradeSheet(); });
  $("#tradeTheirs").addEventListener("change", (ev) => { tr.theirs = ev.target.value; });
  $("#tradeForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const k = tr.kind, m = $("#tradeMsg"), note = ev.target.elements.note.value.trim();
    if (k !== "pickup" && !tr.mine) { m.textContent = "Pick your shift."; return; }
    if (k !== "giveaway" && !tr.theirs) { m.textContent = k === "swap" ? "Pick the shift you want in return." : "Pick the shift you'd like."; return; }
    // a giveaway taken over by someone who's on that day already is refused by the database; here we only warn the asker
    const shiftId = k === "pickup" ? tr.theirs : tr.mine, otherId = k === "swap" ? tr.theirs : null;
    const target = k === "giveaway" ? "" : pname((shiftById(tr.theirs) || {}).pid);
    busy($("#tradeSend"), async () => {
      try {
        await change(() => DB.tradeCreate(k, shiftId, otherId, note));
        closeDlg($("#tradeDialog"));
        toast(k === "giveaway" ? "Your shift is up for grabs" : `Request sent to ${target}`);
        showTab("trades");
      } catch (e) { await pull(true); if ($("#tradeDialog").open) renderTradeSheet(); m.textContent = nice(e.message); }
    });
  });

  // answering, taking, cancelling
  async function tradeAct(btn, action) {
    const t = trades().find((x) => x.id === btn.dataset.trade);
    if (!t) return;
    const s = t.s, o = t.o, f = pname(t.from);
    if (action === "accept" && !confirm(t.kind === "swap"
      ? `Swap with ${f}?\n\nYou give: ${shiftLine(o)}\nYou get: ${shiftLine(s)}`
      : `Give your shift to ${f}?\n\n${shiftLine(s)}\n\nIt will be ${f}'s shift, not yours.`)) return;
    if (action === "take" && !confirm(`Take ${f}'s shift?\n\n${shiftLine(s)}\n\nIt will be your shift.`)) return;
    if (action === "cancel" && !confirm(t.kind === "giveaway" ? "Take your shift back off the up-for-grabs list?" : `Cancel your ${KIND_WORD[t.kind]} to ${pname(t.to)}?`)) return;
    await busy(btn, async () => {
      let r;
      try {
        r = await change(() => action === "take" ? DB.tradeTake(t.id) : action === "cancel" ? DB.tradeCancel(t.id) : DB.tradeAnswer(t.id, action === "accept"));
      } catch (e) { toast(nice(e.message)); await pull(true); return; }
      if (!r || r === true) return;
      // what really happened (someone may have been quicker)
      if (r.status === "done" && (r.closedBy === data.me)) {
        toast(action === "take" ? "It's your shift now" : t.kind === "swap" ? "Swapped. Your calendar is updated." : `It's ${f}'s shift now`);
        const d = parseYmd(t.s.date); viewY = d.getFullYear(); viewM = d.getMonth(); calAnim = true;
      } else if (r.status === "declined" && action === "decline") toast("Declined");
      else if (r.status === "cancelled" && action === "cancel") toast(t.kind === "giveaway" ? "It's off the list. Still your shift." : "Cancelled");
      else if (r.status === "done") toast(`Too late: ${pname(r.closedBy)} already took it`);
      else if (r.status === "expired") toast(r.reason || "That can't happen any more");
      else if (r.status === "cancelled") toast(`${f} cancelled it`);
      else if (r.status === "declined") toast("That was already declined");
    });
  }

  // a heads-up when something new comes in (while the app is open; same rule as shift reminders)
  function tradeEvents() {
    if (!tradesOn() || !data.me || !groupId) return;
    const key = "sm_tseen_" + groupId, seen = LS.get(key, null), next = {};
    for (const t of trades()) next[t.id] = t.status;
    LS.set(key, next);
    if (!seen || !notifOn()) return;   // first look at this group: just remember, don't flood
    for (const t of trades()) {
      const was = seen[t.id];
      if (!was && live(t) && t.to === data.me) showNote(t.kind === "swap" ? `${pname(t.from)} wants to swap shifts` : `${pname(t.from)} is asking for your shift`, shiftLine(t.kind === "swap" ? t.o : t.s) + (t.note ? `\n“${t.note}”` : ""), "trade-" + t.id).catch(() => {});
      else if (!was && live(t) && t.kind === "giveaway" && t.from !== data.me) showNote(`${pname(t.from)}'s shift is up for grabs`, shiftLine(t.s), "trade-" + t.id).catch(() => {});
      else if (was === "open" && t.status !== "open" && t.from === data.me && t.closedBy !== data.me) {
        const p = pastText(t);
        if (t.status === "done" || t.status === "declined") showNote(p.title, shiftLine(t.s), "trade-" + t.id).catch(() => {});
      }
    }
  }

  // ------------------------------------------------------------------ your pay (only ever this phone's own person; pay.js does the maths)
  // Pay settings are kept on this phone only, per person, and never sent to the database.
  const PAY_DEFAULT = { rate: 17.95, under18: false, exempt: false };
  const paySettings = () => Object.assign({}, PAY_DEFAULT, LS.get("sm_pay_" + data.me, {}));
  const money = (x) => (x < 0 ? "−" : "") + "$" + Math.abs(x).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtH = (h) => String(Math.round(h * 100) / 100);
  const actualPay = () => LS.get("sm_paid_" + data.me, {});
  // Ontario public holidays (holiday pay isn't in the estimate, so say when a pay has one)
  const HOLIDAYS = { "2026-12-25": "Christmas", "2026-12-26": "Boxing Day", "2027-01-01": "New Year's Day", "2027-02-15": "Family Day", "2027-03-26": "Good Friday",
    "2027-05-24": "Victoria Day", "2027-07-01": "Canada Day", "2027-09-06": "Labour Day", "2027-10-11": "Thanksgiving", "2027-12-25": "Christmas", "2027-12-26": "Boxing Day",
    "2028-01-01": "New Year's Day" };
  function myCheque(n) {
    if (!me() || !PAY) return null;
    const o = paySettings();
    return PAY.paycheque(data.shifts.filter((sh) => sh.pid === data.me && !sh.job2), PAY.period(n), { rate: o.rate, under18: o.under18, taxExempt: o.exempt });
  }
  function renderPayCard() {
    const box = $("#payCard");
    const mine = me() && PAY && data.shifts.some((sh) => sh.pid === data.me && !sh.job2);
    box.hidden = !mine;
    if (!mine) return;
    const c = myCheque(PAY.nextPayday(todayStr()).n);
    box.setAttribute("style", pc(me()));
    $("#payCardLabel").textContent = "Your next pay · " + (c.period.payday === todayStr() ? "today" : fmtDay(c.period.payday, { weekday: "short", month: "short", day: "numeric" }));
    $("#payCardNet").textContent = "About " + money(c.net) + " take-home";
    $("#payCardSub").textContent = `${fmtH(c.hours)} hours · ${money(c.gross)} before deductions`;
  }
  let payN = 0;
  function openPay() {
    if (!me()) { toast("Pick who you are first (Settings)."); return; }
    payN = PAY.nextPayday(todayStr()).n;
    const o = paySettings(), f = $("#payForm").elements;
    f.rate.value = o.rate; f.under18.checked = !!o.under18; f.exempt.checked = !!o.exempt;
    renderPay();
    openDlg($("#payDialog"));
  }
  function renderPay() {
    const c = myCheque(payN); if (!c) return;
    const per = c.period, today = todayStr(), Y = PAY.YEARS[c.year] || PAY.YEARS[2026];
    $("#payDay").textContent = (per.payday === today ? "Today, " : per.payday < today ? "Paid " : "Payday ") + fmtDay(per.payday, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
    $("#payRange").textContent = `For shifts ${fmtDay(per.start, { weekday: "short", month: "short", day: "numeric" })} – ${fmtDay(per.end, { weekday: "short", month: "short", day: "numeric" })}`;
    $("#payNet").textContent = money(c.net);
    $("#paySub").textContent = `${money(c.gross)} before deductions`;
    const o = paySettings();
    $("#payLines").innerHTML =
      `<dt>Hours paid</dt><dd>${fmtH(c.hours)} × ${money(c.rate)}</dd>` +
      `<dt>Pay before deductions</dt><dd>${money(c.gross)}</dd>` +
      `<dt>CPP${o.under18 ? " (under 18)" : ""}</dt><dd>${money(-c.cpp)}</dd>` +
      `<dt>EI</dt><dd>${money(-c.ei)}</dd>` +
      `<dt>Income tax${o.exempt ? " (TD1 exempt)" : ""}</dt><dd>${money(-c.tax)}</dd>` +
      `<dt class="total">Take-home</dt><dd class="total">${money(c.net)}</dd>`;
    const warn = [];
    if (c.noTimes.length) warn.push(`${c.noTimes.length} ${c.noTimes.length === 1 ? "shift has" : "shifts have"} no start and end time, so ${c.noTimes.length === 1 ? "it isn't" : "they aren't"} counted. Add the times to include ${c.noTimes.length === 1 ? "it" : "them"}.`);
    const long = c.rows.filter((r) => r.worked > 12 * 60);
    if (long.length) warn.push(`${long.map((r) => fmtDay(r.date, { weekday: "short", month: "short", day: "numeric" }) + " (" + fmtRange(r.start, r.end) + ", " + fmtH(r.worked / 60) + " hrs)").join(", ")} looks too long. Check the times: the picture reader may have mixed up AM and PM.`);
    const hol = Object.keys(HOLIDAYS).filter((d) => d >= per.start && d <= per.end);
    if (hol.length) warn.push(`${hol.map((d) => HOLIDAYS[d] + " (" + fmtDay(d, { month: "short", day: "numeric" }) + ")").join(" and ")} ${hol.length === 1 ? "is" : "are"} in this pay. Ontario holiday pay isn't included, so the real cheque is likely higher.`);
    if (HOLIDAYS[per.payday]) warn.push(`Payday is ${HOLIDAYS[per.payday]}, so this pay may come a day early.`);
    if (!c.knownYear) warn.push(`Tax amounts for ${c.year} aren't in the app yet, so the newest known year is used.`);
    if (per.start < ymd(new Date(Date.now() - 58 * 864e5))) warn.push("Shifts this old may not all be on this phone, so this can be too low.");
    $("#payWarn").innerHTML = warn.map((w) => `<p>${esc(w)}</p>`).join(""); $("#payWarn").hidden = !warn.length;
    // a cheque that's been paid: what really came in, next to the estimate (kept on this phone only)
    const got = actualPay()[per.payday], f = $("#payForm").elements;
    $("#payActualWrap").hidden = per.payday > today;
    if (document.activeElement !== f.actual) f.actual.value = got == null ? "" : got.toFixed(2);
    const diff = got == null ? 0 : Math.round((got - c.net) * 100) / 100;
    $("#payActualMsg").textContent = got == null ? "Type it in to see how close the estimate was."
      : Math.abs(diff) < 0.01 ? "Exactly the estimate."
      : `${money(Math.abs(diff))} ${diff > 0 ? "more" : "less"} than the estimate (${(Math.abs(diff) / (c.net || 1) * 100).toFixed(1)}%). ` +
        (diff > 0 ? "Usually shifts that aren't in the app, vacation pay, holiday pay or a raise." : "Usually a shift that's in the app but wasn't worked, or a different TD1 form.");
    $("#payShifts").innerHTML = c.rows.length ? c.rows.map((r) => {
      const d = parseYmd(r.date);
      const sub = r.unpaid ? `${fmtH(r.worked / 60)} hrs − 30 min break` : `${fmtH(r.worked / 60)} hrs`;
      return `<li class="click dated" data-shift="${r.id}"><span class="date-badge"><b>${d.getDate()}</b><span>${esc(d.toLocaleDateString(undefined, { weekday: "short" }))}</span></span>` +
        `<div class="grow"><div class="title">${esc(fmtRange(r.start, r.end))}</div><div class="sub">${esc(sub)}${r.date > today ? " · coming up" : ""}</div></div><span class="hrs">${fmtH(r.paid / 60)} h</span></li>`;
    }).join("") : `<li class="empty">No shifts in this pay.</li>`;
    $("#payExemptText").textContent = `My TD1 form says I'll earn less than $${Y.fed.bpaMax.toLocaleString("en-CA")} in ${c.year}, so no income tax is taken off`;
    const base = PAY.nextPayday(today).n;
    $('[data-action="payPrev"]').disabled = payN <= base - 3;
    $('[data-action="payNext"]').disabled = payN >= base + 4;
  }
  $("#payForm").addEventListener("input", (ev) => {
    const f = $("#payForm").elements;
    if (ev.target === f.actual) {
      const per = PAY.period(payN), all = actualPay(), v = parseFloat(f.actual.value);
      if (v >= 0 && v <= 10000) all[per.payday] = Math.round(v * 100) / 100; else delete all[per.payday];
      LS.set("sm_paid_" + data.me, all); renderPay(); return;
    }
    const rate = Math.round(Math.min(200, Math.max(0, parseFloat(f.rate.value) || 0)) * 100) / 100;
    LS.set("sm_pay_" + data.me, { rate, under18: f.under18.checked, exempt: f.exempt.checked });
    renderPay(); renderPayCard();
  });
  $("#payShifts").addEventListener("click", (ev) => { if (ev.target.closest("[data-shift]")) closeDlg($("#payDialog")); }, true);
  $("#personJob2").addEventListener("click", (ev) => { if (ev.target.closest("[data-shift]")) closeDlg($("#personDialog")); }, true);

  // ------------------------------------------------------------------ clicks
  document.addEventListener("click", (ev) => {
    const t = ev.target.closest("[data-tab],[data-action],[data-day],[data-shift],[data-person]");
    if (!t || t.disabled) return;
    if (t.dataset.tab) { showTab(t.dataset.tab); return; }
    if (t.dataset.day) { openDay(t.dataset.day); return; }
    if (t.dataset.shift) { const sh = data.shifts.find((s) => s.id === t.dataset.shift); if (sh) openShift(sh); return; }
    if (t.dataset.person) { const p = person(t.dataset.person); if (p) openPerson(p); return; }
    const a = t.dataset.action;
    if (a === "toggleTheme") applyTheme(isDark(theme()) ? "light" : "dark", true);
    else if (a === "refresh") { busy(t, () => pull()).then(() => { if (!$("#banner").textContent) toast("Up to date"); }); }
    else if (a === "prevMonth" || a === "nextMonth") { const d = new Date(viewY, viewM + (a === "prevMonth" ? -1 : 1), 1); viewY = d.getFullYear(); viewM = d.getMonth(); calAnim = true; renderCalendar(); }
    else if (a === "today") { viewY = new Date().getFullYear(); viewM = new Date().getMonth(); calAnim = true; renderCalendar(); }
    else if (a === "upload") { showTab("schedules"); $("#fileInput").click(); }
    else if (a === "closeDialog") closeDlg(t.closest("dialog"));
    else if (a === "uploadGo") uploadGo();
    else if (a === "addReviewRow") {
      const list = $("#reviewList"), lastD = $$('[name="d"]', list).map((i) => i.value).filter(validYmd).sort().pop();
      const d = lastD ? parseYmd(lastD) : new Date(); if (lastD) d.setDate(d.getDate() + 1);
      list.insertAdjacentHTML("beforeend", reviewRow({ date: ymd(d), start: "", end: "", note: "" }));
      renderUpload(); $$('[name="d"]', list).pop().focus();
    }
    else if (a === "addPerson") openPerson(null);
    else if (a === "openPay") openPay();
    else if (a === "payPrev" || a === "payNext") { payN += a === "payPrev" ? -1 : 1; renderPay(); }
    else if (a === "addJob2Shift" && editPerson) { const pid = editPerson.id; closeDlg($("#personDialog")); setTimeout(() => openShift(null, todayStr(), { pid, job2: true }), REDUCE ? 0 : 280); }
    else if (a === "addShiftDay") { const d = dayOpen; closeDlg($("#dayDialog")); setTimeout(() => openShift(null, d), REDUCE ? 0 : 280); }
    else if (a === "deleteShift" && editShift) {
      const id = editShift.id;
      busy(t, async () => { try { await change(() => DB.deleteShift(id)); closeDlg($("#shiftDialog")); toast("Shift deleted"); } catch (e) { $("#shiftMsg").textContent = e.message; } });
    }
    else if (a === "deletePerson" && editPerson && !isMe(editPerson)) {
      if (!confirm(`Remove ${editPerson.name} and all of their shifts from the group?`)) return;
      const id = editPerson.id;
      busy(t, async () => { try { await change(() => DB.deletePerson(id)); closeDlg($("#personDialog")); toast("Removed"); } catch (e) { $("#personMsg").textContent = e.message; } });
    }
    else if (a === "exportData") exportData();
    else if (a === "notifToggle") toggleNotif();
    else if (a === "notifTest") testNotif().catch(() => toast("Couldn't show a notification"));
    else if (a === "invite") invite();
    else if (a === "newTrade") openTrade(t.dataset.kind);
    else if (a === "tradeFromShift" && editShift) {
      const sh = editShift, k = t.dataset.kind;
      const pre = k === "pickup" ? { theirs: sh.id } : k === "giveaway" ? { mine: sh.id } : sh.pid === data.me ? { mine: sh.id } : { theirs: sh.id };
      closeDlg($("#shiftDialog")); setTimeout(() => openTrade(k, pre), REDUCE ? 0 : 280);
    }
    else if (a === "tradeAccept") tradeAct(t, "accept");
    else if (a === "tradeDecline") tradeAct(t, "decline");
    else if (a === "tradeTake") tradeAct(t, "take").then(() => { if ($("#shiftDialog").open) closeDlg($("#shiftDialog")); });
    else if (a === "tradeCancel") tradeAct(t, "cancel").then(() => { if ($("#shiftDialog").open) closeDlg($("#shiftDialog")); });
    else if (a === "changeMe") { whoBack = true; route(); window.scrollTo(0, 0); }
    else if (a === "whoBack") { whoBack = false; route(); }
    else if (a === "leaveGroup") {
      if (!confirm(`Leave "${data.group ? data.group.name : "this group"}" on this phone? The group and its schedules stay for your friends. You can join again with the code.`)) return;
      const gid = groupId;
      busy(t, async () => { try { await DB.leaveGroup(gid); } catch (e) { if (e.kind === "offline") { toast(e.message); return; } } leaveLocal(""); toast("You left the group"); });
    }
  });
  $("#dayList").addEventListener("click", (ev) => { if (ev.target.closest("[data-shift]")) closeDlg($("#dayDialog")); }, true);

  $("#whoPills").addEventListener("change", (ev) => {
    const i = ev.target; if (!i.matches("input[type=checkbox]")) return;
    if (i.checked) off.delete(i.value); else off.add(i.value);
    saveOff(); renderCalendar();
  });
  $("#uploadWho").addEventListener("change", (ev) => { up.pid = ev.target.value; up.msg = ""; renderUpload(); if (up.pid === "new") $("#uploadForm").elements.newName.focus(); });
  $("#uploadJob").addEventListener("change", (ev) => { up.job2 = ev.target.value === "2"; renderUpload(); });
  $("#reviewList").addEventListener("change", (ev) => {
    const li = ev.target.closest("li"); if (!li) return;
    li.classList.toggle("off", !$(".tick", li).checked);
    if (ev.target.name === "d") { const v = ev.target.value; li.querySelector(".small").textContent = validYmd(v) ? fmtDay(v, { weekday: "short" }) : ""; }
    renderUpload();
  });
  $("#uploadForm").addEventListener("submit", (ev) => { ev.preventDefault(); uploadGo(); });
  $("#uploadDialog").addEventListener("close", () => { if (up) { up.urls.forEach((u) => URL.revokeObjectURL(u)); up = null; } });
  $("#fileInput").addEventListener("change", (ev) => { const fs = Array.from(ev.target.files || []); ev.target.value = ""; startUpload(fs); });
  const dz = $("#dropZone");
  ["dragenter", "dragover"].forEach((e) => dz.addEventListener(e, (ev) => { ev.preventDefault(); dz.classList.add("over"); }));
  ["dragleave", "drop"].forEach((e) => dz.addEventListener(e, () => dz.classList.remove("over")));
  dz.addEventListener("drop", (ev) => { ev.preventDefault(); startUpload(ev.dataTransfer.files); });
  $("#themeSeg").addEventListener("change", (ev) => applyTheme(ev.target.value, true));
  $("#joinForm").elements.code.addEventListener("input", (ev) => { const i = ev.target, p = i.selectionStart; i.value = i.value.toUpperCase(); try { i.setSelectionRange(p, p); } catch (e) {} });

  // ------------------------------------------------------------------ start
  showTheme(false);
  route();
  pull(true);
  // a link with ?join=CODE while already in a different group: offer to switch
  {
    const code = (new URLSearchParams(location.search).get("join") || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (code && groupId && data.group && data.group.code !== code) {
      setTimeout(() => {
        if (confirm(`Switch to the group with code ${code}? You'll leave "${data.group.name}" on this phone.`)) {
          DB.joinGroup(code).then((g) => { DB.leaveGroup(groupId).catch(() => {}); inGroup(g); route(); return pull(); }).catch((e) => toast(e.message));
        } else history.replaceState(null, "", location.pathname);
      }, 400);
    } else if (code && groupId) history.replaceState(null, "", location.pathname);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    if (Date.now() - lastPull > 20000) pull(true); else { render(); checkReminders(); }
  });
  // friends' changes: every 3 minutes while the app is open, every 30 seconds while the Trades page is open
  setInterval(() => { if (!document.hidden && screen() === "app" && Date.now() - lastPull > (tab === "trades" ? 30000 : 180000)) pull(true); }, 15000);
  setInterval(checkReminders, 60000);
  window.addEventListener("online", () => pull(true));
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  window.SM = { parseAI, normTime, checkReminders, withText, shiftNote, pull, tradeLists, myCheque, get data() { return data; } };   // for tests
})();
