# Deploying on GitHub Pages

All paths in the app are **relative**, so it works at `https://<user>.github.io/<repo>/` (project site) or a custom domain.

## First deploy
1. Create a GitHub repo (e.g. `harshitas-gift`). Upload the **contents** of this folder so `index.html` is at the repo root. Do **not** upload `node_modules/`. Do not commit any secret (the only values in `config.js` are the public URL and key).
2. Add `assets/harshita-logo.webp`; run `python3 tools/make-icons.py`; commit the generated `icons/`.
3. Repo → **Settings → Pages** → Source: *Deploy from a branch* → branch `main`, folder `/ (root)` → Save. The site appears at the URL shown after a minute or two (HTTPS is required for installation and the service worker; Pages provides it).
4. Open the URL on a phone once while online so the app caches itself; after that it opens offline.

## Same web address as the old app (important for migration)
The old app's data lives in the browser's localStorage for its **origin** (scheme + host, not path). If the old Codex was at `https://<user>.github.io/<oldrepo>/` and the new one is at `https://<user>.github.io/<newrepo>/`, they share an origin and the new app finds and imports the old data automatically on first launch. If the old app was on a different host/domain, it cannot be read — see `docs/DATA.md` (legacy export).

## Updating the app without losing data
Data lives in IndexedDB and the cloud, never in the cached app files, and updates never clear it.
1. Change files. 2. **Bump the version** in `sw.js` (`VERSION`) **and** `js/version.js` (must match; a test checks). 3. Commit/push.
4. Installed apps notice the new `sw.js` next time they're opened online, download the new files in the background, and show **"A new version is ready — Update now"**. Nothing changes until she taps it. Forgetting to bump `VERSION` means installed copies keep the old files.
5. Changing `config.js` alone is picked up without a bump (it is fetched network-first).

## Optional hardening: Content-Security-Policy
Add inside `<head>` of `index.html` (not enabled by default because it was not tested in real browsers; test after enabling):
```html
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' https://*.supabase.co; object-src 'none'; base-uri 'self'; form-action 'self'">
```
(Using a custom Supabase domain needs that domain in `connect-src`.)
