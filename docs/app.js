/* SHIFT MATCH
   Upload pictures of work schedules (yours and your friends'), an AI reads the shifts, and the calendar shows the days
   you all work together. Everything is saved on this phone (localStorage); only the pictures are sent to Groq to be read. */
(function () {
  "use strict";
  const VERSION = "1.1.0";
  const GROQ = "https://api.groq.com/openai/v1";
  const DEFAULT_MODEL = "qwen/qwen3.8-27b";
  const VISION_RE = /qwen3\.\d+-\d+b|vision|-vl|vl-|scout|maverick|llava|muse|gemma-?3|pixtral/i;   // model names that can read pictures
  const COLORS = 8;
  const REDUCE = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  };

  // ------------------------------------------------------------------ data
  let data = LS.get("sm_data", null);
  if (!data || !Array.isArray(data.people) || !Array.isArray(data.shifts)) data = { v: 1, people: [], shifts: [] };
  let off = new Set(LS.get("sm_off", []));           // people switched off in "Compare"
  function save() {
    if (!LS.set("sm_data", data)) toast("Couldn't save on this phone (storage full or private mode)");
    LS.set("sm_off", [...off].filter((id) => person(id)));
    setTimeout(checkReminders, 0);   // shifts changed: re-plan the reminders
  }
  const person = (id) => data.people.find((p) => p.id === id);
  const pc = (p) => `--pc:var(--p${(p ? p.color : 0) % COLORS})`;
  const initial = (p) => esc((p.name.trim()[0] || "?").toUpperCase());
  const badge = (p, sm) => `<span class="pb${sm ? " sm" : ""}" style="${pc(p)}" aria-hidden="true">${initial(p)}</span>`;
  const selected = () => data.people.filter((p) => !off.has(p.id));
  function nextColor() {
    const used = data.people.map((p) => p.color);
    for (let i = 0; i < COLORS; i++) if (!used.includes(i)) return i;
    return data.people.length % COLORS;
  }
  function addPerson(name) {
    const p = { id: uid(), name: name.trim().slice(0, 40), color: nextColor() };
    data.people.push(p); return p;
  }
  function findPersonByName(name) { const n = name.trim().toLowerCase(); return data.people.find((p) => p.name.trim().toLowerCase() === n); }
  // "you" (James): always on the list, and the only one who gets shift notifications
  const ME_NAME = "James";
  function ensureMe() {
    if (data.me && person(data.me)) return false;
    data.me = (findPersonByName(ME_NAME) || addPerson(ME_NAME)).id;
    return true;
  }
  const me = () => person(data.me);
  const isMe = (p) => !!p && p.id === data.me;
  if (ensureMe()) LS.set("sm_data", data);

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
  function byDate() {
    const m = new Map();
    for (const sh of data.shifts) { if (!person(sh.pid)) continue; if (!m.has(sh.date)) m.set(sh.date, []); m.get(sh.date).push(sh); }
    for (const list of m.values()) list.sort((a, b) => (mins(a.start) ?? 9999) - (mins(b.start) ?? 9999));
    return m;
  }
  let DAYS = byDate();
  // for one day: which of the compared people work, and whether it's everyone / some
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
    toastT = setTimeout(() => { t.classList.add("out"); toastT = setTimeout(() => { t.hidden = true; t.classList.remove("out"); }, 170); }, 3200);
  }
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

  // ------------------------------------------------------------------ tabs
  let tab = LS.get("sm_tab", "calendar");
  function showTab(t, keepScroll) {
    if (!["calendar", "schedules", "settings"].includes(t)) t = "calendar";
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

    // who to compare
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
      const st = status(ds);
      const who = data.people.filter((p) => st.list.some((sh) => sh.pid === p.id));
      const cls = ["cd", d.getMonth() !== viewM ? "other" : "", ds === today ? "today" : "", st.kind].filter(Boolean).join(" ");
      const label = d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }) +
        (who.length ? ": " + names(who) + " working" : ": nobody working") + (st.kind === "all" ? ", everyone together" : "");
      cells.push(`<button type="button" class="${cls}" data-day="${ds}" aria-label="${esc(label)}" style="animation-delay:${Math.min(i, 41) * 8}ms">` +
        `<span class="n">${d.getDate()}</span><span class="dots">${who.slice(0, 6).map((p) => `<i style="${pc(p)}"></i>`).join("")}</span></button>`);
    }
    const cal = $("#cal");
    cal.innerHTML = cells.join("");
    cal.classList.toggle("in", calAnim && !REDUCE); calAnim = false;

    // summary + list of the month's days together
    const monthDays = [];
    for (let d = 1; d <= last.getDate(); d++) {
      const ds = ymd(new Date(viewY, viewM, d)), st = status(ds);
      if (st.kind) monthDays.push({ ds, st });
    }
    const allN = monthDays.filter((x) => x.st.kind === "all").length, someN = monthDays.length - allN;
    if (sel.length < 2) {
      $("#heroLabel").textContent = data.people.length < 2 ? "Add a friend's schedule to compare" : "Pick at least 2 people to compare";
      $("#heroCount").innerHTML = "–";
      $("#heroSub").textContent = data.people.length < 2 ? "Upload their schedule picture in Schedules." : "Tap names under Compare.";
      $("#nextUp").hidden = true;
    } else {
      $("#heroLabel").textContent = sel.length === data.people.length ? "Days you all work together" : "Days " + names(sel) + " work together";
      $("#heroCount").innerHTML = `${allN}<small>${allN === 1 ? "day" : "days"} in ${esc(first.toLocaleDateString(undefined, { month: "long" }))}</small>`;
      $("#heroSub").textContent = someN ? `Plus ${someN} ${someN === 1 ? "day" : "days"} when some of you work, or work at different times.` : "";
      // the next day everyone works, from today on
      const futureDates = [...DAYS.keys()].filter((ds) => ds >= today).sort();
      const nxt = futureDates.find((ds) => status(ds).kind === "all");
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
  function openDay(ds) {
    dayOpen = ds;
    renderDay();
    openDlg($("#dayDialog"));
  }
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
    const rows = st.list.map((sh) => {
      const p = person(sh.pid), sp = span(sh);
      const bar = sp ? `<div class="timeline"><i style="${pc(p)};left:${(sp[0] / 1440) * 100}%;width:${(Math.min(sp[1], 1440) - sp[0]) / 1440 * 100}%"></i></div>` : "";
      return `<li class="click" data-shift="${sh.id}">${badge(p)}<div class="grow"><div class="title">${esc(p.name)}</div>` +
        `<div class="sub">${esc(fmtRange(sh.start, sh.end))}${sh.note ? " · " + esc(sh.note) : ""}</div>${bar}</div><span class="edit">Edit</span></li>`;
    });
    const offPeople = data.people.filter((p) => !st.list.some((sh) => sh.pid === p.id));
    if (offPeople.length && st.list.length) rows.push(`<li><span class="muted small">Off: ${esc(names(offPeople))}</span></li>`);
    $("#dayList").innerHTML = rows.join("") || `<li class="empty">Nobody is working this day.</li>`;
  }

  // ------------------------------------------------------------------ schedules tab
  function renderSchedules() {
    const today = todayStr();
    $("#peopleList").innerHTML = data.people.length ? data.people.map((p) => {
      const mine = data.shifts.filter((sh) => sh.pid === p.id);
      const next = mine.filter((sh) => sh.date >= today).sort((a, b) => (a.date + (a.start || "")).localeCompare(b.date + (b.start || "")))[0];
      const last = mine.reduce((m, sh) => (sh.date > m ? sh.date : m), "");
      const sub = mine.length ? `${mine.length} ${mine.length === 1 ? "shift" : "shifts"}` + (next ? ` · next ${fmtDay(next.date)}${next.start ? " " + fmtTime(next.start) : ""}` : last ? ` · last one ${fmtDay(last)}` : "") : "No shifts yet";
      return `<li class="click" data-person="${p.id}">${badge(p)}<div class="grow"><div class="title">${esc(p.name)}${isMe(p) ? ' <span class="together-tag all">You</span>' : ""}</div><div class="sub">${esc(sub)}</div></div><span class="edit">Edit</span></li>`;
    }).join("") : `<li class="empty">No one yet. Upload a schedule to add someone.</li>`;

    const up = data.shifts.filter((sh) => sh.date >= today && person(sh.pid))
      .sort((a, b) => (a.date + (a.start || "99")).localeCompare(b.date + (b.start || "99"))).slice(0, 12);
    $("#upcomingList").innerHTML = up.length ? up.map((sh) => {
      const p = person(sh.pid), d = parseYmd(sh.date);
      return `<li class="click dated" data-shift="${sh.id}"><span class="date-badge"><b>${d.getDate()}</b><span>${esc(d.toLocaleDateString(undefined, { weekday: "short" }))}</span></span>` +
        `${badge(p, true)}<div class="grow"><div class="title">${esc(p.name)}</div><div class="sub">${esc(fmtRange(sh.start, sh.end))}${sh.note ? " · " + esc(sh.note) : ""}</div></div></li>`;
    }).join("") : `<li class="empty">No shifts coming up.</li>`;
  }

  // ------------------------------------------------------------------ settings tab
  function modelList() {
    const cached = LS.get("sm_models", []);
    const list = [...new Set([LS.get("sm_model", DEFAULT_MODEL), DEFAULT_MODEL, ...cached])].filter(Boolean);
    return list.sort((a, b) => (VISION_RE.test(b) ? 1 : 0) - (VISION_RE.test(a) ? 1 : 0));
  }
  function renderSettings() {
    const key = LS.get("sm_key", "");
    const f = $("#keyForm").elements.key;
    if (document.activeElement !== f) f.value = key;
    if (!$("#keyMsg").textContent) { $("#keyMsg").className = "msg" + (key ? " ok" : ""); $("#keyMsg").textContent = key ? "Key saved on this phone." : ""; }
    const cur = LS.get("sm_model", DEFAULT_MODEL);
    $("#modelSelect").innerHTML = modelList().map((m) => `<option value="${esc(m)}"${m === cur ? " selected" : ""}>${esc(m)}${VISION_RE.test(m) ? " (reads pictures)" : ""}</option>`).join("");
    $("#appVersion").textContent = VERSION;
    renderNotif();
  }

  function render() {
    DAYS = byDate();
    if (tab === "calendar") renderCalendar();
    else if (tab === "schedules") renderSchedules();
    else renderSettings();
    if ($("#dayDialog").open) renderDay();
  }

  // ------------------------------------------------------------------ reading pictures with the AI
  // shrink to a sharp-enough JPEG (keeps the request small and fast)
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
  function prompt(name) {
    const t = new Date();
    return `You read photos and screenshots of work schedules.
Today is ${t.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" })} (${ymd(t)}).
This picture is the work schedule of "${name}". If it lists several people, only take the shifts for ${name} (match the name loosely: first name, last name, nickname or initials). If it only shows one person's shifts, take those.

Return only JSON in this exact shape:
{"person_found": true, "shifts": [{"date": "YYYY-MM-DD", "start": "HH:MM", "end": "HH:MM", "note": ""}], "notes": ""}

Rules:
- One entry per shift worked. Leave out days off (OFF, blank, X, RTO, PTO, vacation, holiday, request off).
- Use 24-hour times, like "09:00" and "17:30". If a shift ends after midnight, the end time is just smaller than the start.
- If a day is marked as working but has no times, use "" for start and end.
- If the year isn't shown, pick the year that puts the dates closest to today. Work out dates from week headers like "Week of 11/24" when only weekdays are shown.
- "note" is for a short label written on the shift (like a role or station), else "".
- If ${name} isn't on the schedule, set "person_found" to false and return an empty list.
- "notes" is one short sentence about anything you weren't sure of, else "".`;
  }
  function apiError(status, text) {
    let msg = ""; try { msg = (JSON.parse(text).error || {}).message || ""; } catch (e) { msg = text || ""; }
    const low = msg.toLowerCase();
    if (status === 401) return "The Groq key isn't working. Check it in Settings.";
    if (status === 429) return "Groq's free limit was reached for now. Wait a minute and try again.";
    if (status === 413 || low.includes("too large")) return "That picture is too big. Try a screenshot or crop it.";
    if (low.includes("model") && (low.includes("not found") || low.includes("decommission") || low.includes("does not exist") || low.includes("not support") || low.includes("access"))) {
      return "The AI model in Settings can't read pictures right now. Pick another one under Settings > AI model.";
    }
    return "Couldn't read the picture (" + (status || "no connection") + ")" + (msg ? ": " + msg.slice(0, 160) : ".");
  }
  async function callAI(dataUrl, name, json) {
    const body = {
      model: LS.get("sm_model", DEFAULT_MODEL), temperature: 0.1, max_completion_tokens: 3000,
      messages: [{ role: "user", content: [{ type: "text", text: prompt(name) }, { type: "image_url", image_url: { url: dataUrl } }] }],
    };
    if (json) body.response_format = { type: "json_object" };
    let res;
    try {
      res = await fetch(GROQ + "/chat/completions", { method: "POST", headers: { Authorization: "Bearer " + LS.get("sm_key", ""), "Content-Type": "application/json" }, body: JSON.stringify(body) });
    } catch (e) { throw new Error("No internet connection, or Groq couldn't be reached."); }
    const text = await res.text();
    if (!res.ok) {
      // some models don't take JSON mode together with pictures: try once more without it
      if (json && res.status === 400 && /response_format|json/i.test(text)) return callAI(dataUrl, name, false);
      throw new Error(apiError(res.status, text));
    }
    let content = "";
    try { content = JSON.parse(text).choices[0].message.content || ""; } catch (e) { throw new Error("Groq sent back something unexpected. Try again."); }
    return parseAI(content);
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

  // ------------------------------------------------------------------ upload flow
  let up = null;   // { files, urls, step: "who"|"reading"|"review", pid, name }
  function startUpload(files) {
    files = Array.from(files || []).filter((f) => /^image\//.test(f.type) || /\.(heic|heif|jpe?g|png|webp|gif)$/i.test(f.name));
    if (!files.length) { toast("Pick a picture of a schedule"); return; }
    if (up) up.urls.forEach((u) => URL.revokeObjectURL(u));
    up = { files, urls: files.map((f) => URL.createObjectURL(f)), step: "who", pid: LS.get("sm_lastWho", "") };
    if (!person(up.pid)) up.pid = data.me && person(data.me) ? data.me : "new";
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
    go.disabled = up.step === "reading";
    if (up.step === "who") {
      $("#uploadTitle").textContent = "Whose schedule is this?";
      $("#uploadWho").innerHTML = data.people.map((p) =>
        `<label><input type="radio" name="who" value="${p.id}"${up.pid === p.id ? " checked" : ""}><span><i class="dot" style="background:var(--p${p.color % COLORS})"></i>${esc(p.name)}</span></label>`).join("") +
        `<label><input type="radio" name="who" value="new"${up.pid === "new" ? " checked" : ""}><span>+ New person</span></label>`;
      $("#newPersonField").hidden = up.pid !== "new";
      go.textContent = "Read schedule";
    } else if (up.step === "reading") {
      $("#uploadTitle").textContent = "Reading " + up.name + "'s schedule";
      go.textContent = "Reading...";
    } else {
      $("#uploadTitle").textContent = up.name + "'s shifts";
      const n = $$("#reviewList li").filter((li) => $(".tick", li).checked).length;
      go.textContent = n ? `Save ${n} ${n === 1 ? "shift" : "shifts"}` : "Save";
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
      if (!LS.get("sm_key", "")) { msg.innerHTML = 'Add your free Groq key first, in <button type="button" class="link" data-action="goKey">Settings</button>.'; return; }
      up.name = name; up.step = "reading"; up.msg = ""; renderUpload();
      const found = [], notes = []; let missing = 0;
      try {
        for (let i = 0; i < up.files.length; i++) {
          $("#readingText").textContent = up.files.length > 1 ? `Reading picture ${i + 1} of ${up.files.length}...` : "Reading the schedule...";
          const r = await callAI(await shrink(up.files[i]), name, true);
          if (!r.found) missing++;
          found.push(...r.shifts); if (r.notes) notes.push(r.notes);
        }
      } catch (e) {
        if (!up) return;
        up.step = "who"; up.msg = e.message; renderUpload(); return;
      }
      if (!up || !$("#uploadDialog").open) return;
      // one row per date+start (two pictures of the same week shouldn't double up)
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
    if (up.step === "review") {
      const rows = $$("#reviewList li").filter((li) => $(".tick", li).checked).map((li) => ({
        date: $('[name="d"]', li).value, start: $('[name="s"]', li).value, end: $('[name="e"]', li).value, note: $('[name="n"]', li).value,
      }));
      if (rows.some((r) => !validYmd(r.date))) { msg.textContent = "One of the days has no date. Fix it or untick it."; return; }
      if (rows.some((r) => !!r.start !== !!r.end)) { msg.textContent = "Give each shift both times, or leave both empty."; return; }
      if (!rows.length) { msg.textContent = "Nothing ticked to save."; return; }
      let p = up.pid === "new" ? (findPersonByName(up.name) || addPerson(up.name)) : person(up.pid);
      if (!p) p = addPerson(up.name);
      // the new picture wins for its dates: that person's old shifts on those days are replaced
      const dates = new Set(rows.map((r) => r.date));
      data.shifts = data.shifts.filter((sh) => !(sh.pid === p.id && dates.has(sh.date)));
      rows.forEach((r) => data.shifts.push({ id: uid(), pid: p.id, date: r.date, start: r.start, end: r.end, note: r.note }));
      off.delete(p.id);
      LS.set("sm_lastWho", p.id);
      save();
      const firstDate = rows.map((r) => r.date).sort()[0], fd = parseYmd(firstDate);
      viewY = fd.getFullYear(); viewM = fd.getMonth(); calAnim = true;
      closeDlg($("#uploadDialog"));
      toast(`Saved ${rows.length} ${rows.length === 1 ? "shift" : "shifts"} for ${p.name}`);
      showTab("calendar");
    }
  }

  // ------------------------------------------------------------------ shift + person dialogs
  let editShift = null;
  function openShift(sh, date) {
    if (!data.people.length) { toast("Add a person first"); openPerson(null); return; }
    editShift = sh || null;
    const f = $("#shiftForm").elements;
    const pid = sh ? sh.pid : (person(LS.get("sm_lastWho", "")) ? LS.get("sm_lastWho", "") : data.people[0].id);
    $("#shiftTitle").textContent = sh ? "Edit shift" : "Add a shift";
    $("#shiftWho").innerHTML = data.people.map((p) =>
      `<label><input type="radio" name="pid" value="${p.id}"${p.id === pid ? " checked" : ""}><span><i class="dot" style="background:var(--p${p.color % COLORS})"></i>${esc(p.name)}</span></label>`).join("");
    f.date.value = sh ? sh.date : (date || todayStr());
    f.start.value = sh ? sh.start : ""; f.end.value = sh ? sh.end : ""; f.note.value = sh ? sh.note || "" : "";
    $("#shiftDelete").hidden = !sh; $("#shiftMsg").textContent = "";
    openDlg($("#shiftDialog"));
  }
  $("#shiftForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const f = ev.target.elements, pid = (ev.target.querySelector('input[name="pid"]:checked') || {}).value;
    const m = $("#shiftMsg");
    if (!person(pid)) { m.textContent = "Pick who works this shift."; return; }
    if (!validYmd(f.date.value)) { m.textContent = "Pick a date."; return; }
    if (!!f.start.value !== !!f.end.value) { m.textContent = "Add both times, or leave both empty."; return; }
    const v = { pid, date: f.date.value, start: f.start.value, end: f.end.value, note: f.note.value.trim().slice(0, 80) };
    if (editShift) Object.assign(editShift, v); else data.shifts.push(Object.assign({ id: uid() }, v));
    LS.set("sm_lastWho", pid);
    save(); closeDlg($("#shiftDialog")); toast(editShift ? "Shift updated" : "Shift added"); render();
  });

  let editPerson = null;
  function openPerson(p) {
    editPerson = p || null;
    const f = $("#personForm").elements;
    $("#personTitle").textContent = p ? "Edit " + p.name : "Add a person";
    f.name.value = p ? p.name : "";
    const color = p ? p.color : nextColor();
    $("#colorPicker").innerHTML = Array.from({ length: COLORS }, (_, i) =>
      `<label><input type="radio" name="color" value="${i}"${i === color % COLORS ? " checked" : ""} aria-label="Colour ${i + 1}"><span style="--pc:var(--p${i})"></span></label>`).join("");
    const n = p ? data.shifts.filter((sh) => sh.pid === p.id).length : 0;
    $("#personShifts").textContent = (isMe(p) ? "This is you. Shift notifications are only for your shifts. " : "") +
      (p ? `${n} ${n === 1 ? "shift" : "shifts"} saved. To add more, upload another picture of ${isMe(p) ? "your" : "their"} schedule.` : "Then upload their schedule picture, or add shifts by tapping a day on the calendar.");
    $("#personDelete").hidden = !p || isMe(p); $("#personMsg").textContent = "";
    openDlg($("#personDialog"));
  }
  $("#personForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const f = ev.target.elements, name = f.name.value.trim(), color = +((ev.target.querySelector('input[name="color"]:checked') || {}).value || 0);
    const same = findPersonByName(name);
    if (!name) { $("#personMsg").textContent = "Type a name."; return; }
    if (same && same !== editPerson) { $("#personMsg").textContent = name + " is already added."; return; }
    if (editPerson) { editPerson.name = name.slice(0, 40); editPerson.color = color; }
    else { const p = addPerson(name); p.color = color; }
    save(); closeDlg($("#personDialog")); toast(editPerson ? "Saved" : name + " added"); render();
  });

  // ------------------------------------------------------------------ backup
  function exportData() {
    const blob = new Blob([JSON.stringify({ app: "shift-match", version: VERSION, saved: new Date().toISOString(), me: data.me, people: data.people, shifts: data.shifts }, null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `shift-match-backup-${todayStr()}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    const m = $("#dataMsg"); m.className = "msg ok"; m.textContent = "Backup saved to your downloads.";
  }
  $("#importInput").addEventListener("change", async (ev) => {
    const file = ev.target.files[0]; ev.target.value = "";
    if (!file) return;
    const m = $("#dataMsg");
    try {
      const j = JSON.parse(await file.text());
      if (!Array.isArray(j.people) || !Array.isArray(j.shifts)) throw new Error();
      const people = j.people.filter((p) => p && p.id && p.name).map((p) => ({ id: String(p.id), name: String(p.name).slice(0, 40), color: (+p.color || 0) % COLORS }));
      const ids = new Set(people.map((p) => p.id));
      const shifts = j.shifts.filter((s) => s && ids.has(String(s.pid)) && validYmd(s.date)).map((s) => ({ id: String(s.id || uid()), pid: String(s.pid), date: s.date, start: normTime(s.start), end: normTime(s.end), note: String(s.note || "").slice(0, 80) }));
      if (!confirm(`Load this backup? It has ${people.length} people and ${shifts.length} shifts, and replaces what's on this phone now.`)) return;
      data = { v: 1, people, shifts, me: ids.has(String(j.me)) ? String(j.me) : null }; off = new Set(); ensureMe(); save(); render();
      m.className = "msg ok"; m.textContent = "Backup loaded.";
    } catch (e) { m.className = "msg"; m.textContent = "That file isn't a SHIFT MATCH backup."; }
  });

  // ------------------------------------------------------------------ Groq key + models
  async function loadModels(key) {
    const res = await fetch(GROQ + "/models", { headers: { Authorization: "Bearer " + key } });
    if (res.status === 401) throw new Error("bad");
    if (!res.ok) throw new Error("net");
    const j = await res.json();
    const ids = (j.data || []).filter((m) => m.active !== false).map((m) => m.id).filter((id) => !/whisper|tts|guard|playai|orpheus|compound/i.test(id));
    LS.set("sm_models", ids);
    const cur = LS.get("sm_model", DEFAULT_MODEL);
    if (!ids.includes(cur)) {   // the saved model is gone: switch to one that reads pictures
      const pick = ids.find((id) => id === DEFAULT_MODEL) || ids.find((id) => VISION_RE.test(id));
      if (pick) LS.set("sm_model", pick);
    }
    return ids;
  }
  $("#keyForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const key = ev.target.elements.key.value.trim(), m = $("#keyMsg");
    if (!key) { LS.del("sm_key"); m.className = "msg"; m.textContent = "Key removed."; return; }
    LS.set("sm_key", key);
    m.className = "msg ok"; m.textContent = "Checking the key...";
    try {
      const ids = await loadModels(key);
      m.className = "msg ok"; m.textContent = ids.some((id) => VISION_RE.test(id)) ? "Key works. You're ready to upload schedules." : "Key works, but Groq isn't listing a model that reads pictures right now.";
    } catch (e) {
      m.className = "msg"; m.textContent = e.message === "bad" ? "Groq says that key isn't right. Copy it again from console.groq.com." : "Key saved. Couldn't reach Groq to check it (no internet?).";
    }
    renderSettings();
  });
  $("#modelSelect").addEventListener("change", (ev) => { LS.set("sm_model", ev.target.value); toast("AI model changed"); });

  // ------------------------------------------------------------------ your shifts: who you're working with
  // everyone else on the list who works at the same time as this shift (or the same day, when a time is missing)
  function withWhom(sh) {
    const mine = span(sh), together = [], sameDay = [];
    for (const p of data.people) {
      if (p.id === sh.pid) continue;
      const theirs = data.shifts.filter((o) => o.pid === p.id && o.date === sh.date);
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
    const w = withWhom(sh);
    if (!w.together.length && !w.sameDay.length) return "No one else on your list is working then.";
    let t = w.together.length ? "With " + names(w.together.map((x) => x.p)) : "";
    if (long && w.together.length) t = "With " + w.together.map((x) => `${x.p.name} (${x.when})`).join(", ");
    if (w.sameDay.length) t += (t ? ". " : "") + names(w.sameDay) + (w.sameDay.length === 1 ? " also works" : " also work") + " that day";
    return t + ".";
  }
  const shiftStart = (sh) => { const d = parseYmd(sh.date); d.setMinutes(mins(sh.start) || 0); return d.getTime(); };
  function myNextShift() {
    const now = Date.now(), today = todayStr();
    return data.shifts.filter((sh) => sh.pid === data.me && (sh.start ? shiftStart(sh) + ((span(sh) || [0, 0])[1] - (span(sh) || [0, 0])[0]) * 60000 > now : sh.date >= today))
      .sort((a, b) => (a.date + (a.start || "")).localeCompare(b.date + (b.start || "")))[0];
  }
  function renderMeNext() {
    const sh = myNextShift(), box = $("#meNext");
    box.hidden = !sh;
    if (!sh) return;
    const now = Date.now(), st = sh.start ? shiftStart(sh) : 0;
    const label = sh.start && st <= now ? "You're working now" : sh.date === todayStr() ? "Your shift today" : "Your next shift";
    box.dataset.day = sh.date;
    box.style.setProperty("--pc", `var(--p${(me() ? me().color : 0) % COLORS})`);
    $("#meNextLabel").textContent = label;
    $("#meNextWhen").textContent = (sh.date === todayStr() ? "Today" : fmtDay(sh.date, { weekday: "long", month: "short", day: "numeric" })) + " · " + fmtRange(sh.start, sh.end);
    $("#meNextWith").textContent = withText(sh, true);
  }

  // ------------------------------------------------------------------ notifications (only for your shifts, while the app is open)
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
    return new Notification(title, opts);   // computers without a service worker
  }
  function shiftNote(sh) {
    const ms = shiftStart(sh) - Date.now();
    return {
      title: `Work ${ms > 0 ? inText(ms) : "now"} · ${fmtTime(sh.start)}`,
      body: `${sh.date === todayStr() ? "Today" : fmtDay(sh.date)} · ${fmtRange(sh.start, sh.end)}${sh.note ? " (" + sh.note + ")" : ""}\n${withText(sh, true)}`,
    };
  }
  let notifT;
  async function checkReminders() {
    clearTimeout(notifT);
    if (!notifOn()) return;
    const now = Date.now(), L = lead() * 60000, sent = LS.get("sm_sent", {});
    let nextAt = Infinity;
    for (const sh of data.shifts) {
      if (sh.pid !== data.me || !sh.start) continue;               // only your shifts that have a start time
      const st = shiftStart(sh), at = st - L, key = [sh.id, sh.date, sh.start, lead()].join("|");
      if (now >= st) continue;
      if (now >= at) {
        if (!sent[key]) { const n = shiftNote(sh); try { await showNote(n.title, n.body, "shift-" + sh.id); sent[key] = now; } catch (e) {} }
      } else nextAt = Math.min(nextAt, at);
    }
    for (const k in sent) if (now - sent[k] > 14 * 864e5) delete sent[k];
    LS.set("sm_sent", sent);
    if (nextAt < Infinity) notifT = setTimeout(checkReminders, Math.min(nextAt - now + 500, 2147483000));
  }
  function renderNotif() {
    const on = notifOn(), m = $("#notifMsg");
    $("#notifBtn").textContent = on ? "Turn off" : "Turn on";
    $("#notifBtn").classList.toggle("primary", !on);
    $("#notifTest").hidden = !on;
    $("#leadSelect").value = String(lead());
    $("#meName2").textContent = me() ? me().name : ME_NAME;
    if (m.dataset.keep) return;
    m.className = "msg" + (on ? " ok" : "");
    if (on) m.textContent = "On. You'll get a notification " + $("#leadSelect").selectedOptions[0].textContent.toLowerCase() + " each of your shifts.";
    else if (!canNotify() && isIOS() && !standalone()) m.textContent = "On iPhone: open this in Safari, tap Share > Add to Home Screen, then open the app from your Home Screen to turn notifications on.";
    else if (!canNotify()) m.textContent = "This browser can't show notifications.";
    else if (Notification.permission === "denied") m.textContent = "Notifications are blocked. Turn them on in your phone's Settings > Notifications > Shift Match.";
    else m.textContent = "";
  }
  async function toggleNotif() {
    const m = $("#notifMsg"); delete m.dataset.keep;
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

  // ------------------------------------------------------------------ clicks
  document.addEventListener("click", (ev) => {
    const t = ev.target.closest("[data-tab],[data-action],[data-day],[data-shift],[data-person]");
    if (!t) return;
    if (t.dataset.tab) { showTab(t.dataset.tab); return; }
    if (t.dataset.day) { openDay(t.dataset.day); return; }
    if (t.dataset.shift) { const sh = data.shifts.find((s) => s.id === t.dataset.shift); if (sh) openShift(sh); return; }
    if (t.dataset.person) { openPerson(person(t.dataset.person)); return; }
    const a = t.dataset.action;
    if (a === "toggleTheme") applyTheme(isDark(theme()) ? "light" : "dark", true);
    else if (a === "prevMonth" || a === "nextMonth") { const d = new Date(viewY, viewM + (a === "prevMonth" ? -1 : 1), 1); viewY = d.getFullYear(); viewM = d.getMonth(); calAnim = true; renderCalendar(); }
    else if (a === "today") { viewY = new Date().getFullYear(); viewM = new Date().getMonth(); calAnim = true; renderCalendar(); }
    else if (a === "upload") { showTab("schedules"); $("#fileInput").click(); }
    else if (a === "closeDialog") closeDlg(t.closest("dialog"));
    else if (a === "uploadGo") uploadGo();
    else if (a === "goKey") { closeDlg($("#uploadDialog")); showTab("settings"); setTimeout(() => $("#keyForm").elements.key.focus(), 300); }
    else if (a === "addReviewRow") {
      const list = $("#reviewList"), lastD = $$('[name="d"]', list).map((i) => i.value).filter(validYmd).sort().pop();
      const d = lastD ? parseYmd(lastD) : new Date(); if (lastD) d.setDate(d.getDate() + 1);
      list.insertAdjacentHTML("beforeend", reviewRow({ date: ymd(d), start: "", end: "", note: "" }));
      renderUpload(); $$('[name="d"]', list).pop().focus();
    }
    else if (a === "addPerson") openPerson(null);
    else if (a === "addShiftDay") { const d = dayOpen; closeDlg($("#dayDialog")); setTimeout(() => openShift(null, d), REDUCE ? 0 : 280); }
    else if (a === "deleteShift" && editShift) {
      data.shifts = data.shifts.filter((s) => s !== editShift); save(); closeDlg($("#shiftDialog")); toast("Shift deleted"); render();
    }
    else if (a === "deletePerson" && editPerson && !isMe(editPerson)) {
      if (!confirm(`Remove ${editPerson.name} and all of their shifts?`)) return;
      const id = editPerson.id;
      data.people = data.people.filter((p) => p.id !== id); data.shifts = data.shifts.filter((s) => s.pid !== id);
      save(); closeDlg($("#personDialog")); toast("Removed"); render();
    }
    else if (a === "exportData") exportData();
    else if (a === "notifToggle") toggleNotif();
    else if (a === "notifTest") testNotif().catch(() => toast("Couldn't show a notification"));
    else if (a === "wipe") {
      if (!confirm("Delete all people and shifts from this phone? This can't be undone (unless you saved a backup).")) return;
      data = { v: 1, people: [], shifts: [] }; off = new Set(); ensureMe(); save(); LS.del("sm_sent"); toast("Everything deleted"); render();
    }
  });
  // a day in the "Together" list or the shift list inside the day sheet opens the right thing (handled above);
  // the day sheet's own shift rows close the sheet first so the edit sheet isn't stacked under it
  $("#dayList").addEventListener("click", (ev) => { if (ev.target.closest("[data-shift]")) closeDlg($("#dayDialog")); }, true);

  // compare pills
  $("#whoPills").addEventListener("change", (ev) => {
    const i = ev.target; if (!i.matches("input[type=checkbox]")) return;
    if (i.checked) off.delete(i.value); else off.add(i.value);
    save(); renderCalendar();
  });
  // upload: who + review ticks
  $("#uploadWho").addEventListener("change", (ev) => { up.pid = ev.target.value; up.msg = ""; renderUpload(); if (up.pid === "new") $("#uploadForm").elements.newName.focus(); });
  $("#reviewList").addEventListener("change", (ev) => {
    const li = ev.target.closest("li"); if (!li) return;
    li.classList.toggle("off", !$(".tick", li).checked);
    if (ev.target.name === "d") { const v = ev.target.value; li.querySelector(".small").textContent = validYmd(v) ? fmtDay(v, { weekday: "short" }) : ""; }
    renderUpload();
  });
  $("#uploadForm").addEventListener("submit", (ev) => { ev.preventDefault(); uploadGo(); });   // Enter in the name box
  $("#uploadDialog").addEventListener("close", () => { if (up) { up.urls.forEach((u) => URL.revokeObjectURL(u)); up = null; } });
  $("#fileInput").addEventListener("change", (ev) => { const fs = Array.from(ev.target.files || []); ev.target.value = ""; startUpload(fs); });
  // drag a picture onto the box (computers)
  const dz = $("#dropZone");
  ["dragenter", "dragover"].forEach((e) => dz.addEventListener(e, (ev) => { ev.preventDefault(); dz.classList.add("over"); }));
  ["dragleave", "drop"].forEach((e) => dz.addEventListener(e, () => dz.classList.remove("over")));
  dz.addEventListener("drop", (ev) => { ev.preventDefault(); startUpload(ev.dataTransfer.files); });
  $("#themeSeg").addEventListener("change", (ev) => applyTheme(ev.target.value, true));

  // ------------------------------------------------------------------ start
  showTheme(false);
  showTab(tab, true);
  // re-draw when the day changes or another tab of the app saved something
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { render(); checkReminders(); } });
  window.addEventListener("storage", (ev) => { if (ev.key === "sm_data") { data = LS.get("sm_data", data); render(); } });
  // reminders: right away (catches a shift that's coming up as the app opens), then every minute while it's open
  checkReminders();
  setInterval(checkReminders, 60000);
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  window.SM = { parseAI, normTime, checkReminders, withText, shiftNote, overlap: (d, ids) => overlap(d, ids.map(person)), get data() { return data; } };   // for tests
})();
