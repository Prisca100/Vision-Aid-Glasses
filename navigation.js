// Navigation: "take me to the nearest grocery store", "take me to LoveQuay".
//
// 1. Works out where the user wants to go (parseNavigationRequest).
// 2. Finds the place and a walking route to it: with Google Maps (the Places
//    API and the Routes API) if mapsConfig.js has a key, otherwise with
//    OpenStreetMap's free services.
// 3. While the user walks, it follows the phone's GPS and compass, or on a
//    headset with neither, the headset's own tracking (immersive.js). An arrow
//    points along the route, each turn is read out before it comes, and a beep
//    from the left or right says which way to face.
//
// Steps 1 and 3 run on the device. Step 2 sends the user's location and the
// place they asked for to Google or OpenStreetMap.
//
// voiceControls.js calls handleNavigationCommand() before it looks for objects.

const PLACES_URL = 'https://places.googleapis.com/v1/places';
const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
// Without a Google Maps key: OpenStreetMap's free services. Each has a fair-use
// limit of about one request a second, far more than a walk needs.
const OSM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const OSM_NEARBY_URL = 'https://overpass-api.de/api/interpreter';
const OSM_ROUTE_URL = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot';
const MAPS_KEY_STORAGE = 'visionAid.googleMapsKey';
const MAPS_TIMEOUT_MS = 15000;
const POSITION_TIMEOUT_MS = 20000;

const NEARBY_RADIUS_M = 5000;     // how far to look for "the nearest ..."
const SEARCH_RADIUS_M = 30000;    // how far to prefer places with a name
const ARRIVED_M = 15;             // this close to the end of the route is arrival
const OFF_ROUTE_M = 35;           // further than this from the route is off it
const OFF_ROUTE_FOR_MS = 6000;    // ... for this long, then a new route
const REROUTE_EVERY_MS = 20000;   // at most one new route this often
const WARN_BEFORE_TURN_M = 30;    // "In 30 metres, turn left ..."
const LOOK_AHEAD_M = 12;          // the arrow points at the route this far ahead
const FACING_CUE_EVERY_MS = 8000; // "The path is on your left", at most this often
const FACING_CUE_ANGLE = 35;      // degrees off the path before that is said
const COMPASS_FRESH_MS = 2000;
const HEADSET_POSITION_TIMEOUT_MS = 8000; // headsets rarely know where they are: don't wait long
const START_ACCURACY_M = 30;      // how close a place the user names is taken to be
const START_FRESH_MS = 15 * 60000; // a starting point the user named is used for this long
const PENDING_FOR_MS = 5 * 60000; // "where are you?" waits this long for the answer
const OFFER_FOR_MS = 2 * 60000;   // "do you want directions?" waits this long for "yes"
const NO_LOCATION_FOR_MS = 10 * 60000; // after no location fix, don't wait for one again for this long
const CALIBRATE_WALK_M = 6;       // walked this far, the headset knows which way is north
const FIT_SPREAD_M = 25;          // location fixes this far apart also show it
const GPS_COURSE_FRESH_MS = 10000;

// "The nearest ..." for these is a search by place type. "types" are Google's
// (https://developers.google.com/maps/documentation/places/web-service/place-types)
// and "osm" are OpenStreetMap's tags (https://wiki.openstreetmap.org/wiki/Map_features),
// for when there is no Google Maps key.
const PLACE_CATEGORIES = [
    { spoken: 'grocery store', osm: ['shop=supermarket', 'shop=greengrocer', 'shop=grocery'], types: ['grocery_store', 'supermarket'],
      names: ['grocery store', 'grocery', 'groceries', 'supermarket', 'food store', 'grocer'] },
    { spoken: 'convenience store', osm: ['shop=convenience'], types: ['convenience_store'],
      names: ['convenience store', 'corner store'] },
    { spoken: 'pharmacy', osm: ['amenity=pharmacy', 'shop=chemist'], types: ['pharmacy', 'drugstore'],
      names: ['pharmacy', 'drugstore', 'drug store', 'chemist'] },
    { spoken: 'coffee shop', osm: ['amenity=cafe'], types: ['coffee_shop', 'cafe'],
      names: ['coffee shop', 'cafe', 'coffee', 'coffee place'] },
    { spoken: 'restaurant', osm: ['amenity=restaurant', 'amenity=fast_food'], types: ['restaurant'],
      names: ['restaurant', 'place to eat', 'somewhere to eat'] },
    { spoken: 'bakery', osm: ['shop=bakery'], types: ['bakery'], names: ['bakery'] },
    { spoken: 'bank', osm: ['amenity=bank'], types: ['bank'], names: ['bank'] },
    { spoken: 'cash machine', osm: ['amenity=atm'], types: ['atm'],
      names: ['atm', 'cash machine', 'bank machine'] },
    { spoken: 'hospital', osm: ['amenity=hospital'], types: ['hospital'], names: ['hospital', 'emergency room'] },
    { spoken: 'subway station', osm: ['railway=subway_entrance', 'station=subway'], types: ['subway_station'],
      names: ['subway station', 'subway', 'metro station', 'metro'] },
    { spoken: 'bus stop', osm: ['highway=bus_stop'], types: ['bus_stop'], names: ['bus stop'] },
    { spoken: 'bus station', osm: ['amenity=bus_station'], types: ['bus_station'], names: ['bus station', 'bus terminal'] },
    { spoken: 'train station', osm: ['railway=station'], types: ['train_station'],
      names: ['train station', 'railway station'] },
    { spoken: 'park', osm: ['leisure=park'], types: ['park'], names: ['park'] },
    { spoken: 'library', osm: ['amenity=library'], types: ['library'], names: ['library'] },
    { spoken: 'post office', osm: ['amenity=post_office'], types: ['post_office'], names: ['post office'] },
    { spoken: 'washroom', osm: ['amenity=toilets'], types: ['public_bathroom'],
      names: ['washroom', 'bathroom', 'restroom', 'toilet', 'public washroom',
              'public bathroom', 'public toilet'] },
    { spoken: 'shopping mall', osm: ['shop=mall'], types: ['shopping_mall'],
      names: ['mall', 'shopping mall', 'shopping centre', 'shopping center'] },
    { spoken: 'police station', osm: ['amenity=police'], types: ['police'], names: ['police station', 'police'] }
];

// Places the app knows without a search, for names that speech recognition
// gets wrong or that Google may not find by what people call them. Add more
// here: "names" are what speech recognition might hear.
const KNOWN_PLACES = [
    {
        name: 'LoveQuay',
        names: [
            'lovequay', 'love quay', 'love key', 'love keys', 'love kay', 'love k',
            'loveki', 'lovekey', 'lovequay pier', 'love quay pier', 'love key pier',
            'lovequay toronto', 'love quay toronto', 'love key toronto'
        ],
        // Where LoveQuay is on Google Maps (the link on lovequay.com).
        location: { lat: 43.6322002, lng: -79.4004084 },
        caution: 'LoveQuay is a long pier with deep water along its edges and at ' +
            'its end. Please go with a sighted guide, and do not rely on this app ' +
            'near the water.',
        arrivalCaution: 'Careful: there is deep water along the edges.'
    }
];

// Phrases that ask to be taken somewhere. The last group is what follows them.
// Only these start directions: "find LoveQuay" or "a pharmacy" only offers them.
const NAVIGATION_PATTERNS = [
    /^(?:find|get|give me|show me|tell me) (?:me )?(?:the )?(?:way|direction|directions|route|path|walking directions|walking route) (?:to|for|towards|toward) (.+)$/,
    /^which way (?:is it |do i go )?(?:to|towards|toward|for) (.+)$/,
    /^which way is (.+)$/,
    /^(?:take|bring|lead|guide|walk|get|direct|navigate|show|route) (?:me |us )?(?:the way |the route |directions )?(?:to|towards|toward) (.+)$/,
    /^(?:give me |get me |i need |i want |i would like )?(?:walking )?directions (?:to|for) (.+)$/,
    /^(?:navigate|navigation) (?:me )?(?:to )?(.+)$/,
    /^how (?:do|can|would|should) (?:i|we) (?:get|go|walk) (?:to|towards) (.+)$/,
    /^(?:i|we) (?:want|need|would like|wanna) to (?:go|get|walk) (?:to )?(.+)$/,
    /^(?:lets |let us )?(?:go|walk) to (.+)$/
];

