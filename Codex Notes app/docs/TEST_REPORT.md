# Test report

**Automated (run with `npm i && npm test` in this folder): 28 tests, all passing** (Node 22, `fake-indexeddb`, `jsdom`; repeated 3× for flakiness).
Plus manual SQL checks against real PostgreSQL 16 (`tests/postgres/`).

## Verified
| Area | How |
|---|---|
| Progress count/bar: zero tasks, add, complete, undo, delete, search doesn't change total, long-term tasks excluded | unit + UI test |
| Search: case-insensitive, title and tags, multi-word, clear | unit + UI test |
| Tags: add/remove multiple, kept through complete/undo/renew/edit, dedupe/trim/limits | unit + UI test |
| Daily tasks create/edit/complete/renew/delete (delete via confirm), tray, archived restore | UI test (edit/delete/complete/undo), unit (ageing) |
| Long-term tasks: create goal, add/complete checklist items, counts | UI test |
| Legacy migration: tasks, notes with photo+audio, goals, both step types, pushed-step linkage, no duplicate daily tasks, originals untouched, idempotent, corrupt JSON handled | integration test |
| Reload persistence (IndexedDB reopen) | integration test |
| Offline queue → reconnect sync; "synced" only after full success; status states | sync tests with fake Supabase |
| Older offline copy can't overwrite newer cloud data; first sign-in merge keeps both sides; new-device restore incl. photo file; attachment uploaded before its record; deletes propagate and remove file | sync tests |
| Per-user isolation | fake server **and** real Postgres: other user sees 0 rows, can't update/forge `user_id`, no hard delete, anon sees nothing, storage insert into another user's folder rejected |
| `setup.sql` runs cleanly twice; stale update ignored by trigger, newer accepted; bad `kind` rejected | real Postgres (with Supabase `auth`/`storage` stubs) |
| Backup export/import round-trip with attachments; merge never removes; replace tombstones; validation of malformed/newer/hostile files | integration test |
| User text rendered as text (`<b>` in a note stays literal) | UI test |
| No Drive/Obsidian/Google/OAuth/token/`drive.js`/service-role strings in shipped files; `sw.js`/`version.js` versions match | static test |
| Contrast (computed): text 11.9:1 on #FAFAFA, 10.5:1 on #F4EBE0; muted text ≥4.7:1; white on accent 7.2:1; form borders ≥3:1 | script |

## NOT verified (needs you / a real device)
- **Any real browser.** No iOS Safari, Android Chrome, or desktop browser was available: layout, safe areas, keyboard behaviour, `<dialog>` rendering (needs iOS ≥15.4), touch targets, focus rings, reduced motion are by construction, not observed.
- **Camera, photo compression, microphone recording and audio playback** (incl. iPhone `audio/mp4`): the code paths exist but `MediaRecorder`/canvas/camera cannot run in the test environment. Test on both phones. Note: ignoring those, text notes are tested.
- **Service worker / offline shell / install / update prompt / GitHub Pages sub-path:** written to spec (relative paths, scope `./`, cache-first shell, no skipWaiting until user accepts) but not run in a browser. Test: load once online, switch to airplane mode, relaunch; deploy a version bump and confirm the "Update now" prompt.
- **Real Supabase project:** the client code was tested against a faithful fake, and the SQL against real Postgres, but not against hosted Supabase: email code delivery, OTP template, Storage upload/download through the real API, `signInWithOtp(shouldCreateUser:false)` behaviour, key formats. Run through `docs/SETUP.md §7`.
- **Logo:** `harshita-logo.webp` was not supplied to me, so the splash shows a labelled placeholder and icons are neutral placeholders. Aspect ratio is preserved by CSS (`width:100%; height:auto`) but not seen.
- Storage-full (`QuotaExceededError`) handling and the "memory only" fallback are coded and surface toasts/banners but weren't triggered.
- Content-Security-Policy is provided as an optional snippet, untested.

## Known limitations / decisions to review
- Sprint mode removed; swipe gestures removed (replaced by explicit Edit/Delete + confirmation).
- "Tags on Daily Tasks and their items": daily tasks have no sub-items in this app, so tags are on tasks only.
- Per-record last-edit-wins (see `docs/DATA.md`); conflict log has no UI.
- Tombstones are never purged; orphaned storage files are possible if a deletion's file removal fails.
- Sign-in relies on you configuring custom SMTP; there is no password fallback.
