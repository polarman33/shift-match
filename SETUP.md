# Putting SHIFT MATCH online for your friends (one time, about 10 minutes)

The group's schedules live in a free Supabase project. Your Groq key is kept there as a secret, so friends don't need one.

## 1. Make the Supabase project
1. Go to **supabase.com** > **Dashboard** > **New project**.
2. Name: `shift-match`. Database password: tap **Generate a password** (you won't need it again). Region: the closest to you.
   Plan: **Free**. Tap **Create new project** and wait a minute until it's ready.

## 2. Turn on sign-in without passwords
**Authentication** (left menu) > **Sign In / Providers** > turn on **Allow anonymous sign-ins** > **Save changes**.
(Each phone signs in on its own. Only phones that joined your group with its code can see the group.)

## 3. Make the tables
**SQL Editor** (left menu) > **New query** > paste everything from `supabase/01_setup.sql` > **Run**.
It should say "Success. No rows returned".
Then **New query** again > paste everything from `supabase/02_trades.sql` (shift trading) > **Run**. If it warns about
"destructive operations", that's only its `drop trigger/policy if exists` lines: tap **Run this query**.
Then once more with `supabase/03_other_job.sql` (second jobs, like Best Buy hours) > **Run**.

## 4. Add the picture reader
1. **Edge Functions** (left menu) > **Deploy a new function** > **Via Editor**.
2. Name it exactly `read-schedule`.
3. Delete the example code, paste everything from `supabase/functions/read-schedule/index.ts`, tap **Deploy function**.
4. **Edge Functions** > **Secrets** > **Add new secret**: name `GROQ_API_KEY`, value = your Groq key (console.groq.com >
   API Keys). **Save**.

## 5. Connect the app
**Project Settings** > **API Keys**: copy the **Project URL** (looks like `https://abcd1234.supabase.co`) and the
**Publishable key** (starts with `sb_publishable_`). These two are safe to share; never share the *secret* key.
Put them in `docs/config.js`, then publish (see README > Publishing an update).

## Good to know
* Each phone can read 40 schedule pictures a day (change `lim` in `read_quota_take` in 01_setup.sql and run it again).
* If Groq retires the picture model, add a secret `GROQ_VISION_MODEL` with the new model name (console.groq.com/docs/vision).
* Anyone with the group code can see and change the group's schedules. Only send it to friends.
* Free Supabase projects pause after a week with nobody using them. Opening the project in the dashboard wakes it up.
