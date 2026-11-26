---
name: import-places
description: Turn a messy list of places (any format: notes, a table, a chat message) into spots in the Holiday Planner, through the Holiday Planner connector's add_places tool. Use when the user pastes places to add, or asks to add a list to the app.
---

# Import places into the Holiday Planner

Places go in through the Holiday Planner connector (the Cloudflare Worker in `tools/mcp/worker.js`),
whose tools are available here as `mcp__…__add_places`, `mcp__…__list_places` and so on. Its
`add_places` takes places in plain words and turns them into countries, cities and spots: it
geocodes each one with Google, settles the country from the result, files the spot under an
existing city or a new one, and answers `done`, `exists` or a failure reason per place. At most
20 places go in one call.

Everything goes into the home circle (CrisPat) unless the call names another with `circle`; use
another circle only when the user says the places are for it (say, the Slovenia circle).

If the connector's tools are not loaded, find them with ToolSearch ("holiday planner add_places").
If they are not there at all, tell the user the connector is not connected in this session.

## Steps

1. Read what the user gave you. Shape every place into one entry with these fields:
   `country, city, spot, type, priority, notes, link`.
   - One real place per entry. A line naming several things ("Den Haag: Peace Palace, forest walk")
     becomes several entries. A bare country or region gets one obvious anchor spot, noted "suggested".
   - `spot` is the place as Google would find it. `city` is where the user would look for it in the
     app, even if the place is strictly in a neighbouring town (say so in `notes`).
   - `type`: `poi` (default), `restaurant`, `accommodation`.
   - `priority`: `high` for anything the user ranks at the top or marks as a must; otherwise leave it out.
   - `notes`: the user's own words, plus any fact you looked up that matters (opening season, "it is
     actually in X"). Keep a rank as "#3" if the list was ranked.
   - `link`: a Google Maps link becomes the spot's own link; an Instagram reel, TikTok, YouTube or
     web page is attached to the spot. Truncated links are useless: leave them out.
   - Look things up (web search) when a line is an event, a nickname, or ambiguous. If it still
     cannot be pinned down, keep it with a note saying so rather than dropping it.
2. Show the user the entries as a table, and which circle they go into. If they have not seen the
   shaping yet, stop here and let them look; if they already said to go ahead, continue.
3. Call `add_places` with the entries, 20 at a time. It answers one line per place. `exists` means
   a spot of that name is already in that city. A `failed: could not locate` place needs a better
   `spot` or `city` wording; fix and send only those again.
4. Report the counts and anything that failed or was guessed. The phones pick the places up on
   their next sync; pictures follow automatically.

## Notes

- `list_places` (with `country` or `city`) shows what is saved already, for checking before adding;
  cities are matched by name within a country, case-insensitively. Pass the same `circle`.
- Trips and routes are made with the connector's trip and route tools, or in the app.
