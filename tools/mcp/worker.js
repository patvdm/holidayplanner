/**
 * Holiday Planner connector: a tiny MCP server for claude.ai, as a Cloudflare Worker.
 *
 * It gives Claude tools in any chat for the saved places (`add_places`, which is what "add this to
 * my travel plans" calls, plus list, update and remove) and for trips and routes (`list_plans`,
 * create and update a trip, put things on a trip day, create and update a route).
 *
 * It is also the app's backend: the phones sync against POST /api, which speaks the same
 * ping / pull / push contract the Google Sheet's Apps Script did, with the rows kept in a D1
 * database. The connector's tools read and write that database directly.
 *
 * Secrets (set in the Worker's settings, never in this file):
 *   SHEETS_SECRET  leave unset. It was the shared password of builds from before sign-in and of the
 *                  import scripts, and reaches the whole home circle; unset, every /api call needs a session
 *   ACCESS_TOKEN   a long random string; the connector URL is https://<worker>/<ACCESS_TOKEN>/mcp
 *   GOOGLE_CLIENT_ID  the Web client ID people sign in to with Google (not a secret; a plain variable is fine)
 *   OWNER_EMAILS   Google addresses, comma-separated, that get the home circle (everything saved before sign-in)
 *   GOOGLE_KEY     a Google Maps key for server use (Places API (New) and Geocoding API), for
 *                  opening hours, for finding places added through the connector, and for their cities
 *
 * Optional plain variables:
 *   CONNECTOR_CIRCLES    ids of circles, comma-separated, that the connector may work in besides the home
 *                        circle; Claude picks one by name with a tool's `circle`, and home is the default
 *   APP_FINGERPRINTS     extra SHA-256 signing fingerprints of the app, comma-separated, such as the one
 *                        Google Play signs with; the release and debug keys are known already
 *   CONTACT_EMAIL        the address shown on the home and privacy pages for questions and deletion requests
 *   HOURS_MONTHLY_LIMIT  opening-hours lookups allowed per month (default 950; Google gives 1,000 free)
 *   PLACES_MONTHLY_LIMIT connector places looked up on Google per month (default 4,500; Google gives 5,000 free)
 *   TESTERS_URL          the Google Group of the Play closed test (https://groups.google.com/g/...); with it,
 *                        an invitation page walks a newcomer through joining the test and installing
 *
 * Bindings (Settings, Bindings):
 *   DB             the D1 database everything is kept in. Its tables are created on first use.
 *   PHOTOS         the R2 bucket photos are kept in. Served back at https://<worker>/photos/<key>.
 *
 * Speaks MCP over Streamable HTTP (JSON responses, no session state), which is what claude.ai's
 * custom connectors use. See tools/mcp/README.md for the setup.
 */

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const TOOLS = [
  {
    name: 'add_places',
    description:
      'Adds places to the Holiday Planner travel database (the app the user and their partner plan trips in). ' +
      'Use when the user asks to add, save or remember a place, restaurant or hotel for their travels. ' +
      'One entry per real place; a line naming several things becomes several entries. Word `spot` the way ' +
      'Google Maps would find it. `city` is the town the user would look under in the app. Put the reason it is ' +
      'worth going, seasons, and anything looked up into `notes`. Every place is found on Google Maps first, and ' +
      'one Google Maps cannot find is not added. Returns one result per place: done, exists, or why it failed.',
    inputSchema: {
      type: 'object',
      properties: {
        places: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              spot: { type: 'string', description: 'The place, as Google Maps would find it. Required.' },
              city: { type: 'string', description: 'Town to file it under. Optional; geocoded when blank.' },
              country: { type: 'string', description: 'Country name. Optional; geocoded when blank.' },
              type: { type: 'string', enum: ['poi', 'restaurant', 'accommodation'], description: 'Default poi.' },
              priority: { type: 'string', enum: ['high', 'normal'], description: 'high only for a must-see.' },
              notes: { type: 'string', description: 'Why it is worth it, seasons, tips. First line shows in lists.' },
              link: {
                type: 'string',
                description: 'One URL: a Google Maps link becomes the spot\'s own link; anything else is attached.',
              },
            },
            required: ['spot'],
          },
        },
      },
      required: ['places'],
    },
  },
  {
    name: 'update_place',
    description:
      'Changes one country, city or spot already saved in the Holiday Planner travel database: mark a spot ' +
      'visited, change a priority or type, rename something, replace or add to a spot\'s notes, or set the ' +
      'picture shown for it. Say which `kind` it is (default spot) and its current `name`; add `city` or ' +
      '`country` when the same name exists twice. Only the fields given are changed. `status`, `type`, `notes` ' +
      'and `append_notes` apply to spots only.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['spot', 'city', 'country'], description: 'What to change. Default spot.' },
        name: { type: 'string', description: 'Its current name (a country also matches its two-letter code).' },
        city: { type: 'string', description: 'City a spot is filed under, to tell same-named spots apart.' },
        country: { type: 'string', description: 'Country a city is in, to tell same-named cities apart.' },
        new_name: { type: 'string', description: 'Rename it to this.' },
        status: { type: 'string', enum: ['visited', 'unvisited'] },
        priority: { type: 'string', enum: ['high', 'normal'] },
        type: { type: 'string', enum: ['poi', 'restaurant', 'accommodation'] },
        notes: { type: 'string', description: 'Replaces the notes entirely.' },
        append_notes: { type: 'string', description: 'Added as a new line under the existing notes.' },
        image_url: {
          type: 'string',
          description:
            'Direct link to an image file (jpg or png), which becomes the picture shown in the app. Pass an ' +
            'empty string to clear it, which makes the app look for a new picture on its own.',
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'remove_place',
    description:
      'Removes one saved spot from the Holiday Planner travel database, with its links. Find it by `name` ' +
      'and, if needed, `city`. Ask the user before calling this unless they clearly asked for a removal. ' +
      'Countries and cities are not removed this way; they go when the app has nothing left under them.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Current name of the spot. Required.' },
        city: { type: 'string', description: 'City it is filed under, to tell same-named spots apart.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'list_places',
    description:
      'Lists what is already in the Holiday Planner travel database: countries, their cities and the spots in ' +
      'each. Use it before adding, to avoid duplicates, or when the user asks what they have saved somewhere. ' +
      'Optional `country` narrows it to one country by name or ISO code; `details` adds each entry\'s notes ' +
      'and picture, which is what to use before changing one.',
    inputSchema: {
      type: 'object',
      properties: {
        country: { type: 'string', description: 'Country name or two-letter code to narrow to. Optional.' },
        details: { type: 'boolean', description: 'Include notes and picture links. Default false.' },
      },
    },
  },
  {
    name: 'list_plans',
    description:
      'Lists the trips and walking routes in the Holiday Planner. With no arguments: every trip (country, dates, ' +
      'how much is planned) and every route (city, stops, which trip day it is on). With `trip`: that trip day by ' +
      'day, with each route\'s stops in order. With `route`: one route\'s stops, notes and the trip days it is on. ' +
      'Use it before changing a trip or route, to get the exact names.',
    inputSchema: {
      type: 'object',
      properties: {
        trip: { type: 'string', description: 'Name of a trip to show day by day. Optional.' },
        route: { type: 'string', description: 'Name of a route to show in full. Optional.' },
        city: { type: 'string', description: 'City the route goes through, when two routes share a name.' },
      },
    },
  },
  {
    name: 'create_trip',
    description:
      'Creates a trip: a name, the country it is in, and its first and last day. The country must already have ' +
      'places saved; if it has none, add one with add_places first. Fill the days afterwards with add_to_trip ' +
      'and create_route.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'What to call the trip, usually the main city or region.' },
        country: { type: 'string', description: 'Country name or two-letter code.' },
        start_date: { type: 'string', description: 'First day, yyyy-MM-dd.' },
        end_date: { type: 'string', description: 'Last day, yyyy-MM-dd.' },
        notes: { type: 'string', description: 'The overall plan in a few lines: arrival, departure, bookings.' },
      },
      required: ['name', 'country', 'start_date', 'end_date'],
    },
  },
  {
    name: 'update_trip',
    description:
      'Changes a trip\'s name, dates or notes. Only the fields given change. Things already on a day keep their ' +
      'dates; move them with update_trip_item.',
    inputSchema: {
      type: 'object',
      properties: {
        trip: { type: 'string', description: 'Current name of the trip.' },
        new_name: { type: 'string' },
        start_date: { type: 'string', description: 'yyyy-MM-dd' },
        end_date: { type: 'string', description: 'yyyy-MM-dd' },
        notes: { type: 'string', description: 'Replaces the notes entirely.' },
        append_notes: { type: 'string', description: 'Added as a new line under the existing notes.' },
      },
      required: ['trip'],
    },
  },
  {
    name: 'add_to_trip',
    description:
      'Puts one thing on one day of a trip: a saved spot (a dinner booking, a museum, a show), a saved route, ' +
      'or a flight or train. The spot or route must exist already: add a new place with add_places, and make a ' +
      'walk with create_route, which can put itself on the day. In the app a time shows beside spots and ' +
      'flights; on a route it only orders the day. Timed things come first on a day in time order, then the ' +
      'rest in the order they were added. When several places make up one outing, a route is usually better ' +
      'than several separate spots.',
    inputSchema: {
      type: 'object',
      properties: {
        trip: { type: 'string', description: 'Name of the trip.' },
        date: { type: 'string', description: 'The day, yyyy-MM-dd.' },
        kind: {
          type: 'string',
          enum: ['spot', 'route', 'flight', 'train'],
          description: 'Default: route when `route` is given, flight when `origin` is, otherwise spot. A train ' +
            'takes the same fields as a flight. For a journey with changes, add each leg on its own; the app ' +
            'shows legs that meet (one arrives where the next leaves, within a day) as one journey.',
        },
        spot: { type: 'string', description: 'Name of a saved spot, as list_places shows it.' },
        city: { type: 'string', description: 'City the spot or route is saved under, when the name is not unique.' },
        route: { type: 'string', description: 'Name of a saved route, as list_plans shows it.' },
        time: { type: 'string', description: 'HH:mm, local time. For a flight, the departure.' },
        origin: { type: 'string', description: 'Flight or train: where it leaves from (airport code or station).' },
        destination: { type: 'string', description: 'Flight or train: where it arrives.' },
        arrive: {
          type: 'string',
          description: 'Flight or train arrival: HH:mm on the same day, or yyyy-MM-ddTHH:mm when it lands on a later day.',
        },
        depart_zone: {
          type: 'string',
          description: 'IANA time zone of the departure, e.g. Europe/Amsterdam. Default: the zone used elsewhere ' +
            'on the trip, else Europe/Amsterdam.',
        },
        arrive_zone: { type: 'string', description: 'IANA time zone of the arrival. Same default.' },
        number: { type: 'string', description: 'Flight or train number, shown under the legs.' },
        booking_ref: { type: 'string', description: 'Booking reference.' },
        notes: { type: 'string', description: 'Booking details, what to remember.' },
      },
      required: ['trip', 'date'],
    },
  },
  {
    name: 'update_trip_item',
    description:
      'Changes or removes one thing on a trip: move it to another day or time, replace its notes or booking ' +
      'reference, fix a flight or train number, stations or time zones, or take it off ' +
      'the trip with `remove`. Taking it off only clears it from the day; the spot or route itself stays saved. ' +
      'Find it by `item`, the name list_plans shows for it, plus `date` when it is on more than one day.',
    inputSchema: {
      type: 'object',
      properties: {
        trip: { type: 'string', description: 'Name of the trip.' },
        item: { type: 'string', description: 'The spot, route or flight (e.g. "AMS → HEL") as list_plans shows it.' },
        date: { type: 'string', description: 'yyyy-MM-dd of the day it is on now, to tell repeats apart.' },
        new_date: { type: 'string', description: 'Move it to this day, yyyy-MM-dd.' },
        time: { type: 'string', description: 'New time, HH:mm (a flight\'s departure). An empty string clears it.' },
        arrive: {
          type: 'string',
          description: 'Flight or train only: new arrival, HH:mm on its day or yyyy-MM-ddTHH:mm.',
        },
        number: { type: 'string', description: 'Flight or train only: its number, e.g. HV 5336.' },
        origin: { type: 'string', description: 'Flight or train only: where it leaves from.' },
        destination: { type: 'string', description: 'Flight or train only: where it arrives.' },
        depart_zone: { type: 'string', description: 'Flight or train only: IANA time zone of the departure.' },
        arrive_zone: { type: 'string', description: 'Flight or train only: IANA time zone of the arrival.' },
        booking_ref: { type: 'string', description: 'Booking reference. An empty string clears it.' },
        notes: { type: 'string', description: 'Replaces its notes.' },
        remove: { type: 'boolean', description: 'Take it off the trip.' },
      },
      required: ['trip', 'item'],
    },
  },
  {
    name: 'create_route',
    description:
      'Creates a walking route through one city: saved spots in the order to visit them, which the app opens as ' +
      'Google Maps walking directions. `stops` are spot names as list_places shows them, saved under that city ' +
      '(or elsewhere in the same country). Places that are not saved yet need add_places first. Give `trip` and ' +
      '`date` to put the route on that day of a trip too. Put the practical plan in `notes`: opening times, ' +
      'distances, where to take a tram.',
    inputSchema: {
      type: 'object',
      properties: {
        city: { type: 'string', description: 'The city the route goes through.' },
        country: { type: 'string', description: 'Country of the city, when two cities share a name.' },
        name: { type: 'string', description: 'What to call the route, e.g. "Saturday: museums and the market".' },
        stops: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Spot names, in walking order.' },
        notes: { type: 'string' },
        trip: { type: 'string', description: 'Trip to put the route on. Optional.' },
        date: { type: 'string', description: 'Day of that trip, yyyy-MM-dd. Needed with `trip`.' },
        time: { type: 'string', description: 'HH:mm it starts; only orders it among the day\'s other things.' },
      },
      required: ['city', 'name', 'stops'],
    },
  },
  {
    name: 'update_route',
    description:
      'Changes a saved route: rename it, give the whole list of stops in a new order (`stops`), add stops at the ' +
      'end (`add_stops`), take stops off (`remove_stops`), change its notes, or mark it walked. Taking a stop off ' +
      'never deletes the spot. Only the fields given change. Use `stops` to insert or reorder; `add_stops` only ' +
      'appends.',
    inputSchema: {
      type: 'object',
      properties: {
        route: { type: 'string', description: 'Current name of the route.' },
        city: { type: 'string', description: 'Its city, when two routes share a name.' },
        new_name: { type: 'string' },
        stops: { type: 'array', items: { type: 'string' }, description: 'The complete new list, in order.' },
        add_stops: { type: 'array', items: { type: 'string' }, description: 'Spots to add at the end.' },
        remove_stops: { type: 'array', items: { type: 'string' }, description: 'Stops to take off.' },
        notes: { type: 'string', description: 'Replaces the notes entirely.' },
        append_notes: { type: 'string', description: 'Added as a new line under the existing notes.' },
        walked: { type: 'boolean', description: 'Mark the route walked (true) or not yet (false).' },
      },
      required: ['route'],
    },
  },
  {
    name: 'usage_report',
    description:
      'Shows how much the Holiday Planner app used Google\'s paid services in one month: place search, place ' +
      'picks and opening-hours lookups, per person, phone and app version, and per day. Also says how many ' +
      'opening-hours lookups are left before the monthly limit. Use when the user asks about app usage or costs.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'yyyy-MM. Default: the current month.' },
      },
    },
  },
];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/photos' || url.pathname.startsWith('/photos/')) return photos(request, env, url);
    if (url.pathname === '/api') return api(request, env, url);
    if (url.pathname.startsWith('/join/')) return joinPage(request, env, url);
    if (request.method === 'GET' && url.pathname === '/get') return getPage(env);
    if (url.pathname === '/.well-known/assetlinks.json') return assetLinks(env);
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/privacy')) return sitePage(env, url);
    if (!env.ACCESS_TOKEN || url.pathname !== `/${env.ACCESS_TOKEN}/mcp`) {
      return new Response('Not found', { status: 404 });
    }
    if (request.method === 'GET') {
      // No server-initiated stream; clients take a 405 as "post only".
      return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST' } });
    }
    if (request.method === 'DELETE') return new Response(null, { status: 200 });
    if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });

    let message;
    try {
      message = await request.json();
    } catch (err) {
      return rpcError(null, -32700, 'Parse error');
    }
    if (Array.isArray(message)) {
      const answers = [];
      for (const one of message) {
        const answer = await handle(one, env);
        if (answer) answers.push(answer);
      }
      return answers.length ? jsonResponse(answers) : new Response(null, { status: 202 });
    }
    const answer = await handle(message, env);
    return answer ? jsonResponse(answer) : new Response(null, { status: 202 });
  },
};

