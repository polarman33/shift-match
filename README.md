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
* **Quick try (same Wi-Fi):** double-click `run_on_phone.bat`, open the address it shows on your phone.
  Works only while the computer is on and the window is open.
* **For good:** put the `docs` folder on a free host with https (GitHub Pages, like CG BUDGETING's website), open it on
  your phone, then *Share > Add to Home Screen* (iPhone) or *menu > Install app* (Android). It then opens like an app,
  works offline, and keeps your schedules.

## Files
`docs/` is the whole app (GitHub Pages serves this folder) (index.html, style.css from CG BUDGETING, schedule.css, app.js, sw.js, icons).
`tools/make_icons.js` remakes the icons.
