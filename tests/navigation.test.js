// Run with: node --test tests/navigation.test.js

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const { classes } = JSON.parse(read('model.json'));

// The app uses plain browser scripts, so run them with a stand-in page. The
// page has no navigation layer, so nothing is drawn and no sensors are used.
const page = vm.createContext({
    window: {},
    console,
    document: { getElementById: id => (id === 'mic' ? { textContent: 'Voice Find' } : null) }
});
vm.runInContext(read('voiceControls.js'), page);
vm.runInContext(read('navigation.js'), page);

const parse = text => page.parseNavigationRequest(text, classes);

// What a request comes out as, in a form that is easy to compare.
function summary(text) {
    const request = parse(text);
    if (!request) return null;
    if (request.kind === 'known') return `known:${request.place.name}`;
    if (request.kind === 'category') return `category:${request.category.spoken}`;
    return `search:${request.query}${request.nearest ? ' (nearest)' : ''}`;
}


test('understands requests to go somewhere', () => {
    const requests = {
        'Take me to the nearest grocery store': 'category:grocery store',
        'can you take me to a grocery store please': 'category:grocery store',
        'I need groceries': 'category:grocery store',
        'Where is the nearest pharmacy?': 'category:pharmacy',
        'find a pharmacy': 'category:pharmacy',
        'grocery store': 'category:grocery store',
        'nearest coffee shop': 'category:coffee shop',
        'I need to go to the bathroom': 'category:washroom',
        'how do I get to the nearest subway': 'category:subway station',
        'Take me to the bus stop': 'category:bus stop',
        'walk to the library': 'category:library',
        'Navigate to the CN Tower': 'search:cn tower',
        'directions to Union Station': 'search:union station',
        'Get me to Bahen Centre': 'search:bahen centre',
        'take me to the nearest Tim Hortons': 'search:tim hortons (nearest)',
        'Tim Hortons near me': 'search:tim hortons (nearest)',
        "Let's go to Kensington Market": 'search:kensington market'
    };
    for (const [text, expected] of Object.entries(requests)) {
        assert.strictEqual(summary(text), expected, text);
    }
});

test('only a request for directions starts them', () => {
    const asksForDirections = [
        'Take me to the nearest grocery store', 'directions to Union Station',
        'how do I get to the nearest subway', 'Find the direction to LoveQuay',
        'find the way to love key', 'get directions to the library', 'Which way to the bus stop?',
        'which way is LoveQuay', 'I need to go to the bathroom', 'navigate to love key',
        'show me the way to the nearest pharmacy'
    ];
    const onlyNamesAPlace = [
        'Find LoveQuay', 'Where is LoveQuay?', 'lovequay', 'I need groceries', 'find a pharmacy',
        'grocery store', 'Tim Hortons near me', 'Where is the nearest pharmacy?', 'coffee'
    ];
    for (const text of asksForDirections) assert.strictEqual(parse(text)?.explicit, true, text);
    for (const text of onlyNamesAPlace) assert.strictEqual(parse(text)?.explicit, false, text);
    // Objects are still left to object finding.
    assert.strictEqual(parse('which way is the bottle'), null);
    assert.strictEqual(parse('show me the way to my phone'), null);
});

test('knows LoveQuay, however speech recognition spells it', () => {
    const heard = [
        'Take me to LoveQuay', 'take me to love quay', 'take me to Love Key',
        'navigate to love keys', 'Where is LoveQuay?', 'lovequay', 'Love Kay',
        'directions to the LoveQuay pier', 'get me to LoveQuay Toronto'
    ];
    for (const text of heard) {
        assert.strictEqual(summary(text), 'known:LoveQuay', text);
    }
    // "Find LoveQuay" is a place, not an object to look for.
    assert.strictEqual(summary('Find LoveQuay.'), 'known:LoveQuay');
    assert.strictEqual(summary('find love key'), 'known:LoveQuay');
    const loveQuay = parse('take me to LoveQuay').place;
    assert.ok(Math.abs(loveQuay.location.lat - 43.6322) < 0.001);
    assert.ok(Math.abs(loveQuay.location.lng + 79.4004) < 0.001);
    assert.match(loveQuay.caution, /deep water/);
});