/**
 * The app's photo store, far quicker than Drive through Apps Script: no cold start, no redirect,
 * and the picture travels as plain bytes rather than as text inside JSON.
 *
 *   PUT    /photos        (signed in) body is the image; answers {url, fileId}
 *   GET    /photos/<key>  public, so both phones can show it without signing in
 *   DELETE /photos/<key>  (signed in)
 *
 * "Signed in" is `Authorization: Session <token>`, the session a phone got at sign-in. Keys are
 * random UUIDs, which is what keeps the public GET from being a listing of everything.
 */
async function photos(request, env, url) {
  if (!env.PHOTOS) return new Response('No PHOTOS bucket bound', { status: 500 });
  const key = decodeURIComponent(url.pathname.slice('/photos/'.length));
  if (request.method !== 'GET' && request.method !== 'HEAD' && !(await signedInRequest(request, env))) {
    return new Response('Unauthorized', { status: 401 });
  }

  if (request.method === 'GET' || request.method === 'HEAD') {
    if (!key) return new Response('Not found', { status: 404 });
    const object = await env.PHOTOS.get(key);
    if (!object) return new Response('Not found', { status: 404 });
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set('ETag', object.httpEtag);
    // A key never points at a different picture, so it can be cached for good.
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    return new Response(request.method === 'HEAD' ? null : object.body, { headers });
  }

  if (request.method === 'PUT' && url.pathname === '/photos') {
    const type = request.headers.get('Content-Type') || 'image/jpeg';
    if (!type.startsWith('image/')) return new Response('Images only', { status: 415 });
    const extension = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
    const newKey = `${crypto.randomUUID()}.${extension}`;
    // Read whole rather than streamed: R2 wants a known length, and a scaled photo is small.
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength === 0) return new Response('Empty body', { status: 400 });
    await env.PHOTOS.put(newKey, bytes, { httpMetadata: { contentType: type } });
    return jsonResponse({ ok: true, url: `${url.origin}/photos/${newKey}`, fileId: newKey });
  }
  if (request.method === 'DELETE' && key) {
    await env.PHOTOS.delete(key);
    return jsonResponse({ ok: true });
  }
  return new Response('Method Not Allowed', { status: 405 });
}

/** Whether a photo request comes from the app: a live session (`Session <token>`). */
async function signedInRequest(request, env) {
  const header = (request.headers.get('Authorization') || '').trim();
  if (!header.startsWith('Session ') || !env.DB) return false;
  return (await identify(env, { session: header.slice('Session '.length).trim() })) !== null;
}

/** One JSON-RPC message in, one result out (or null for a notification). */
async function handle(message, env) {
  const { id, method, params } = message || {};
  if (id === undefined || id === null) return null; // a notification: nothing to say back
  switch (method) {
    case 'initialize': {
      const asked = params && params.protocolVersion;
      return rpcResult(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'holiday-planner', version: '1.0.0' },
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: withCircleChoice(TOOLS, await connectorCircles(env)) });
    case 'tools/call':
      return rpcResult(id, await callTool(params || {}, env));
    default:
      return rpcErrorObject(id, -32601, `Method not found: ${method}`);
  }
}

async function callTool({ name, arguments: args = {} }, outer) {
  try {
    const place = await circleNamed(outer, args.circle);
    if (typeof place === 'string') return toolText(place, true);
    const env = { ...outer, CONNECTOR_CIRCLE: place.id };
    if (name === 'add_places') return await addPlaces(args, env);
    if (name === 'update_place') return await updatePlace(args, env);
    if (name === 'remove_place') return await removePlace(args, env);
    if (name === 'list_places') return await listPlaces(args, env);
    if (name === 'list_plans') return await listPlans(args, env);
    if (name === 'create_trip') return await createTrip(args, env);
    if (name === 'update_trip') return await updateTrip(args, env);
    if (name === 'add_to_trip') return await addToTrip(args, env);
    if (name === 'update_trip_item') return await updateTripItem(args, env);
    if (name === 'create_route') return await createRoute(args, env);
    if (name === 'update_route') return await updateRoute(args, env);
    if (name === 'usage_report') return await usageReport(args, env);
    return toolText(`Unknown tool: ${name}`, true);
  } catch (err) {
    return toolText(`The backend could not be reached: ${err && err.message ? err.message : err}`, true);
  }
}

async function addPlaces({ places }, env) {
  if (!Array.isArray(places) || places.length === 0) return toolText('No places given.', true);
  const rows = places.map((p) => ({
    country: text(p.country),
    city: text(p.city),
    spot: text(p.spot),
    type: text(p.type),
    priority: text(p.priority),
    notes: text(p.notes),
    link: text(p.link),
  }));
  const reply = await backend(env, { action: 'inbox', rows, by: 'claude' });
  if (!reply.ok) return toolText(`Backend error: ${reply.error || JSON.stringify(reply)}`, true);
  const lines = (reply.results || []).map((r) => `${r.result}: ${r.spot}`);
  return toolText(lines.length ? lines.join('\n') : 'Nothing was imported.');
}

const TABLE_OF = { country: 'Countries', city: 'Cities', spot: 'Spots' };

/**
 * The one saved country, city or spot going by `name`, narrowed by `city` or `country` when the
 * name is not unique. A string back is the reason it could not be settled, ready to show.
 */
async function findRecord({ kind, name, city, country }, env) {
  const table = TABLE_OF[kind];
  if (!table) return `Unknown kind "${kind}". Use spot, city or country.`;
  const reply = await backend(env, { action: 'pull', since: 0, tables: ['Countries', 'Cities', 'Spots'] });
  if (!reply.ok) return `Backend error: ${reply.error || JSON.stringify(reply)}`;
  const live = (t) => (reply.changes[t] || []).filter((r) => r.deleted !== 'true');
  const countries = live('Countries');
  const cities = live('Cities');
  const wanted = text(name).toLowerCase();
  const inCountry = text(country).toLowerCase();
  const inCity = text(city).toLowerCase();

  let matches;
  if (kind === 'country') {
    matches = countries.filter((c) => c.name.toLowerCase() === wanted || c.isoCode.toLowerCase() === wanted);
  } else if (kind === 'city') {
    matches = cities.filter((c) => {
      if (c.name.toLowerCase() !== wanted) return false;
      if (!inCountry) return true;
      const home = countries.find((x) => x.id === c.countryId);
      return home && (home.name.toLowerCase() === inCountry || home.isoCode.toLowerCase() === inCountry);
    });
  } else {
    matches = live('Spots').filter((s) => {
      if (s.name.toLowerCase() !== wanted) return false;
      if (!inCity) return true;
      const home = cities.find((c) => c.id === s.parentCityId);
      return home && home.name.toLowerCase() === inCity;
    });
  }

  if (matches.length === 0) return `No saved ${kind} called "${name}".`;
  if (matches.length > 1) {
    const where = matches.map((m) => {
      const home = kind === 'city'
        ? countries.find((x) => x.id === m.countryId)
        : cities.find((c) => c.id === m.parentCityId);
      return (home || {}).name || '?';
    });
    return `More than one ${kind} is called "${name}" (${where.join(', ')}); say which one.`;
  }
  return { table, record: matches[0] };
}

async function updatePlace(args, env) {
  const kind = text(args.kind).toLowerCase() || 'spot';
  const found = await findRecord({ ...args, kind }, env);
  if (typeof found === 'string') return toolText(found, true);
  const { table, record } = found;

  const spotOnly = ['status', 'type', 'notes', 'append_notes'].filter((f) => text(args[f]));
  if (kind !== 'spot' && spotOnly.length) {
    return toolText(`A ${kind} has no ${spotOnly.join(' or ')}; those belong to a spot.`, true);
  }

  const changes = {};
  if (text(args.new_name)) changes.name = text(args.new_name);
  if (text(args.priority)) changes.priority = text(args.priority).toUpperCase();
  // An empty string is a real value here: it clears the picture and starts a fresh search.
  if (args.image_url !== undefined && args.image_url !== null) {
    changes.imageUrl = text(args.image_url);
    // A picture given here was chosen by somebody, so the app never swaps it for one it found;
    // cleared, it has no origin and the app looks for one again.
    changes.imageSource = changes.imageUrl ? 'CHOSEN' : '';
  }
  if (kind === 'spot') {
    if (text(args.status)) changes.status = text(args.status).toUpperCase();
    if (text(args.type)) changes.type = text(args.type).toUpperCase();
    if (args.notes !== undefined && args.notes !== null) changes.notes = text(args.notes);
    if (text(args.append_notes)) {
      changes.notes = [changes.notes !== undefined ? changes.notes : record.notes, text(args.append_notes)]
        .filter(Boolean)
        .join('\n');
    }
  }
  if (Object.keys(changes).length === 0) return toolText('Nothing to change was given.', true);

  const now = String(Date.now());
  const reply = await backend(env, {
    action: 'push',
    rows: { [table]: [{ id: record.id, updatedAt: now, updatedBy: 'claude', ...changes }] },
  });
  if (!reply.ok) return toolText(`Backend error: ${reply.error || JSON.stringify(reply)}`, true);
  const what = Object.keys(changes)
    .map((k) => `${k} = ${changes[k] === '' ? '(cleared)' : changes[k]}`)
    .join(', ');
  return toolText(`Updated the ${kind} ${record.name}: ${what}.`);
}

async function removePlace(args, env) {
  const found0 = await findRecord({ ...args, kind: 'spot' }, env);
  if (typeof found0 === 'string') return toolText(found0, true);
  const found = found0.record;
  const extras = await backend(env, { action: 'pull', since: 0, tables: ['Links'] });
  if (!extras.ok) return toolText(`Backend error: ${extras.error || JSON.stringify(extras)}`, true);
  const now = String(Date.now());
  const gone = (id) => ({ id, updatedAt: now, updatedBy: 'claude', deleted: 'true' });
  const attached = (table) => (extras.changes[table] || []).filter((r) => r.spotId === found.id && r.deleted !== 'true');
  const rows = {
    Spots: [gone(found.id)],
    Links: attached('Links').map((r) => gone(r.id)),
  };
  const reply = await backend(env, { action: 'push', rows });
  if (!reply.ok) return toolText(`Backend error: ${reply.error || JSON.stringify(reply)}`, true);
  return toolText(`Removed ${found.name} (and ${rows.Links.length} link(s)).`);
}

async function listPlaces({ country, details }, env) {
  const reply = await backend(env, { action: 'pull', since: 0, tables: ['Countries', 'Cities', 'Spots'] });
  if (!reply.ok) return toolText(`Backend error: ${reply.error || JSON.stringify(reply)}`, true);
  const live = (table) => (reply.changes[table] || []).filter((r) => r.deleted !== 'true');
  const wanted = text(country).toLowerCase();
  const countries = live('Countries')
    .filter((c) => !wanted || c.name.toLowerCase() === wanted || c.isoCode.toLowerCase() === wanted)
    .sort((a, b) => (a.sortKey > b.sortKey ? 1 : -1));
  const cities = live('Cities');
  const spots = live('Spots');
  const inOrder = (rows) => rows.sort((a, b) => (a.sortKey > b.sortKey ? 1 : -1));

  const lines = [];
  for (const c of countries) {
    lines.push(`${c.name} (${c.isoCode})${c.priority === 'HIGH' ? ' [high]' : ''}${picture(c, details)}`);
    // Spots that belong to the country itself, with no city, come before its cities.
    const own = inOrder(spots.filter((s) => !s.parentCityId && s.parentCountryId === c.id));
    if (own.length && !details) lines.push(`  (country): ${own.map((s) => s.name + tagsOf(s)).join('; ')}`);
    if (own.length && details) {
      lines.push('  (country)');
      for (const s of own) lines.push(`    ${s.name}${tagsOf(s)}${picture(s, true)}`);
    }
    for (const city of inOrder(cities.filter((x) => x.countryId === c.id))) {
      const here = inOrder(spots.filter((s) => s.parentCityId === city.id));
      if (!details) {
        const names = here.map((s) => s.name + tagsOf(s));
        lines.push(`  ${city.name}: ${names.join('; ') || '(no spots yet)'}`);
        continue;
      }
      lines.push(`  ${city.name}${picture(city, true)}`);
      if (here.length === 0) lines.push('    (no spots yet)');
      for (const s of here) {
        lines.push(`    ${s.name}${tagsOf(s)}${picture(s, true)}`);
        const note = s.notes.split('\n').map((l) => l.trim()).find(Boolean);
        if (note) lines.push(`      ${note}`);
      }
    }
  }
  return toolText(lines.length ? lines.join('\n') : wanted ? `Nothing saved for "${country}".` : 'Nothing saved yet.');
}