// Words that come before a request without changing it.
const NAVIGATION_PREFIX = /^(?:(?:hey|hi|ok|okay|please|can you|could you|would you|will you|i said) )+/;

// Words that can come before or after the place itself.
const LEADING_WORDS = /^(?:(?:the|a|an|some|my|our|nearest|closest|nearby|near|local|one|any) )+/;
const TRAILING_WORDS = / (?:please|for me|now|right now|near me|nearby|near here|around here|close by|closest to me|from here)$/;
const NEAREST_WORDS = /\b(?:nearest|closest|nearby|near me|near here|around here|close by)\b/;

// "Where is the nearest pharmacy?", "find a grocery store", "grocery store":
// asks for a place without saying "take me".
const PLACE_QUESTION = /^(?:where is|wheres|where are|find|locate|look for|looking for|im looking for|i am looking for|search for|show me|is there|are there|i need|i want) (.+)$/;

// "I'm at Union Station": where the user is, for headsets that can't tell.
const START_PATTERNS = [
    /^(?:im|i am|we are|were|i m) (?:at|near|by|outside|in front of) (.+)$/,
    /^(?:(?:im |i am |we are )?(?:starting|start) (?:from|at)|from|my location is|i am currently at|im currently at) (.+)$/
];

// Answers to "Do you want directions to ...?"
const YES_ANSWER = /^(?:(?:yes|yeah|yep|yup|sure|ok|okay|go ahead|lets go|do it)(?: please| thanks| thank you| take me there| go ahead| lets go)?|please|take me there|yes please take me there)$/;
const NO_ANSWER = /^(?:no|nope|no thanks|no thank you|never mind|nevermind|not now)$/;

// Said while navigating.
const NAVIGATION_STOP_COMMANDS = new Set([
    'stop', 'cancel', 'nevermind', 'never mind', 'abort',
    'stop navigation', 'stop navigating', 'cancel navigation', 'cancel navigating',
    'end navigation', 'exit navigation', 'quit navigation', 'turn off navigation',
    'stop the navigation', 'stop directions', 'cancel directions', 'stop the directions',
    'cancel the directions', 'cancel my directions', 'stop route', 'cancel route',
    'cancel my route', 'stop guiding', 'stop guiding me', 'im here', 'i am here',
    'i have arrived', 'ive arrived'
]);
const EXPLICIT_CANCEL_PATTERN = /^(?:(?:cancel|stop|end|exit|quit|close|clear|abort|turn off|shut off|disable|dismiss|never ?mind(?: about)?) (?:the |my |these |this |all )?(?:navigation|navigating|directions|route|guiding|guidance|trip|walk)|(?:cancel|stop) (?:going|walking|taking me|guiding me))(?: (?:to|for|toward|towards) .+)?$/;
const NAVIGATION_STATUS_COMMANDS = new Set([
    'repeat', 'say again', 'say that again', 'again', 'how far', 'how far is it',
    'how much further', 'how much farther', 'how far now', 'how far to go',
    'whats next', 'what is next', 'next', 'next step', 'directions', 'where am i going',
    'where to', 'where now', 'which way', 'which way now'
]);

function stripNavigationWrapper(text) {
    return normaliseRequest(text)
        .replace(NAVIGATION_PREFIX, '')
        .replace(TRAILING_WORDS, '')
        .trim();
}

function isExplicitNavigationCancel(text) {
    const cleaned = stripNavigationWrapper(text);
    return EXPLICIT_CANCEL_PATTERN.test(cleaned) ||
        (NAVIGATION_STOP_COMMANDS.has(cleaned) && !new Set(['stop', 'cancel', 'nevermind', 'never mind', 'abort']).has(cleaned));
}

function isNavigationCancelRequest(text) {
    const cleaned = stripNavigationWrapper(text);
    return NAVIGATION_STOP_COMMANDS.has(cleaned) || EXPLICIT_CANCEL_PATTERN.test(cleaned);
}


// ---------- Understanding the request ----------

