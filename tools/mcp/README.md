# "Add this to my travel plans", from any Claude chat

`worker.js` is a small MCP server that runs as a Cloudflare Worker (free tier is plenty). Added to
claude.ai as a custom connector, it gives Claude these tools in every chat, on the web and in the
phone app.

Places:

- **add_places**: locates each place with Google and files it under its country and city, so "tell me about Kasteeltuinen Arcen" followed by "add it to my travel plans" just works.
- **update_place**: "mark the Rijksmuseum visited", "make Plitvice high priority", "add a note to
  Hvar", a rename, or "change Belgium's picture to this link". Works on a country, a city or a
  spot, and goes through the sync API like an edit on a phone would. Clearing a picture (an empty
  link) makes the app look for a new one by itself.
- **remove_place**: deletes a spot and its links. Claude is told to ask first.
- **list_places**: what is already saved, so Claude checks for duplicates and can answer "what do
  I have in Croatia?". With `details` it also lists notes and the picture each entry is using,
  which is what to look at before changing one.

Trips and routes, so "plan our Amsterdam weekend" can be done from a chat:

- **list_plans**: every trip and route; or one trip day by day, with each route's stops; or one
  route in full. Claude reads this before changing anything.
- **create_trip** / **update_trip**: name, country, dates and notes.
- **add_to_trip**: a saved spot (with a time, for a booking), a saved route, or a flight or train
  onto one day.
- **update_trip_item**: move something to another day or time, change its notes, or take it off
  the trip (the spot or route itself stays saved).
- **create_route** / **update_route**: a walk through one city from saved spots in order, which
  can put itself on a trip day; later rename it, reorder or replace the stops, add or remove some,
  change the notes, or mark it walked. Stop order uses the same keys as the app.

Spots on a route or trip must be saved first (add_places). Links, and deleting a whole trip or
route, stay in the app.

Nothing here touches the phones directly; they pick the rows up on their next sync.

The same Worker is also the app's backend: see "The database" below.

## One-time setup (about ten minutes)

1. **Database first.** Follow "The database" below, so the Worker has somewhere to keep things.
2. **Cloudflare.** Sign up at dash.cloudflare.com (free). *Compute (Workers) → Create → Start with
   Hello World*, name it `holiday-planner`, deploy, then *Edit code*, replace everything with
   `worker.js`, and deploy again.
3. **Secrets.** In the Worker: *Settings → Variables and Secrets → Add*, type **Secret**, two of them:
   - `SHEETS_SECRET`: the secret from `local.properties`
   - `ACCESS_TOKEN`: a long random string (a password manager can generate one)
   Deploy once more so the secrets apply.
4. **Claude.** In claude.ai: *Settings → Connectors → Add custom connector*. Name `Holiday Planner`,
   URL `https://holiday-planner.<your-subdomain>.workers.dev/<ACCESS_TOKEN>/mcp`, no OAuth. Enable it
   in a chat's tools menu (it is on by default for new chats).

Test: "What do I have saved in the Netherlands?" then "Add the Rijksmuseum in Amsterdam, high
priority." Claude answers `done`, and the app shows the spot after its next sync.

## The database (the app's backend)

The Worker keeps everything the app syncs in a Cloudflare D1 database and answers the phones at
`/api`, with the same ping / pull / push contract the Google Sheet's Apps Script had. A sync
takes a fraction of a second instead of several, there are no columns to add by hand when the
app gains a field, and the connector's tools read the database directly. D1's free tier (5 GB,
five million rows read a day) is far more than this needs.

Moving over from the sheet, once:

1. **Database.** In Cloudflare: *Storage & databases → D1 SQL database → Create*, name it
   `holiday-planner`. Nothing else to do there; the Worker makes its own tables.
2. **Binding.** In the Worker: *Settings → Bindings → Add → D1 database*, variable name `DB`,
   database `holiday-planner`.
3. **Google key for the Worker.** The app's own key only works from the app, so the Worker needs
   one of its own. In Google Cloud: *APIs & Services → Library*, enable **Geocoding API**
   (Places API (New) is on already). Then *Keys & Credentials → Create credentials → API key*,
   name it `Holiday Planner Worker`, set *API restrictions* to **Places API (New)** and
   **Geocoding API**, and leave *Application restrictions* at None. In the Worker add it as a
   **Secret** named `GOOGLE_KEY`.
4. **Code.** Paste the current `worker.js` over the old one and deploy. `SHEETS_SECRET` stays as
   it is (it is now the password for `/api`); `SHEETS_URL` is no longer used and can be deleted.
5. **Check.** This should answer `{"ok":true,"service":"holiday-planner"}`:
   ```bash
   curl https://holiday-planner.<your-subdomain>.workers.dev/api
   ```
6. **Copy the data.** With `SHEETS_URL` in `local.properties` still pointing at the sheet:
   ```bash
   node tools/import/migrate-to-worker.mjs https://holiday-planner.<your-subdomain>.workers.dev
   ```
   It copies every row, checks that each one arrived, and changes nothing in the sheet. Let both
   phones sync first, so nothing is still waiting on a phone.
