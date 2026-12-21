# Supabase setup (one time, by the gift-giver)

The app works without this (data stays on the phone). Do this to enable sign-in, automatic backup and restore on a new phone.

## 1. Create the project
1. supabase.com → New project (free plan is fine). Pick a region near India (e.g. Mumbai if offered) and save the database password somewhere safe — **it is never used in the app**.

## 2. Create the tables, security rules and file bucket
1. Dashboard → **SQL Editor** → New query → paste all of `supabase/setup.sql` → **Run**. It is safe to run again.
2. This creates: table `records` (every task/note/checklist item/goal), Row Level Security (a signed-in user can only see and change rows where `user_id = auth.uid()`; no hard deletes), a trigger that stops an older offline edit overwriting a newer one, and a **private** storage bucket `attachments` (15 MB per file) whose policies only allow `<own user id>/…` paths.

## 3. Create ONLY Harshita's account
1. **Authentication → Sign In / Providers → Email**: keep Email enabled and **turn OFF "Allow new users to sign up"**. (The app also asks Supabase not to create users.) Otherwise anyone who finds the site could create an account.
2. **Authentication → Users → Add user → Create new user**: enter Harshita's real email, tick **Auto Confirm User**, leave the password blank/random. *You must use her real address; the app never invents one.*

## 4. Make the sign-in email work (important)
The app signs in with a **6-digit code** emailed to her (not a link — on iPhone, a link opens in Safari, a different storage area from the installed app).
1. **Custom SMTP is required.** Supabase's built-in mailer only delivers to members of *your* Supabase organisation and allows ~2 emails/hour; it is for testing. Use a free tier of Resend, Brevo, etc.: **Authentication → Emails → SMTP Settings → Enable custom SMTP**.
2. **Authentication → Emails → Templates → Magic link** (this is the template used for existing users). Make sure the body contains the code, e.g.:
   ```html
   <h2>Your Harshita's Gift code</h2>
   <p>Enter this code in the app: <strong>{{ .Token }}</strong></p>
   ```
   Subject: `Your Harshita's Gift code`.
3. **Authentication → Sign In / Providers → Email**: note "Email OTP length" (the app accepts 6–10 digits) and expiry (default 1 h).

## 5. Put the two public values in `config.js`
Dashboard → **Project Settings → API** (or "API Keys"):
```js
SUPABASE_URL: 'https://<project-ref>.supabase.co',
SUPABASE_ANON_KEY: '<anon key, or the "publishable" key (sb_publishable_…)>',
```
These two are public by design. **Never** put the `service_role` / secret key, the DB password, or anything else in the app or the GitHub repo.

## 6. First sign-in (Harshita, once)
Open the app → ⚙ (Settings) → enter her email → **Email me a code** → type the code → **Verify**. The session is kept on the device. Existing on-device data is merged with the cloud automatically.

## 7. Check it works
- Add a task; the pill (top right) goes *Changes pending* → *Syncing…* → **Synced**.
- Dashboard → Table Editor → `records` shows the row; Storage → `attachments` shows photo/audio files after a note with media.
- Sign in on a second browser/phone: everything appears.

## Costs/limits
Free plan: 500 MB database, 1 GB storage — years of text and many photos. Free projects pause after about a week of **no activity**; opening the app resumes use, and the data stays on the phone meanwhile (check Supabase's current pause policy).
