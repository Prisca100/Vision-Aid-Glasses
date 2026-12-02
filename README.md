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

```
pip install -r requirements.txt
python server.py
```

Then open http://localhost:8000. You don't need a separate web server for the page.

You need an internet connection, because the page downloads ONNX Runtime.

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

## Voice commands

| Say | What happens |
| --- | --- |
| "Find my phone", "Where's the remote?" | Looks for that object. No server or API key is needed. |
| "The thing I drink coffee from" | Asks Gemini, which needs `server.py` and an API key. |
| "Show everything", "Stop" | Goes back to showing every object. |
| "Take me to the nearest grocery store", "Where's the nearest pharmacy?" | Walks you to the nearest one. Needs a Google Maps key. |
| "Take me to LoveQuay", "Navigate to the CN Tower" | Walks you to a place by name. |
| "How far is it?", "What's next?" (while walking) | Says how far there is to go and the next turn. |
| "Stop navigation", "Stop" (while walking) | Stops the directions. |

If it can't look for something, it says so and keeps looking for the previous object.

Depending on the browser, speech recognition may send your voice to an online
service. The computer's microphone option sends it to Google. Gemini only gets the
text of requests that don't simply name an object.

The current model knows the 80 objects listed in `model.json`. It **can't** find
keys, wallets, earbuds, glasses or ID cards yet. That needs a custom-trained model.

## Navigation

Ask to go somewhere, and the app:

1. Finds the place with the **Google Places API**: the nearest one of a kind
   ("the nearest grocery store", "a pharmacy", "the bus stop") or a place by its
   name ("the CN Tower").
2. Gets a walking route from the **Google Routes API** and says where it is going,
   how far, and the first step.
3. While you walk, follows the phone's GPS and compass:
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

### Setting up a Google Maps key

Navigation needs a Google Maps Platform key. Without one, the app says navigation
isn't set up, and everything else works as before.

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

Navigation sends your location and the place you asked for to Google.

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
| `voiceControls.js` | Voice commands |
| `screenControls.js` | Right-eye view, fullscreen and tap to talk |
| `navigation.js` | Navigation: places, routes, the arrow and spoken directions |
| `mapsConfig.js` | The Google Maps key for navigation |
| `server.py` | Serves the app and its voice commands |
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
Google Maps, the GPS, the compass and speech, and walks a made-up route. It needs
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