// Lower case, letters and digits only: "Where's LoveQuay?" -> "wheres lovequay"
function normaliseRequest(text) {
    return String(text ?? '')
        .toLowerCase()
        .replace(/['’]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

// "the nearest grocery store please" -> "grocery store"
function cleanDestination(text) {
    let place = text;
    for (let i = 0; i < 3; i++) {
        place = place.replace(LEADING_WORDS, '').replace(TRAILING_WORDS, '').trim();
    }
    return place;
}

function singular(text) {
    return [text, text.replace(/ies$/, 'y'), text.replace(/(s|x|z|ch|sh)es$/, '$1'), text.replace(/s$/, '')];
}

function findKnownPlace(destination) {
    const squashed = destination.replace(/ /g, '');
    return KNOWN_PLACES.find(place => place.names.some(
        name => name === destination || name.replace(/ /g, '') === squashed
    )) || null;
}

function findCategory(destination) {
    const forms = singular(destination);
    return PLACE_CATEGORIES.find(category => category.names.some(
        name => forms.includes(name)
    )) || null;
}

// What a spoken request asks for, or null if it isn't about going somewhere:
//   { kind: 'known', place, nearest }       a place in KNOWN_PLACES
//   { kind: 'category', category, nearest } "the nearest grocery store"
//   { kind: 'search', query, nearest }      any other place, found by name
// "explicit" is true when it asks for directions ("take me to ...", "find the
// way to ..."), and false when it only names a place ("find LoveQuay").
// A request for one of the model's objects ("take me to the bottle") is left
// to object finding.
function parseNavigationRequest(text, classNames = []) {
    const heard = normaliseRequest(text).replace(NAVIGATION_PREFIX, '');
    if (!heard) return null;

    let destination = null;
    let explicit = false;
    for (const pattern of NAVIGATION_PATTERNS) {
        const match = heard.match(pattern);
        if (match) {
            destination = match[1];
            explicit = true;
            break;
        }
    }
    if (destination === null) {
        const question = heard.match(PLACE_QUESTION);
        destination = question ? question[1] : heard;
    }

    const nearest = NEAREST_WORDS.test(destination);
    destination = cleanDestination(destination);
    if (!destination) return null;

    const known = findKnownPlace(destination);
    if (known) return { kind: 'known', place: known, nearest, explicit };

    // "Find the toilet" and "take me to the bottle" are objects to find in
    // view. "The nearest toilet" is a place.
    const isObject = typeof getTargetClass === 'function' &&
        getTargetClass(destination, classNames) !== -1;
    if (isObject && !nearest) return null;

    const category = findCategory(destination);
    if (category) return { kind: 'category', category, nearest: true, explicit };

    // Without "take me to" or "the nearest", it is probably an object to find.
    if (!explicit && !nearest) return null;
    return { kind: 'search', query: destination, nearest, explicit };
}

// "I'm at Union Station" -> "union station"; null for anything else.
function parseStartRequest(text) {
    const heard = normaliseRequest(text).replace(NAVIGATION_PREFIX, '');
    for (const pattern of START_PATTERNS) {
        const match = heard.match(pattern);
        if (match) return cleanDestination(match[1]) || null;
    }
    return null;
}

// What the request is called when it is read out.
function describeRequest(request) {
    if (request.kind === 'known') return request.place.name;
    if (request.kind === 'category') return `the nearest ${request.category.spoken}`;
    return request.nearest ? `the nearest ${request.query}` : request.query;
}


// ---------- Geometry ----------

const EARTH_RADIUS_M = 6371008.8;
const toRadians = degrees => degrees * Math.PI / 180;
const toDegrees = radians => radians * 180 / Math.PI;

function distanceMeters(a, b) {
    const dLat = toRadians(b.lat - a.lat);
    const dLng = toRadians(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 +
        Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Compass bearing from a to b: 0 = north, 90 = east.
function bearingDegrees(a, b) {
    const lat1 = toRadians(a.lat);
    const lat2 = toRadians(b.lat);
    const dLng = toRadians(b.lng - a.lng);
    const y = Math.sin(dLng) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
    return (toDegrees(Math.atan2(y, x)) + 360) % 360;
}

// An angle as -180 (left, behind) ... 0 (ahead) ... 180 (right, behind).
function wrapDegrees(angle) {
    return ((angle % 360) + 540) % 360 - 180;
}

// Metres east (x) and north (y) of an origin. Close enough over a walk.
function toLocalMeters(point, origin) {
    return {
        x: toRadians(point.lng - origin.lng) * Math.cos(toRadians(origin.lat)) * EARTH_RADIUS_M,
        y: toRadians(point.lat - origin.lat) * EARTH_RADIUS_M
    };
}

// Google's encoded polyline format:
// https://developers.google.com/maps/documentation/utilities/polylinealgorithm
function decodePolyline(encoded) {
    const points = [];
    let index = 0;
    let lat = 0;
    let lng = 0;
    const next = () => {
        let result = 0;
        let shift = 0;
        let byte;
        do {
            if (index >= encoded.length) throw new Error('bad polyline');
            byte = encoded.charCodeAt(index++) - 63;
            result |= (byte & 0x1f) << shift;
            shift += 5;
        } while (byte >= 0x20);
        return result & 1 ? ~(result >> 1) : result >> 1;
    };
    while (index < encoded.length) {
        lat += next();
        lng += next();
        points.push({ lat: lat / 1e5, lng: lng / 1e5 });
    }
    return points;
}

// The compass direction the back camera faces, from a deviceorientation event
// whose alpha is measured from north. The phone can be held any way up: in a
// headset it is sideways. Null when the camera points almost straight up or down.
function cameraHeading(alpha, beta, gamma) {
    const [a, b, g] = [alpha, beta, gamma].map(toRadians);
    // The back camera looks along the phone's -z axis. Turned into
    // east/north/up with the W3C rotation Rz(alpha) Rx(beta) Ry(gamma):
    const east = -Math.cos(a) * Math.sin(g) - Math.sin(a) * Math.sin(b) * Math.cos(g);
    const north = -Math.sin(a) * Math.sin(g) + Math.cos(a) * Math.sin(b) * Math.cos(g);
    if (Math.hypot(east, north) < 0.25) return null;
    return (toDegrees(Math.atan2(east, north)) + 360) % 360;
}


// ---------- The route ----------

// Turns a Routes API route into points along the way and the steps.
function buildRoute(apiRoute) {
    const points = [];
    const steps = [];
    let along = 0;

    for (const leg of apiRoute?.legs || []) {
        for (const step of leg.steps || []) {
            const path = decodePolyline(step.polyline?.encodedPolyline || '');
            const startAlong = along;
            for (const point of path) {
                const last = points[points.length - 1];
                if (last) {
                    const d = distanceMeters(last, point);
                    if (d < 0.01) continue;
                    along += d;
                }
                points.push({ lat: point.lat, lng: point.lng, along });
            }
            const instruction = String(step.navigationInstruction?.instructions || '')
                .replace(/\s*\n\s*/g, '. ').trim();
            steps.push({
                instruction,
                maneuver: step.navigationInstruction?.maneuver || '',
                startAlong,
                endAlong: along
            });
        }
    }
    if (points.length < 2) return null;

    const duration = parseFloat(String(apiRoute.duration || '').replace(/s$/, ''));
    return {
        points,
        steps,
        length: along,
        durationSeconds: Number.isFinite(duration) ? duration : along / 1.3,
        end: points[points.length - 1]
    };
}

// The nearest place on the route to a position: how far along the route it is,
// and how far the position is from the route. Places more than 25 m behind
// previousAlong are avoided, so a route that comes back near itself doesn't
// send the user back to the start.
function locateOnRoute(route, position, previousAlong = 0) {
    let best = null;
    const { points } = route;
    for (let i = 0; i < points.length - 1; i++) {
        const a = toLocalMeters(points[i], position);
        const b = toLocalMeters(points[i + 1], position);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const lengthSquared = dx * dx + dy * dy;
        const t = lengthSquared > 0
            ? Math.min(1, Math.max(0, -(a.x * dx + a.y * dy) / lengthSquared))
            : 0;
        const distance = Math.hypot(a.x + t * dx, a.y + t * dy);
        const along = points[i].along + t * (points[i + 1].along - points[i].along);
        const score = distance + (along < previousAlong - 25 ? 1000 : 0);
        if (!best || score < best.score) best = { score, distance, along };
    }
    return { distance: best.distance, along: best.along };
}

// The point on the route this far along it.
function pointAlong(route, along) {
    const { points } = route;
    if (along <= 0) return points[0];
    for (let i = 1; i < points.length; i++) {
        if (points[i].along >= along) {
            const a = points[i - 1];
            const b = points[i];
            const t = b.along > a.along ? (along - a.along) / (b.along - a.along) : 0;
            return { lat: a.lat + t * (b.lat - a.lat), lng: a.lng + t * (b.lng - a.lng) };
        }
    }
    return points[points.length - 1];
}


// ---------- Words ----------

// For speech: "20 metres", "650 metres", "1.2 kilometres".
function spokenDistance(meters) {
    if (meters < 300) return `${Math.max(10, Math.round(meters / 10) * 10)} metres`;
    if (meters < 975) return `${Math.round(meters / 50) * 50} metres`;
    const km = Math.round(meters / 100) / 10;
    return km === 1 ? '1 kilometre' : `${km} kilometres`;
}

// For the screen: "18 m", "1.24 km" (updates every 1 m / 10 m as you walk).
function shortDistance(meters) {
    if (!Number.isFinite(meters)) return '';
    if (meters < 1000) return `${Math.max(0, Math.round(meters))} m`;
    return `${(meters / 1000).toFixed(2)} km`;
}

function spokenMinutes(seconds) {
    const minutes = Math.max(1, Math.round(seconds / 60));
    return minutes === 1 ? 'about 1 minute' : `about ${minutes} minutes`;
}

function lowerFirst(text) {
    return text ? text[0].toLowerCase() + text.slice(1) : text;
}

function sentence(text) {
    const trimmed = String(text || '').trim();
    return !trimmed || /[.!?]$/.test(trimmed) ? trimmed : trimmed + '.';
}

// Which way a step turns, as an angle for the arrow: 0 = straight on.
function maneuverAngle(maneuver) {
    const m = String(maneuver || '').toUpperCase().replace(/-/g, '_');
    const side = m.includes('LEFT') ? -1 : m.includes('RIGHT') ? 1 : 0;
    if (!side) return 0;
    if (m.includes('UTURN')) return side * 180;
    if (m.includes('SHARP')) return side * 135;
    if (m.includes('SLIGHT') || m.includes('FORK') || m.includes('RAMP')) return side * 45;
    return side * 90;
}

// Which way the path is, for someone facing the other way.
function facingCue(relative) {
    if (Math.abs(relative) > 135) return 'The path is behind you.';
    return relative < 0 ? 'The path is on your left.' : 'The path is on your right.';
}


// ---------- Guidance ----------

// Follows the user along a route. update() takes each new position and says
// what to read out and where the arrow points. It has no timers of its own,
// so it can be tested without a phone.
function createGuide(route, place) {
    const state = {
        along: 0,
        stepIndex: 0,
        warned: new Set(),
        offRouteSince: null,
        lastFacingCueAt: -Infinity,
        arrived: false,
        last: null
    };

    function currentStepIndex(along) {
        let index = 0;
        for (let i = 0; i < route.steps.length; i++) {
            if (route.steps[i].startAlong <= along + 1) index = i;
        }
        return index;
    }

    function opening() {
        const first = route.steps[0]?.instruction;
        return [
            `Walking to ${place.name}, ${spokenDistance(route.length)}, ${spokenMinutes(route.durationSeconds)}.`,
            sentence(first),
            place.caution || ''
        ].filter(Boolean).join(' ');
    }

    function nextTurn(along) {
        const index = currentStepIndex(along);
        const next = route.steps[index + 1];
        return {
            index,
            next,
            distance: Math.max(0, route.steps[index].endAlong - along)
        };
    }

    // What to say when asked "how far?"
    function summary() {
        if (state.arrived) return `You have arrived at ${place.name}.`;
        const remaining = Math.max(0, route.length - state.along);
        const { next, distance } = nextTurn(state.along);
        const then = next
            ? `In ${spokenDistance(distance)}, ${lowerFirst(sentence(next.instruction))}`
            : `${place.name} is ${spokenDistance(remaining)} ahead.`;
        return `${spokenDistance(remaining)} to ${place.name}. ${then}`;
    }

    // position: { lat, lng }, accuracy in metres, heading in degrees or null,
    // now in milliseconds. Returns what to say (say: must be heard; cue: only
    // if nothing else is being said), the arrow, and whether a new route is
    // needed.
    function update({ position, accuracy = 10, heading = null, now = 0 }) {
        const result = { say: [], cue: null, arrow: null, reroute: false, arrived: false };
        if (state.arrived) {
            result.arrived = true;
            return result;
        }

        const where = locateOnRoute(route, position, state.along);
        const offRoute = where.distance > Math.max(OFF_ROUTE_M, accuracy * 1.5);
        if (offRoute) {
            if (state.offRouteSince === null) state.offRouteSince = now;
            result.reroute = now - state.offRouteSince >= OFF_ROUTE_FOR_MS;
        } else {
            state.offRouteSince = null;
            state.along = where.along;
        }

        const toEnd = distanceMeters(position, route.end);
        if (toEnd <= ARRIVED_M || (!offRoute && route.length - state.along <= ARRIVED_M)) {
            state.arrived = true;
            result.arrived = true;
            result.say.push(`You have arrived at ${place.name}.`);
            if (place.arrivalCaution) result.say.push(place.arrivalCaution);
            return result;
        }

        // A new step: read out its instruction ("Now ..." if it was said
        // a little before).
        const turn = nextTurn(state.along);
        if (turn.index > state.stepIndex) {
            state.stepIndex = turn.index;
            const instruction = route.steps[turn.index].instruction;
            if (instruction) {
                result.say.push(state.warned.has(turn.index)
                    ? `Now ${lowerFirst(sentence(instruction))}`
                    : sentence(instruction));
            }
            state.warned.add(turn.index);
        }

        // The next turn, once, a little before it.
        const step = route.steps[turn.index];
        const walkedIntoStep = state.along - step.startAlong;
        if (
            turn.next && turn.next.instruction &&
            turn.distance <= WARN_BEFORE_TURN_M &&
            walkedIntoStep >= 5 &&
            !state.warned.has(turn.index + 1)
        ) {
            state.warned.add(turn.index + 1);
            result.say.push(`In ${spokenDistance(turn.distance)}, ${lowerFirst(sentence(turn.next.instruction))}`);
        }

        // The arrow points at the route a few metres ahead, or back to it. It
        // points at the next corner until the user is there, not round it.
        let aheadAlong = Math.min(route.length, (offRoute ? where.along : state.along) + LOOK_AHEAD_M);
        if (!offRoute && turn.next && turn.distance > 4) aheadAlong = Math.min(aheadAlong, step.endAlong);
        const target = pointAlong(route, aheadAlong);
        const bearing = distanceMeters(position, target) > 2
            ? bearingDegrees(position, target)
            : bearingDegrees(position, route.end);
        const relative = heading === null ? null : wrapDegrees(bearing - heading);

        const remaining = offRoute
            ? Math.min(toEnd, Math.max(0, route.length - where.along) + where.distance)
            : Math.max(0, route.length - state.along);
        const turnDistance = offRoute
            ? Math.max(0, route.steps[turn.index].endAlong - where.along) + where.distance
            : turn.distance;

        result.arrow = {
            bearing,
            relative,
            offRoute,
            remaining,
            turnDistance,
            turnAngle: turn.next ? maneuverAngle(turn.next.maneuver) : 0,
            nextInstruction: turn.next ? turn.next.instruction : '',
            destination: place.name
        };

        if (
            relative !== null && Math.abs(relative) > FACING_CUE_ANGLE &&
            result.say.length === 0 && now - state.lastFacingCueAt >= FACING_CUE_EVERY_MS
        ) {
            state.lastFacingCueAt = now;
            result.cue = facingCue(relative);
        }

        state.last = result.arrow;
        return result;
    }

    return { update, opening, summary, state, route, place };
}


// ---------- Google Maps ----------

class NavigationError extends Error {}

function mapsApiKey() {
    try {
        const match = location.hash.match(/(?:^#|&)mapsKey=([^&]*)/);
        if (match) {
            // A key given in the address (#mapsKey=...) is kept on this device
            // and taken out of the address, so it isn't shared by accident.
            const key = decodeURIComponent(match[1]).trim();
            if (key) localStorage.setItem(MAPS_KEY_STORAGE, key);
            else localStorage.removeItem(MAPS_KEY_STORAGE);
            history.replaceState(null, '', location.pathname + location.search);
        }
        const stored = localStorage.getItem(MAPS_KEY_STORAGE);
        if (stored) return stored;
    } catch (error) {
        console.warn('Could not read the saved Google Maps key:', error);
    }
    return typeof GOOGLE_MAPS_API_KEY === 'string' ? GOOGLE_MAPS_API_KEY.trim() : '';
}

async function mapsRequest(url, fieldMask, body, key) {
    let response;
    try {
        response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': key,
                'X-Goog-FieldMask': fieldMask
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(MAPS_TIMEOUT_MS)
        });
    } catch (error) {
        console.error('Google Maps request failed:', error);
        throw new NavigationError("Sorry, I couldn't reach Google Maps. Check the internet connection.");
    }
    if (!response.ok) {
        console.error('Google Maps error', response.status, await response.text().catch(() => ''));
        throw new NavigationError(
            response.status === 400 || response.status === 403
                ? 'Sorry, Google Maps refused the request. Check the Google Maps key.'
                : 'Sorry, Google Maps is not answering right now.'
        );
    }
    return response.json();
}

const PLACE_FIELDS = 'places.id,places.displayName,places.formattedAddress,places.location';

function circleAround(here, radius) {
    return { circle: { center: { latitude: here.lat, longitude: here.lng }, radius } };
}

async function findPlace(request, here, key) {
    if (!key) return findPlaceOsm(request, here);
    const data = request.kind === 'category'
        ? await mapsRequest(`${PLACES_URL}:searchNearby`, PLACE_FIELDS, {
            includedTypes: request.category.types,
            maxResultCount: 5,
            rankPreference: 'DISTANCE',
            locationRestriction: circleAround(here, NEARBY_RADIUS_M),
            languageCode: 'en'
        }, key)
        : await mapsRequest(`${PLACES_URL}:searchText`, PLACE_FIELDS, {
            textQuery: request.query,
            pageSize: 5,
            rankPreference: request.nearest && here ? 'DISTANCE' : 'RELEVANCE',
            ...(here ? { locationBias: circleAround(here, SEARCH_RADIUS_M) } : {}),
            languageCode: 'en'
        }, key);

    const place = (data.places || []).find(p => p.location);
    if (!place) return null;
    return {
        id: place.id,
        name: place.displayName?.text || request.query || 'your destination',
        address: place.formattedAddress || '',
        location: { lat: place.location.latitude, lng: place.location.longitude }
    };
}

const ROUTE_FIELDS = [
    'routes.distanceMeters',
    'routes.duration',
    'routes.legs.steps.navigationInstruction',
    'routes.legs.steps.polyline.encodedPolyline'
].join(',');

async function findWalkingRoute(here, place, key) {
    if (key) {
        try {
            const destination = place.id
                ? { placeId: place.id }
                : { location: { latLng: { latitude: place.location.lat, longitude: place.location.lng } } };
            const data = await mapsRequest(ROUTES_URL, ROUTE_FIELDS, {
                origin: { location: { latLng: { latitude: here.lat, longitude: here.lng } } },
                destination,
                travelMode: 'WALK',
                polylineQuality: 'HIGH_QUALITY',
                languageCode: 'en-US',
                units: 'METRIC'
            }, key);
            if (data.routes?.length) return buildRoute(data.routes[0]);
        } catch (error) {
            console.warn('Google Routes failed, falling back to OpenStreetMap:', error);
        }
    }
    return findWalkingRouteOsm(here, place);
}


// ---------- OpenStreetMap, when there is no Google Maps key ----------

async function osmRequest(url) {
    let response;
    try {
        response = await fetch(url, { signal: AbortSignal.timeout(MAPS_TIMEOUT_MS) });
    } catch (error) {
        console.error('OpenStreetMap request failed:', error);
        throw new NavigationError("Sorry, I couldn't reach the map. Check the internet connection.");
    }
    if (!response.ok) {
        console.error('OpenStreetMap error', response.status, await response.text().catch(() => ''));
        throw new NavigationError('Sorry, the map is not answering right now. Please try again soon.');
    }
    return response.json();
}

// The nearest of a kind of place uses Overpass; a place by name uses Nominatim.
async function findPlaceOsm(request, here) {
    let candidates;
    if (request.kind === 'category') {
        const around = `(around:${NEARBY_RADIUS_M},${here.lat},${here.lng})`;
        const filters = request.category.osm.map((tag) => {
            const [k, v] = tag.split('=');
            return `nwr["${k}"="${v}"]${around};`;
        }).join('');
        const query = `[out:json][timeout:20];(${filters});out center 40;`;
        const data = await osmRequest(`${OSM_NEARBY_URL}?data=${encodeURIComponent(query)}`);
        candidates = (data.elements || []).map(element => ({
            name: element.tags?.name || '',
            location: element.center
                ? { lat: element.center.lat, lng: element.center.lon }
                : { lat: element.lat, lng: element.lon }
        })).filter(place => Number.isFinite(place.location.lat));
        candidates.forEach((place) => {
            place.name = place.name
                ? `${place.name}, the nearest ${request.category.spoken}`
                : `the nearest ${request.category.spoken}`;
        });
    } else {
        // Look near the user first, but allow places further away.
        const box = 0.3; // degrees, about 30 km
        const params = new URLSearchParams({
            q: request.query,
            format: 'jsonv2',
            limit: '5',
            'accept-language': 'en'
        });
        if (here) params.set('viewbox', [here.lng - box, here.lat + box, here.lng + box, here.lat - box].join(','));
        const data = await osmRequest(`${OSM_SEARCH_URL}?${params}`);
        candidates = (Array.isArray(data) ? data : []).map(result => ({
            name: result.name || String(result.display_name || '').split(',')[0] || request.query,
            address: result.display_name || '',
            location: { lat: parseFloat(result.lat), lng: parseFloat(result.lon) }
        })).filter(place => Number.isFinite(place.location.lat));
        if (!request.nearest || !here) return candidates[0] || null;
    }

    candidates.sort((a, b) => distanceMeters(here, a.location) - distanceMeters(here, b.location));
    return candidates[0] || null;
}

const COMPASS_POINTS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];

// What OSRM's turn types are called in Google's routes, for maneuverAngle().
function osmManeuver(maneuver) {
    const modifier = String(maneuver.modifier || '');
    if (modifier === 'uturn') return 'UTURN_LEFT';
    if (!modifier || modifier === 'straight') return 'STRAIGHT';
    return 'TURN_' + modifier.toUpperCase().replace(' ', '_');
}

// OSRM gives the turn and the road, not the words, so they are made here.
function osmInstruction(step) {
    const { type, modifier = '', exit } = step.maneuver;
    const onto = step.name ? ` onto ${step.name}` : '';
    const turns = {
        left: 'Turn left', right: 'Turn right',
        'slight left': 'Bear left', 'slight right': 'Bear right',
        'sharp left': 'Turn sharp left', 'sharp right': 'Turn sharp right',
        uturn: 'Turn around'
    };

    if (type === 'depart') {
        const bearing = step.maneuver.bearing_after ?? 0;
        const point = COMPASS_POINTS[Math.round(bearing / 45) % 8];
        return `Head ${point}${step.name ? ` on ${step.name}` : ''}`;
    }
    if (type === 'roundabout' || type === 'rotary') {
        return `At the roundabout, take exit ${exit || 1}${onto}`;
    }
    if (!modifier || modifier === 'straight') return `Continue straight${onto}`;
    return `${turns[modifier] || 'Turn'}${onto}`;
}

// Turns an OSRM route into the same points and steps as buildRoute().
function buildOsmRoute(osmRoute) {
    const points = [];
    const steps = [];
    let along = 0;

    for (const leg of osmRoute?.legs || []) {
        for (const step of leg.steps || []) {
            if (step.maneuver?.type === 'arrive') continue; // "You have arrived" is said anyway.
            const startAlong = along;
            for (const point of decodePolyline(step.geometry || '')) {
                const last = points[points.length - 1];
                if (last) {
                    const d = distanceMeters(last, point);
                    if (d < 0.01) continue;
                    along += d;
                }
                points.push({ lat: point.lat, lng: point.lng, along });
            }
            steps.push({
                instruction: osmInstruction(step),
                maneuver: osmManeuver(step.maneuver || {}),
                startAlong,
                endAlong: along
            });
        }
    }
    if (points.length < 2) return null;

    return {
        points,
        steps,
        length: along,
        durationSeconds: Number.isFinite(osmRoute.duration) ? osmRoute.duration : along / 1.3,
        end: points[points.length - 1]
    };
}

async function findWalkingRouteOsm(here, place) {
    const ends = `${here.lng},${here.lat};${place.location.lng},${place.location.lat}`;
    const data = await osmRequest(`${OSM_ROUTE_URL}/${ends}?overview=false&steps=true&geometries=polyline`);
    return data.code === 'Ok' && data.routes?.length ? buildOsmRoute(data.routes[0]) : null;
}


// ---------- Location and compass ----------

function currentPosition(timeout = POSITION_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
            enableHighAccuracy: true,
            maximumAge: 5000,
            timeout
        });
    });
}