test('leaves objects to object finding', () => {
    const requests = [
        'find my phone', "Where's the remote?", 'take me to the bottle',
        'find the toilet', 'stop sign', 'bottles', 'find my car keys',
        'show everything', 'stop', '', null, undefined, 'the thing I drink coffee from'
    ];
    for (const text of requests) {
        assert.strictEqual(summary(text), null, String(text));
    }
    // ... unless the user asks for the nearest one: then it is a place.
    assert.strictEqual(summary('the nearest toilet'), 'category:washroom');
});

test('every category has Google place types, OpenStreetMap tags and unique names', () => {
    const categories = vm.runInContext('PLACE_CATEGORIES', page);
    const seen = new Set();
    for (const category of categories) {
        assert.ok(category.types.length > 0, category.spoken);
        for (const type of category.types) assert.match(type, /^[a-z]+(_[a-z]+)*$/);
        assert.ok(category.osm.length > 0, category.spoken);
        for (const tag of category.osm) assert.match(tag, /^[a-z]+=[a-z_]+$/);
        for (const name of category.names) {
            assert.ok(!seen.has(name), `${name} is in two categories`);
            seen.add(name);
            assert.strictEqual(summary(`take me to the nearest ${name}`), `category:${category.spoken}`, name);
        }
    }
});

test('decodes Google polylines', () => {
    // The example from Google's documentation of the format.
    const points = page.decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
    assert.strictEqual(
        JSON.stringify(points.map(p => [p.lat, p.lng])),
        JSON.stringify([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]])
    );
    assert.throws(() => page.decodePolyline('_p~iF~ps|U_'));
});

test('measures distances and directions', () => {
    const a = { lat: 43.66, lng: -79.40 };
    const north = { lat: 43.67, lng: -79.40 };
    const east = { lat: 43.66, lng: -79.39 };
    assert.ok(Math.abs(page.distanceMeters(a, north) - 1112) < 2);
    assert.ok(Math.abs(page.bearingDegrees(a, north) - 0) < 0.01);
    assert.ok(Math.abs(page.bearingDegrees(a, east) - 90) < 0.01);
    assert.strictEqual(page.wrapDegrees(350), -10);
    assert.strictEqual(page.wrapDegrees(-190), 170);
});

test('works out where the back camera faces, held any way up', () => {
    const near = (actual, expected) =>
        assert.ok(Math.abs(page.wrapDegrees(actual - expected)) < 0.01, `${actual} vs ${expected}`);
    // Upright, screen towards the user, camera north.
    near(page.cameraHeading(0, 90, 0), 0);
    // Turning the phone left (alpha up) turns the camera west.
    near(page.cameraHeading(90, 90, 0), 270);
    near(page.cameraHeading(30, 90, 0), 330);
    // Sideways, as in a headset.
    near(page.cameraHeading(0, 0, 90), 270);
    near(page.cameraHeading(90, 0, 90), 180);
    near(page.cameraHeading(0, 0, -90), 90);
    // Flat on a table, the camera looks at the floor: no heading.
    assert.strictEqual(page.cameraHeading(0, 0, 0), null);
});

test('reads distances out the way people say them', () => {
    assert.strictEqual(page.spokenDistance(4), '10 metres');
    assert.strictEqual(page.spokenDistance(27), '30 metres');
    assert.strictEqual(page.spokenDistance(640), '650 metres');
    assert.strictEqual(page.spokenDistance(1000), '1 kilometre');
    assert.strictEqual(page.spokenDistance(1460), '1.5 kilometres');
    assert.strictEqual(page.maneuverAngle('TURN_LEFT'), -90);
    assert.strictEqual(page.maneuverAngle('TURN_SLIGHT_RIGHT'), 45);
    assert.strictEqual(page.maneuverAngle('turn-sharp-left'), -135);
    assert.strictEqual(page.maneuverAngle('UTURN_RIGHT'), 180);
    assert.strictEqual(page.maneuverAngle('STRAIGHT'), 0);
    assert.strictEqual(page.maneuverAngle(undefined), 0);
});


