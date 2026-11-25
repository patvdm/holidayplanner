# Getting the app to friends through Google Play closed testing

Friends install from Google Play and get updates from Play. You and your wife can stay on the
app's own update channel (`tools/release/publish.py`), or move to Play too (see the end).

A friend's whole journey, once this is set up: you send an invitation from **Settings → Circles →
Invite**, they open the link, and the page walks them through three taps (join the testers group,
become a tester, install). They open the app, sign in with Google, and land in your circle.

## 1. The testers group (5 minutes)

1. Go to <https://groups.google.com> → **Create group**.
2. Name `Holiday Planner testers`, email e.g. `holiday-planner-testers` → **Next**.
3. Privacy settings:
   - **Who can search for group**: Anyone on the web
   - **Who can join group**: Anyone can join
   - **Who can view conversations**: Group members
   - **Who can post**: Group owners
   - **Who can view members**: Group managers
4. **Create group**. Note its address, `https://groups.google.com/g/holiday-planner-testers`,
   and its email, `holiday-planner-testers@googlegroups.com`.

## 2. The app in Play Console

<https://play.google.com/console> → **Create app**: name `Holiday Planner`, default language
English, **App**, **Free**, tick the declarations → **Create app**.

Then the **Dashboard**'s "Set up your app" list. What to answer:

| Item | Answer |
| --- | --- |
| Privacy policy | `https://holiday-planner.twaslol.workers.dev/privacy` |
| App access | **All or some functionality is restricted** → add instructions: name `Sign in`, "Sign in with any Google account. No other login is needed." (no username or password) |
| Ads | No |
| Content rating | Start questionnaire, category **All other app types**; answer No to everything except **users can interact or exchange content** → Yes (circles share plans). Result is usually PEGI 3 / Everyone |
| Target audience | 18 and over |
| News app | No |
| Data safety | See below |
| Government app | No |
| Financial features | None |
| Health | None |

**Data safety**:
- Does your app collect or share any of the required user data types? **Yes**.
- Is all of the user data collected encrypted in transit? **Yes**.
- Which way can users request their data be deleted? **Users can request that data be deleted**
  (by writing to your contact address, as the privacy page says).
- Data types, each **Collected**, not shared, **not** processed only ephemerally, required, for
  **App functionality** and **Account management**:
  - Personal info → **Name**, **Email address**
  - Photos and videos → **Photos**
  - App activity → **Other user-generated content** (places, notes, trips, routes)
- And one for **Analytics** only: Device or other IDs → **Device or other IDs** (the random phone
  id the usage counts are kept under).
- Location: **not collected** (it never leaves the phone).

**Store listing** (Grow → Store presence → Main store listing). Play wants these even for testing:
- Short description: `Plan trips together: spots, routes and photos, shared in circles.`
- Full description: a few lines of your own.
- App icon: 512 × 512 PNG.
- Feature graphic: 1024 × 500 PNG (a photo with the name on it is fine).
- Phone screenshots: at least 2 (screenshots from your phone are fine).

## 3. The first upload

1. On the PC: `.\gradlew.bat :app:bundlePlay` (or ask Claude), which makes
   `app/build/outputs/bundle/play/app-play.aab`. This build has no update channel of its own.
2. Play Console → **Test and release → Testing → Closed testing** → the **Alpha** track (or
   **Create track**) → **Testers** tab → **Google Groups** → add
   `holiday-planner-testers@googlegroups.com` → **Save**.
3. Same track → **Create new release**. When asked about **Play App Signing**, accept Google's
   default (Google keeps the signing key; your key becomes the upload key). Upload the `.aab`,
   release name is filled in → **Next → Save → Send for review** (via **Publishing overview**).

The first review can take a few days. Later updates are usually quicker.

## 4. Play's signing key (do this right after the upload, before inviting anyone)

Play signs the app with its own key, which sign-in, the map and invitation links do not know yet.

1. Play Console → **Test and release → App integrity → App signing** → under **App signing key
   certificate**, copy the **SHA-1** and the **SHA-256**.
2. Google Cloud console → **APIs & Services → Credentials**:
   - **Create credentials → OAuth client ID → Android**: package `com.pat.app.holidayplanner`,
     SHA-1 = Play's SHA-1 → **Create**. (A fourth Android client next to release and debug.)
   - Open the **Maps** API key (the app's, not the Worker's) → **Android apps** → **Add** →
     package `com.pat.app.holidayplanner`, Play's SHA-1 → **Save**.
3. Cloudflare → the Worker → **Settings → Variables and Secrets → Add**:
   - Variable `APP_FINGERPRINTS` = Play's SHA-256 (with the colons, as Play shows it).
   - Variable `TESTERS_URL` = `https://groups.google.com/g/holiday-planner-testers`.
   - **Deploy**.

Without step 2 a Play install cannot sign in or show the map; without `APP_FINGERPRINTS`
invitation links open a web page instead of the app; without `TESTERS_URL` the invitation page
only offers to open the app, with no steps for someone who does not have it.

## 5. Inviting

Once the review has passed: in the app, **Settings → Circles → Invite** on a circle, and send the
link however you like. Invitations last a week.

## Updates

Each later version: `.\gradlew.bat :app:bundlePlay`, then **Create new release** on the same track.
Play updates phones by itself, and the app also asks Play whenever it is opened: if a newer version
is out, Play shows a small "Update?" sheet, downloads it in the background, and the app then offers
**Restart**. Someone who taps "No thanks" is asked again the next time the app starts, or can use
**Settings → Check for updates**.

## You and your wife on Play too (optional)

The Play copy is signed by Google, so it cannot update the one installed from the update channel:
moving over means uninstalling once. Let the app sync first (everything lives on the Worker), then
uninstall, join the testers group and install from Play like a friend, and sign in again. After
that, Play updates you; the update channel is then only for builds you try before releasing.