function positionOf(fix) {
    return { lat: fix.coords.latitude, lng: fix.coords.longitude };
}

const compass = { heading: null, at: -Infinity, x: 0, y: 0 };
const gpsCourse = { heading: null, at: -Infinity };

// Smooths the compass, which jitters, by averaging directions.
function setCompassHeading(heading) {
    const now = performance.now();
    const fresh = now - compass.at < 500;
    const weight = fresh ? 0.25 : 1;
    compass.x = compass.x * (1 - weight) + Math.sin(toRadians(heading)) * weight;
    compass.y = compass.y * (1 - weight) + Math.cos(toRadians(heading)) * weight;
    compass.heading = (toDegrees(Math.atan2(compass.x, compass.y)) + 360) % 360;
    compass.at = now;
}

// The compass if it is working; otherwise the direction of walking from GPS.
function currentHeading() {
    const now = performance.now();
    const headsetHeading = headsetTracking ? headsetTracking.heading() : null;
    if (headsetHeading !== null) return headsetHeading;
    if (compass.heading !== null && now - compass.at < COMPASS_FRESH_MS) return compass.heading;
    if (gpsCourse.heading !== null && now - gpsCourse.at < GPS_COURSE_FRESH_MS) return gpsCourse.heading;
    return null;
}

function currentCompassHeading() {
    return compass.heading !== null && performance.now() - compass.at < COMPASS_FRESH_MS
        ? compass.heading
        : null;
}