// ---------- A walk along a made-up route ----------

function encodePolyline(points) {
    let lastLat = 0;
    let lastLng = 0;
    let out = '';
    const encode = (value) => {
        let v = value < 0 ? ~(value << 1) : value << 1;
        while (v >= 0x20) {
            out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
            v >>= 5;
        }
        out += String.fromCharCode(v + 63);
    };
    for (const { lat, lng } of points) {
        const la = Math.round(lat * 1e5);
        const ln = Math.round(lng * 1e5);
        encode(la - lastLat);
        encode(ln - lastLng);
        lastLat = la;
        lastLng = ln;
    }
    return out;
}

const START = { lat: 43.66, lng: -79.40 };
const M_LAT = 1 / 111195;                                    // degrees per metre north
const M_LNG = 1 / (111195 * Math.cos(START.lat * Math.PI / 180));
const at = (north, east) => ({ lat: START.lat + north * M_LAT, lng: START.lng + east * M_LNG });

// 100 m north, then 100 m east, as the Routes API sends it.
const API_ROUTE = {
    distanceMeters: 200,
    duration: '160s',
    legs: [{
        steps: [
            { navigationInstruction: { maneuver: 'DEPART', instructions: 'Head north on Test St' },
              polyline: { encodedPolyline: encodePolyline([at(0, 0), at(50, 0), at(100, 0)]) } },
            { navigationInstruction: { maneuver: 'TURN_RIGHT', instructions: 'Turn right onto Second Ave\nDestination will be on the left' },
              polyline: { encodedPolyline: encodePolyline([at(100, 0), at(100, 100)]) } }
        ]
    }]
};
const PLACE = { name: 'Test Grocer' };

test('turns a Routes API route into points and steps', () => {
    const route = page.buildRoute(API_ROUTE);
    assert.ok(Math.abs(route.length - 200) < 2, route.length);
    assert.strictEqual(route.steps.length, 2);
    assert.ok(Math.abs(route.steps[1].startAlong - 100) < 1);
    assert.strictEqual(route.steps[1].instruction, 'Turn right onto Second Ave. Destination will be on the left');
    assert.strictEqual(route.durationSeconds, 160);
    assert.strictEqual(page.buildRoute({ legs: [] }), null);

    const where = page.locateOnRoute(route, at(40, 3));
    assert.ok(Math.abs(where.along - 40) < 1 && Math.abs(where.distance - 3) < 0.5);
    const point = page.pointAlong(route, 150);
    assert.ok(page.distanceMeters(point, at(100, 50)) < 1);
});

test('guides a walk: the turn before it comes, at the turn, and arrival', () => {
    const guide = page.createGuide(page.buildRoute(API_ROUTE), PLACE);
    assert.strictEqual(
        guide.opening(),
        'Walking to Test Grocer, 200 metres, about 3 minutes. Head north on Test St.'
    );

    const said = [];
    let now = 0;
    let arrived = false;
    const walk = (north, east, heading) => {
        now += 4000;
        const result = guide.update({ position: at(north, east), accuracy: 5, heading, now });
        said.push(...result.say);
        if (result.cue) said.push(result.cue);
        assert.ok(!result.reroute);
        if (result.arrived) arrived = true;
        return result;
    };

    for (let north = 0; north <= 100; north += 5) {
        const result = walk(north, 0.5, 0);
        if (north === 20) {
            assert.ok(Math.abs(result.arrow.relative) < 5, 'the arrow points ahead');
            assert.ok(Math.abs(result.arrow.remaining - 180) < 2);
        }
    }
    for (let east = 5; east <= 100 && !arrived; east += 5) walk(100.5, east, 90);

    assert.strictEqual(JSON.stringify(said), JSON.stringify([
        'In 30 metres, turn right onto Second Ave. Destination will be on the left.',
        'Now turn right onto Second Ave. Destination will be on the left.',
        'You have arrived at Test Grocer.'
    ]));
    assert.ok(arrived);
    assert.match(guide.summary(), /arrived/);
});