// ---------------------------------------------------------------------------------------------
// Trips and routes
// ---------------------------------------------------------------------------------------------

const PLAN_TABLES = ['Countries', 'Cities', 'Spots', 'Trips', 'TripItems', 'Routes', 'RouteStops'];

/** Everything trips and routes refer to, live rows only. A string back is the error to show. */
async function loadPlans(env) {
  const reply = await backend(env, { action: 'pull', since: 0, tables: PLAN_TABLES });
  if (!reply.ok) return `Backend error: ${reply.error || JSON.stringify(reply)}`;
  const db = {};
  for (const t of PLAN_TABLES) db[t] = (reply.changes[t] || []).filter((r) => r.deleted !== 'true');
  return db;
}

async function pushRows(env, rows) {
  const reply = await backend(env, { action: 'push', rows });
  if (!reply.ok) return `Backend error: ${reply.error || JSON.stringify(reply)}`;
  if (reply.errors && reply.errors.length) return `The backend refused part of it: ${JSON.stringify(reply.errors)}`;
  return null;
}

/**
 * The one row whose name is `wanted`: an exact match (ignoring case) first, else a unique partial
 * one, so "Lion's Head" finds "The Lion's Head Gastro Bar & Brewery". A string back is the reason.
 */
function pick(rows, wanted, label, nameOf, whereOf) {
  const w = text(wanted).toLowerCase();
  if (!w) return `Say which ${label}.`;
  let hits = rows.filter((r) => nameOf(r).toLowerCase() === w);
  if (hits.length === 0) hits = rows.filter((r) => nameOf(r).toLowerCase().includes(w));
  if (hits.length === 1) return hits[0];
  if (hits.length === 0) return `No ${label} called "${wanted}".`;
  const names = hits.slice(0, 10).map((r) => nameOf(r) + (whereOf ? ` (${whereOf(r)})` : ''));
  return `More than one ${label} matches "${wanted}": ${names.join('; ')}. Say which.`;
}

const missing = (found) => typeof found === 'string';
const cityName = (db, id) => (db.Cities.find((c) => c.id === id) || {}).name || '';
const countryName = (db, id) => (db.Countries.find((c) => c.id === id) || {}).name || '';

function findCountry(db, wanted) {
  const w = text(wanted).toLowerCase();
  const byCode = db.Countries.find((c) => c.isoCode.toLowerCase() === w);
  return byCode || pick(db.Countries, wanted, 'country', (c) => c.name);
}

function findCity(db, wanted, country) {
  let cities = db.Cities;
  if (text(country)) {
    const home = findCountry(db, country);
    if (missing(home)) return home;
    cities = cities.filter((c) => c.countryId === home.id);
  }
  return pick(cities, wanted, 'city', (c) => c.name, (c) => countryName(db, c.countryId));
}

/** Spots of one country: those under its cities and those filed on the country itself. */
function spotsInCountry(db, countryId) {
  const cities = new Set(db.Cities.filter((c) => c.countryId === countryId).map((c) => c.id));
  return db.Spots.filter((s) => cities.has(s.parentCityId) || (!s.parentCityId && s.parentCountryId === countryId));
}

const spotHome = (db, s) => cityName(db, s.parentCityId) || countryName(db, s.parentCountryId);

/** A spot for a stop in [city]: one saved in the city itself, else anywhere in its country. */
function findSpot(db, wanted, city) {
  const here = pick(db.Spots.filter((s) => s.parentCityId === city.id), wanted, `spot in ${city.name}`, (s) => s.name);
  if (!missing(here) || !here.startsWith('No ')) return here;
  const near = pick(spotsInCountry(db, city.countryId), wanted, 'spot', (s) => s.name, (s) => spotHome(db, s));
  if (!missing(near) || !near.startsWith('No ')) return near;
  return `No spot called "${wanted}" is saved in ${city.name} or elsewhere in ${countryName(db, city.countryId)}; ` +
    'add it with add_places first.';
}

function findRoute(db, wanted, city) {
  let routes = db.Routes;
  if (text(city)) routes = routes.filter((r) => cityName(db, r.cityId).toLowerCase() === text(city).toLowerCase());
  return pick(routes, wanted, 'route', (r) => r.name, (r) => cityName(db, r.cityId));
}

const findTrip = (db, wanted) => pick(db.Trips, wanted, 'trip', (t) => t.name, (t) => `${t.startDate} to ${t.endDate}`);

/** A route's stops in walking order, which is plain string order of their keys. */
const stopsOf = (db, routeId) => db.RouteStops
  .filter((s) => s.routeId === routeId)
  .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));

/** Mirrors SortKey.after in the app (base-62 fractional keys), so phones order new stops alike. */
const KEY_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const validKey = (key) => !!key && !key.endsWith(KEY_DIGITS[0]) && [...key].every((c) => KEY_DIGITS.includes(c));

function keyAfter(last) {
  const step = (before) => {
    const low = before === '' ? 0 : KEY_DIGITS.indexOf(before[0]);
    if (KEY_DIGITS.length - low > 1) return KEY_DIGITS[Math.floor((low + KEY_DIGITS.length + 1) / 2)];
    return KEY_DIGITS[low] + step(before.slice(1));
  };
  return step(validKey(last) ? last : '');
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(s) {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** "9:5" is not a time, "9:05" is; answers "09:05", or null when it cannot be read. */
function readTime(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text(s));
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

/** An arrival as "HH:mm" on [date], or a full "yyyy-MM-ddTHH:mm"; null when it cannot be read. */
function readArrival(value, date) {
  const arrive = text(value).replace(' ', 'T');
  const onlyTime = readTime(arrive);
  if (onlyTime) return `${date}T${onlyTime}`;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{1,2}:\d{2})$/.exec(arrive);
  return m && validDate(m[1]) && readTime(m[2]) ? `${m[1]}T${readTime(m[2])}` : null;
}

const addDays = (date, days) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const daysFrom = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);
const dayLabel = (date) => new Date(`${date}T00:00:00Z`)
  .toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

const itemDate = (i) => [i.startLocal, i.endLocal].map((v) => text(v).slice(0, 10)).find(validDate) || '';
const itemTime = (i) => (text(i.startLocal).length > 10 ? text(i.startLocal).slice(11, 16) : '');
const timedLocal = (date, time) => (time ? `${date}T${time}` : date);

/** A flight or a train: something with two places and two clocks. */
const isJourney = (type) => type === 'FLIGHT' || type === 'TRAIN';

/** What an item is called: the spot or route it points at if that still exists, else its title. */
function itemName(db, i) {
  if (i.type === 'SPOT') return (db.Spots.find((s) => s.id === i.spotId) || {}).name || i.title || 'Spot';
  if (i.type === 'ROUTE') return (db.Routes.find((r) => r.id === i.routeId) || {}).name || i.title || 'Route';
  const legs = [i.origin, i.destination].map(text).filter(Boolean).join(' → ');
  return legs || i.title || (i.type === 'TRAIN' ? 'Train' : 'Flight');
}

/** The app's order within a day: timed first by time, then in the order they were added. */
const withinDay = (a, b) => {
  const ta = itemTime(a);
  const tb = itemTime(b);
  if (!ta !== !tb) return ta ? -1 : 1;
  if (ta !== tb) return ta < tb ? -1 : 1;
  return Number(a.createdAt) - Number(b.createdAt);
};

function describeItem(db, i) {
  const time = itemTime(i);
  const name = itemName(db, i);
  let line;
  if (i.type === 'ROUTE') {
    const route = db.Routes.find((r) => r.id === i.routeId);
    const stops = route ? stopsOf(db, route.id).map((s) => (db.Spots.find((x) => x.id === s.spotId) || {}).name || '?') : [];
    line = `Route: ${name}${route ? ` (${cityName(db, route.cityId)})` : ''}${route && route.completed === 'true' ? ', walked' : ''}` +
      (stops.length ? ` — ${stops.join(' → ')}` : ' — no stops yet');
  } else if (isJourney(i.type)) {
    const arrives = itemTime({ startLocal: i.endLocal });
    line = `${i.type === 'TRAIN' ? 'Train' : 'Flight'}: ${name}${time ? `, ${time}` : ''}${arrives ? ` to ${arrives}` : ''}` +
      `${i.title && i.title !== name ? ` (${i.title})` : ''}${i.bookingRef ? `, booking ${i.bookingRef}` : ''}`;
  } else {
    const spot = db.Spots.find((s) => s.id === i.spotId);
    line = `${time ? `${time} ` : ''}${name}${spot ? ` (${spotHome(db, spot)})` : ''}`;
  }
  const note = text(i.notes);
  return note ? `${line}\n      ${note.replace(/\n/g, '\n      ')}` : line;
}

function tripDetail(db, trip) {
  const items = db.TripItems.filter((i) => i.tripId === trip.id);
  const lines = [`${trip.name} — ${countryName(db, trip.countryId) || '?'}, ${trip.startDate || '?'} to ${trip.endDate || '?'}`];
  if (text(trip.notes)) lines.push(`Notes: ${text(trip.notes)}`);
  const days = new Set(items.map(itemDate).filter(Boolean));
  if (validDate(trip.startDate) && validDate(trip.endDate)) {
    for (let d = trip.startDate, n = 0; d <= trip.endDate && n < 120; d = addDays(d, 1), n++) days.add(d);
  }
  for (const day of [...days].sort()) {
    lines.push(`${dayLabel(day)} (${day})`);
    const here = items.filter((i) => itemDate(i) === day).sort(withinDay);
    if (here.length === 0) lines.push('  (nothing planned)');
    for (const i of here) lines.push(`  - ${describeItem(db, i)}`);
  }
  const undated = items.filter((i) => !itemDate(i));
  if (undated.length) {
    lines.push('No day yet');
    for (const i of undated) lines.push(`  - ${describeItem(db, i)}`);
  }
  return lines.join('\n');
}

function routeDetail(db, route) {
  const lines = [`${route.name} — ${cityName(db, route.cityId)}${route.completed === 'true' ? ', walked' : ''}`];
  if (text(route.notes)) lines.push(`Notes: ${text(route.notes)}`);
  const stops = stopsOf(db, route.id);
  if (stops.length === 0) lines.push('No stops yet.');
  stops.forEach((s, n) => {
    const spot = db.Spots.find((x) => x.id === s.spotId);
    lines.push(`  ${n + 1}. ${spot ? spot.name : '(a deleted spot)'}${s.onMaps === 'false' ? ' (left out of the directions)' : ''}`);
  });
  const on = db.TripItems.filter((i) => i.routeId === route.id).map((i) => {
    const trip = db.Trips.find((t) => t.id === i.tripId);
    return trip ? `${trip.name}, ${itemDate(i) ? dayLabel(itemDate(i)) : 'no day yet'}` : null;
  }).filter(Boolean);
  if (on.length) lines.push(`On: ${on.join('; ')}`);
  return lines.join('\n');
}

async function listPlans(args, env) {
  const db = await loadPlans(env);
  if (missing(db)) return toolText(db, true);
  if (text(args.trip)) {
    const trip = findTrip(db, args.trip);
    return missing(trip) ? toolText(trip, true) : toolText(tripDetail(db, trip));
  }
  if (text(args.route)) {
    const route = findRoute(db, args.route, args.city);
    return missing(route) ? toolText(route, true) : toolText(routeDetail(db, route));
  }
  const lines = ['Trips:'];
  const trips = [...db.Trips].sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
  if (trips.length === 0) lines.push('  (none yet)');
  for (const t of trips) {
    const n = db.TripItems.filter((i) => i.tripId === t.id).length;
    lines.push(`  ${t.name} — ${countryName(db, t.countryId) || '?'}, ${t.startDate} to ${t.endDate}, ${n} thing(s) planned`);
  }
  lines.push('Routes:');
  const routes = [...db.Routes].sort((a, b) =>
    (cityName(db, a.cityId) + a.name).localeCompare(cityName(db, b.cityId) + b.name));
  if (routes.length === 0) lines.push('  (none yet)');
  for (const r of routes) {
    const on = db.TripItems.filter((i) => i.routeId === r.id).map((i) => {
      const trip = db.Trips.find((t) => t.id === i.tripId);
      return trip ? `${trip.name} ${itemDate(i) ? dayLabel(itemDate(i)) : ''}`.trim() : null;
    }).filter(Boolean);
    lines.push(`  ${r.name} (${cityName(db, r.cityId)}) — ${stopsOf(db, r.id).length} stop(s)` +
      `${r.completed === 'true' ? ', walked' : ''}${on.length ? `, on ${on.join('; ')}` : ''}`);
  }
  return toolText(lines.join('\n'));
}

const created = (now) => ({
  id: crypto.randomUUID(), createdAt: now, createdBy: 'claude', updatedAt: now, updatedBy: 'claude', deleted: 'false',
});
const touchedRow = (id, now, changes) => ({ id, updatedAt: now, updatedBy: 'claude', ...changes });
const appended = (current, extra) => [text(current), text(extra)].filter(Boolean).join('\n');

function checkDates(start, end) {
  if (!validDate(start)) return `"${start}" is not a date; use yyyy-MM-dd.`;
  if (!validDate(end)) return `"${end}" is not a date; use yyyy-MM-dd.`;
  if (end < start) return `The trip would end (${end}) before it starts (${start}).`;
  return null;
}

/** A new Trips row. Its columns are checked against the sheet's in contract.test.mjs. */
function newTrip(now, fields) {
  return { ...created(now), name: '', countryId: '', startDate: '', endDate: '', notes: '', ...fields };
}

async function createTrip(args, env) {
  const db = await loadPlans(env);
  if (missing(db)) return toolText(db, true);
  const name = text(args.name);
  if (!name) return toolText('Give the trip a name.', true);
  const clash = db.Trips.find((t) => t.name.toLowerCase() === name.toLowerCase());
  if (clash) {
    return toolText(`A trip called ${clash.name} already exists (${clash.startDate} to ${clash.endDate}); change it with update_trip.`, true);
  }
  const country = findCountry(db, args.country);
  if (missing(country)) return toolText(`${country} Save a place there with add_places first, then create the trip.`, true);
  const bad = checkDates(text(args.start_date), text(args.end_date));
  if (bad) return toolText(bad, true);
  const now = String(Date.now());
  const trip = newTrip(now, {
    name, startDate: text(args.start_date), endDate: text(args.end_date), notes: text(args.notes), countryId: country.id,
  });
  const failed = await pushRows(env, { Trips: [trip] });
  if (failed) return toolText(failed, true);
  return toolText(`Created the trip ${name} in ${country.name}, ${dayLabel(trip.startDate)} to ${dayLabel(trip.endDate)}.`);
}