function startCompass() {
    if (typeof window.addEventListener !== 'function') return;
    // Chrome on Android: alpha measured from north.
    window.addEventListener('deviceorientationabsolute', (event) => {
        if (event.alpha === null || event.beta === null || event.gamma === null) return;
        const heading = cameraHeading(event.alpha, event.beta, event.gamma);
        if (heading !== null) setCompassHeading(heading);
    });
    // Safari gives webkitCompassHeading; some browsers report absolute alpha on deviceorientation.
    window.addEventListener('deviceorientation', (event) => {
        if (typeof event.webkitCompassHeading === 'number' && event.webkitCompassHeading >= 0) {
            setCompassHeading(event.webkitCompassHeading);
            return;
        }
        if (event.absolute && event.alpha !== null && event.beta !== null && event.gamma !== null) {
            const heading = cameraHeading(event.alpha, event.beta, event.gamma);
            if (heading !== null) setCompassHeading(heading);
        }
    });
    // Safari only gives the compass after asking, and only from a tap.
    document.addEventListener('pointerdown', () => {
        const ask = window.DeviceOrientationEvent?.requestPermission;
        if (typeof ask === 'function') ask.call(window.DeviceOrientationEvent, true).catch(() => {});
    }, { once: true, capture: true });
}


// ---------- Following the user with the headset's own tracking ----------

// A headset such as the Quest has no GPS or compass, but it measures how far it
// has moved and turned to within centimetres. In the immersive view,
// immersive.js sets headsetTracking and passes on where the head is each frame,
// and this works out where that is on the map. It needs:
//  - where the walk started: a location fix, or a place the user named;
//  - which way is north: from the first few metres walked, taken to be along
//    the route as the first instruction says, and later from location fixes,
//    if the headset gets any that are far enough apart.
let headsetTracking = null;

