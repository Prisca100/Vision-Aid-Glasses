"""Browser check of navigation: the whole page in Chrome, with stand-ins for Google Maps, OpenStreetMap, the GPS,
the compass, speech recognition and speech output. Nothing is sent to Google or OpenStreetMap, and no API key is
needed.

    pip install playwright && playwright install chromium
    python tests/navigation_page_check.py [FOLDER]      -> "PASS <n> checks", exit 0

The page is served from this folder at a made-up https address; ONNX Runtime still comes from the internet.
With FOLDER, screenshots of the arrow are saved there. The name doesn't start with "test_", so pytest leaves it out.
"""
import json
import mimetypes
import re
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SITE = "https://visionaid.test/"
SHOTS = Path(sys.argv[1]) if len(sys.argv) > 1 else None
START = (43.66, -79.40)
M_LAT = 1 / 111195


def at(north, east):
    import math
    return START[0] + north * M_LAT, START[1] + east / (111195 * math.cos(math.radians(START[0])))


def encode(points):
    out, last = [], (0, 0)
    for lat, lng in points:
        cur = (round(lat * 1e5), round(lng * 1e5))
        for value in (cur[0] - last[0], cur[1] - last[1]):
            v = ~(value << 1) if value < 0 else value << 1
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        last = cur
    return "".join(out)


# 100 m north, then 100 m east, as the Routes API sends it
ROUTE = {"routes": [{"distanceMeters": 200, "duration": "160s", "legs": [{"steps": [
    {"navigationInstruction": {"maneuver": "DEPART", "instructions": "Head north on Test St"},
     "polyline": {"encodedPolyline": encode([at(0, 0), at(100, 0)])}},
    {"navigationInstruction": {"maneuver": "TURN_RIGHT", "instructions": "Turn right onto Second Ave"},
     "polyline": {"encodedPolyline": encode([at(100, 0), at(100, 100)])}}]}]}]}
PLACES = {"places": [{"id": "ChIJfakeGrocer", "displayName": {"text": "Fake Grocer", "languageCode": "en"},
                      "formattedAddress": "1 Second Ave", "location": {"latitude": at(100, 100)[0],
                                                                         "longitude": at(100, 100)[1]}}]}

# The same route as OpenStreetMap's router (OSRM) sends it, and a pharmacy from Overpass
OSM_ROUTE = {"code": "Ok", "routes": [{"duration": 160, "legs": [{"steps": [
    {"name": "Test St", "maneuver": {"type": "depart", "bearing_after": 0}, "geometry": encode([at(0, 0), at(100, 0)])},
    {"name": "Second Ave", "maneuver": {"type": "turn", "modifier": "right"},
     "geometry": encode([at(100, 0), at(100, 100)])},
    {"name": "", "maneuver": {"type": "arrive"}, "geometry": encode([at(100, 100)])}]}]}]}
OSM_PHARMACY = {"elements": [{"type": "node", "lat": at(100, 100)[0], "lon": at(100, 100)[1],
                              "tags": {"amenity": "pharmacy", "name": "Fake Pharmacy"}}]}

# Speech recognition hears window.__heard; speech output is written down in window.__said.
STANDINS = """
window.__said = []; window.__heard = '';
class FakeRecognition {
  start() { setTimeout(() => {
    const result = [{ transcript: window.__heard }];
    this.onresult && this.onresult({ results: [result] });
    this.onend && this.onend();
  }, 150); }
  abort() {}
}
window.SpeechRecognition = FakeRecognition;
window.webkitSpeechRecognition = FakeRecognition;
Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
  speaking: false,
  speak(u) { window.__said.push(u.text); setTimeout(() => u.onend && u.onend(), 20); },
  cancel() {}
}});
// The compass: Chrome on Android sends deviceorientationabsolute many times a second.
window.__orientation = null;
setInterval(() => {
  if (!window.__orientation) return;
  const e = new Event('deviceorientationabsolute');
  Object.assign(e, window.__orientation);
  window.dispatchEvent(e);
}, 50);
"""

passed, failed = 0, []


def check(ok, what, detail=""):
    global passed
    print(("  ok    " if ok else "  FAIL  ") + what + ("" if ok else "   %s" % (detail,)))
    if ok:
        passed += 1
    else:
        failed.append(what)


