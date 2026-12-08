# Vision Aid Glasses

A web app that helps people find things. Put a phone in a VR headset and it shows
the camera view to both eyes, with boxes around the objects it detects. Ask for
something, like "find my bottle", and it guides you there with sound:

- It says **"Found bottle, on your left"** when the object comes into view.
- It then beeps from the object's direction (use headphones to hear this). The
  beeps get **faster** as the object gets closer to the centre of your view.

It can also walk you somewhere: say **"take me to the nearest grocery store"** or
**"take me to LoveQuay"**, and it finds the place and a walking route with Google
Maps. A yellow arrow on the camera view points the way, and each turn is read out
before you reach it. See [Navigation](#navigation).

Object detection (YOLO11n) runs in the browser, so the camera video never leaves
the device. Voice commands do use online services: see [Voice commands](#voice-commands).

## Running it on a computer

You need Python 3.10 or newer.

```
pip install -r requirements.txt
python server.py
```

Then open http://localhost:8000. You don't need a separate web server for the page.

You need an internet connection, because the page downloads ONNX Runtime. The
first time the server starts, it also downloads its speech models (about 200 MB,
see [Speech on the server](#speech-on-the-server)).

### Optional extras

- **Gemini**, for requests that don't simply name an object. Set `GOOGLE_API_KEY`
  before you start the server, and never commit the key:
  - PowerShell: `$env:GOOGLE_API_KEY = "your-key"`
  - macOS/Linux: `export GOOGLE_API_KEY="your-key"`

  To use a different Gemini model, set `GEMINI_MODEL`.
- **The computer's microphone**, for browsers without speech recognition, such as
  Firefox: `pip install "SpeechRecognition[audio]"`

## Running it on a phone

Browsers only allow camera access on `https://` pages or on `localhost`, so
opening `http://<your computer's IP address>:8000` won't work. Instead, use either:

- **GitHub Pages:** open the site on the phone. Pages can't run `server.py`, so
  voice commands only understand object names there, not Gemini requests.
- **An Android phone connected by USB:** turn on USB debugging, run
  `adb reverse tcp:8000 tcp:8000`, and open http://localhost:8000 on the phone.

Tap **Start Camera**, then **Fullscreen VR**, and put the phone in the headset.
In this mode, **tapping anywhere on the camera view starts Voice Find**, so a
headset button that taps the screen works too. Leave fullscreen to bring the
controls back to full brightness.

## Running it on a Meta Quest 3 or 3S

On a Quest, the app has an immersive view. You see the room through the headset,
each object it finds is outlined and labelled where it really is, and the beeps
come from the object's direction in 3D. When the object you asked for is out of
view, a yellow arrow points to where it was last seen.

### Setting it up

1. Turn on developer mode for the headset in the Meta Horizon phone app.
2. Connect the headset to the computer with a USB cable, and allow USB debugging
   in the headset.
3. Run `python server.py` on the computer, then
   `adb reverse tcp:8000 tcp:8000`. `adb` comes with
   [Android's platform tools](https://developer.android.com/tools/releases/platform-tools).
   If the USB connection drops, run the `adb reverse` command again.
4. Let the browser use the headset's cameras: in the headset's settings, allow
   the **Headset cameras** permission for **Browser**, or run
   `adb shell pm grant com.oculus.browser horizonos.permission.HEADSET_CAMERA`.
   Without this, the browser only gets the camera that films your avatar.
5. Open http://localhost:8000 in the Quest browser and tap **Enter Immersive**.
   The first time, it asks to use the microphone, then you tap it again.

### Using it

Point at a button with a controller and pull the trigger, or point with your hand
and pinch.

| Button | What it does |
| --- | --- |
| Voice Find (or **A** / **X** on the controllers) | Ask for an object |
| Keyboard (or **B** / **Y**) | Type instead. The green buttons above the keys are places and objects the app can find |
| Stop | Stop navigating, or stop looking for an object |
| Exit | Back to the browser |

The menu follows you if you turn away from it. While navigating, a panel at the
top of the view shows an arrow along the route and the next turn.

### What's different on a Quest

- **Speech:** the Quest browser has no speech recognition or text to speech, so
  `server.py` does both (see [Speech on the server](#speech-on-the-server)).
  That means voice commands and spoken replies need the computer. On GitHub
  Pages, you can still type.
- **Where the boxes go:** the camera can't tell how far away an object is, so
  the boxes are drawn 1.5 m away, in the right direction. The camera's position
  in the headset is from a Quest 3S. See `CAMERA` in `immersive.js`.
- **Navigation:** a Quest has no GPS or compass, and usually can't tell where it
  is (on a phone's hotspot it gets no location at all). So the app asks
  **"Where are you starting from?"**: say "I'm at Union Station" (or any place),
  and it carries on. In the immersive view, the headset's own tracking then
  follows you: it measures every step and turn. Once you've walked a few metres
  along the first instruction ("Head south on ..."), it knows which way you're
  facing. If the headset does get location fixes, they correct both. The
  tracking drifts over long walks, and Meta doesn't support using a Quest
  outdoors, so treat this as a demo.

## Speech on the server

Browsers without speech, like the Quest's, record the microphone and send the
recording to `server.py`. It turns the recording into text with
[faster-whisper](https://github.com/SYSTRAN/faster-whisper), and makes spoken
replies with [Piper](https://github.com/OHF-Voice/piper1-gpl). Both run on the
computer, so no audio is sent anywhere else.

The models download the first time the server starts: about 140 MB for Whisper
and 60 MB for the Piper voice, which goes in `speech_models/`. To use others, set
`WHISPER_MODEL` (default `base.en`) or `PIPER_VOICE` (default
`en_US-lessac-medium`) before starting the server.

## Voice commands

| Say | What happens |
| --- | --- |
| "Find my phone", "Where's the remote?" | Looks for that object. No server or API key is needed. |
| "The thing I drink coffee from" | Asks Gemini, which needs `server.py` and an API key. |
| "Show everything", "Stop" | Goes back to showing every object. |
| "Take me to the nearest grocery store", "Where's the nearest pharmacy?" | Walks you to the nearest one. |
| "Find LoveQuay", "Take me to LoveQuay", "Navigate to the CN Tower" | Walks you to a place by name. |
| "I'm at Union Station" | Where you're starting from, for devices that can't tell (like a Quest). |
| "How far is it?", "What's next?" (while walking) | Says how far there is to go and the next turn. |
| "Stop navigation", "Stop" (while walking) | Stops the directions. |

You can also type any of these: tap **Type**, or **Keyboard** in the immersive view.

If it can't look for something, it says so and keeps looking for the previous object.

Depending on the browser, speech recognition may send your voice to an online
service. The computer's microphone option sends it to Google. Gemini only gets the
text of requests that don't simply name an object.

The current model knows the 80 objects listed in `model.json`. It **can't** find
keys, wallets, earbuds, glasses or ID cards yet. That needs a custom-trained model.

## Navigation

Ask to go somewhere, and the app:

1. Finds the place: the nearest one of a kind ("the nearest grocery store", "a
   pharmacy", "the bus stop") or a place by its name ("the CN Tower").
2. Gets a walking route and says where it is going, how far, and the first step.
3. While you walk, follows the phone's GPS and compass (or, on a Quest, the
   headset's own tracking):
   - A **yellow arrow** on the camera view, in both eyes, points along the route.
   - Each turn is read out about 30 metres before it ("In 30 metres, turn right
     onto Queen Street West") and again when you reach it.
   - If you face away from the route, it says **"The path is on your left"** (or
     right, or behind you) and beeps from that side.
   - If you leave the route, it finds a new one. At the end it says **"You have
     arrived"**.

It knows the kinds of places in `PLACE_CATEGORIES` in `navigation.js`: grocery
stores, pharmacies, coffee shops, washrooms, subway stations, bus stops, banks,
hospitals, parks, libraries and more. Places that speech recognition often gets
wrong, such as **LoveQuay** (heard as "love key"), are in `KNOWN_PLACES`, with
where they are, so they don't need a search. LoveQuay is a pier with deep water at
its edges, so the app also says to go there with a sighted guide.

### Maps: OpenStreetMap or Google

Without a Google Maps key, the app uses OpenStreetMap's free services, which
need no account:

- [Nominatim](https://nominatim.org/) finds places by name,
- [Overpass](https://overpass-api.de/) finds the nearest of a kind
  (`osm` in `PLACE_CATEGORIES`),
- the [FOSSGIS walking router](https://routing.openstreetmap.de/) finds routes.

They ask for light use only (about one request a second), which is plenty for
walking directions. With a Google Maps key, Google's Places and Routes APIs are
used instead; they know more shops by name.

### Setting up a Google Maps key (optional)

A Gemini API key won't work here: Google only accepts it for Gemini.

1. In the [Google Cloud console](https://console.cloud.google.com/), create a
   project with billing, and enable **Places API (New)** and **Routes API**.
2. Create an API key and restrict it:
   - **Application restrictions:** Websites. Add the GitHub Pages address
     (`https://prisca100.github.io/*`) and `http://localhost:8000/*`.
   - **API restrictions:** only Places API (New) and Routes API.
   - Set a daily quota, as each trip makes a few requests.
3. Give the app the key in one of two ways:
   - **For testing**, open the page once with the key at the end of the
     address: `https://prisca100.github.io/Vision-Aid-Glasses/#mapsKey=YOUR_KEY`.
     The phone keeps it, and the app takes it out of the address straight away.
     `#mapsKey=` with nothing after it forgets it again.
   - **For everyone**, put it in `mapsConfig.js`. Everyone can read that file,
     so only commit a key restricted as above.

The phone must allow location access. The arrow uses the compass in Chrome on
Android. Without a compass, it follows the direction you are walking in, and
before a turn it points the way of the turn.

Navigation sends your location and the place you asked for to OpenStreetMap's
servers, or to Google with a key.

## Using your own model

```
pip install ultralytics
python export_module.py path/to/best.pt
```

This creates the `.onnx` file and updates `model.json`. The page and the server
both read `model.json`, so you don't need to edit any class lists. Commit both
files. If they don't match, the app shows an error instead of giving objects the
wrong names.

You may also want to add other names for your objects to `ALIASES` in
`voiceControls.js`. Remove any aliases for classes the new model doesn't have, or
the tests will fail.

The app needs the standard YOLO11 output. Models exported with `end2end` or
`nms=True` won't work.

## Files

| File | What it does |
| --- | --- |
| `index.html` | The main page |
| `index_copy.html` | Another design for the page, which uses the same scripts |
| `script.js` | Camera, object detection, beeps and speech |
| `voiceControls.js` | Voice and typed commands, and the "Hey Elvis" wake word |
| `screenControls.js` | Right-eye view, fullscreen, tap to talk and the typing box |
| `navigation.js` | Navigation: places, routes, the arrow and spoken directions |
| `mapsConfig.js` | The Google Maps key for navigation, if you have one |
| `immersive.js` | The immersive view for headsets like the Quest |
| `server.py` | Serves the app and its voice commands |
| `speech.py` | Speech to text and text to speech for browsers without them |
| `language_control.py` | Gemini and the computer's microphone |
| `export_module.py` | Exports a model and writes `model.json` |

If the page needs a new file, add it to `PUBLIC_FILES` in `server.py`.

## Tests

```
pip install pytest
python -m pytest
node --test tests/voiceControls.test.js tests/navigation.test.js
```

The tests don't need a camera, microphone or API key.

`tests/navigation_page_check.py` runs the whole page in Chrome with stand-ins for
Google Maps, OpenStreetMap, the GPS, the compass and speech, and walks a made-up route. It needs
Playwright (`pip install playwright`, then `playwright install chromium`):

```
python tests/navigation_page_check.py
```

## Safety

This is a prototype for finding objects. It can miss or misidentify things, so
don't rely on it for walking around, crossing roads or avoiding obstacles.

Navigation only knows the route. It doesn't see traffic, crossings, kerbs,
stairs, water or obstacles, and phone GPS can be 5 to 20 metres off, more among
tall buildings. Use it alongside a cane, a guide dog or a sighted guide, never
instead of them.
