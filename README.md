# Holiday Planner

Android app for collecting places to see, capturing shared links, and planning trips, shared
with friends in Circles. Everyone signs in with Google; the backend is a Cloudflare Worker with a
D1 database and R2 for photos (`tools/mcp`). The app is handed out through Google Play closed
testing (`docs/play-closed-testing.md`); friends join by an invitation link, not by a copy of
their own.

## Setup

1. Open the project in Android Studio (AGP 9.3, Kotlin 2.2, JDK 21).
2. Add these keys to `local.properties` (never committed; `local.properties.example` lists them all):

   ```properties
   SHEETS_URL=https://holiday-planner.<your-subdomain>.workers.dev/api
   GOOGLE_CLIENT_ID=<the Web OAuth client ID>.apps.googleusercontent.com
   MAPS_API_KEY=
   PHOTOS_URL=https://holiday-planner.<your-subdomain>.workers.dev
   SHEETS_SECRET=<the Worker's SHEETS_SECRET>
   ```

   `SHEETS_URL` keeps its old name but is the Worker's `/api`. `SHEETS_SECRET` never goes into a
   build with sign-in; only the tools on this PC (`tools/import`) use it.

   `app/build.gradle.kts` reads them into `BuildConfig` (missing keys become empty strings, so a
   fresh checkout still builds).
3. Set up the Worker: `tools/mcp/README.md`.
4. Set up Google Cloud for sign-in, autocomplete and the map: see **Google Cloud** below.

## Google Cloud

Only needed for place autocomplete and the map. Without `MAPS_API_KEY` the app still works: the
place sheet opens straight into typing a name, and the map toggle shows nothing to map.

- Enable **Places API (New)**, not the legacy Places API. The code calls the new-API initialiser.
- Enable **Maps SDK for Android**. Map loads on mobile are unlimited free.
- Attach a billing account. A free trial never auto-charges and never auto-upgrades, so nothing can
  be billed until Activate is clicked. The trial expires after 90 days and the project is deleted
  30 days later, taking the key with it.
- Restrict the key to those two APIs. Restricting it to Android apps as well means listing every
  SHA-1 the app is signed with: debug, upload, and all three of Google Play's (Play signs with a
  chain of keys; see `docs/play-closed-testing.md`). Miss one and the map is blank on those phones.
- Sign-in needs an **Android** OAuth client per signing SHA-1, again all five, beside the Web
  client whose ID is `GOOGLE_CLIENT_ID`. A missing one makes sign-in bounce straight back.
- Once the account is paid, cap `AutocompletePlacesRequest per day` and `GetPlaceRequest per day` at
  300 each. The free allowance is 10,000 a month per API; the defaults are 175,000 and 125,000 a
  **day**. Quotas cannot be changed while on the free trial.
- Add a budget alert at a small amount as a canary. Alerts only email; quotas are what stop usage.

Get the debug fingerprint with:

```bash
.\gradlew.bat :app:signingReport
```

## Releasing

There is no CI. A release is a bundle uploaded to Google Play, which updates the phones itself
(the app asks Play on every start and offers a restart once an update is downloaded).

1. The upload keystore is named in `local.properties` (`RELEASE_KEYSTORE`, `RELEASE_STORE_PASSWORD`,
   `RELEASE_KEY_ALIAS`, `RELEASE_KEY_PASSWORD`). Keep it safe; Play can reset a lost upload key,
   but it takes days.
2. Commit: the version number is the commit count.
3. Build the bundle and upload it in Play Console (Testing → Closed testing → Create new release):

   ```bash
   .\gradlew.bat :app:bundlePlay
   ```

   It lands in `app/build/outputs/bundle/play/app-play.aab`.

Debug builds go straight onto a phone with `installDebug`, but not over a copy from Play: the
signatures differ, so that phone has to uninstall first (after a sync, so nothing is lost).

## Build

```bash
.\gradlew.bat :app:compileDebugKotlin
.\gradlew.bat :app:testDebugUnitTest
.\gradlew.bat :app:installDebug
```

Detekt runs before every compile (`config/detekt/detekt.yml`) and the build fails on any finding.
Fix them rather than suppressing; where a suppression is genuinely right, scope it to the narrowest
declaration.

`JAVA_HOME` must point at a JDK 21. In PowerShell:

```bash
$env:JAVA_HOME = "D:\Program Files\Android Studio\jbr"
```

## Layout

Single `:app` module, package-by-feature under `com.pat.app.holidayplanner`:

- `data/` local DB, remote API, sync, repositories, preferences
- `domain/` pure logic (sort keys, Maps URLs, parsing)
- `ui/` one package per screen family, plus `navigation/` and `components/`
- `tools/mcp/` the Cloudflare Worker (backend, photos, invitation pages, claude.ai connector)
- `tools/import/` adding places from this PC

## How data moves

Room is the single source of truth and the screens observe it. Only the sync worker talks to the
backend. Every local write stamps the row with the current time and user, marks it dirty, and asks for
a sync a few seconds later; a burst of edits collapses into one run.

A sync run pushes every dirty row in batches, then pulls everything the server has stamped since the
last successful pull. Local tables are never cleared. When a row comes back that was edited locally
and is newer, the local copy wins and goes out on the next push.

The server clock of the last pull lives in the `sync_state` table rather than in DataStore, so
dropping the database also drops it. Otherwise a rebuilt database would never ask for the rows it
just lost. Schema changes from version 18 on are real migrations (schemas in `app/schemas`);
anything older is dropped and refilled from the backend.

## Ordering

Lists are ordered by a fractional sort key, so dragging a row to a new position rewrites that one
row instead of renumbering the list. Two people reordering different items therefore never conflict.
The sort mode itself is a local preference, and dragging is only offered when the list is in manual
order, since that is the only order a person chose.

