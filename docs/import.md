# Adding places without the app

Two ways, both through the Worker, and both file places into the home circle:

- **The claude.ai connector** (`tools/mcp/README.md`): ask Claude in any chat to add places, and its
  `add_places` tool does it, up to 20 at a time.
- **From this repo**: `python tools/import/inbox.py places.csv` sends a CSV to the Worker's inbox,
  20 places per call. `/import-places` in Claude Code does the shaping for you.

The CSV has a header row and any of these columns:

| column | what goes in it |
|---|---|
| `country` | Optional. Left blank, the country comes from the geocoder. |
| `city` | Where you want to find it in the app. Left blank, the geocoder's town is used. |
| `spot` | The place, worded so Google finds it: "Vredespaleis", "Kasteeltuinen Arcen". |
| `type` | `poi` (default), `restaurant` or `accommodation`. |
| `priority` | `high`, or blank. |
| `notes` | Anything. The first line shows on the spot's row in the app. |
| `link` | A Google Maps link becomes the spot's own link. Any other link is attached to the spot. |

Each place is geocoded once with Google (the Worker's Geocoding API key), which gives the
coordinates and settles the country. A spot with a name that already exists in that city is
reported as `exists` and not added twice.

## Using Claude (chat, no Claude Code) to shape a messy list

Paste this into a claude.ai Project's instructions, or at the top of a chat, then paste your list:

> Turn the list I give you into CSV rows with exactly these columns,
> header row first: country, city, spot, type, priority, notes, link. One real place per row; a
> line that names several things becomes several rows. spot is the place as Google Maps would find
> it. city is the town I would look under, even if the place is strictly in a neighbouring town
> (say so in notes). type is poi, restaurant or accommodation. priority is "high" only for things I
> ranked at the top or called a must, else blank. notes keeps my own words plus anything you looked
> up that matters, such as opening seasons. link is a single URL or blank; drop truncated links.
> For a bare country or region, add one obvious anchor place and write "suggested" in notes.
> Output only the table.

Save the table as a CSV and run `python tools/import/inbox.py` on it, or paste the list into a
chat that has the connector and ask Claude to add the places.
