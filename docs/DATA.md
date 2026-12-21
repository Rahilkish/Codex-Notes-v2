# Data: migration, sync, backup, limits

## Where data lives
- **On the device:** IndexedDB database `harshitas-gift` — records plus photo/audio as real files (Blobs). Every change is saved here first, instantly.
- **In the cloud (optional):** Supabase table `records` + private bucket `attachments`, under the user's own ID.
- Small flags (welcome screen seen) use localStorage. The service worker caches only app files, never data.
- The app asks the browser for persistent storage; on some browsers (notably Safari) storage can still be cleared if the app is unused for a long time without being installed — the cloud copy and backup files are the defence.

## Migration from the old Codex app (automatic, non-destructive)
On first launch the app reads `codex-tasks`, `codex-notes`, `codex-goals` from localStorage **without modifying or deleting them** and converts them. Re-running is harmless (same IDs). The step is only marked done if everything was converted; otherwise a banner explains and it retries next launch.

| Old | New |
|---|---|
| task | Daily task, same id/title/weight/today/ageing fields/`createdAt`/`renewedAt`/completed/archived; `tags: []`. Completed old tasks have no completion time, so they are not counted in today's bar. |
| note | Note; photo and audio data-URLs become stored files (type taken from the data-URL, so old `audio/webm` stays playable). |
| goal | Long-term task: same id, title, description, creation time (old colour kept in data, not shown). |
| step `type: task` | Checklist item, same id/text; done if the step was completed **or its linked Daily Task was completed**; `linkedTaskId` kept. **No Daily Task is created or removed**, so no duplicates. |
| step `type: checklist` | One checklist item per old list item, text `List title › item` (so no context is lost), done state kept. A list with no items becomes a single item with the list's title. |
| `needsNewStep`, colour thread, push-to-tasks | Dropped (mechanics removed). Pushed Daily Tasks stay as ordinary tasks and show the goal name as a small label. |

Old localStorage data stays in place as an extra safety net (≈ few MB at most). `codex_drive_token` is no longer read; remove it if you wish by clearing site data.
**If the old app lived on a different web address**, its data cannot be read. On a computer, open the old app, press F12 → Console, run
`copy(JSON.stringify({format:'codex-legacy',tasks:JSON.parse(localStorage['codex-tasks']||'[]'),notes:JSON.parse(localStorage['codex-notes']||'[]'),goals:JSON.parse(localStorage['codex-goals']||'[]')}))`,
paste into a text file, save as `old.json`, then use Settings → Import backup in the new app.

## Daily progress definition
Denominator = every non-archived Daily Task that is open, **plus** tasks completed **today** (local day). Numerator = completed today. Completed tasks drop out at midnight so the bar describes the day. Long-term tasks are never counted. Search never changes it. Zero tasks → "No daily tasks yet", empty bar.

## Sync rules (per record, not whole-database)
- Every item (task, goal, checklist item, note, attachment) is its own record with a stable ID and an `updated_at` stamp (never lower than the previous stamp for that record). Checklist items are separate records so two devices editing different items don't collide.
- **Pull** records changed since the last sync (with a 1-minute overlap; merging is idempotent); **push** locally changed records.
- **Newest edit wins, per record.** A delete is a tombstone and is just another version. Exact timestamp ties use a deterministic rule so all devices agree.
- The database itself refuses to replace a row with an older `updated_at` (trigger in `setup.sql`), so a long-offline device can't clobber newer cloud data; it re-reads and adopts the newer version.
- If a newer cloud version replaces a local edit that hadn't synced, the replaced version is kept in a local conflict log (included in backup files; no screen yet).
- **First sign-in:** pull everything, merge by ID/time, then push what's unique locally. Nothing is overwritten wholesale; unique records on both sides are kept.
- Photos/audio upload **before** the record that references them is published. New devices download files automatically (a few per sync) or when a note is opened.
- Realistic limits: it depends on device clocks (a badly wrong clock can make its edits win/lose unexpectedly); two edits to the *same* record at once → one wins; deletes win over older edits and are never purged; deleted files in storage are removed best-effort. This reduces, but does not eliminate, data-loss risk — keep the occasional backup file.
- Status words: *Synced* appears only after a full successful round-trip with nothing waiting. *Offline / Changes pending / Sync problem / Sign in again* otherwise. Failures retry with back-off (15 s → 5 min).

## Backup file
Settings → **Export backup** → `harshitas-gift-backup-YYYY-MM-DD.json` containing `app`, `schemaVersion`, all records (including tombstones), conflict log and all photos/audio (base64). Attachments not yet downloaded to this device are reported, not silently skipped.
**Import** validates the file (rejects damaged files and files from a newer app version, imports nothing in that case) and asks **Merge** (default; adds missing, keeps the newer version, removes nothing) or **Replace** (device and cloud end up matching the file; records absent from it are tombstoned; a safety backup of current data is downloaded first, with confirmation).
Future schema changes: add a function to `MIGRATIONS` in `js/store.js` (local data) and `MIGRATE_BACKUP` (old backup files), and bump `SCHEMA_VERSION`.

## Privacy
No analytics, ads or tracking. The only network destination is your Supabase project. Note text is never logged.