async function updateTrip(args, env) {
  const db = await loadPlans(env);
  if (missing(db)) return toolText(db, true);
  const trip = findTrip(db, args.trip);
  if (missing(trip)) return toolText(trip, true);
  const changes = {};
  if (text(args.new_name)) changes.name = text(args.new_name);
  if (text(args.start_date)) changes.startDate = text(args.start_date);
  if (text(args.end_date)) changes.endDate = text(args.end_date);
  if (args.notes !== undefined && args.notes !== null) changes.notes = text(args.notes);
  if (text(args.append_notes)) {
    changes.notes = appended(changes.notes !== undefined ? changes.notes : trip.notes, args.append_notes);
  }
  if (Object.keys(changes).length === 0) return toolText('Nothing to change was given.', true);
  if (changes.startDate || changes.endDate) {
    const bad = checkDates(changes.startDate || trip.startDate, changes.endDate || trip.endDate);
    if (bad) return toolText(bad, true);
  }
  const failed = await pushRows(env, { Trips: [touchedRow(trip.id, String(Date.now()), changes)] });
  if (failed) return toolText(failed, true);
  return toolText(`Updated the trip ${trip.name}: ${Object.keys(changes).join(', ')}.`);
}

/** The zone flights on this trip already use, which is the best guess for one more. */
function suggestedZone(db, tripId) {
  const zoned = db.TripItems
    .filter((i) => i.tripId === tripId && text(i.startTimeZone))
    .sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
  return zoned.length ? zoned[0].startTimeZone : 'Europe/Amsterdam';
}

function newTripItem(now, tripId, type, startLocal, fields) {
  return {
    ...created(now), tripId, type, title: '', origin: '', destination: '', startLocal, startTimeZone: '',
    endLocal: '', endTimeZone: '', spotId: '', routeId: '', bookingRef: '', notes: '', ...fields,
  };
}

async function addToTrip(args, env) {
  const db = await loadPlans(env);
  if (missing(db)) return toolText(db, true);
  const trip = findTrip(db, args.trip);
  if (missing(trip)) return toolText(trip, true);
  const date = text(args.date);
  if (!validDate(date)) return toolText(`"${args.date}" is not a date; use yyyy-MM-dd.`, true);
  const time = text(args.time) ? readTime(args.time) : '';
  if (time === null) return toolText(`"${args.time}" is not a time; use HH:mm.`, true);
  const kind = text(args.kind).toLowerCase() ||
    (text(args.route) ? 'route' : text(args.origin) || text(args.destination) ? 'flight' : 'spot');
  const now = String(Date.now());
  const sameDay = db.TripItems.filter((i) => i.tripId === trip.id && itemDate(i) === date);
  const common = { notes: text(args.notes), bookingRef: text(args.booking_ref) };
  let item;

  if (kind === 'spot') {
    let spot;
    if (text(args.city)) {
      const city = findCity(db, args.city, '');
      if (missing(city)) return toolText(city, true);
      spot = findSpot(db, args.spot, city);
    } else {
      spot = pick(spotsInCountry(db, trip.countryId), args.spot, 'spot', (s) => s.name, (s) => spotHome(db, s));
      if (missing(spot) && spot.startsWith('No ')) {
        spot = pick(db.Spots, args.spot, 'spot', (s) => s.name, (s) => spotHome(db, s));
      }
    }
    if (missing(spot)) return toolText(spot.startsWith('No ') ? `${spot} Add it with add_places first.` : spot, true);
    if (sameDay.some((i) => i.spotId === spot.id)) return toolText(`${spot.name} is already on ${dayLabel(date)}.`, true);
    item = newTripItem(now, trip.id, 'SPOT', timedLocal(date, time), { ...common, title: spot.name, spotId: spot.id });
  } else if (kind === 'route') {
    const route = findRoute(db, args.route, args.city);
    if (missing(route)) return toolText(route.startsWith('No ') ? `${route} Make it with create_route.` : route, true);
    if (sameDay.some((i) => i.routeId === route.id)) return toolText(`${route.name} is already on ${dayLabel(date)}.`, true);
    item = newTripItem(now, trip.id, 'ROUTE', timedLocal(date, time), { ...common, title: route.name, routeId: route.id });
  } else if (kind === 'flight' || kind === 'train') {
    if (!text(args.origin) || !text(args.destination)) return toolText('A flight or train needs an origin and a destination.', true);
    const endLocal = text(args.arrive) ? readArrival(args.arrive, date) : '';
    if (endLocal === null) return toolText(`"${args.arrive}" is not an arrival time; use HH:mm or yyyy-MM-ddTHH:mm.`, true);
    const zone = suggestedZone(db, trip.id);
    item = newTripItem(now, trip.id, kind.toUpperCase(), timedLocal(date, time), {
      ...common,
      title: text(args.number),
      origin: text(args.origin),
      destination: text(args.destination),
      startTimeZone: text(args.depart_zone) || zone,
      endLocal,
      endTimeZone: text(args.arrive_zone) || text(args.depart_zone) || zone,
    });
  } else {
    return toolText(`Unknown kind "${args.kind}". Use spot, route, flight or train.`, true);
  }

  const failed = await pushRows(env, { TripItems: [item] });
  if (failed) return toolText(failed, true);
  return toolText(`Added to ${trip.name}, ${dayLabel(date)}: ${describeItem(db, item).split('\n')[0]}.`);
}

async function updateTripItem(args, env) {
  const db = await loadPlans(env);
  if (missing(db)) return toolText(db, true);
  const trip = findTrip(db, args.trip);
  if (missing(trip)) return toolText(trip, true);
  let items = db.TripItems.filter((i) => i.tripId === trip.id);
  if (text(args.date)) items = items.filter((i) => itemDate(i) === text(args.date));
  const item = pick(items, args.item, `item on ${trip.name}${text(args.date) ? ` on ${args.date}` : ''}`,
    (i) => itemName(db, i), (i) => (itemDate(i) ? dayLabel(itemDate(i)) : 'no day'));
  if (missing(item)) return toolText(item, true);
  const name = itemName(db, item);
  const now = String(Date.now());

  if (args.remove === true) {
    const failed = await pushRows(env, { TripItems: [touchedRow(item.id, now, { deleted: 'true' })] });
    if (failed) return toolText(failed, true);
    const kept = isJourney(item.type) ? '' : ` The ${item.type === 'ROUTE' ? 'route' : 'spot'} itself is still saved.`;
    return toolText(`Took ${name} off ${trip.name}.${kept}`);
  }

  const changes = {};
  const oldDate = itemDate(item);
  const newDate = text(args.new_date);
  if (newDate && !validDate(newDate)) return toolText(`"${newDate}" is not a date; use yyyy-MM-dd.`, true);
  let time = itemTime(item);
  if (args.time !== undefined && args.time !== null) {
    time = text(args.time) ? readTime(args.time) : '';
    if (time === null) return toolText(`"${args.time}" is not a time; use HH:mm.`, true);
  }
  if (newDate || (args.time !== undefined && args.time !== null)) {
    const day = newDate || oldDate;
    if (!day) return toolText(`${name} has no day yet; give new_date.`, true);
    changes.startLocal = timedLocal(day, time);
    // A flight's arrival moves with it, keeping the same length.
    if (newDate && oldDate && text(item.endLocal)) {
      const shift = daysFrom(oldDate, newDate);
      changes.endLocal = addDays(item.endLocal.slice(0, 10), shift) + item.endLocal.slice(10);
    }
  }
  if (text(args.arrive)) {
    if (!isJourney(item.type)) return toolText('Only a flight or train has an arrival.', true);
    const day = (changes.startLocal || item.startLocal || '').slice(0, 10);
    changes.endLocal = readArrival(args.arrive, day);
    if (changes.endLocal === null) return toolText(`"${args.arrive}" is not an arrival time; use HH:mm or yyyy-MM-ddTHH:mm.`, true);
  }
  if (args.notes !== undefined && args.notes !== null) changes.notes = text(args.notes);
  if (args.booking_ref !== undefined && args.booking_ref !== null) changes.bookingRef = text(args.booking_ref);
  const journeyFields = { number: 'title', origin: 'origin', destination: 'destination' };
  for (const [arg, column] of Object.entries(journeyFields)) {
    if (!text(args[arg])) continue;
    if (!isJourney(item.type)) return toolText(`Only a flight or train has a ${arg}.`, true);
    changes[column] = text(args[arg]);
  }
  for (const [arg, column] of [['depart_zone', 'startTimeZone'], ['arrive_zone', 'endTimeZone']]) {
    if (!text(args[arg])) continue;
    if (!isJourney(item.type)) return toolText('Only a flight or train has time zones.', true);
    if (!validZone(text(args[arg]))) return toolText(`"${args[arg]}" is not a time zone; use one like Africa/Cairo.`, true);
    changes[column] = text(args[arg]);
  }
  if (Object.keys(changes).length === 0) return toolText('Nothing to change was given.', true);
  const failed = await pushRows(env, { TripItems: [touchedRow(item.id, now, changes)] });
  if (failed) return toolText(failed, true);
  const where = changes.startLocal
    ? ` now on ${dayLabel(changes.startLocal.slice(0, 10))}${time ? ` at ${time}` : ''}`
    : '';
  const labels = {
    endLocal: 'arrival', notes: 'notes', bookingRef: 'booking reference', title: 'number', origin: 'origin',
    destination: 'destination', startTimeZone: 'departure zone', endTimeZone: 'arrival zone',
  };
  const changed = Object.keys(changes).filter((k) => labels[k]).map((k) => labels[k]);
  return toolText(`Updated ${name} on ${trip.name}${where}${changed.length ? `; changed ${changed.join(', ')}` : ''}.`);
}

/** True for a zone the runtime knows, such as Europe/Amsterdam. */
function validZone(zone) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone.includes('/') || zone === 'UTC';
  } catch {
    return false;
  }
}

/** Every name resolved to a spot, or every reason one could not be: nothing is half-done. */
function resolveStops(db, names, city) {
  const spots = [];
  const problems = [];
  for (const n of names || []) {
    const found = findSpot(db, n, city);
    if (missing(found)) problems.push(found);
    else if (!spots.some((s) => s.id === found.id)) spots.push(found);
  }
  return { spots, problems };
}

function newStop(now, routeId, spotId, sortKey) {
  return { ...created(now), routeId, spotId, sortKey, onMaps: 'true' };
}

/** A new Routes row. Its columns are checked against the sheet's in contract.test.mjs. */
function newRoute(now, fields) {
  return { ...created(now), cityId: '', name: '', completed: 'false', notes: '', ...fields };
}

async function createRoute(args, env) {
  const db = await loadPlans(env);
  if (missing(db)) return toolText(db, true);
  const city = findCity(db, args.city, args.country);
  if (missing(city)) return toolText(city, true);
  const name = text(args.name);
  if (!name) return toolText('Give the route a name.', true);
  const clash = db.Routes.find((r) => r.cityId === city.id && r.name.toLowerCase() === name.toLowerCase());
  if (clash) return toolText(`${city.name} already has a route called ${clash.name}; change it with update_route.`, true);
  if (!Array.isArray(args.stops) || args.stops.length === 0) return toolText('A route needs at least one stop.', true);
  const { spots, problems } = resolveStops(db, args.stops, city);
  if (problems.length) return toolText(`Nothing was created:\n${problems.join('\n')}`, true);

  let trip = null;
  let date = '';
  let time = '';
  if (text(args.trip)) {
    trip = findTrip(db, args.trip);
    if (missing(trip)) return toolText(trip, true);
    date = text(args.date);
    if (!validDate(date)) return toolText('Give the trip day as `date`, yyyy-MM-dd.', true);
    time = text(args.time) ? readTime(args.time) : '';
    if (time === null) return toolText(`"${args.time}" is not a time; use HH:mm.`, true);
  }

  const now = String(Date.now());
  const route = newRoute(now, { cityId: city.id, name, notes: text(args.notes) });
  let key = '';
  const stops = spots.map((s) => newStop(now, route.id, s.id, (key = keyAfter(key))));
  const rows = { Routes: [route], RouteStops: stops };
  if (trip) rows.TripItems = [newTripItem(now, trip.id, 'ROUTE', timedLocal(date, time), { title: name, routeId: route.id })];
  const failed = await pushRows(env, rows);
  if (failed) return toolText(failed, true);
  return toolText(`Created the route ${name} in ${city.name}: ${spots.map((s) => s.name).join(' → ')}.` +
    (trip ? ` It is on ${trip.name}, ${dayLabel(date)}.` : ''));
}

async function updateRoute(args, env) {
  const db = await loadPlans(env);
  if (missing(db)) return toolText(db, true);
  const route = findRoute(db, args.route, args.city);
  if (missing(route)) return toolText(route, true);
  const city = db.Cities.find((c) => c.id === route.cityId);
  const now = String(Date.now());
  const changes = {};
  if (text(args.new_name)) changes.name = text(args.new_name);
  if (args.notes !== undefined && args.notes !== null) changes.notes = text(args.notes);
  if (text(args.append_notes)) {
    changes.notes = appended(changes.notes !== undefined ? changes.notes : route.notes, args.append_notes);
  }
  if (typeof args.walked === 'boolean') changes.completed = args.walked ? 'true' : 'false';

  const replacing = Array.isArray(args.stops);
  const adding = Array.isArray(args.add_stops) && args.add_stops.length > 0;
  const removing = Array.isArray(args.remove_stops) && args.remove_stops.length > 0;
  if (replacing && (adding || removing)) return toolText('Give either `stops` or add_stops/remove_stops, not both.', true);
  if ((replacing || adding) && !city) return toolText(`The city of ${route.name} no longer exists, so no stops can be added.`, true);

  const current = stopsOf(db, route.id);
  const stopRows = [];
  const notes = [];
  if (replacing) {
    const { spots, problems } = resolveStops(db, args.stops, city);
    if (problems.length) return toolText(`Nothing was changed:\n${problems.join('\n')}`, true);
    let key = '';
    for (const s of spots) {
      key = keyAfter(key);
      const kept = current.find((c) => c.spotId === s.id);
      stopRows.push(kept ? touchedRow(kept.id, now, { sortKey: key }) : newStop(now, route.id, s.id, key));
    }
    for (const c of current) {
      if (!spots.some((s) => s.id === c.spotId)) stopRows.push(touchedRow(c.id, now, { deleted: 'true' }));
    }
  }
  let remaining = current;
  if (removing) {
    const onRoute = (s) => (db.Spots.find((x) => x.id === s.spotId) || {}).name || '';
    for (const n of args.remove_stops) {
      const stop = pick(remaining, n, `stop on ${route.name}`, onRoute);
      if (missing(stop)) return toolText(`Nothing was changed: ${stop}`, true);
      remaining = remaining.filter((s) => s.id !== stop.id);
      stopRows.push(touchedRow(stop.id, now, { deleted: 'true' }));
    }
  }
  if (adding) {
    const { spots, problems } = resolveStops(db, args.add_stops, city);
    if (problems.length) return toolText(`Nothing was changed:\n${problems.join('\n')}`, true);
    let key = remaining.length ? remaining[remaining.length - 1].sortKey : '';
    for (const s of spots) {
      if (remaining.some((r) => r.spotId === s.id)) {
        notes.push(`${s.name} was already on it.`);
        continue;
      }
      key = keyAfter(key);
      stopRows.push(newStop(now, route.id, s.id, key));
    }
  }
  if (Object.keys(changes).length === 0 && stopRows.length === 0) {
    return toolText(notes.length ? notes.join(' ') : 'Nothing to change was given.', !notes.length);
  }

  const rows = {};
  if (Object.keys(changes).length) rows.Routes = [touchedRow(route.id, now, changes)];
  if (stopRows.length) rows.RouteStops = stopRows;
  const failed = await pushRows(env, rows);
  if (failed) return toolText(failed, true);

  // Read the result back from what was sent, so the answer shows the order the phones will see.
  const after = new Map(current.map((s) => [s.id, s]));
  for (const r of stopRows) after.set(r.id, { ...(after.get(r.id) || {}), ...r });
  const order = [...after.values()]
    .filter((s) => s.deleted !== 'true')
    .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0))
    .map((s) => (db.Spots.find((x) => x.id === s.spotId) || {}).name || '?');
  return toolText(`Updated the route ${changes.name || route.name}. Stops: ${order.join(' → ') || '(none)'}.` +
    (notes.length ? ` ${notes.join(' ')}` : ''));
}