// Metres east and north of a place.
function offsetMeters(from, to) {
    const north = toRadians(to.lat - from.lat) * EARTH_RADIUS_M;
    const east = toRadians(to.lng - from.lng) * EARTH_RADIUS_M * Math.cos(toRadians(from.lat));
    return { east, north };
}

function moveBy(from, east, north) {
    return {
        lat: from.lat + toDegrees(north / EARTH_RADIUS_M),
        lng: from.lng + toDegrees(east / (EARTH_RADIUS_M * Math.cos(toRadians(from.lat))))
    };
}

// Which way the route goes a little after "along".
function routeBearingAt(route, along) {
    const from = pointAlong(route, along);
    const to = pointAlong(route, Math.min(route.length, along + 15));
    return distanceMeters(from, to) > 1 ? bearingDegrees(from, to) : bearingDegrees(from, route.end);
}

// The headset's position is x (right) and z (backwards) in metres, from where
// the immersive view started; yaw is which way it faces in degrees, clockwise
// from the way it faced then. Those turn into the map by a rotation, "offset",
// which is what a compass would have given.
function createHeadsetTracker() {
    const state = {
        pose: null,        // { x, z, yaw }
        anchors: [],       // { x, z, place, weight }: where the head was on the map
        start: null,       // { x, z, bearing }: where the walk began, and the route's direction
        offset: null,      // degrees: add to yaw for a compass heading
        offsetFrom: null,  // 'walking' or 'location'
        announce: false    // true once, when the direction becomes known
    };

    // Turns a movement in the headset's axes into metres east and north.
    function toMap(dx, dz) {
        const ahead = -dz;
        const angle = toRadians(state.offset);
        return {
            east: dx * Math.cos(angle) + ahead * Math.sin(angle),
            north: -dx * Math.sin(angle) + ahead * Math.cos(angle)
        };
    }

    // Where the head is on the map: the anchors, moved along by what the
    // headset has measured since, and averaged by how sure each one is.
    function position() {
        if (!state.pose || state.anchors.length === 0) return null;
        const origin = state.anchors[0].place;
        let east = 0;
        let north = 0;
        let total = 0;
        for (const anchor of state.anchors) {
            const at = offsetMeters(origin, anchor.place);
            const moved = state.offset === null
                ? { east: 0, north: 0 }
                : toMap(state.pose.x - anchor.x, state.pose.z - anchor.z);
            east += (at.east + moved.east) * anchor.weight;
            north += (at.north + moved.north) * anchor.weight;
            total += anchor.weight;
        }
        const place = moveBy(origin, east / total, north / total);
        place.accuracy = Math.sqrt(1 / total);
        if (state.offset === null && state.start) {
            // Until the direction is known, the user is somewhere around here.
            place.accuracy += Math.hypot(state.pose.x - state.start.x, state.pose.z - state.start.z);
        }
        return place;
    }

    function heading() {
        return state.pose && state.offset !== null ? (state.pose.yaw + state.offset + 360) % 360 : null;
    }

    // Each frame.
    function onPose(x, z, yaw) {
        state.pose = { x, z, yaw };
        if (state.offset !== null || !state.start || state.start.bearing === null) return;
        const dx = x - state.start.x;
        const dz = z - state.start.z;
        if (Math.hypot(dx, dz) < CALIBRATE_WALK_M) return;
        // The user set off along the route.
        const walked = toDegrees(Math.atan2(dx, -dz));
        state.offset = wrapDegrees(state.start.bearing - walked);
        state.offsetFrom = 'walking';
        state.announce = true;
    }

    function addAnchor(place, accuracy) {
        if (!state.pose) return;
        state.anchors.push({ x: state.pose.x, z: state.pose.z, place, weight: 1 / Math.max(5, accuracy) ** 2 });
        if (state.anchors.length > 30) state.anchors.splice(1, 1); // keep the first
    }

    // A walk begins here. With a bearing, the user is about to set off that way.
    function begin(place, accuracy, bearing = null) {
        if (!state.pose) return false;
        state.anchors = [];
        addAnchor(place, accuracy);
        state.start = { x: state.pose.x, z: state.pose.z, bearing };
        return true;
    }

    // A location fix. Far enough apart, fixes also show which way is north:
    // the rotation that best turns the headset's track into theirs.
    function onFix(place, accuracy) {
        if (!state.pose || state.anchors.length === 0) return;
        addAnchor(place, accuracy);
        const fixes = state.anchors;
        let spread = 0;
        for (const a of fixes) {
            for (const b of fixes) spread = Math.max(spread, Math.hypot(a.x - b.x, a.z - b.z));
        }
        const accuracies = fixes.map(a => Math.sqrt(1 / a.weight)).sort((a, b) => a - b);
        if (spread < Math.max(FIT_SPREAD_M, 2 * accuracies[Math.floor(accuracies.length / 2)])) return;

        const origin = fixes[0].place;
        let total = 0, mx = 0, ma = 0, me = 0, mn = 0;
        const points = fixes.map((a) => {
            const at = offsetMeters(origin, a.place);
            total += a.weight;
            mx += a.x * a.weight; ma += -a.z * a.weight;
            me += at.east * a.weight; mn += at.north * a.weight;
            return { x: a.x, ahead: -a.z, east: at.east, north: at.north, weight: a.weight };
        });
        mx /= total; ma /= total; me /= total; mn /= total;
        let sin = 0;
        let cos = 0;
        for (const p of points) {
            const x = p.x - mx, ahead = p.ahead - ma, east = p.east - me, north = p.north - mn;
            sin += p.weight * (east * ahead - north * x);
            cos += p.weight * (east * x + north * ahead);
        }
        if (state.offset === null) state.announce = true;
        state.offset = toDegrees(Math.atan2(sin, cos));
        state.offsetFrom = 'location';
    }

    // True once, after the direction becomes known.
    function directionFound() {
        const found = state.announce;
        state.announce = false;
        return found;
    }

    return { onPose, onFix, begin, position, heading, directionFound, hasStart: () => state.anchors.length > 0, state };
}


// ---------- Navigating ----------

let navigation = null;   // { guide, request, place, key, here, accuracy, watchId, timer, lastFix, lastReroute, rerouting }
let navigationSaid = []; // waits while a voice command is in progress
let cautionGiven = false;
let startingPoint = null; // { name, location, at }: where the user said they are
let pendingRequest = null; // { request, at }: waiting for the user to say where they are
let noLocationAt = -Infinity; // when the device last couldn't say where it is
let offeredRequest = null; // { request, at }: "Do you want directions to ...?"
let navigationGeneration = 0;
let navigationPending = false;

function navigationActive() {
    return navigation !== null;
}

// Added to the status line by showStatus() in script.js.
function navigationStatus() {
    if (!navigation) return '';
    const arrow = navigation.guide.state.last;
    const remaining = arrow ? `, ${shortDistance(arrow.remaining)}` : '';
    return `Going to ${navigation.guide.place.name}${remaining}`;
}

// Turn instructions wait for a voice command to finish, then are read out.
function sayForNavigation(messages) {
    navigationSaid.push(...messages);
    if (voiceBusy || navigationSaid.length === 0) return;
    speak(navigationSaid.join(' '));
    navigationSaid = [];
}

// "The path is on your left" is only said when nothing else is.
function cueForNavigation(cue) {
    if (!cue || voiceBusy || navigationSaid.length || window.speechSynthesis?.speaking) return;
    speak(cue);
}

function onNavigationFix(fix) {
    if (!navigation) return;
    const previous = navigation.lastFix;
    navigation.lastFix = fix;
    navigation.lastFixAt = performance.now();
    if (headsetTracking) headsetTracking.onFix(positionOf(fix), fix.coords.accuracy || 50);
    if (fix.coords.heading !== null && !Number.isNaN(fix.coords.heading) && fix.coords.speed > 0.5) {
        gpsCourse.heading = fix.coords.heading;
        gpsCourse.at = performance.now();
    } else if (previous && distanceMeters(positionOf(previous), positionOf(fix)) > 4) {
        gpsCourse.heading = bearingDegrees(positionOf(previous), positionOf(fix));
        gpsCourse.at = performance.now();
    }
    guideOnce();
}