test('says which way the path is when facing away from it', () => {
    const guide = page.createGuide(page.buildRoute(API_ROUTE), PLACE);
    let result = guide.update({ position: at(10, 0), heading: 180, now: 0 });
    assert.strictEqual(result.cue, 'The path is behind you.');
    assert.ok(Math.abs(Math.abs(result.arrow.relative) - 180) < 5);
    // Not again straight away.
    result = guide.update({ position: at(10, 0), heading: 180, now: 1000 });
    assert.strictEqual(result.cue, null);
    result = guide.update({ position: at(10, 0), heading: 90, now: 9000 });
    assert.strictEqual(result.cue, 'The path is on your left.');
    // Without a compass the arrow follows the next turn once it is close.
    result = guide.update({ position: at(80, 0), heading: null, now: 20000 });
    assert.strictEqual(result.arrow.relative, null);
    assert.strictEqual(page.arrowAngle(result.arrow, null), 90);
});

test('asks for a new route after leaving the route for a while', () => {
    const guide = page.createGuide(page.buildRoute(API_ROUTE), PLACE);
    guide.update({ position: at(20, 0), now: 0 });
    let result = guide.update({ position: at(20, -80), accuracy: 10, now: 1000 });
    assert.ok(result.arrow.offRoute && !result.reroute);
    result = guide.update({ position: at(20, -80), accuracy: 10, now: 8000 });
    assert.ok(result.reroute);
    // A poor GPS fix is not taken for leaving the route.
    result = guide.update({ position: at(20, -40), accuracy: 40, now: 9000 });
    assert.ok(!result.arrow.offRoute);
});

test('answers "how far?" while walking', () => {
    const guide = page.createGuide(page.buildRoute(API_ROUTE), PLACE);
    guide.update({ position: at(30, 0), now: 0 });
    assert.strictEqual(
        guide.summary(),
        '170 metres to Test Grocer. In 70 metres, turn right onto Second Ave. Destination will be on the left.'
    );
});



// ---------- OpenStreetMap, used without a Google Maps key ----------

page.AbortSignal = AbortSignal;
page.URLSearchParams = URLSearchParams;
page.performance = performance;
page.setInterval = setInterval;
page.clearInterval = clearInterval;
page.location = { hash: '', pathname: '/', search: '' };
page.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

// Answers the page's requests with made-up maps, and remembers the addresses.
let requested = [];
function fakeMaps(answers) {
    requested = [];
    page.fetch = async (url) => {
        requested.push(url);
        for (const [part, answer] of Object.entries(answers)) {
            if (url.includes(part)) {
                if (answer instanceof Error) throw answer;
                if (typeof answer === 'number') return { ok: false, status: answer, text: async () => '' };
                return { ok: true, json: async () => answer };
            }
        }
        throw new Error(`Unexpected request: ${url}`);
    };
}

// 100 m north, then 100 m east, as OSRM sends it.
const OSRM_ROUTE = {
    code: 'Ok',
    routes: [{
        duration: 150,
        legs: [{
            steps: [
                { name: 'Test St', maneuver: { type: 'depart', bearing_after: 0 },
                  geometry: encodePolyline([at(0, 0), at(50, 0), at(100, 0)]) },
                { name: 'Second Ave', maneuver: { type: 'turn', modifier: 'right' },
                  geometry: encodePolyline([at(100, 0), at(100, 100)]) },
                { name: '', maneuver: { type: 'arrive' }, geometry: encodePolyline([at(100, 100)]) }
            ]
        }]
    }]
};