const tagsOf = (spot) => {
  const tags = [
    spot.type !== 'POI' ? spot.type.toLowerCase() : '',
    spot.priority === 'HIGH' ? 'high' : '',
    spot.status === 'VISITED' ? 'visited' : '',
  ].filter(Boolean);
  return tags.length ? ` (${tags.join(', ')})` : '';
};

/** "none" is what the app writes once a search found nothing, so it never searches twice. */
const picture = (row, details) => {
  if (!details) return '';
  if (!row.imageUrl) return ' — no picture yet, the app is still looking';
  if (row.imageUrl === 'none') return ' — no picture found';
  return ` — picture: ${row.imageUrl}`;
};

// ---------------------------------------------------------------------------------------------
// The backend: the app's rows in D1, behind the contract the sheet's Apps Script used to serve
// ---------------------------------------------------------------------------------------------

/** The tables the phones sync. Checked against the sheet's SCHEMA in contract.test.mjs. */
const TABLES = ['Users', 'Countries', 'Cities', 'Spots', 'Links', 'Trips', 'TripItems', 'Routes', 'RouteStops'];

/** Every row belongs to one shared space. Until spaces exist there is only this one. */
const HOME_CIRCLE = 'home';

/**
 * How far back of "now" a pull tells the phone to ask from next time. A push stamps its rows with
 * the moment it started and writes them a little later; a pull landing in between would otherwise
 * hand out a later time than those rows carry, and no phone would ever ask for them again.
 * Getting a row twice is harmless, missing one is not.
 */
const PULL_OVERLAP_MS = 30000;

/** Rows per write statement, to stay far inside D1's limit on one value's size. */
const WRITE_CHUNK = 100;

/**
 * One table holds every synced row, its columns as a JSON object of strings: the sync contract is
 * maps of strings already, so a new column in the app needs nothing here.
 */
const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS rows (
     tbl TEXT NOT NULL, id TEXT NOT NULL, circle_id TEXT NOT NULL DEFAULT 'home',
     updated_at INTEGER NOT NULL, synced_at INTEGER NOT NULL, data TEXT NOT NULL,
     PRIMARY KEY (tbl, id))`,
  'CREATE INDEX IF NOT EXISTS rows_synced ON rows (synced_at)',
  'CREATE INDEX IF NOT EXISTS rows_circle ON rows (circle_id)',
  `CREATE TABLE IF NOT EXISTS usage (
     day TEXT NOT NULL, device TEXT NOT NULL, version TEXT NOT NULL, kind TEXT NOT NULL,
     user TEXT NOT NULL DEFAULT '', count INTEGER NOT NULL,
     PRIMARY KEY (day, device, version, kind))`,
  'CREATE TABLE IF NOT EXISTS hours_cache (place_id TEXT PRIMARY KEY, fetched_at INTEGER NOT NULL, hours TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS counters (key TEXT PRIMARY KEY, value INTEGER NOT NULL)',
  // People who signed in with Google. `user_row_id` is their row in the Users table, which is the
  // id every row they make carries as createdBy.
  `CREATE TABLE IF NOT EXISTS accounts (
     id TEXT PRIMARY KEY, google_sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL, name TEXT NOT NULL,
     user_row_id TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  // A signed-in phone. Only a hash of its token is kept, so the table alone signs nobody in.
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, device TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,
  'CREATE TABLE IF NOT EXISTS circles (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL)',
  `CREATE TABLE IF NOT EXISTS members (
     circle_id TEXT NOT NULL, account_id TEXT NOT NULL, joined_at INTEGER NOT NULL,
     PRIMARY KEY (circle_id, account_id))`,
  'CREATE TABLE IF NOT EXISTS invites (code TEXT PRIMARY KEY, circle_id TEXT NOT NULL, created_by TEXT NOT NULL, expires_at INTEGER NOT NULL)',
  // Everything saved before circles existed lives in this one.
  "INSERT OR IGNORE INTO circles (id, name, created_by, created_at) VALUES ('home', 'Home', '', 0)",
];

const readyDatabases = new WeakSet();

/** Creates the tables the first time a Worker instance meets the database. */
async function ensureSchema(db) {
  if (readyDatabases.has(db)) return;
  await db.batch(SCHEMA_SQL.map((sql) => db.prepare(sql)));
  readyDatabases.add(db);
}

/**
 * Who is calling. The shared password (off unless SHEETS_SECRET is set) and the connector see the
 * home circle and nothing else; a signed-in person sees the circles they belong to.
 */
const SHARED = Object.freeze({ accountId: '', userRowId: '', name: '' });

/** The circles a caller may read and write, with when they joined each. */
async function membership(db, caller) {
  if (!caller.accountId) return new Map([[caller.circle || HOME_CIRCLE, 0]]);
  const found = await db.prepare('SELECT circle_id, joined_at FROM members WHERE account_id = ?1').bind(caller.accountId).all();
  return new Map(found.results.map((m) => [m.circle_id, m.joined_at]));
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Null for a call that carries neither the shared password nor a live session. */
async function identify(env, body) {
  const secret = (env.SHEETS_SECRET || '').trim();
  if (secret && body.secret === secret) return SHARED;
  const token = text(body.session);
  if (!token) return null;
  const account = await env.DB
    .prepare('SELECT a.id, a.name, a.user_row_id FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ?1')
    .bind(await sha256Hex(token))
    .first();
  return account ? { accountId: account.id, userRowId: account.user_row_id, name: account.name } : null;
}

/** POST /api: what the phones (and the import tools) call. */
async function api(request, env, url) {
  if (request.method !== 'POST') return jsonResponse({ ok: true, service: 'holiday-planner' });
  let body;
  try {
    body = await request.json();
  } catch (err) {
    return jsonResponse({ ok: false, error: 'bad_json' });
  }
  if (!body || typeof body !== 'object') return jsonResponse({ ok: false, error: 'bad_json' });
  if (!env.DB) return jsonResponse({ ok: false, error: 'no_database' });
  try {
    await ensureSchema(env.DB);
    // Signing in is the one call that cannot already be signed in.
    if (body.action === 'signin') return jsonResponse(await signIn(env, body));
    const caller = await identify(env, body);
    if (!caller) return jsonResponse({ ok: false, error: 'unauthorized' });
    return jsonResponse(await dispatch(env, body, url.origin, caller));
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

/** One backend call, already allowed. Every answer carries `ok`, as the sheet's did. */
async function dispatch(env, body, origin, caller) {
  if (!env.DB) return { ok: false, error: 'no_database' };
  await ensureSchema(env.DB);
  switch (body.action) {
    case 'ping':
      return { ok: true, serverTime: Date.now() };
    case 'pull':
      return pull(env.DB, body, caller);
    case 'push':
      return push(env.DB, body, caller);
    case 'inbox':
      // Filing by name has no circle to file into yet, so it stays with the connector and the tools.
      return caller.accountId ? { ok: false, error: 'forbidden' } : inbox(env, body, caller);
    case 'hours':
      return hours(env, body);
    case 'usage':
      return reportUsage(env.DB, body);
    case 'image':
      return saveImage(env, body, origin);
    case 'deleteImage':
      // Only pictures from the Drive days come this way, and Drive is no longer ours to tidy.
      return { ok: true, serverTime: Date.now(), trashed: false };
    case 'circles':
    case 'createCircle':
    case 'renameCircle':
    case 'leaveCircle':
    case 'invite':
    case 'join':
    case 'signout':
      return caller.accountId ? circleCall(env, body, origin, caller) : { ok: false, error: 'sign_in_needed' };
    default:
      return { ok: false, error: 'unknown_action' };
  }
}

/**
 * The connector's tools call the backend in-process, with the same bodies the phones send, as the
 * shared password does, but in the one circle the tool call was pointed at.
 */
const connectorCaller = (env) => (env.CONNECTOR_CIRCLE ? Object.freeze({ ...SHARED, circle: env.CONNECTOR_CIRCLE }) : SHARED);
const backend = (env, body) => dispatch(env, body, '', connectorCaller(env));

/**
 * The circles the connector may work in, home first, with their names as the app shows them. Only
 * ids Pat put in CONNECTOR_CIRCLES count, never a name: anyone can name a circle anything.
 */
async function connectorCircles(env) {
  const extra = text(env.CONNECTOR_CIRCLES).split(',').map((v) => v.trim()).filter((v) => v && v !== HOME_CIRCLE);
  const ids = [HOME_CIRCLE, ...new Set(extra)];
  if (!env.DB) return [{ id: HOME_CIRCLE, name: 'Home' }];
  await ensureSchema(env.DB);
  const found = await env.DB
    .prepare('SELECT id, name FROM circles WHERE id IN (SELECT value FROM json_each(?1))')
    .bind(JSON.stringify(ids))
    .all();
  const names = new Map(found.results.map((c) => [c.id, c.name]));
  return ids.filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id) || 'Home' }));
}

/** The circle a tool call names (home when it names none), or why it cannot be used. */
async function circleNamed(env, wanted) {
  const circles = await connectorCircles(env);
  const asked = text(wanted).toLowerCase();
  if (!asked) return circles[0];
  const match = circles.find((c) => c.name.toLowerCase() === asked || c.id === text(wanted));
  if (match) return match;
  return `There is no circle called "${text(wanted)}" here. Use ${circles.map((c) => `"${c.name}"`).join(' or ')}, ` +
    'or leave `circle` out for the first.';
}

/** Gives every tool a `circle` choice when the connector may use more than the home circle. */
function withCircleChoice(tools, circles) {
  if (circles.length < 2) return tools;
  const names = circles.map((c) => c.name);
  const circle = {
    type: 'string',
    enum: names,
    description: `Which shared circle of plans to work in. Leave it out for "${names[0]}", the usual one; ` +
      `use another only when the user names it or the plans are clearly for it (${names.slice(1).join(', ')}). ` +
      'Each circle has its own places and trips, so look things up in the same circle you change them in.',
  };
  return tools.map((t) =>
    t.name === 'usage_report'
      ? t
      : { ...t, inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties, circle } } });
}

/**
 * Every row the caller may see that was stamped at or after `since`, each with the circle it is
 * in. A circle joined since then comes whole, however old its rows are. People (the Users table)
 * are those of the caller's circles: the ones saved there, and whoever is a member.
 * Duplicates are harmless; missed rows are not.
 */
