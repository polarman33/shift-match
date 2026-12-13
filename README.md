# SHIFT MATCH

A group of friends upload pictures of their work schedules. The app reads them and shows on one shared calendar which
days you all work together, and the hours you overlap. Same design as CG BUDGETING (light and dark mode, bottom tabs).

## How it works (version 2)
* **Groups**: the first person starts a group and gets a 6-letter code. Friends open the invite link (Settings >
  *Invite friends*) or type the code to join. Everyone in the group sees the same people and shifts.
* **Who are you?**: after joining, each phone picks its own name (or adds it). Notifications on that phone are for that
  person's shifts only. Change it any time in Settings.
* **Schedules**: tap *Upload a schedule picture*, pick whose schedule it is (yours is picked already, or type a new
  name the way it's written on the schedule), and tap *Read schedule*. If the picture has lots of people on it, only
  that person's shifts are taken. Check the days and times, fix or untick anything wrong, and save. A new picture for
  the same days replaces that person's old shifts on those days.
* **Calendar**: *Your next shift* (who you're working with). A solid dark day means **everyone works together** (the
  hours overlap); a grey dashed day means only some of you work, or you all work at different times. Coloured dots show
  who works. Tap a day for everyone's hours, or to add/edit a shift by hand. *Compare* picks which people count (this
  phone only). The refresh button at the top gets friends' latest changes (it also happens when the app is opened).
* **Shift notifications** (Settings): 30 min to 12 hours before each of *your* shifts, e.g. "Work in 1 hr · 2 PM /
  Today · 2 – 10 PM / With Sam (2 – 6 PM), Jo (whole shift)". They only come while the app is open or just switched
  away from; opening the app sends any reminder that's due. On iPhone the app must be on the Home Screen (iOS 16.4+).
* **Trades** (version 2.1, the Trades tab; the red number on it = things waiting for you):
  * **Swap a shift**: offer one of your shifts for someone else's. They accept or decline; accepting swaps both.
  * **Give one away**: put your shift up for grabs. Anyone can take it, first come first served. It's yours until then,
    and you can take it back.
  * **Ask for one**: ask someone for their shift. They accept (it becomes yours) or decline.
  * Also from any shift: tap it for *Give away / Swap* (yours) or *Ask for it / Swap for one of mine / Take this shift*.
  * The database makes every trade safe: only the right person can answer, the first taker wins (a later tap says "Too
    late: Jo already took it"), nobody can be double-booked, and editing or deleting a shift closes its open trades.
    The calendar, *Your next shift* and shift reminders follow the new owner right away. Shifts that already started
    can't be traded. Friends' trades show up when the app opens, every 30 s on the Trades page, or with the refresh button.
* The group's people and shifts are stored in Supabase. Pictures are only read (by Groq, through the `read-schedule`
  Edge Function holding the shared Groq key) and never kept. Each phone can read 40 pictures a day.
* Upgrading from version 1: starting a group offers to bring the schedules that were saved on the phone.

**First-time setup of the online part: [SETUP.md](SETUP.md).**

## Putting it on your phone
**Live at https://polarman33.github.io/shift-match/** (GitHub Pages, repo `polarman33/shift-match`, served from `docs/`).

iPhone: open that address in **Safari** > Share > **Add to Home Screen** > open Shift Match from the Home Screen >
join or start a group > Settings > Shift notifications > Turn on > Allow. (Android: Chrome menu > Install app.)

## Publishing an update
Change the files in `docs/`, bump `VERSION` in `docs/app.js` and `V` in `docs/sw.js`, then in this folder:
`git add -A && git commit -m "what changed" && git push`. The site updates about a minute later; the app picks it up
the next time it's opened with internet. Database changes: edit `supabase/01_setup.sql`, `02_trades.sql` or `03_other_job.sql` and run it
again in the SQL Editor (all are safe to re-run, in that order). Function changes: paste the new `index.ts` into the function's editor and deploy.

## Testing
* `node tests/test_sql.mjs`: runs the real database setup on a built-in Postgres and checks the group rules (42 checks).
* `node tests/test_function.mjs`: the picture-reader function with a fake Groq and database (25 checks).
* `node tests/test_trades.mjs`: every shift-trading rule on a built-in Postgres (62 checks).
* `node tests/fake_supabase.mjs` then open http://127.0.0.1:5631/: the whole app against the real SQL on a built-in
  Postgres, with a fake picture reader (open http://localhost:5631/ in another tab to be a second phone).

## Files
`docs/` is the whole app (index.html, style.css from CG BUDGETING, schedule.css, app.js, db.js, config.js, sw.js, icons).
`supabase/` is the database setup and the picture-reader function. `docs/icon.svg` is the picture; `node tools/make_icons.mjs` remakes the home-screen icons from it.