test('finds a walking route with OpenStreetMap when there is no Google Maps key', async () => {
    fakeMaps({ 'routed-foot': OSRM_ROUTE });
    const route = await page.findWalkingRoute(START, { name: 'Test', location: at(100, 100) }, '');
    assert.match(requested[0], /^https:\/\/routing\.openstreetmap\.de\/routed-foot\/route\/v1\/foot\/-79\.4,43\.66;/);
    assert.ok(Math.abs(route.length - 200) < 2, route.length);
    assert.strictEqual(route.steps.map(step => step.instruction).join(' | '), 'Head north on Test St | Turn right onto Second Ave');
    assert.strictEqual(page.maneuverAngle(route.steps[1].maneuver), 90);
    assert.strictEqual(route.durationSeconds, 150);

    // The guide reads it out like a Google route.
    const guide = page.createGuide(route, PLACE);
    assert.match(guide.opening(), /^Walking to Test Grocer, 200 metres, about 3 minutes\. Head north on Test St\./);
    const result = guide.update({ position: at(75, 0), heading: null, now: 0 });
    assert.strictEqual(result.say.join(' | '), 'In 30 metres, turn right onto Second Ave.');

    fakeMaps({ 'routed-foot': { code: 'NoRoute', routes: [] } });
    assert.strictEqual(await page.findWalkingRoute(START, { location: at(1, 1) }, ''), null);
});

test("words OpenStreetMap's turns", () => {
    const say = (maneuver, name = 'Main St') => page.osmInstruction({ maneuver, name });
    assert.strictEqual(say({ type: 'depart', bearing_after: 230 }), 'Head southwest on Main St');
    assert.strictEqual(say({ type: 'turn', modifier: 'slight left' }), 'Bear left onto Main St');
    assert.strictEqual(say({ type: 'new name', modifier: 'straight' }), 'Continue straight onto Main St');
    assert.strictEqual(say({ type: 'roundabout', modifier: 'right', exit: 2 }), 'At the roundabout, take exit 2 onto Main St');
    assert.strictEqual(say({ type: 'turn', modifier: 'left' }, ''), 'Turn left');
    assert.strictEqual(page.maneuverAngle(page.osmManeuver({ modifier: 'sharp left' })), -135);
    assert.strictEqual(page.maneuverAngle(page.osmManeuver({ modifier: 'uturn' })), -180);
});