7. **Point the app at it.** In `local.properties` change `SHEETS_URL` to
   `https://holiday-planner.<your-subdomain>.workers.dev/api`, rebuild and install. To try it on
   one phone first without a rebuild, put that address in *Settings → Advanced* instead.

From then on the sheet is only an old copy. A phone still on an older build keeps writing to the
sheet, and those changes do not reach the Worker, so move every phone over together.

What the Worker adds on top of the sheet's contract:

- **Opening hours** (`hours`): the app asks the Worker, which asks Google, keeps each answer for
  a week for everyone who saved that place, and stops at `HOURS_MONTHLY_LIMIT` lookups a month
  (default 950; Google's free allowance is 1,000). At the limit the app says so instead of
  asking Google itself. Without `GOOGLE_KEY` the phones fall back to asking Google directly.
- **Usage** (`usage`): each phone counts its place searches and picks and hands the counts in
  after a sync. Ask Claude "how much did the app use Google this month?" (the `usage_report`
  tool) for totals per person, phone, app version and day.

`node --test tools/mcp/backend.test.mjs` runs all of this against a real SQLite database.

## Signing in and circles

People sign in with Google, and everything saved belongs to a circle: a shared space with its
members. Someone sees and changes only the circles they are in.

- **Worker settings.** Two more values under *Variables and Secrets* (plain text is fine for both):
  `GOOGLE_CLIENT_ID`, the *Web application* client ID from Google Cloud's Google Auth Platform, and
  `OWNER_EMAILS`, the Google addresses (comma-separated) of the people whose plans were here before
  sign-in existed. Owners land in the `home` circle, which holds everything saved until then;
  anybody else starts with an empty circle of their own.
- **Calls** (all to `/api`): `signin` trades Google's ID token for a session; with that session
  instead of the shared password, `pull` and `push` are held to the caller's circles and every
  row carries a `circleId`. `circles`, `createCircle`, `renameCircle`, `leaveCircle`, `invite`
  and `join` manage the circles; `signout` ends one phone's session.
- **Invitations** are a link, `https://<worker>/join/<code>`, good for a week. The page it opens
  offers to open the app and shows the code to type in.
- **The shared password** still works, for the import tools, the connector and builds of the app
  from before sign-in. It reaches the `home` circle only.

## Photos (optional, makes photo uploads much faster)

The same Worker can store the app's photos in Cloudflare R2 instead of Drive. Uploads skip the
Apps Script cold start, its redirect and the Drive calls, and the picture goes up as plain bytes.
Photos already in Drive keep working; only new ones go to R2. R2's free tier is 10 GB.

1. **Bucket.** In Cloudflare: *Storage & databases → R2 Object Storage → Create bucket*, name it
   `holiday-planner-photos`. (R2 asks for a payment method once, even on the free tier.) Leave
   Public Access disabled: the Worker serves the photos.
2. **Binding.** In the Worker: *Settings → Bindings → Add → R2 bucket*, variable name `PHOTOS`,
   bucket `holiday-planner-photos`.
3. **Secret.** *Settings → Variables and Secrets → Add*, type **Secret**, `PHOTO_TOKEN`: another
   long random string (not the same as `ACCESS_TOKEN`).
4. **Code.** Paste the current `worker.js` over the old one and deploy.
5. **App.** In `local.properties`:
   ```properties
   PHOTOS_URL=https://holiday-planner.<your-subdomain>.workers.dev
   PHOTOS_TOKEN=<the PHOTO_TOKEN value>
   ```
   and rebuild. A phone built without these still uploads to Drive, and either phone shows photos
   from both places.

Check: `curl -i https://holiday-planner.<your-subdomain>.workers.dev/photos/nothing` answers 404.
A 500 saying "No PHOTOS bucket bound" means step 2 is missing.

## Notes

- The token in the URL is the only lock on the door. Anyone with the full URL could add places.
  Keep it private; rotate it by changing the secret in Cloudflare and the URL in claude.ai.
- Claude decides when to call the tools from the descriptions in `worker.js`. If it adds things
  you did not want, or phrases spots badly, tighten those descriptions.
- add_places takes at most 20 places in one call; the rest are reported back to send again.

## Keeping it in step with the app

`contract.json` holds what the app, the sheet and this worker must agree on: the values a spot,
priority, status and trip item can take, and the sort keys handed out after a given key.
`contract.test.mjs` checks this worker against it and against the columns in `backend/Code.gs`;
the app's `SheetContractTest` checks the app against the same file and the same `Code.gs`. Both run
with the app's unit tests (`:app:testDebugUnitTest`, which skips the worker's half where Node is
missing), or on their own with `node --test tools/mcp/contract.test.mjs`.

So when a column or a value changes, change `Code.gs`, the app and this worker together, and update
`contract.json` if a value list or the sort keys moved. Whichever side was missed fails its test.
