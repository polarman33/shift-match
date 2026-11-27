# SHIFT MATCH

Upload pictures of your and your friends' work schedules. The app reads them and shows on a calendar which days you all
work together, and the hours you overlap. Same design as CG BUDGETING (light and dark mode, bottom tabs on phones).

## How it works
* **Schedules**: tap *Upload a schedule picture*, pick whose schedule it is (or type a new name the way it's written on
  the schedule), and tap *Read schedule*. If the picture has lots of people on it, only that person's shifts are taken.
  Check the days and times it found, fix or untick anything wrong, and save. Uploading a new picture for the same days
  replaces that person's old shifts on those days.
* **Calendar**: a solid dark day means **everyone works together** (the hours overlap). A grey dashed day means only
  some of you work, or you all work but at different times. Coloured dots show who works. Tap a day to see everyone's
  hours and when you overlap, or to add/edit a shift by hand. Use *Compare* to pick which people count.
* **You (James)**: James is always on the list as "you" (can be renamed, can't be removed). The Calendar starts with
  a *Your next shift* card saying who you're working with and when you overlap.
* **Shift notifications** (Settings): a notification 30 min to 12 hours before each of **James's** shifts only, e.g.
  "Work in 1 hr · 2 PM / Today · 2 – 10 PM / With Sam (2 – 6 PM), Jo (whole shift)". They only come while the app is
  open or just switched away from (there's no server, and iPhone pauses web apps soon after you leave them). Opening
  the app sends any reminder that's due. On iPhone the app must be added to the Home Screen (iOS 16.4+) and opened from
  there before notifications can be turned on, and it has to be on an https address (see below).
* **Settings**: your free Groq key (reads the pictures), notifications, light/dark mode, backup file save/load, delete everything.

Everything is saved on the phone only. Only the pictures you upload are sent to Groq to be read.

## Get a Groq key (free, one time)
console.groq.com > sign in > API Keys > Create API Key > paste it in the app's Settings. The app uses the
`qwen/qwen3.8-27b` model (Groq's picture-reading model, still marked "preview" by Groq). If Groq ever retires it,
saving the key again refreshes the model list and you can pick another one under Settings > AI model.

## Putting it on your phone
**Live at https://polarman33.github.io/shift-match/** (GitHub Pages, repo `polarman33/shift-match`, served from `docs/`).

iPhone: open that address in **Safari** > Share > **Add to Home Screen** > open Shift Match from the Home Screen >
Settings > Shift notifications > Turn on > Allow. (Android: Chrome menu > Install app.)

For a quick try without the internet copy: double-click `run_on_phone.bat` and open the address it shows on a phone on
the same Wi-Fi (no notifications that way, and only while the computer is on).

## Publishing an update
Change the files in `docs/`, bump `VERSION` in `docs/app.js` and `V` in `docs/sw.js`, then in this folder:
`git add -A && git commit -m "what changed" && git push`. The site updates about a minute later; the app picks it up
the next time it's opened with internet.

## Files
`docs/` is the whole app (index.html, style.css from CG BUDGETING, schedule.css, app.js, sw.js, icons).
`tools/make_icons.js` remakes the icons.