function pollNavigationPosition() {
    if (!navigation || navigation.polling || !navigator.geolocation) return;
    if (performance.now() - navigation.lastFixAt < 2500) return;
    if (performance.now() - noLocationAt < NO_LOCATION_FOR_MS) return; // e.g. a Quest
    const current = navigation;
    current.polling = true;
    navigator.geolocation.getCurrentPosition(
        (fix) => {
            current.polling = false;
            if (navigation === current) onNavigationFix(fix);
        },
        () => {
            current.polling = false;
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 4000 }
    );
}

// Where the user is now: from the headset's tracking, or the latest fix.
function navigationPosition() {
    if (headsetTracking) {
        // A new immersive view starts its tracking afresh, from the last place known.
        if (!headsetTracking.hasStart() && navigation.here) {
            headsetTracking.begin(navigation.here, navigation.accuracy,
                routeBearingAt(navigation.guide.route, navigation.guide.state.along));
        }
        const tracked = headsetTracking.position();
        if (tracked) return { position: tracked, accuracy: tracked.accuracy };
    }
    const fix = navigation.lastFix;
    return fix ? { position: positionOf(fix), accuracy: fix.coords.accuracy || 10 } : null;
}

function guideOnce() {
    if (!navigation) return;
    const where = navigationPosition();
    if (!where) return;
    navigation.here = { lat: where.position.lat, lng: where.position.lng };
    navigation.accuracy = where.accuracy;
    const result = navigation.guide.update({
        position: where.position,
        accuracy: where.accuracy,
        heading: currentHeading(),
        now: performance.now()
    });
    if (headsetTracking && headsetTracking.directionFound()) {
        result.say.unshift("Got it, I know which way you're facing now.");
        result.cue = null;
    }
    if (result.arrived) {
        // Said straight away: nothing would read it out later.
        const words = [...navigationSaid, ...result.say].join(' ');
        stopNavigation(false);
        speak(words);
        return;
    }
    sayForNavigation(result.say);
    cueForNavigation(result.cue);
    if (result.reroute) reroute();
    showStatus();
}

async function reroute() {
    const now = performance.now();
    if (!navigation || navigation.rerouting || now - navigation.lastReroute < REROUTE_EVERY_MS) return;
    const current = navigation;
    current.rerouting = true;
    current.lastReroute = now;
    sayForNavigation(['Finding a new route.']);
    try {
        const route = await findWalkingRoute(current.here, current.place, current.key);
        if (navigation !== current) return;
        if (route) {
            current.guide = createGuide(route, current.place);
            sayForNavigation([sentence(route.steps[0]?.instruction)].filter(Boolean));
        }
    } catch (error) {
        console.warn('Could not find a new route:', error);
    } finally {
        current.rerouting = false;
    }
}

function stopNavigation(announce = true) {
    navigationGeneration++;
    navigationPending = false;
    if (!navigation) return;
    // The next walk starts from here.
    if (navigation.here && headsetTracking) {
        startingPoint = { name: 'where you are', location: navigation.here, at: performance.now() };
    }
    if (navigation.watchId !== null) navigator.geolocation.clearWatch(navigation.watchId);
    clearInterval(navigation.timer);
    navigation = null;
    navigationSaid = [];
    clearNavigationLayer();
    showStatus();
    if (announce) sayForNavigation(['Navigation stopped.']);
}

// Starts navigating and returns what to read out first.
async function startNavigation(request) {
    // Without a Google Maps key, OpenStreetMap is used.
    const key = mapsApiKey();
    const generation = ++navigationGeneration;
    navigationPending = true;
    const finding = speakAsync(`Finding ${describeRequest(request)}.`);
    try {
        const { fix, here, accuracy } = await whereToStart(request, finding);
        if (generation !== navigationGeneration) return 'Navigation stopped.';

        let place = null;
        let activeKey = key;
        if (request.kind === 'known') {
            place = request.place;
        } else if (activeKey) {
            try {
                place = await findPlace(request, here, activeKey);
            } catch (error) {
                console.warn('Google Places failed, falling back to OpenStreetMap:', error);
                activeKey = '';
            }
        }
        if (generation !== navigationGeneration) return 'Navigation stopped.';
        if (!place && request.kind !== 'known') {
            place = await findPlaceOsm(request, here);
        }
        if (generation !== navigationGeneration) return 'Navigation stopped.';
        if (!place) {
            await finding;
            throw new NavigationError(`Sorry, I couldn't find ${describeRequest(request)} near you.`);
        }

        const route = await findWalkingRoute(here, place, activeKey);
        await finding;
        if (generation !== navigationGeneration) return 'Navigation stopped.';
        if (!route) {
            throw new NavigationError(`Sorry, I couldn't find a walking route to ${place.name}.`);
        }

        stopNavigation(false);
        const guide = createGuide(route, place);
        const first = guide.update({
            position: here, accuracy, heading: currentHeading(), now: performance.now()
        });
        if (first.arrived) return `You are already at ${place.name}.`;

        navigation = {
            guide, request, place, key: activeKey,
            here, accuracy,
            watchId: null,
            timer: null,
            lastFix: fix,
            lastFixAt: performance.now(),
            lastReroute: performance.now(),
            rerouting: false,
            polling: false
        };
        const tracking = headsetTracking && headsetTracking.begin(here, accuracy, routeBearingAt(route, 0));
        if (navigator.geolocation) {
            navigation.watchId = navigator.geolocation.watchPosition(
                onNavigationFix,
                error => console.warn('Location error while navigating:', error),
                { enableHighAccuracy: true, maximumAge: 0, timeout: POSITION_TIMEOUT_MS }
            );
        }
        // Refresh guidance and poll GPS if watchPosition stalls while moving.
        navigation.timer = setInterval(() => {
            guideOnce();
            pollNavigationPosition();
        }, 500);
        showStatus();

        let reply = guide.opening();
        if (tracking && headsetTracking.heading() === null) {
            reply += " Once you've walked a few steps that way, I'll know which way you are facing.";
        }
        if (!cautionGiven) {
            cautionGiven = true;
            reply += ' Directions are approximate, so stay alert for traffic and crossings.';
        }
        return reply;
    } finally {
        if (generation === navigationGeneration) navigationPending = false;
    }
}

// Where the walk starts: the headset's tracking, a place the user named, or a
// location fix. If none of those, asks the user where they are, and remembers
// the request until they say.
async function whereToStart(request, finding) {
    const now = performance.now();
    const tracked = headsetTracking && headsetTracking.hasStart() ? headsetTracking.position() : null;
    if (tracked) return { fix: null, here: tracked, accuracy: tracked.accuracy };
    if (startingPoint && now - startingPoint.at < START_FRESH_MS) {
        return { fix: null, here: startingPoint.location, accuracy: START_ACCURACY_M };
    }

    let failure = null;
    if (navigator.geolocation && now - noLocationAt > NO_LOCATION_FOR_MS) {
        try {
            const fix = await currentPosition(headsetTracking ? HEADSET_POSITION_TIMEOUT_MS : POSITION_TIMEOUT_MS);
            return { fix, here: positionOf(fix), accuracy: fix.coords.accuracy || 10 };
        } catch (error) {
            console.warn('Location error:', error);
            failure = error;
            // A headset like the Quest has no GPS: don't keep the user waiting each time.
            if (error.code !== 1) noLocationAt = performance.now();
        }
    }
    await finding;
    if (failure && failure.code === 1) {
        throw new NavigationError('Please allow location access, then try again.');
    }
    pendingRequest = { request, at: performance.now() };
    throw new NavigationError(
        "I can't tell where you are. Tell me where you're starting from, for example: I'm at Union Station."
    );
}

// "I'm at Union Station". Carries on with a request that was waiting for it.
async function setStartingPoint(name) {
    const key = mapsApiKey();
    const pending = pendingRequest && performance.now() - pendingRequest.at < PENDING_FOR_MS
        ? pendingRequest.request
        : (navigation ? navigation.request : null);
    pendingRequest = null;

    const known = findKnownPlace(name);
    let place = known ? { name: known.name, location: known.location } : null;
    if (!place) {
        // Look near where the user is going, or was last.
        const near = (pending && pending.kind === 'known' && pending.place.location) ||
            (navigation && navigation.here) || (startingPoint && startingPoint.location) || null;
        const query = { kind: 'search', query: name, nearest: false };
        if (key) {
            try {
                place = await findPlace(query, near, key);
            } catch (error) {
                console.warn('Google Places failed, falling back to OpenStreetMap:', error);
            }
        }
        if (!place) place = await findPlaceOsm(query, near);
    }
    if (!place) return `Sorry, I couldn't find ${name}. Please say it another way.`;

    stopNavigation(false);
    startingPoint = { name: place.name, location: place.location, at: performance.now() };
    if (headsetTracking) headsetTracking.begin(place.location, START_ACCURACY_M);
    const okay = `Okay, starting from ${place.name}.`;
    if (!pending) return `${okay} Now tell me where you'd like to go.`;
    await speakAsync(okay);
    return startNavigation(pending);
}