async function pull(db, body, caller) {
  const now = Date.now();
  const since = Number(body.since) || 0;
  const wanted = Array.isArray(body.tables) ? body.tables.filter((t) => TABLES.includes(t)) : TABLES;
  const joined = await membership(db, caller);
  const circles = [...joined.keys()];
  const fresh = circles.filter((id) => joined.get(id) >= since && joined.get(id) > 0);
  let people = [];
  if (caller.accountId) {
    const found = await db
      .prepare(
        `SELECT DISTINCT a.user_row_id AS id FROM accounts a JOIN members m ON m.account_id = a.id
         WHERE m.circle_id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(JSON.stringify(circles))
      .all();
    people = [caller.userRowId, ...found.results.map((r) => r.id)];
  }
  const found = await db
    .prepare(
      `SELECT tbl, synced_at, circle_id, data FROM rows
       WHERE tbl IN (SELECT value FROM json_each(?2)) AND (
         (tbl != 'Users' AND circle_id IN (SELECT value FROM json_each(?3))
           AND (synced_at >= ?1 OR circle_id IN (SELECT value FROM json_each(?4))))
         OR (tbl = 'Users' AND (synced_at >= ?1 OR ?5 = 1)
           AND (circle_id IN (SELECT value FROM json_each(?3)) OR id IN (SELECT value FROM json_each(?6)))))`,
    )
    .bind(since, JSON.stringify(wanted), JSON.stringify(circles), JSON.stringify(fresh), fresh.length ? 1 : 0, JSON.stringify(people))
    .all();
  const changes = {};
  for (const r of found.results) {
    (changes[r.tbl] ||= []).push({ ...JSON.parse(r.data), circleId: r.circle_id, syncedAt: String(r.synced_at) });
  }
  const answer = { ok: true, serverTime: now - PULL_OVERLAP_MS, changes };
  // The phone drops what belongs to a circle that is no longer in this list.
  if (caller.accountId) answer.circles = await circlesOf(db, caller.accountId);
  return answer;
}

const cell = (value) => (value === null || value === undefined ? '' : String(value));

/** Columns the backend works out itself, so they are never stored inside a row. */
const DERIVED = ['', 'syncedAt', 'circleId'];

/**
 * The circle a pushed row ends up in, or the reason it may not be written. `before` is the row as
 * stored, if there is one. A signed-in person writes only into circles they belong to, may move a
 * row between two of them by naming the other in `circleId`, and may change no person but
 * themselves. The shared password writes only into the home circle, and the connector only into the
 * circle its tool call is in.
 */
function circleFor(table, id, row, before, caller, circles) {
  if (!caller.accountId) {
    const own = caller.circle || HOME_CIRCLE;
    return before && before.circle !== own ? { error: 'forbidden' } : { circle: own };
  }
  if (table === 'Users') {
    return id === caller.userRowId ? { circle: before ? before.circle : '' } : { error: 'forbidden' };
  }
  if (before && !circles.has(before.circle)) return { error: 'forbidden' };
  const circle = text(row.circleId) || (before ? before.circle : '');
  if (!circle) return { error: 'no_circle' };
  return circles.has(circle) ? { circle } : { error: 'forbidden' };
}

/**
 * Upserts rows with last-write-wins on updatedAt. A row may carry only some columns (the connector
 * sends just what it changed); the rest keep what they had.
 */
async function push(db, body, caller) {
  const now = Date.now();
  const rowsByTable = body.rows || {};
  const circles = await membership(db, caller);
  let accepted = 0;
  const skipped = [];
  const errors = [];

  for (const name of Object.keys(rowsByTable)) {
    if (!TABLES.includes(name)) {
      errors.push({ table: name, error: 'unknown_table' });
      continue;
    }
    const incoming = rowsByTable[name];
    if (!Array.isArray(incoming) || incoming.length === 0) continue;

    const valid = [];
    for (const row of incoming) {
      const id = row && row.id !== undefined && row.id !== null ? String(row.id) : '';
      const updatedAt = row ? Number(row.updatedAt) : NaN;
      if (id === '' || row.updatedAt === '' || row.updatedAt === null || !isFinite(updatedAt)) {
        errors.push({ table: name, id, error: 'invalid_row' });
        continue;
      }
      valid.push({ id, updatedAt, row });
    }
    if (valid.length === 0) continue;

    const stored = await db
      .prepare('SELECT id, updated_at, circle_id, data FROM rows WHERE tbl = ?1 AND id IN (SELECT value FROM json_each(?2))')
      .bind(name, JSON.stringify(valid.map((v) => v.id)))
      .all();
    const current = new Map(
      stored.results.map((r) => [r.id, { updatedAt: r.updated_at, circle: r.circle_id, data: JSON.parse(r.data) }]),
    );

    const writes = new Map();
    for (const v of valid) {
      const before = writes.get(v.id) || current.get(v.id);
      const home = circleFor(name, v.id, v.row, before, caller, circles);
      if (home.error) {
        errors.push({ table: name, id: v.id, error: home.error });
        continue;
      }
      if (before && before.updatedAt >= v.updatedAt) {
        skipped.push(v.id);
        continue;
      }
      const data = { ...(before ? before.data : {}) };
      for (const [key, value] of Object.entries(v.row)) {
        if (!DERIVED.includes(key)) data[key] = cell(value);
      }
      writes.set(v.id, { updatedAt: v.updatedAt, circle: home.circle, data });
      accepted++;
    }

    const payload = [...writes].map(([id, w]) => ({ id, updatedAt: w.updatedAt, circle: w.circle, data: JSON.stringify(w.data) }));
    for (let at = 0; at < payload.length; at += WRITE_CHUNK) {
      await db
        .prepare(
          `INSERT INTO rows (tbl, id, circle_id, updated_at, synced_at, data)
           SELECT ?1, json_extract(value, '$.id'), json_extract(value, '$.circle'), json_extract(value, '$.updatedAt'), ?2,
             json_extract(value, '$.data')
           FROM json_each(?3) WHERE 1
           ON CONFLICT (tbl, id) DO UPDATE SET
             circle_id = excluded.circle_id, updated_at = excluded.updated_at, synced_at = excluded.synced_at,
             data = excluded.data`,
        )
        .bind(name, now, JSON.stringify(payload.slice(at, at + WRITE_CHUNK)))
        .run();
    }
  }
  return { ok: true, serverTime: now, accepted, skipped, errors };
}

// ---------------------------------------------------------------------------------------------
// People and circles: who someone is (Google says), and which shared spaces they are in
// ---------------------------------------------------------------------------------------------

const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const CERTS_KEPT_MS = 60 * 60 * 1000;
const INVITE_LASTS_MS = 7 * 24 * 60 * 60 * 1000;

/** Letters and digits that cannot be mistaken for one another when read out or typed. */
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

let googleKeys = { fetchedAt: 0, keys: [] };

const fromBase64Url = (value) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/**
 * What Google vouches for in an ID token: who it is (`sub`), their email and name. Throws when the
 * token is not Google's, not for this app, or out of date.
 */
async function verifyGoogleToken(env, token) {
  const audience = (env.GOOGLE_CLIENT_ID || '').trim();
  if (!audience) throw new Error('signin_unconfigured');
  const [head, payload, signature] = token.split('.');
  if (!head || !payload || !signature) throw new Error('bad_token');
  let header;
  let claims;
  try {
    header = JSON.parse(new TextDecoder().decode(fromBase64Url(head)));
    claims = JSON.parse(new TextDecoder().decode(fromBase64Url(payload)));
  } catch (err) {
    throw new Error('bad_token');
  }
  const now = Date.now();
  let jwk = googleKeys.keys.find((k) => k.kid === header.kid);
  if (!jwk || now - googleKeys.fetchedAt > CERTS_KEPT_MS) {
    // Google changes its keys every few days, so a key not seen before means: ask again.
    googleKeys = { fetchedAt: now, keys: ((await (await fetch(GOOGLE_CERTS)).json()).keys) || [] };
    jwk = googleKeys.keys.find((k) => k.kid === header.kid);
  }
  if (!jwk || header.alg !== 'RS256') throw new Error('bad_token');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const signed = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5', key, fromBase64Url(signature), new TextEncoder().encode(`${head}.${payload}`),
  );
  const good = signed && claims.aud === audience && GOOGLE_ISSUERS.includes(claims.iss) &&
    Number(claims.exp) * 1000 > now && claims.sub && claims.email && claims.email_verified !== false;
  if (!good) throw new Error('bad_token');
  return claims;
}

const randomCode = (length, letters) =>
  [...crypto.getRandomValues(new Uint8Array(length))].map((b) => letters[b % letters.length]).join('');

/** The first name, for naming someone's own circle. */
const firstName = (name) => text(name).split(/\s+/)[0] || 'My';

/** The circles someone is in, each with the people in it, oldest first. */
async function circlesOf(db, accountId) {
  const found = await db
    .prepare(
      `SELECT c.id, c.name, a.name AS member, a.user_row_id AS user_id, a.id AS account_id
       FROM members mine
       JOIN circles c ON c.id = mine.circle_id
       JOIN members m ON m.circle_id = c.id
       JOIN accounts a ON a.id = m.account_id
       WHERE mine.account_id = ?1
       ORDER BY mine.joined_at, mine.rowid, m.joined_at, m.rowid`,
    )
    .bind(accountId)
    .all();
  const circles = new Map();
  for (const r of found.results) {
    const circle = circles.get(r.id) || { id: r.id, name: r.name, members: [] };
    circle.members.push({ userId: r.user_id, name: r.member, me: r.account_id === accountId });
    circles.set(r.id, circle);
  }
  return [...circles.values()];
}

/** Puts someone in a circle, and stamps their own row so the others' phones fetch their name. */
async function addMember(db, circleId, account, now) {
  await db
    .prepare('INSERT OR IGNORE INTO members (circle_id, account_id, joined_at) VALUES (?1, ?2, ?3)')
    .bind(circleId, account.id, now)
    .run();
  await db.prepare("UPDATE rows SET synced_at = ?1 WHERE tbl = 'Users' AND id = ?2").bind(now, account.user_row_id).run();
}

async function newCircle(db, name, account, now) {
  const id = crypto.randomUUID();
  await db.prepare('INSERT INTO circles (id, name, created_by, created_at) VALUES (?1, ?2, ?3, ?4)').bind(id, name, account.id, now).run();
  await addMember(db, id, account, now);
  return id;
}

/** The people whose plans were here before sign-in existed: they get the home circle. */
const isOwner = (env, email) =>
  text(env.OWNER_EMAILS).toLowerCase().split(/[\s,]+/).filter(Boolean).includes(text(email).toLowerCase());

/**
 * API entry: trades a Google ID token for a session on this phone. Someone new gets an account, a
 * row in Users carrying their name, and a circle: the home circle for an owner, otherwise one of
 * their own. An owner's phone may name the person it was using before (`userRowId`), so what they
 * added earlier stays theirs.
 */
async function signIn(env, body) {
  const db = env.DB;
  let claims;
  try {
    claims = await verifyGoogleToken(env, text(body.idToken));
  } catch (err) {
    return { ok: false, error: err.message === 'signin_unconfigured' ? 'signin_unconfigured' : 'bad_token' };
  }
  const now = Date.now();
  let account = await db.prepare('SELECT id, email, name, user_row_id FROM accounts WHERE google_sub = ?1').bind(claims.sub).first();
  if (!account) {
    const name = text(claims.name) || text(claims.email).split('@')[0];
    const owner = isOwner(env, claims.email);
    let userRowId = '';
    const earlier = text(body.userRowId);
    if (owner && earlier) {
      const row = await db.prepare("SELECT id FROM rows WHERE tbl = 'Users' AND id = ?1 AND circle_id = ?2").bind(earlier, HOME_CIRCLE).first();
      const taken = await db.prepare('SELECT id FROM accounts WHERE user_row_id = ?1').bind(earlier).first();
      if (row && !taken) userRowId = earlier;
    }
    if (!userRowId) {
      userRowId = crypto.randomUUID();
      const stamp = String(now);
      const person = { id: userRowId, createdAt: stamp, createdBy: userRowId, updatedAt: stamp, updatedBy: userRowId, deleted: 'false', name };
      await db
        .prepare("INSERT INTO rows (tbl, id, circle_id, updated_at, synced_at, data) VALUES ('Users', ?1, '', ?2, ?2, ?3)")
        .bind(userRowId, now, JSON.stringify(person))
        .run();
    }
    account = { id: crypto.randomUUID(), email: text(claims.email), name, user_row_id: userRowId };
    await db
      .prepare('INSERT INTO accounts (id, google_sub, email, name, user_row_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
      .bind(account.id, claims.sub, account.email, name, userRowId, now)
      .run();
    if (owner) await addMember(db, HOME_CIRCLE, account, now);
    else await newCircle(db, `${firstName(name)}'s places`, account, now);
  }
  const session = randomCode(48, 'abcdefghijklmnopqrstuvwxyz0123456789');
  await db
    .prepare('INSERT INTO sessions (token_hash, account_id, device, created_at) VALUES (?1, ?2, ?3, ?4)')
    .bind(await sha256Hex(session), account.id, text(body.device).slice(0, 64), now)
    .run();
  return {
    ok: true, serverTime: now, session,
    account: { id: account.id, name: account.name, email: account.email, userId: account.user_row_id },
    circles: await circlesOf(db, account.id),
  };
}

/** API entries for a signed-in person: their circles, making and leaving them, and invitations. */
async function circleCall(env, body, origin, caller) {
  const db = env.DB;
  const now = Date.now();
  const account = { id: caller.accountId, user_row_id: caller.userRowId };
  const circles = await membership(db, caller);
  const circleId = text(body.circleId);
  const name = text(body.name).slice(0, 60);
  const done = async (extra = {}) => ({ ok: true, serverTime: now, circles: await circlesOf(db, caller.accountId), ...extra });

  switch (body.action) {
    case 'circles':
      return done();
    case 'createCircle':
      if (!name) return { ok: false, error: 'no_name' };
      return done({ circleId: await newCircle(db, name, account, now) });
    case 'renameCircle':
      if (!circles.has(circleId)) return { ok: false, error: 'forbidden' };
      if (!name) return { ok: false, error: 'no_name' };
      await db.prepare('UPDATE circles SET name = ?1 WHERE id = ?2').bind(name, circleId).run();
      return done();
    case 'leaveCircle':
      if (!circles.has(circleId)) return { ok: false, error: 'forbidden' };
      // Someone's only circle is where their own plans live; leaving it would strand them.
      if (circles.size === 1) return { ok: false, error: 'last_circle' };
      await db.prepare('DELETE FROM members WHERE circle_id = ?1 AND account_id = ?2').bind(circleId, caller.accountId).run();
      return done();
    case 'invite': {
      if (!circles.has(circleId)) return { ok: false, error: 'forbidden' };
      const code = randomCode(8, CODE_LETTERS);
      await db
        .prepare('INSERT INTO invites (code, circle_id, created_by, expires_at) VALUES (?1, ?2, ?3, ?4)')
        .bind(code, circleId, caller.accountId, now + INVITE_LASTS_MS)
        .run();
      return { ok: true, serverTime: now, code, link: `${origin}/join/${code}`, expiresAt: now + INVITE_LASTS_MS };
    }
    case 'join': {
      const invite = await liveInvite(db, body.code, now);
      if (!invite) return { ok: false, error: 'bad_invite' };
      await addMember(db, invite.circle_id, account, now);
      return done({ circleId: invite.circle_id });
    }
    case 'signout':
      await db.prepare('DELETE FROM sessions WHERE token_hash = ?1').bind(await sha256Hex(text(body.session))).run();
      return { ok: true, serverTime: now };
    default:
      return { ok: false, error: 'unknown_action' };
  }
}

/** An invitation that exists and has not run out, with its circle's name; null otherwise. */
async function liveInvite(db, code, now) {
  const wanted = text(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!wanted) return null;
  return db
    .prepare('SELECT i.circle_id, c.name FROM invites i JOIN circles c ON c.id = i.circle_id WHERE i.code = ?1 AND i.expires_at > ?2')
    .bind(wanted, now)
    .first();
}

const APP_PACKAGE = 'com.pat.app.holidayplanner';

/** SHA-256 fingerprints of the keys the app is signed with: release, then debug. */
const APP_FINGERPRINTS = [
  'DB:5F:CB:4B:3B:02:09:95:47:36:AB:AD:65:63:F9:A1:36:D9:B5:05:59:00:21:1E:BA:70:E9:73:19:C0:BC:E3',
  '7C:F6:B7:80:E4:5A:69:14:B8:C9:4E:C9:24:58:CF:04:C5:F4:BA:41:E8:CA:EC:7D:FD:5C:DE:9E:96:24:80:8C',
];

/**
 * GET /.well-known/assetlinks.json: tells Android that links to this address belong to the app, so
 * an invitation link opens the app itself instead of a browser.
 */
function assetLinks(env) {
  const extra = text(env.APP_FINGERPRINTS).toUpperCase().split(/[\s,]+/).filter((f) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f));
  return jsonResponse([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: APP_PACKAGE, sha256_cert_fingerprints: [...APP_FINGERPRINTS, ...extra] },
  }]);
}