def main():
    google = []
    osm = []
    deny_google = [False]

    def serve(route):
        url = route.request.url
        if url.startswith(SITE):
            name = url[len(SITE):].split("#")[0].split("?")[0] or "index.html"
            path = (ROOT / name).resolve()
            if ROOT not in path.parents or not path.is_file():
                return route.fulfill(status=404, body="")
            kind = "text/javascript" if name.endswith(".js") else mimetypes.guess_type(name)[0] or "application/octet-stream"
            body = path.read_bytes()
            if name == "mapsConfig.js":
                # The check sets its own key (#mapsKey=TEST-KEY), so a real key in the file is never used.
                body = re.sub(rb"GOOGLE_MAPS_API_KEY = '[^']*'", b"GOOGLE_MAPS_API_KEY = ''", body)
            return route.fulfill(status=200, body=body, headers={"Content-Type": kind})
        return route.continue_()

    def maps(route):
        request = route.request
        cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type,x-goog-api-key,x-goog-fieldmask",
                "Access-Control-Allow-Methods": "POST,OPTIONS"}
        if request.method == "OPTIONS":
            return route.fulfill(status=204, headers=cors)
        google.append({"url": request.url, "headers": request.headers, "body": json.loads(request.post_data or "{}")})
        if deny_google[0]:
            return route.fulfill(status=403, body=json.dumps({"error": {"status": "PERMISSION_DENIED"}}),
                                 headers={**cors, "Content-Type": "application/json"})
        reply = ROUTE if "routes.googleapis.com" in request.url else PLACES
        return route.fulfill(status=200, body=json.dumps(reply), headers={**cors, "Content-Type": "application/json"})

    def openstreetmap(route):
        url = route.request.url
        osm.append(url)
        if "nominatim.openstreetmap.org" in url:
            reply = [{"name": "Fake Pharmacy", "display_name": "Fake Pharmacy, Toronto",
                      "lat": str(at(100, 100)[0]), "lon": str(at(100, 100)[1])}]
        elif "overpass-api.de" in url:
            reply = OSM_PHARMACY
        else:
            reply = OSM_ROUTE
        return route.fulfill(status=200, body=json.dumps(reply),
                             headers={"Access-Control-Allow-Origin": "*", "Content-Type": "application/json"})

    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
                                          "--js-flags=--max-old-space-size=512"])
        context = browser.new_context(viewport={"width": 1280, "height": 640}, geolocation={"latitude": START[0], "longitude": START[1], "accuracy": 5},
                                      permissions=["geolocation", "camera"])
        errors = []
        context.route("https://visionaid.test/**", serve)
        context.route("https://places.googleapis.com/**", maps)
        context.route("https://routes.googleapis.com/**", maps)
        context.route("https://overpass-api.de/**", openstreetmap)
        context.route("https://routing.openstreetmap.de/**", openstreetmap)
        context.route("https://nominatim.openstreetmap.org/**", openstreetmap)
        context.add_init_script(STANDINS)
        page = context.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))

        def say_and_wait(words, expect, timeout=20000):
            page.evaluate("(w) => { window.__heard = w; window.__said.length = 0; }", words)
            page.click("#mic")
            try:
                page.wait_for_function("(e) => window.__said.some(s => s.includes(e))", arg=expect, timeout=timeout)
            except Exception:
                print("  (heard %r; the page said %r)" % (words, page.evaluate("window.__said")))
                raise
            page.wait_for_function("!voiceBusy", timeout=timeout)
            return list(page.evaluate("window.__said"))

        def heading(degrees):
            # upright phone: the camera faces 360 - alpha
            page.evaluate("(a) => { window.__orientation = { alpha: a, beta: 90, gamma: 0, absolute: true }; }", (360 - degrees) % 360)
            time.sleep(0.4)

        def blue_arrow(selector):
            """How much of the arrow's blue is on a canvas, and where its middle is from the arrow's centre
            (x right, y down, in pixels). The swept tip outweighs the wings, so the middle lies the way it points."""
            return page.evaluate("""(sel) => {
                const c = document.querySelector(sel); const w = c.width, h = c.height;
                if (!w || !h) return { n: 0, dx: 0, dy: 0 };
                const d = c.getContext('2d').getImageData(0, 0, w, h).data;
                let n = 0, sx = 0, sy = 0;
                for (let i = 0; i < d.length; i += 4) {
                  if (d[i+2] > 185 && d[i] < 160 && d[i+1] > 70 && d[i+3] > 180) {
                    const p = i / 4; n++; sx += p % w; sy += Math.floor(p / w);
                  }
                }
                return n ? { n, dx: sx / n - w / 2, dy: sy / n - h * 0.66 } : { n: 0, dx: 0, dy: 0 }; }""", selector)

        def walk(north, east, pause=0.35):
            lat, lng = at(north, east)
            context.set_geolocation({"latitude": lat, "longitude": lng, "accuracy": 5})
            time.sleep(pause)

        page.goto(SITE + "index.html#mapsKey=TEST-KEY")
        page.wait_for_function("CLASS_NAMES.length > 0", timeout=60000)
        check("mapsKey" not in page.url, "a key given in the address is taken out of it", page.url)
        page.click("#start-button")
        page.wait_for_function("video.videoWidth > 0", timeout=20000)
        heading(0)

        # 1. "the nearest grocery store"
        said = say_and_wait("take me to the nearest grocery store", "Walking to")
        check(said[:2] == ["Watchu looking for?", "Finding the nearest grocery store."], "it says what it is looking for", said[:2])
        check(said[-1].startswith("Walking to Fake Grocer, 200 metres, about 3 minutes. Head north on Test St.")
              and "stay alert for traffic" in said[-1], "then where it is going, how far, and the first step", said[-1])
        nearby = [g for g in google if g["url"].endswith("places:searchNearby")]
        routes = [g for g in google if "computeRoutes" in g["url"]]
        check(len(nearby) == 1 and nearby[0]["body"]["includedTypes"] == ["grocery_store", "supermarket"]
              and nearby[0]["body"]["rankPreference"] == "DISTANCE", "it asks Google Places for the nearest grocery store", nearby)
        check(nearby and abs(nearby[0]["body"]["locationRestriction"]["circle"]["center"]["latitude"] - START[0]) < 1e-6,
              "around where the user is")
        check(all(g["headers"].get("x-goog-api-key") == "TEST-KEY" and g["headers"].get("x-goog-fieldmask") for g in google),
              "with the key and a field mask on every request")
        check(len(routes) == 1 and routes[0]["body"]["travelMode"] == "WALK"
              and routes[0]["body"]["destination"] == {"placeId": "ChIJfakeGrocer"}, "then a walking route to it", routes)
        status = page.text_content("#status")
        check("Going to Fake Grocer" in status, "the status line says where it is going", status)

        # 2. The arrow, in both eyes
        time.sleep(0.5)
        arrow = blue_arrow("#nav-overlay")
        check(arrow["n"] > 500 and arrow["dy"] < -5 and abs(arrow["dx"]) < 3, "facing the route: the arrow points ahead", arrow)
        check(blue_arrow("#right-eye")["n"] > 500, "and the right eye shows it too")
        if SHOTS:
            page.screenshot(path=str(SHOTS / "nav_ahead.png"))
        page.evaluate("window.__said.length = 0")
        heading(90)
        time.sleep(1.5)
        arrow = blue_arrow("#nav-overlay")
        check(arrow["n"] > 500 and arrow["dx"] < -5 and abs(arrow["dy"]) < 3, "facing east, the arrow points left", arrow)
        check("The path is on your left." in page.evaluate("window.__said"), "and it says the path is on the left",
              page.evaluate("window.__said"))
        if SHOTS:
            page.screenshot(path=str(SHOTS / "nav_left.png"))
        heading(0)

        # 3. Walking the route
        page.evaluate("window.__said.length = 0")
        for north in range(5, 101, 5):
            walk(north, 0.5)
        heading(90)
        for east in range(5, 101, 5):
            walk(100.5, east)
            if not page.evaluate("navigationActive()"):
                break
        said = page.evaluate("window.__said")
        check("In 30 metres, turn right onto Second Ave." in said, "before the corner: in 30 metres, turn right", said)
        check("Now turn right onto Second Ave." in said, "at the corner: now turn right", said)
        check(said and said[-1] == "You have arrived at Fake Grocer.", "at the end: arrived", said)
        check(not page.evaluate("navigationActive()") and "Going to" not in page.text_content("#status"),
              "and navigation stops")
        time.sleep(0.3)
        check(blue_arrow("#nav-overlay")["n"] == 0, "and the arrow goes away")

        # 4. LoveQuay, heard as "love key": no search, the route goes to its place on the map
        walk(0, 0, 5.5)            # back to the start, after the 5 s a location may be reused for
        google.clear()
        said = say_and_wait("take me to love key", "Walking to")
        check(not any("places" in g["url"] for g in google), "LoveQuay needs no search")
        dest = google[-1]["body"]["destination"]["location"]["latLng"] if google else {}
        check(abs(dest.get("latitude", 0) - 43.6322002) < 1e-6 and abs(dest.get("longitude", 0) + 79.4004084) < 1e-6,
              "the route goes to LoveQuay on the map", dest)
        check("deep water" in said[-1] and "sighted guide" in said[-1], "with a warning about the water", said[-1])
        check("stay alert for traffic" not in said[-1], "the traffic reminder is only said once")
        said = say_and_wait("how far is it", "to LoveQuay")
        check(said[-1].startswith("200 metres to LoveQuay."), "'how far is it?' while navigating", said[-1])
        said = say_and_wait("stop navigation", "Navigation stopped")
        check(not page.evaluate("navigationActive()"), "'stop navigation' stops it")

        # 5. Objects still work, and a named place is searched for by name
        said = say_and_wait("find my phone", "Looking for")
        check(said[-1].startswith("Looking for cell phone."), "'find my phone' still looks for a phone", said[-1])
        google.clear()
        said = say_and_wait("navigate to the CN Tower", "Walking to")
        text = [g for g in google if g["url"].endswith("places:searchText")]
        check(text and text[0]["body"]["textQuery"] == "cn tower" and text[0]["body"]["rankPreference"] == "RELEVANCE",
              "'navigate to the CN Tower' searches Google Places by name", text)
        say_and_wait("stop", "Navigation stopped")

        # 6. Without a key, OpenStreetMap fallback still navigates in VR
        page.evaluate("localStorage.clear()")
        osm.clear()
        google.clear()
        said = say_and_wait("take me to the nearest pharmacy", "Walking to Fake Pharmacy")
        check("Walking to Fake Pharmacy" in said[-1] and len(osm) >= 2,
              "without a Google key, OpenStreetMap fallback navigates to Fake Pharmacy", said[-1])
        check(any("overpass-api.de" in url and "pharmacy" in url for url in osm) and not google,
              "it asks OpenStreetMap for the nearest pharmacy, not Google", osm)
        time.sleep(0.3)
        check(blue_arrow("#nav-overlay")["n"] > 500 and blue_arrow("#right-eye")["n"] > 500,
              "and shows the real-time arrow in both eyes")
        say_and_wait("stop", "Navigation stopped")

        # 7. When Google Maps denies the request (403), OpenStreetMap fallback takes over
        page.evaluate("localStorage.setItem('visionAid.googleMapsKey', 'BAD-KEY')")
        deny_google[0] = True
        osm.clear()
        said = say_and_wait("take me to the nearest pharmacy", "Walking to Fake Pharmacy")
        check("Walking to Fake Pharmacy" in said[-1] and len(osm) >= 2,
              "when Google Maps refuses (403), OpenStreetMap fallback navigates", said[-1])
        said = say_and_wait("can you cancel directions to Fake Pharmacy please", "Navigation stopped")
        check(not page.evaluate("navigationActive()"), "'cancel directions to <place>' stops navigation")
        said = say_and_wait("cancel directions", "No active directions")
        check("No active directions" in said[-1], "cancelling when idle explains there are no active directions", said[-1])

        check(not errors, "no script errors", errors[:3])
        context.close()
        browser.close()

    print("\n%s %d checks" % ("PASS" if not failed else "FAIL", passed + len(failed)))
    if failed:
        print("failed: " + "; ".join(failed))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