test('finds places with OpenStreetMap', async () => {
    const grocery = vm.runInContext('PLACE_CATEGORIES', page).find(c => c.spoken === 'grocery store');
    fakeMaps({
        'overpass-api.de': {
            elements: [
                { type: 'node', lat: at(500, 0).lat, lon: at(500, 0).lng, tags: { name: 'Far Grocer' } },
                { type: 'way', center: { lat: at(80, 0).lat, lon: at(80, 0).lng }, tags: { name: 'Near Grocer' } },
                { type: 'node', lat: at(300, 0).lat, lon: at(300, 0).lng, tags: {} }
            ]
        }
    });
    const nearest = await page.findPlace({ kind: 'category', category: grocery, nearest: true }, START, '');
    assert.strictEqual(nearest.name, 'Near Grocer, the nearest grocery store');
    assert.ok(page.distanceMeters(nearest.location, at(80, 0)) < 1);
    const query = decodeURIComponent(requested[0].split('data=')[1]);
    assert.match(query, /nwr\["shop"="supermarket"\]\(around:5000,43\.66,-79\.4\);/);

    fakeMaps({
        'nominatim.openstreetmap.org': [
            { name: 'Union Station', display_name: 'Union Station, Front Street West, Toronto', lat: '43.6453', lon: '-79.3806' }
        ]
    });
    const named = await page.findPlace({ kind: 'search', query: 'union station', nearest: false }, null, '');
    assert.strictEqual(named.name, 'Union Station');
    assert.strictEqual(named.location.lat, 43.6453);
    assert.match(requested[0], /q=union\+station/);
    assert.doesNotMatch(requested[0], /viewbox/);

    fakeMaps({ 'nominatim.openstreetmap.org': [] });
    assert.strictEqual(await page.findPlace({ kind: 'search', query: 'nowhere', nearest: false }, START, ''), null);
    assert.match(requested[0], /viewbox=/);

    fakeMaps({ 'nominatim.openstreetmap.org': 503 });
    await assert.rejects(page.findPlace({ kind: 'search', query: 'x' }, START, ''), /the map is not answering/);
    fakeMaps({ 'nominatim.openstreetmap.org': new TypeError('Failed to fetch') });
    await assert.rejects(page.findPlace({ kind: 'search', query: 'x' }, START, ''), /couldn't reach the map/);
});


// ---------- Headsets without GPS or a compass ----------

test('understands where the user says they are', () => {
    const start = text => page.parseStartRequest(text);
    assert.strictEqual(start("I'm at Union Station."), 'union station');
    assert.strictEqual(start('I am at the corner of King and Spadina'), 'corner of king and spadina');
    assert.strictEqual(start('okay, starting from LoveQuay'), 'lovequay');
    assert.strictEqual(start('my location is 100 Queen Street West'), '100 queen street west');
    for (const text of ["I'm here", "I'm looking for my phone", 'take me to LoveQuay', 'find my phone', '']) {
        assert.strictEqual(start(text), null, text);
    }
    assert.strictEqual(summary("I'm at Union Station"), null);
});

test('follows the user with the headset: direction from the first steps', () => {
    const tracker = page.createHeadsetTracker();
    tracker.onPose(0, 0, 0);
    assert.ok(tracker.begin(START, 10, 90)); // The route sets off east.
    assert.strictEqual(tracker.heading(), null);
    assert.ok(page.distanceMeters(tracker.position(), START) < 0.1);

    // Walking 3 m isn't enough to tell.
    tracker.onPose(0, -3, 0);
    assert.strictEqual(tracker.heading(), null);
    assert.strictEqual(tracker.directionFound(), false);

    // After 8 m "ahead" in the headset, ahead is east.
    tracker.onPose(0, -8, 0);
    assert.strictEqual(tracker.heading(), 90);
    assert.strictEqual(tracker.directionFound(), true);
    assert.strictEqual(tracker.directionFound(), false);
    assert.ok(page.distanceMeters(tracker.position(), at(0, 8)) < 0.1);

    // Turning left to face north, and walking 10 m that way.
    tracker.onPose(-10, -8, -90);
    assert.strictEqual(tracker.heading(), 0);
    assert.ok(page.distanceMeters(tracker.position(), at(10, 8)) < 0.1);
});

test('follows the user with the headset: no direction without a route, and from location fixes', () => {
    const tracker = page.createHeadsetTracker();
    tracker.onPose(0, 0, 0);
    tracker.begin(START, 30); // "I'm at ...", with nowhere to go yet.
    tracker.onPose(0, -10, 0);
    assert.strictEqual(tracker.heading(), null);
    const unsure = tracker.position();
    assert.ok(page.distanceMeters(unsure, START) < 0.1);
    assert.ok(Math.abs(unsure.accuracy - 40) < 0.1, unsure.accuracy);

    // Location fixes far enough apart show that "ahead" in the headset is west.
    const fixed = page.createHeadsetTracker();
    fixed.onPose(0, 0, 0);
    fixed.begin(START, 10);
    fixed.onPose(0, -15, 0);
    fixed.onFix(at(0, -15), 10);
    assert.strictEqual(fixed.heading(), null); // 15 m apart: not yet.
    fixed.onPose(0, -40, 0);
    fixed.onFix(at(0, -40), 10);
    assert.ok(Math.abs(fixed.heading() - 270) < 0.5, fixed.heading());
    assert.ok(page.distanceMeters(fixed.position(), at(0, -40)) < 1);
    assert.strictEqual(fixed.directionFound(), true);

    // The page uses the headset's direction over the compass.
    vm.runInContext('headsetTracking = createHeadsetTracker()', page);
    vm.runInContext('headsetTracking.onPose(0, 0, 0); headsetTracking.begin({ lat: 43.66, lng: -79.4 }, 10, 180); headsetTracking.onPose(0, -7, 20)', page);
    assert.strictEqual(page.currentHeading(), 200);
    vm.runInContext('headsetTracking = null', page);
});

test('offers directions to a place, asks where the user is, then leads them to LoveQuay', async () => {
    const said = [];
    page.speakAsync = async (text) => { said.push(text); };
    page.speak = (text) => { said.push(text); };
    page.showStatus = () => {};
    page.navigator = {}; // No location at all, like a Quest on a phone's hotspot.

    // Naming a place only offers directions. Anything but "yes" turns them down.
    assert.strictEqual(await page.handleNavigationCommand(['Find LoveQuay.']),
        'Do you want directions to LoveQuay? If so, say yes.');
    assert.strictEqual(await page.handleNavigationCommand(['No.']), 'Okay, no directions.');
    assert.strictEqual(await page.handleNavigationCommand(['Yes.']), null);
    assert.strictEqual(await page.handleNavigationCommand(['Where is the nearest pharmacy?']),
        'Do you want directions to the nearest pharmacy? If so, say yes.');
    assert.strictEqual(await page.handleNavigationCommand(['find my phone']), null);
    assert.strictEqual(await page.handleNavigationCommand(['yes']), null);
    assert.strictEqual(page.navigationActive(), false);
    assert.strictEqual(said.length, 0);

    // "Yes" right after the offer starts them.
    await page.handleNavigationCommand(['Find LoveQuay.']);
    const first = await page.handleNavigationCommand(['Yes, please.']);
    assert.match(first, /^I can't tell where you are\. Tell me where you're starting from/);
    assert.strictEqual(said.join(' | '), 'Finding LoveQuay.');

    const union = { lat: 43.6453, lng: -79.3806 };
    const loveQuay = parse('LoveQuay').place.location;
    fakeMaps({
        'nominatim.openstreetmap.org': [
            { name: 'Union Station', display_name: 'Union Station, Toronto', lat: String(union.lat), lon: String(union.lng) }
        ],
        'routed-foot': {
            code: 'Ok',
            routes: [{
                duration: 2700,
                legs: [{
                    steps: [
                        { name: 'Test Walk', maneuver: { type: 'depart', bearing_after: 225 },
                          geometry: encodePolyline([union, loveQuay]) },
                        { name: '', maneuver: { type: 'arrive' }, geometry: encodePolyline([loveQuay]) }
                    ]
                }]
            }]
        }
    });
    said.length = 0;
    try {
        const reply = await page.handleNavigationCommand(["I'm at Union Station"]);
        // Union Station is looked for near LoveQuay, where the user wants to go.
        assert.match(requested[0], /nominatim.*q=union\+station.*viewbox=/);
        assert.strictEqual(said.join(' | '), 'Okay, starting from Union Station. | Finding LoveQuay.');
        assert.match(reply, /^Walking to LoveQuay, 2\.2 kilometres, about 45 minutes\. Head southwest on Test Walk\. LoveQuay is a long pier/);
        assert.strictEqual(page.navigationActive(), true);
        assert.match(page.navigationStatus(), /^Going to LoveQuay/);

        assert.strictEqual(await page.handleNavigationCommand(['stop']), 'Navigation stopped.');
        assert.strictEqual(page.navigationActive(), false);
    } finally {
        vm.runInContext('stopNavigation(false)', page); // Its timer would keep the tests running.
    }
});