/** The look shared by the few pages a person may land on in a browser. */
const PAGE_STYLE = 'body{font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;line-height:1.55;color:#1c2b2a}' +
  'h1{font-size:1.6rem}h2{font-size:1.15rem;margin-top:2rem}a{color:#0f766e}footer{margin-top:3rem;font-size:.9rem;color:#52605f}';

const htmlPage = (title, bodyHtml, status = 200) => new Response(
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
  `<title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style></head><body>${bodyHtml}</body></html>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
);

/**
 * GET / and GET /privacy: what the app is and what it keeps about the people using it. Google's
 * sign-in and the Play listing both ask for these two addresses.
 */
function sitePage(env, url) {
  const contact = text(env.CONTACT_EMAIL);
  const mail = contact
    ? `<a href="mailto:${escapeHtml(contact)}">${escapeHtml(contact)}</a>`
    : 'the person who invited you to the app';
  const footer = '<footer><a href="/">Holiday Planner</a> · <a href="/privacy">Privacy</a></footer>';
  if (url.pathname === '/') {
    return htmlPage('Holiday Planner',
      '<h1>Holiday Planner</h1>' +
      '<p>An Android app for collecting places you want to visit and turning them into trips: countries, cities and ' +
      'spots, walking routes, day-by-day plans and a map of it all.</p>' +
      '<p>Plans live in circles, which are shared spaces. Keep one to yourself, share one with your partner, and ' +
      'another with the friends you are travelling with. Everyone in a circle sees and edits the same plans.</p>' +
      '<p>The app is a private project, shared by invitation. You sign in with your Google account, and join a circle ' +
      'through a link from someone already in it.</p>' +
      `<p>Questions: ${mail}.</p>${footer}`);
  }
  return htmlPage('Holiday Planner: privacy',
    '<h1>Privacy</h1>' +
    '<p>Holiday Planner is a private, non-commercial app. It keeps only what it needs to work, shows no adverts and ' +
    'sells or passes on nothing.</p>' +
    '<h2>What is kept</h2><ul>' +
    '<li><b>Your Google account\'s name and email address</b>, and the identifier Google gives for your account, from ' +
    'when you sign in. The app never sees your password and asks Google for nothing else.</li>' +
    '<li><b>What you save</b>: places, notes, links, photos, trips and routes, each with the name of who added it and ' +
    'who last changed it.</li>' +
    '<li><b>Which circles you are in.</b></li>' +
    '<li><b>Counts of use</b>: how often your phone asked Google for place suggestions, place details or opening ' +
    'hours each day, with the app version and a random identifier for the phone. No search text and no locations.</li>' +
    '</ul>' +
    '<h2>Who can see it</h2>' +
    '<p>What you save in a circle, and your name, are visible to the other members of that circle and to nobody ' +
    'else. Photos are stored at long, unguessable web addresses; anyone given such an address can open that photo.</p>' +
    '<h2>Your location</h2>' +
    '<p>If you allow it, the app uses your approximate location to show where you are on the map and to order places ' +
    'by distance. This happens on your phone; your location is not stored on the server.</p>' +
    '<h2>Other services involved</h2><ul>' +
    '<li><b>Google</b>: sign-in, the map, place search and opening hours. What you type in the place search is sent to ' +
    'Google to get suggestions.</li>' +
    '<li><b>Cloudflare</b>: stores the app\'s data and photos.</li>' +
    '<li><b>Wikimedia</b>: the app fetches pictures of countries, cities and places from Wikipedia\'s image library.</li>' +
    '</ul>' +
    '<h2>Changing and deleting</h2>' +
    '<p>You can change or delete anything you saved from inside the app, and leave a circle at any time. To have your ' +
    `account and everything tied to it removed, write to ${mail}. It is done within 30 days.</p>` +
    '<h2>Changes</h2><p>If this page changes in a way that matters, the app will say so.</p>' + footer);
}

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * GET /join/<code>: where an invitation link lands when the app did not open by itself, which
 * mostly means it is not installed. With TESTERS_URL set (the Google Group of the Play test), it
 * walks a newcomer through the three taps closed testing needs, and the Play link carries the
 * code, so the app joins the circle after its first sign-in without the link being tapped again.
 * Someone who has the app gets a button to open it, and the code to type in if that fails.
 */
async function joinPage(request, env, url) {
  if (!env.DB) return new Response('Not found', { status: 404 });
  await ensureSchema(env.DB);
  const code = decodeURIComponent(url.pathname.slice('/join/'.length)).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const invite = await liveInvite(env.DB, code, Date.now());
  if (!invite) {
    return page('Holiday Planner', '<h1>This invitation has run out</h1><p>Ask for a new link; they last a week.</p>', 404);
  }
  const circle = escapeHtml(invite.name);
  const openApp =
    `<p><a class="open" href="holidayplanner://join/${code}">Open in Holiday Planner</a></p>` +
    `<p class="muted">If nothing happens, open the app, go to <b>Settings → Circles → Join with a code</b> and type:</p>` +
    `<p><code>${code}</code></p>`;
  const testers = text(env.TESTERS_URL);
  if (!/^https:\/\//.test(testers)) {
    return page(`Join ${invite.name}`, `<h1>You are invited to ${circle}</h1>${openApp}`, 200);
  }
  return page(
    `Join ${invite.name}`,
    `<h1>You are invited to ${circle}</h1>` +
    playSteps(testers, `join=${code}`, `you land straight in ${circle}`) +
    `<h2>Already have the app?</h2>${openApp}`,
    200,
  );
}

/** An invitation page: small, for a phone, never cached since an invitation can run out. */
const page = (title, bodyHtml, status) => new Response(
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem;` +
  `line-height:1.5;color:#1c2b2a}a.open{display:inline-block;background:#0f766e;color:#fff;padding:.75rem 1.25rem;border-radius:.5rem;` +
  `text-decoration:none}a.step{display:inline-block;border:2px solid #0f766e;color:#0f766e;padding:.5rem 1rem;border-radius:.5rem;` +
  `text-decoration:none;font-weight:600}ol{padding-left:1.25rem}li{margin-bottom:1.25rem}.muted{color:#5b6b6a;font-size:.95rem}` +
  `code{font-size:1.4rem;letter-spacing:.15em}</style></head><body>${bodyHtml}</body></html>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
);

/**
 * The three taps Play's closed test needs: the testers group, opting in, installing. `referrer`
 * rides along on the Play link (the app reads it once, after its first sign-in); `landing` says
 * where signing in takes them.
 */
function playSteps(testers, referrer, landing) {
  const optIn = `https://play.google.com/apps/testing/${APP_PACKAGE}`;
  const install = `https://play.google.com/store/apps/details?id=${APP_PACKAGE}` +
    (referrer ? `&referrer=${encodeURIComponent(referrer)}` : '');
  return `<p>Holiday Planner is a shared place to collect spots, trips and routes. It is still in testing on Google Play, ` +
    `so getting it takes three taps:</p><ol>` +
    `<li><a class="step" href="${escapeHtml(testers)}">1. Join the testers group</a><br>` +
    `<span class="muted">Tap <b>Join group</b>, using the Google account your phone uses for Google Play.</span></li>` +
    `<li><a class="step" href="${optIn}">2. Become a tester</a><br>` +
    `<span class="muted">Tap <b>Become a tester</b>. You can leave the test at any time.</span></li>` +
    `<li><a class="step" href="${escapeHtml(install)}">3. Install the app</a><br>` +
    `<span class="muted">Open it and sign in with Google: ${landing}. ` +
    `If Play says the app is not available, wait a minute after step 2 and try again.</span></li></ol>`;
}

/**
 * GET /get: the app on its own, with no circle attached. It is the same walk through the Play test
 * as an invitation, and signing in afterwards gives the newcomer an empty circle of their own,
 * which anyone can later invite them out of with a circle link.
 */
function getPage(env) {
  const testers = text(env.TESTERS_URL);
  if (!/^https:\/\//.test(testers)) {
    return page('Holiday Planner', '<h1>Holiday Planner</h1><p>The app is not open to new testers yet.</p>', 404);
  }
  return page(
    'Get Holiday Planner',
    '<h1>Get Holiday Planner</h1>' +
    playSteps(testers, '', 'you start with an empty circle of your own, and anyone can invite you to theirs later') +
    '<p class="muted">Already in a circle with someone? Ask them for its invitation link instead, and you land ' +
    'straight in it.</p>',
    200,
  );
}

/** A picture sent as text inside JSON, for a phone built without the photo address. Kept in R2. */
async function saveImage(env, body, origin) {
  if (!env.PHOTOS) return { ok: false, error: 'no_photo_bucket' };
  if (!body.data) return { ok: false, error: 'no_data' };
  const type = text(body.mimeType) || 'image/jpeg';
  const extension = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
  const key = `${crypto.randomUUID()}.${extension}`;
  const bytes = Uint8Array.from(atob(body.data), (c) => c.charCodeAt(0));
  await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: type } });
  return { ok: true, serverTime: Date.now(), url: `${origin}/photos/${key}`, fileId: key };
}

// ---------------------------------------------------------------------------------------------
// Usage: what the phones asked Google for, so the free allowances can be watched
// ---------------------------------------------------------------------------------------------

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Google's bills run on Pacific time, so that is the month a lookup counts towards. */
const billingMonth = (ms) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit' })
    .formatToParts(new Date(ms));
  const part = (type) => parts.find((p) => p.type === type).value;
  return `${part('year')}-${part('month')}`;
};

/** Adds counts ({day, kind, count}) for one phone and app version to what is already there. */
async function countUsage(db, who, counts) {
  if (counts.length === 0) return;
  await db
    .prepare(
      `INSERT INTO usage (day, device, version, kind, user, count)
       SELECT json_extract(value, '$.day'), ?1, ?2, json_extract(value, '$.kind'), ?3, json_extract(value, '$.count')
       FROM json_each(?4) WHERE 1
       ON CONFLICT (day, device, version, kind) DO UPDATE SET count = count + excluded.count, user = excluded.user`,
    )
    .bind(who.device, who.version, who.user, JSON.stringify(counts))
    .run();
}

const whoOf = (body) => ({
  device: text(body.device).slice(0, 64) || 'unknown',
  version: text(body.version).slice(0, 64),
  user: text(body.user).slice(0, 64),
});

/** API entry: a phone handing in what it counted since it last got through. */
async function reportUsage(db, body) {
  const counts = (Array.isArray(body.counts) ? body.counts : [])
    .slice(0, 500)
    .map((c) => ({ day: text(c && c.day), kind: text(c && c.kind).slice(0, 32), count: Math.floor(Number(c && c.count)) }))
    .filter((c) => validDate(c.day) && c.kind && c.count > 0 && c.count < 1e6);
  await countUsage(db, whoOf(body), counts);
  return { ok: true, serverTime: Date.now(), recorded: counts.length };
}

const KIND_NOTES = {
  autocomplete: 'suggestion requests while typing',
  details: 'places picked from the suggestions',
  find: 'Google ids found by name (free)',
  hours: 'opening-hours lookups that reached Google',
  hours_cached: 'opening hours answered from memory (free)',
  hours_sdk: 'opening-hours lookups a phone made directly, outside the limit',
  geocode: 'cities located for the connector',
  places: 'places the connector found on Google Maps by name',
};

async function usageReport(args, env) {
  if (!env.DB) return toolText('No database is bound to the Worker.', true);
  await ensureSchema(env.DB);
  const month = /^\d{4}-\d{2}$/.test(text(args.month)) ? text(args.month) : billingMonth(Date.now());
  const found = await env.DB
    .prepare('SELECT day, device, version, kind, user, count FROM usage WHERE day LIKE ?1 ORDER BY day')
    .bind(`${month}-%`)
    .all();
  const counted = (key) => env.DB.prepare('SELECT value FROM counters WHERE key = ?1').bind(`${key}:${month}`).first('value');
  const charged = await counted('hours');
  const searched = await counted('places');
  const people = await pull(env.DB, { since: 0, tables: ['Users'] }, SHARED);
  const nameOf = (id) => ((people.changes.Users || []).find((u) => u.id === id) || {}).name || (id ? 'someone' : 'nobody signed in');

  const tally = (keyOf) => {
    const groups = new Map();
    for (const r of found.results) {
      const kinds = groups.get(keyOf(r)) || new Map();
      kinds.set(r.kind, (kinds.get(r.kind) || 0) + r.count);
      groups.set(keyOf(r), kinds);
    }
    return groups;
  };
  const kindsLine = (kinds) => [...kinds].sort().map(([k, n]) => `${k} ${n}`).join(', ');

  const lines = [`Usage in ${month}`];
  lines.push(`Opening-hours lookups counted towards Google's free 1,000: ${charged || 0} (limit ${hoursLimit(env)})`);
  lines.push(`Connector place lookups counted towards Google's free 5,000: ${searched || 0} (limit ${placesLimit(env)})`);
  if (found.results.length === 0) {
    lines.push('No phone has reported anything for this month.');
    return toolText(lines.join('\n'));
  }
  lines.push(`Total: ${kindsLine(tally(() => 'all').get('all'))}`);
  lines.push('By person, phone and app version:');
  for (const [key, kinds] of tally((r) => `${nameOf(r.user)}, phone ${r.device.slice(0, 8)}, app ${r.version || '?'}`)) {
    lines.push(`  ${key}: ${kindsLine(kinds)}`);
  }
  lines.push('By day:');
  for (const [day, kinds] of tally((r) => r.day)) lines.push(`  ${day}: ${kindsLine(kinds)}`);
  lines.push('What the words mean:');
  const seen = new Set(found.results.map((r) => r.kind));
  for (const kind of [...seen].sort()) lines.push(`  ${kind}: ${KIND_NOTES[kind] || 'not described'}`);
  return toolText(lines.join('\n'));
}

// ---------------------------------------------------------------------------------------------
// Opening hours: the one Google call that can cost money, so it is made here and counted
// ---------------------------------------------------------------------------------------------

/** How long an answer is handed out again before Google is asked afresh. */
const HOURS_CACHE_MS = 7 * 24 * 60 * 60 * 1000;

const hoursLimit = (env) => Number(env.HOURS_MONTHLY_LIMIT) || 950;

/**
 * API entry: a place's weekly hours in the form the app stores them, `yyyy-MM-dd|what` (see
 * OpeningHours in the app). Answers kept for a week are shared by everyone who saved the place,
 * and a month's lookups stop at the limit rather than run into Google's paid tier.
 */