// Starts directions, and returns what to read out.
async function navigateTo(request) {
    try {
        return await startNavigation(request);
    } catch (error) {
        if (error instanceof NavigationError) return error.message;
        console.error('Navigation error:', error);
        return "Sorry, navigation didn't work. Please try again.";
    }
}

// Called by voiceControls.js with what the user said. Returns the reply, or
// null if the command isn't about navigation.
//
// Directions only start when the user asks for them: "take me to LoveQuay",
// "directions to the nearest pharmacy", "find the way to LoveQuay". Naming a
// place ("find LoveQuay", "where's the nearest pharmacy?") only asks "Do you
// want directions?", and "yes" as the next command starts them.
async function handleNavigationCommand(transcripts) {
    const heard = normaliseRequest(transcripts[0]);
    // Anything but "yes" or "no" turns down directions that were offered.
    const offer = offeredRequest && performance.now() - offeredRequest.at < OFFER_FOR_MS
        ? offeredRequest.request
        : null;
    offeredRequest = null;

    const start = transcripts.map(parseStartRequest).find(Boolean);
    if (start) {
        try {
            return await setStartingPoint(start);
        } catch (error) {
            if (error instanceof NavigationError) return error.message;
            console.error('Navigation error:', error);
            return "Sorry, that didn't work. Please try again.";
        }
    }

    const active = Boolean(navigation || navigationPending);
    if (active && transcripts.some(isNavigationCancelRequest)) {
        stopNavigation(false);
        return 'Navigation stopped.';
    }
    if (!active && transcripts.some(isExplicitNavigationCancel)) {
        return 'No active directions to cancel.';
    }
    if (navigation && transcripts.some(t => NAVIGATION_STATUS_COMMANDS.has(stripNavigationWrapper(t)))) {
        return navigation.guide.summary();
    }

    if (offer && YES_ANSWER.test(heard)) return navigateTo(offer);
    if (offer && NO_ANSWER.test(heard)) return 'Okay, no directions.';

    const requests = transcripts
        .map(text => parseNavigationRequest(text, typeof CLASS_NAMES === 'undefined' ? [] : CLASS_NAMES))
        .filter(Boolean);
    if (requests.length === 0) return null;
    const request = requests.find(r => r.explicit) || requests[0];
    if (!request.explicit) {
        offeredRequest = { request, at: performance.now() };
        return `Do you want directions to ${describeRequest(request)}? If so, say yes.`;
    }
    return navigateTo(request);
}


// ---------- The arrow ----------

const navigationLayer = typeof document !== 'undefined' && document.getElementById
    ? document.getElementById('nav-overlay')
    : null;
const navigationCtx = navigationLayer ? navigationLayer.getContext('2d') : null;

function clearNavigationLayer() {
    if (navigationCtx) navigationCtx.clearRect(0, 0, navigationLayer.width, navigationLayer.height);
}

// Modern translucent blue AR chevron pointing the way: straight up = ahead.
function drawArrow(context, x, y, size, angle) {
    context.save();
    context.translate(x, y);
    context.rotate(toRadians(angle));

    // Subtle AR compass halo ring around the arrow.
    context.beginPath();
    context.arc(0, -size * 0.12, size * 0.96, 0, Math.PI * 2);
    context.lineWidth = Math.max(2, size * 0.045);
    context.strokeStyle = 'rgba(56, 189, 248, 0.28)';
    context.stroke();

    // Soft outer glow for legibility on bright or dark backgrounds.
    context.shadowColor = 'rgba(14, 165, 233, 0.75)';
    context.shadowBlur = size * 0.24;

    // Sleek swept navigation dart.
    context.beginPath();
    context.moveTo(0, -size * 1.05);
    context.lineTo(size * 0.64, size * 0.34);
    context.quadraticCurveTo(size * 0.24, size * 0.12, 0, size * 0.05);
    context.quadraticCurveTo(-size * 0.24, size * 0.12, -size * 0.64, size * 0.34);
    context.closePath();

    const grad = context.createLinearGradient(0, -size * 1.05, 0, size * 0.35);
    grad.addColorStop(0, '#7dd3fc');   // bright sky-cyan tip
    grad.addColorStop(0.45, '#0ea5e9'); // electric azure
    grad.addColorStop(1, '#1d4ed8');   // deep cobalt base

    context.lineJoin = 'round';
    context.lineWidth = size * 0.09;
    context.strokeStyle = 'rgba(8, 22, 48, 0.85)';
    context.stroke();
    context.fillStyle = grad;
    context.fill();

    // Crisp inner highlight along the top bevel.
    context.shadowBlur = 0;
    context.beginPath();
    context.moveTo(0, -size * 0.86);
    context.lineTo(size * 0.42, size * 0.08);
    context.lineTo(0, -size * 0.12);
    context.lineTo(-size * 0.42, size * 0.08);
    context.closePath();
    context.fillStyle = 'rgba(224, 242, 254, 0.28)';
    context.fill();

    context.restore();
}

function drawLabel(context, text, x, y, size) {
    context.font = `600 ${Math.round(size)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.lineJoin = 'round';
    context.lineWidth = size * 0.24;
    context.strokeStyle = 'rgba(6, 15, 32, 0.9)';
    context.strokeText(text, x, y);
    context.fillStyle = '#f0f9ff';
    context.fillText(text, x, y);
}

function headingName(heading) {
    if (heading === null) return 'Facing direction unavailable';
    const directions = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    return `Facing ${directions[Math.round(heading / 45) % directions.length]} (${Math.round(heading)}°)`;
}

function shorten(text, length) {
    return text.length > length ? text.slice(0, length - 1).trimEnd() + '…' : text;
}

// Which way the arrow points: the compass if there is one, otherwise the next
// turn once it is close.
function arrowAngle(arrow, heading) {
    if (heading !== null) return wrapDegrees(arrow.bearing - heading);
    return arrow.turnDistance <= WARN_BEFORE_TURN_M ? arrow.turnAngle : 0;
}

let lastNavigationBeep = -Infinity;

function drawNavigation() {
    requestAnimationFrame(drawNavigation);
    if (!navigationCtx) return;

    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) return;
    if (navigationLayer.width !== width || navigationLayer.height !== height) {
        navigationLayer.width = width;
        navigationLayer.height = height;
    }
    navigationCtx.clearRect(0, 0, width, height);

    const arrow = navigation?.guide.state.last;
    if (!navigation || !arrow) return;

    const heading = currentHeading();
    const angle = arrowAngle(arrow, heading);
    const unit = Math.min(width, height);
    drawArrow(navigationCtx, width / 2, height * 0.66, unit * 0.16, angle);

    const line1 = arrow.nextInstruction
        ? `${shortDistance(arrow.turnDistance)}: ${shorten(arrow.nextInstruction, 38)}`
        : `${arrow.destination} ahead`;
    const line2 = `${shortDistance(arrow.remaining)} to ${shorten(arrow.destination, 28)}` +
        (heading === null ? ' (no compass)' : '');
    drawLabel(navigationCtx, line1, width / 2, height * 0.87, unit * 0.055);
    drawLabel(navigationCtx, line2, width / 2, height * 0.94, unit * 0.04);
    drawLabel(navigationCtx, headingName(currentCompassHeading()), width / 2, height * 0.80, unit * 0.042);

    // A beep from the side the path is on, when facing away from it.
    const now = performance.now();
    if (heading !== null && Math.abs(angle) > FACING_CUE_ANGLE && !voiceBusy && now - lastNavigationBeep > 1500) {
        lastNavigationBeep = now;
        playBeep(Math.max(-1, Math.min(1, angle / 90)));
    }
}

if (navigationCtx) {
    mapsApiKey(); // Takes a key out of the address straight away.
    startCompass();
    requestAnimationFrame(drawNavigation);
}
