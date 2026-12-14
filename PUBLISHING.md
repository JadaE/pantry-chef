# Pantry Chef: build, host, update (same pattern as Galaxy Gridiron / Swipe Clean)
SECRET links. Don't post them publicly.
## Config: ONE gitignored file
- `app/config.local.json` (gitignored, mode 600) holds every deploy-specific value: `slug`, `installPath`, `updateChannelPath`, `keystorePassword`, `neverPublishTo` (slugs of OTHER projects that publish.sh must refuse), `publishSiteDir` (absolute path of the existing staged site folder: older APKs + install page + update channel).
  `app/config.example.json` (committed) has the same keys with placeholders. To set up: `cp app/config.example.json app/config.local.json`, fill it in, `chmod 600`.
- App code NEVER imports `config.local.json` or any generated config (Metro would bundle every key, including the keystore password, into the APK). Since v0.0.7 the app bundles NO deploy values at all: `app/src/config.ts` only holds the public repo name for the update check (see below). Scripts read the real config with `jq`. Publishing refuses placeholder values.
- After every build `tools/apk-leak-check.sh` unzips the APK (including `assets/index.android.bundle`) and fails the build if the keystore password, install path, update-channel path, here.now slug, any `neverPublishTo` slug, any value in `../pantry-chef/keys/*.json|*.txt`, or the text `here.now` appears (UTF-8 and UTF-16; it prints only which key leaked, never the value). Run it by hand on any APK: `bash tools/apk-leak-check.sh dist/PantryChef-v<ver>.apk`.
- Site: own here.now Site (permanent, owner key `$HERENOW_API_KEY`, never stored in the repo). Root is a blank "Nothing here" page + robots `Disallow: /`.
- Install page: `https://<slug>.here.now/<installPath>/`. Legacy update channel `https://<slug>.here.now/<updateChannelPath>/version.json` (now also carries `sha256`, and the APK's `.sha256` sidecar sits beside it; publish.sh refuses if they don't match the staged APK): compiled into v0.0.1–v0.0.6 only, so keep it pointing at the newest APK until those installs have updated. Treat both as secret links.
- Package `com.pantrychef.app`. Keystore `keys/pantrychef.keystore` (gitignored; alias pantrychef; password = `keystorePassword` in the config).
  **KEEP IT**: updates must be signed with the same key or Android refuses to install over the old version.
  Keep an offline backup of `keys/` and `app/config.local.json` somewhere safe (not in git).

## New release
1. Bump `app/app.json` (expo.version + android.versionCode) and `app/src/version.ts` (VERSION_NAME + VERSION_CODE). versionCode MUST be `X*10000 + Y*100 + Z` for version X.Y.Z (0.0.7 -> 7, 0.1.0 -> 100); build-apk.sh enforces it.
2. `bash build-apk.sh` (works from any folder). Local Gradle release build (no EAS). It checks that the versions agree, runs tsc + logic and receipt tests, signs with the keystore, and verifies with aapt2 badging. Output: `dist/PantryChef-v<ver>.apk`.
3. `NOTES="what's new" bash tools/make_site.sh`. Copies the APK + install page into `<publishSiteDir>/<installPath>/` and re-points `<publishSiteDir>/<updateChannelPath>/version.json`. (`publish.sh` runs this for you.) Refuses if `publishSiteDir` is missing/relative or the folder lacks the older APKs, install page or update channel, or if the APK fails the leak check.
4. `DRY_RUN=1 bash publish.sh` first: stages into a temp copy of the site folder and prints what it would upload, publishing nothing. Then `SHOW_URL=1 bash publish.sh` uploads the WHOLE site folder as a new snapshot (it also refuses a version older than the published one). Never delete older APKs or folders in the site folder.

## How the in-app update check works (v0.0.7+)
`app/src/update.ts` + `app/src/updateParse.ts`: on launch and when the app returns to the foreground (throttled to once per 6 h), plus on demand from About → Check for updates (forced),
the app GETs the PUBLIC GitHub Releases API `https://api.github.com/repositories/<repo id>/releases/latest` (no token, nothing about the user sent; 60 requests/h per IP is far more than needed). The repo is addressed by its numeric id (`UPDATE_REPO_ID` in `app/src/config.ts`; `gh api repos/<owner>/pantry-chef --jq .id`), which survives renames and keeps account names out of the APK.
- versionCode = a `versionCode: N` line in the release body if present, else derived from the tag `vX.Y.Z` (X*10000+Y*100+Z). Drafts/prereleases are ignored.
- Download link = the first `.apk` asset's `browser_download_url`, and only if it is `https://github.com/<owner>/pantry-chef/releases/download/<tag>/<name>.apk`.
- Offline, 403/429 (rate limited), 404 (no release yet) or a malformed answer: fails quietly (About's manual check says "Couldn't check right now").
- **v0.0.9: verified updates.** A release is only offered if it publishes a SHA-256 of its APK: a `sha256: <64 hex>` line in the release body and/or a sibling asset `PantryChef-vX.Y.Z.apk.sha256` (sha256sum format, same release). If both exist they must agree. No valid hash (missing, malformed, or the two disagree) = the release is NOT offered; About -> Check for updates says "The latest release couldn't be verified. Try again later."
- If versionCode > the installed VERSION_CODE it shows a banner (Download / Later). Download no longer opens a browser: the app downloads the APK into its own cache, hashes it on the phone (native, streamed), checks the package name and the release signing certificate (SHA-256 pinned in `app/src/config.ts`), and only then opens Android's installer on the local file. Any mismatch deletes the file and installs nothing ("This update failed a security check and was discarded."). Android still asks the user to confirm (and, the first time, to allow Pantry Chef to install updates). The user installs it over the old app (same signing key) and keeps their data. "Later" hides that version's banner only.
- Release convention: tag `vX.Y.Z` on master, GitHub Release with the signed `PantryChef-vX.Y.Z.apk` attached (first .apk asset) **and** `PantryChef-vX.Y.Z.apk.sha256`, body (template below). build-apk.sh writes both `dist/PantryChef-vX.Y.Z.apk.sha256` and `dist/PantryChef-vX.Y.Z.release-body-line.txt`.
  ```
  versionCode: N
  sha256: <64 lowercase hex from dist/PantryChef-vX.Y.Z.apk.sha256>
  <short what's-new notes>
  ```
  e.g. `gh release create vX.Y.Z dist/PantryChef-vX.Y.Z.apk dist/PantryChef-vX.Y.Z.apk.sha256 --title ... --notes-file <body file>`. Never publish an APK without its hash: v0.0.9+ installs will refuse it.
- Rollout: v0.0.9 is the first version that checks. Older installs (v0.0.7-v0.0.8) still open the APK in the browser unverified one last time; every release after v0.0.9 MUST carry the hash.
- If the signing key ever changes, ship a build whose pin list holds both certificates first (`SIGNER_SHA256_PINS`), otherwise the app will refuse the update.