async function hours(env, body) {
  const placeId = text(body.placeId);
  if (!placeId) return { ok: false, error: 'no_place_id' };
  const key = (env.GOOGLE_KEY || '').trim();
  if (!key) return { ok: false, error: 'hours_unconfigured' };
  const db = env.DB;
  const now = Date.now();
  const who = whoOf(body);

  const kept = await db.prepare('SELECT fetched_at, hours FROM hours_cache WHERE place_id = ?1').bind(placeId).first();
  if (kept && now - kept.fetched_at < HOURS_CACHE_MS) {
    await countUsage(db, who, [{ day: utcDay(now), kind: 'hours_cached', count: 1 }]);
    return { ok: true, serverTime: now, hours: kept.hours, cached: true };
  }

  // Counted before Google is asked, so two phones at once cannot both slip under the limit.
  const used = await db
    .prepare('INSERT INTO counters (key, value) VALUES (?1, 1) ON CONFLICT (key) DO UPDATE SET value = value + 1 RETURNING value')
    .bind(`hours:${billingMonth(now)}`)
    .first('value');
  if (used > hoursLimit(env)) return { ok: false, error: 'hours_limit' };

  const response = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
    headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'regularOpeningHours.periods' },
  });
  await countUsage(db, who, [{ day: utcDay(now), kind: 'hours', count: 1 }]);
  if (!response.ok) return { ok: false, error: `google_${response.status}` };
  const place = await response.json();
  const answer = `${utcDay(now)}|${encodeHours(((place.regularOpeningHours || {}).periods) || [])}`;
  await db
    .prepare('INSERT INTO hours_cache (place_id, fetched_at, hours) VALUES (?1, ?2, ?3) ON CONFLICT (place_id) DO UPDATE SET fetched_at = excluded.fetched_at, hours = excluded.hours')
    .bind(placeId, now, answer)
    .run();
  return { ok: true, serverTime: now, hours: answer, cached: false };
}

/**
 * Google's periods as the app writes them: "none", "always", or `DHHMM-DHHMM` stretches with
 * Monday as day 1. Always open comes as one period with no close; a period missing either end
 * otherwise is dropped rather than guessed at.
 */
function encodeHours(periods) {
  if (periods.length === 1 && periods[0].open && !periods[0].close) return 'always';
  const two = (n) => String(n || 0).padStart(2, '0');
  const end = (point) => `${point.day === 0 ? 7 : point.day}${two((point.hour || 0) % 24)}${two(point.minute)}`;
  const stretches = periods.filter((p) => p.open && p.close).map((p) => `${end(p.open)}-${end(p.close)}`);
  return stretches.length ? stretches.join(' ') : 'none';
}

// ---------------------------------------------------------------------------------------------
// Inbox: places in plain words become countries, cities and spots
// ---------------------------------------------------------------------------------------------

const INBOX_TABLES = ['Countries', 'Cities', 'Spots', 'Links'];

/** Each place costs one or two calls to Google, and a Worker may only make so many per request. */
const INBOX_MAX = 20;

/**
 * API entry: files the given places ({country, city, spot, type, priority, notes, link}), each
 * located once, which also settles which country it is in, then put under an existing country and
 * city or new ones. Returns one result per place: done, exists, or why it failed.
 */
async function inbox(env, body, caller = SHARED) {
  const entries = (Array.isArray(body.rows) ? body.rows : [])
    .map((r) => ({
      country: text(r.country), city: text(r.city), spot: text(r.spot), type: text(r.type),
      priority: text(r.priority), notes: text(r.notes), link: text(r.link),
    }))
    .filter((e) => e.spot || e.city || e.country);
  const loaded = await pull(env.DB, { since: 0, tables: INBOX_TABLES }, caller);
  const book = { env, author: text(body.by) || 'import', tables: {}, changed: {}, located: 0, searched: 0 };
  for (const t of INBOX_TABLES) book.tables[t] = (loaded.changes[t] || []).filter((r) => r.deleted !== 'true');

  const results = [];
  for (const [n, entry] of entries.entries()) {
    let outcome;
    if (n >= INBOX_MAX) {
      outcome = `failed: only ${INBOX_MAX} places fit in one go; send this one again`;
    } else {
      try {
        outcome = await importOne(entry, book);
      } catch (err) {
        outcome = `failed: ${err && err.message ? err.message : err}`;
      }
    }
    results.push({ spot: entry.spot, result: outcome });
  }

  const rows = {};
  for (const t of Object.keys(book.changed)) rows[t] = [...book.changed[t].values()];
  if (Object.keys(rows).length) {
    const pushed = await push(env.DB, { rows }, caller);
    if (pushed.errors.length) return { ok: false, error: `could not save: ${JSON.stringify(pushed.errors)}` };
  }
  const now = Date.now();
  const counts = [
    { day: utcDay(now), kind: 'geocode', count: book.located },
    { day: utcDay(now), kind: 'places', count: book.searched },
  ].filter((c) => c.count > 0);
  if (counts.length) await countUsage(env.DB, { device: 'worker', version: '', user: '' }, counts);
  return { ok: true, serverTime: now, results };
}

const changedRow = (book, table, row) => (book.changed[table] ||= new Map()).set(row.id, row);

function inboxRow(book, table, now, fields) {
  const row = {
    id: crypto.randomUUID(), createdAt: now, createdBy: book.author, updatedAt: now, updatedBy: book.author,
    deleted: 'false', ...fields,
  };
  book.tables[table].push(row);
  changedRow(book, table, row);
  return row;
}

async function importOne(entry, book) {
  const now = String(Date.now());
  const { Countries, Cities, Spots } = book.tables;
  const spotName = entry.spot || entry.city || entry.country;
  const query = [entry.spot, entry.city, entry.country].filter(Boolean).join(', ');
  // The spot is kept only as a place Google Maps knows, so its link always leads to that place.
  const geo = await findPlace(book, query);
  if (!geo) return `failed: Google Maps has no place for "${query}"`;
  if (!geo.isoCode) return `failed: no country found for "${query}"`;
  const countryName = entry.country || geo.countryName || geo.isoCode;

  let country = Countries.find((r) => text(r.isoCode).toUpperCase() === geo.isoCode);
  if (!country) {
    country = inboxRow(book, 'Countries', now, {
      name: countryName, isoCode: geo.isoCode,
      sortKey: topSortKey(Countries, (r) => r.priority !== 'HIGH'),
      priority: 'NORMAL', imageUrl: '', imageSource: '',
    });
  }

  const cityName = entry.city || geo.cityName || 'General';
  let city = Cities.find((r) => r.countryId === country.id && text(r.name).toLowerCase() === cityName.toLowerCase());
  if (!city) {
    const cityGeo = entry.city ? await geocode(book, `${cityName}, ${countryName}`) : null;
    city = inboxRow(book, 'Cities', now, {
      countryId: country.id, name: cityName, googlePlaceId: '',
      lat: cityGeo ? String(cityGeo.lat) : '', lng: cityGeo ? String(cityGeo.lng) : '',
      sortKey: topSortKey(Cities, (r) => r.countryId === country.id && r.priority !== 'HIGH'),
      priority: 'NORMAL', imageUrl: '', notes: '', imageSource: '',
    });
  }

  if (Spots.some((r) => r.parentCityId === city.id && text(r.name).toLowerCase() === spotName.toLowerCase())) return 'exists';

  const link = entry.link;
  const isMapsLink = /google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps/i.test(link);
  const priority = parsePriority(entry.priority);
  const spot = inboxRow(book, 'Spots', now, {
    parentCityId: city.id, name: spotName, type: parseType(entry.type), googlePlaceId: geo.placeId,
    lat: String(geo.lat), lng: String(geo.lng), address: geo.address || '',
    mapsUrl: isMapsLink ? link : placeMapsUrl(geo),
    notes: entry.notes, status: 'UNVISITED',
    sortKey: topSortKey(Spots, (r) => r.parentCityId === city.id && (r.priority === 'HIGH') === (priority === 'HIGH')),
    priority, imageUrl: '', parentCountryId: '', marks: '', openingHours: '', imageSource: '',
  });
  // A city rises to the top of its group when a spot arrives in it, as it does in the app.
  liftCity(book, city, now);

  if (link !== '' && !isMapsLink) {
    inboxRow(book, 'Links', now, {
      spotId: spot.id, cityId: '', countryId: '', url: link, source: linkSource(link), note: '',
    });
  }
  return 'done';
}

const placesLimit = (env) => Number(env.PLACES_MONTHLY_LIMIT) || 4500;

/**
 * The place Google Maps finds for a name, with its id, where it is, and which country and city it
 * is in. Null when Google finds nothing. A month's lookups stop at the limit rather than run into
 * Google's paid tier, counted before Google is asked as the opening hours are.
 */
async function findPlace(book, query) {
  const key = (book.env.GOOGLE_KEY || '').trim();
  if (!key) throw new Error('GOOGLE_KEY is not set on the Worker, so places cannot be found');
  const used = await book.env.DB
    .prepare('INSERT INTO counters (key, value) VALUES (?1, 1) ON CONFLICT (key) DO UPDATE SET value = value + 1 RETURNING value')
    .bind(`places:${billingMonth(Date.now())}`)
    .first('value');
  if (used > placesLimit(book.env)) {
    throw new Error(`this month's ${placesLimit(book.env)} Google Maps lookups are used up; try again next month`);
  }
  book.searched++;
  const response = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'places.id,places.location,places.formattedAddress,places.addressComponents',
    },
    body: JSON.stringify({ textQuery: query, pageSize: 1 }),
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) {
    const why = (answer.error && answer.error.message) || `HTTP ${response.status}`;
    throw new Error(`Google Maps could not be asked: ${why}`);
  }
  const hit = (answer.places || [])[0];
  if (!hit || !hit.id || !hit.location) return null;
  const out = { placeId: hit.id, lat: hit.location.latitude, lng: hit.location.longitude, address: hit.formattedAddress || '' };
  const parts = hit.addressComponents || [];
  const partOf = (...types) => parts.find((p) => (p.types || []).some((t) => types.includes(t)));
  const land = partOf('country');
  if (land) {
    out.isoCode = String(land.shortText).toUpperCase();
    out.countryName = land.longText;
  }
  const town = partOf('locality', 'postal_town') || partOf('administrative_area_level_2');
  if (town) out.cityName = town.longText;
  return out;
}

/** The link the app builds for a place picked from Google: its point, pinned to the exact place. */
const placeMapsUrl = (place) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${place.lat},${place.lng}`)}` +
  `&query_place_id=${encodeURIComponent(place.placeId)}`;

/** Google's geocoder, which also says which country and city a place is in. Null when it has no idea. */
async function geocode(book, query) {
  const key = (book.env.GOOGLE_KEY || '').trim();
  if (!key) throw new Error('GOOGLE_KEY is not set on the Worker, so places cannot be located');
  book.located++;
  const response = await fetch(
    `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(query)}&key=${encodeURIComponent(key)}`,
  );
  const answer = await response.json();
  if (answer.status !== 'OK' && answer.status !== 'ZERO_RESULTS') {
    throw new Error(`Google's geocoder said ${answer.status}${answer.error_message ? `: ${answer.error_message}` : ''}`);
  }
  const hit = answer.results && answer.results[0];
  if (!hit) return null;
  const out = { lat: hit.geometry.location.lat, lng: hit.geometry.location.lng, address: hit.formatted_address };
  const parts = hit.address_components || [];
  const partOf = (...types) => parts.find((p) => (p.types || []).some((t) => types.includes(t)));
  const land = partOf('country');
  if (land) {
    out.isoCode = String(land.short_name).toUpperCase();
    out.countryName = land.long_name;
  }
  const town = partOf('locality', 'postal_town') || partOf('administrative_area_level_2');
  if (town) out.cityName = town.long_name;
  return out;
}

function parseType(value) {
  const t = value.toLowerCase();
  if (/rest|food|eat|cafe|café|bar/.test(t)) return 'RESTAURANT';
  if (/acc|hotel|stay|sleep|hostel|camp|b&b/.test(t)) return 'ACCOMMODATION';
  return 'POI';
}

const parsePriority = (value) => (['high', 'must', 'yes', 'x', '1', '!'].includes(value.toLowerCase()) ? 'HIGH' : 'NORMAL');

function linkSource(url) {
  const u = url.toLowerCase();
  if (u.includes('instagram.com')) return 'INSTAGRAM';
  if (u.includes('tiktok.com')) return 'TIKTOK';
  if (u.includes('youtube.com') || u.includes('youtu.be')) return 'YOUTUBE';
  return 'WEB';
}

/** The first sort key among the rows the predicate selects, leaving out [excludingId]; null if none. */
function firstSortKey(rows, predicate, excludingId) {
  let first = null;
  for (const r of rows) {
    if (r.id === excludingId || !predicate(r)) continue;
    if (first === null || text(r.sortKey) < first) first = text(r.sortKey);
  }
  return first;
}

/** A sort key before every row the predicate selects: a new one goes to the top, as in the app. */
const topSortKey = (rows, predicate) => sortKeyMidpoint('', firstSortKey(rows, predicate));

/** Moves [city] to the top of its country's cities of the same priority, unless it is there already. */
function liftCity(book, city, now) {
  const high = city.priority === 'HIGH';
  const first = firstSortKey(book.tables.Cities, (r) => r.countryId === city.countryId && (r.priority === 'HIGH') === high, city.id);
  if (first === null || (city.sortKey && city.sortKey < first)) return;
  city.sortKey = sortKeyMidpoint('', first);
  city.updatedAt = now;
  city.updatedBy = book.author;
  changedRow(book, 'Cities', city);
}

/** Fractional base-62 keys: a port of the app's SortKey.between(before, after). */
function sortKeyMidpoint(before, after) {
  if (after !== null) {
    let shared = 0;
    while (shared < after.length && (shared < before.length ? before[shared] : KEY_DIGITS[0]) === after[shared]) shared++;
    if (shared > 0) return after.substring(0, shared) + sortKeyMidpoint(before.substring(shared), after.substring(shared));
  }
  const low = before === '' ? 0 : KEY_DIGITS.indexOf(before[0]);
  const high = after === null ? KEY_DIGITS.length : KEY_DIGITS.indexOf(after[0]);
  if (high - low > 1) return KEY_DIGITS[Math.floor((low + high + 1) / 2)];
  if (after !== null && after.length > 1) return after.substring(0, 1);
  return KEY_DIGITS[low] + sortKeyMidpoint(before.substring(1), null);
}

const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
const toolText = (message, isError = false) => ({ content: [{ type: 'text', text: message }], isError });
const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcErrorObject = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const rpcError = (id, code, message) => jsonResponse(rpcErrorObject(id, code, message));
const jsonResponse = (payload) =>
  new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
