# Harshita's Gift

*A gift from Kiara · Made by Rahil*

An installable, offline-capable notes-and-tasks app (PWA): **Daily Tasks**, **Field Notes**, **Long-term Tasks**.
Local-first (IndexedDB), with optional Supabase sign-in + automatic cloud backup/sync. Plain HTML/CSS/JS, no build step,
hostable on GitHub Pages.

| Doc | What it is |
|---|---|
| `docs/SETUP.md` | Supabase project, recipient account, email, config values |
| `docs/DEPLOY.md` | GitHub Pages deployment, updating without losing data |
| `docs/RECIPIENT.md` | One-page guide for Harshita (Android + iPhone) |
| `docs/DATA.md` | Migration from the old app, sync/conflict rules, backup & restore, limits |
| `docs/TEST_REPORT.md` | What was tested, what was not |

## 1. Audit of the original app

**Storage (localStorage, JSON arrays):** `codex-tasks`, `codex-notes`, `codex-goals`. Also `codex_drive_token` (Google token).

| Entity | Shape |
|---|---|
| task | `{id, title, weight: light/solid/heavy, today, parentGoalId/Label/Color, createdAt, renewedAt, completed, archived, decayExempt}` |
| note | `{id, text(≤140), photo: dataURL, audio: dataURL (hard-coded audio/webm), createdAt}` |
| goal | `{id, title, description, color, createdAt, steps[]}` where step is `{type:'task', pushedToTasks, taskId, completed, needsNewStep}` or `{type:'checklist', title, items:[{id,label,done}]}` |

**Behaviour:** ageing (fresh → aging after 2 days → archived after 4 days unless renewed), hidden 2-second long-press "Sprint" mode, swipe-to-delete on tasks/notes, swipe-to-edit and long-press-delete in Creative Codex, session-only "done" tray, Google Drive upload of notes as Obsidian markdown.
**Problems found:** unescaped `innerHTML` for task/goal/step text (XSS), audio forced to `audio/webm` (breaks on iPhone), base64 media in localStorage (≈5 MB quota), no service worker, no backup, `drive.js` with a hard-coded Google client/folder ID and a token in localStorage, no way to recover data.

## 2. Files

**Removed:** `drive.js` (all Google/Obsidian/OAuth code, IDs, token handling, UI, CSS). `manifest.json` (replaced).
**Rewritten (complete replacements):** `index.html`, `style.css`, `app.js` → split into `js/app.js` + modules.
**New:**

```
index.html            style.css             config.js  ← put Supabase URL + public key here
manifest.webmanifest  sw.js                 package.json (tests only)
js/  app.js  store.js  sync.js  logic.js  tasks.js  notes.js  goals.js  dialogs.js  util.js  version.js
vendor/supabase.js    (supabase-js 2.119.2, official UMD build, bundled so it works offline)
assets/               ← put harshita-logo.webp here (see assets/README.txt)
icons/                (placeholders until the logo is added: run tools/make-icons.py)
supabase/setup.sql    tools/make-icons.py   docs/   tests/
```

## 3. What changed, in one paragraph

Daily Tasks gained tags, search and a daily progress bar. Field Notes lost all Drive/Obsidian code but keep text/photo/audio, now stored as real files (compressed photos, iPhone-compatible audio). Creative Codex became Long-term Tasks (goal + checklist); old goals, tasks-steps and checklists are migrated. Everything is saved locally first and syncs to Supabase in the background. A first-launch welcome screen shows the logo, "Harshita's Gift", "A gift from Kiara" and "Made by Rahil". Deliberate removals you didn't explicitly list: the hidden **Sprint** mode (it is the "sprint/level mechanics") and **swipe-to-delete** (replaced by Edit → Delete with confirmation, as requested).

## 4. What you must do

1. Add `assets/harshita-logo.webp`, then `python3 tools/make-icons.py` (needs `pip install pillow`).
2. Follow `docs/SETUP.md` (Supabase, ~20 min) and paste two values into `config.js`. Skipping this still gives a fully working on-device app.
3. Follow `docs/DEPLOY.md`.
