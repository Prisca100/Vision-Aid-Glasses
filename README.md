# Vision Aid Glasses

A web app that helps people find things. Put a phone in a VR headset and it shows
the camera view to both eyes, with boxes around the objects it detects. Ask for
something, like "find my bottle", and it guides you there with sound:

- It says **"Found bottle, on your left"** when the object comes into view.
- It then beeps from the object's direction (use headphones to hear this). The
  beeps get **faster** as the object gets closer to the centre of your view.

Object detection (YOLO11n) runs in the browser, so the camera video never leaves
the device. Voice commands do use online services: see [Voice commands](#voice-commands).

For copy-ready instructions to launch the web app and iPhone app, see
[launchreadme.md](launchreadme.md).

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

Before placing the phone in the headset, choose any local music and tap
**Start Camera**. In browsers that support speech recognition, Voice Find then
listens for **"Hey Elvis"** (or **"Hey Pelvis"**) automatically. Say an object
name after the wake phrase, or say both together, such as **"Hey Elvis, find my
phone."** Tap **Fullscreen VR** before inserting the phone; the controls and
audio setup panel disappear in fullscreen.

If automatic wake-word recognition isn't supported by the browser, a manual
Voice Find button is shown instead. Speech recognition requires microphone
permission and may use the browser's online speech service. Allow microphone
access for the site; if it is blocked, allow it in browser settings and restart
the camera. Voice Find keeps listening through silent recognition restarts and
retries temporary speech-service connection errors. After the wake phrase, it
allows up to 45 seconds for an object command.

## Voice commands

| Say | What happens |
| --- | --- |
| "Hey Elvis, find my phone", "Hey Pelvis, remote" | Looks for that object and shows boxes only for that class. Common object names need no server or API key. |
| "Hey Elvis" then "The thing I drink coffee from" | Asks Gemini, which needs `server.py` and an API key. |
| "Hey Elvis, stop" | Clears the target; boxes are hidden until another object is requested. |

If it can't look for something, it says so and keeps looking for the previous object.

Depending on the browser, speech recognition may send your voice to an online
service. The computer's microphone option sends it to Google. Gemini only gets the
text of requests that don't simply name an object.

The current model knows the 80 objects listed in `model.json`. The bundled YOLO11n
weights are still the pretrained COCO model, but are now exported at 480x480
instead of 320x320 to retain more detail for smaller objects. Both browser pages
use the same duplicated side-by-side camera layout and show colored detection
outlines only for the class selected with Voice Find. The stable, center-view
readout indicates when an object is detected, without claiming which object it is.
The model can still misclassify objects; better detection of project-specific
items such as keys, wallets, earbuds, glasses or ID cards requires labeled
training data and a custom-trained model.

## Walk audio and rough visual distance

Both browser layouts let you choose an audio file stored on the device. Music
volume is reduced when the detector sees a supported object near the centre of
the camera view, and restored when it no longer sees one. The app can show a
size-based distance estimate on screen without speaking a guessed object category.
Proximity warnings require a higher-confidence detection to remain in a similar
location for three consecutive frames; object boxes can still include model
misclassifications. The pretrained COCO model has no "wall" class, so it can
detect a wall-like image region as an object. Higher image resolution and
stability filtering do not replace training and testing on your own scenes.
Automatic proximity distance alerts are visual only; spoken class guidance is
limited to an object the user explicitly selected with Voice Find.

At an estimated distance of 2 metres or less, music drops to at most 2% of the
selected level (and can reach 1% at very close range). It remains at or below
10% through 4 metres, then fades back to the selected level by 5 metres. In the
browser, this threshold still uses the rough camera estimate described below.
When the estimate reaches 2 metres or less, both browser layouts display a
high-contrast close-range banner directly over the camera image. In headset
fullscreen, the settings dock dims while the detection outlines and close-range
warning remain in each eye's camera view.

These are **rough visual estimates**, based on typical object heights and an
assumed camera field of view. They are not measured distances and can be
substantially wrong for objects with unusual sizes, camera angles, or framing.
The app has no depth sensor, does not know whether an object is in the walking
path, and must not be used to avoid obstacles or navigate. Use a trained mobility
aid and appropriate supervision during any demonstration.

For a demo, run the app on `localhost`, choose an audio file from the device,
start playing the track, then start the camera. A center-view detection lowers the music;
close-range status is shown visually without an automatic spoken warning. Use a
stationary, controlled setup rather than walking through an active space.

The website and iPhone now share the split camera layout, wake-word Voice Find,
and target-only detection boxes. Their other features differ by platform: the
website estimates distance from apparent object size and plays a selected local
audio file; a supported iPhone measures camera-to-surface distance with LiDAR
and can duck Spotify playback.

## Native depth-camera prototypes

The native projects use real depth frames when supported:

- **iOS:** `ios/` uses ARKit `sceneDepth` for camera-to-surface distance and runs
  the bundled YOLO11n Core ML model for object labels. It requires a LiDAR iPhone
  and a full Xcode installation. Install XcodeGen (`brew install xcodegen`),
  then run:

  ```
  cd ios
  xcodegen generate
  open VisionAidDepth.xcodeproj
  ```

  Connect the iPhone 16 Pro by USB, unlock it, select it as the run destination,
  choose your Apple Development team under **Signing & Capabilities**, accept
  the Developer Mode prompt on the phone if asked, then press Run. Simulator
  cameras do not provide LiDAR depth. The camera view is duplicated side by
  side for a headset; it is not true stereoscopic depth. Compact surface-distance
  indicators stay at the top of each eye. Confident object detections are shown
  with class-specific outline colors, without class labels or confidence values.
  Voice Find listens for "Hey Elvis" (or "Hey Pelvis") while the camera screen is
  open. Then say an object name such as "find my phone"; only boxes for that
  requested class are shown. It works for classes supported by the bundled COCO
  model, not descriptive requests such as "the thing I drink from." Say "Hey
  Elvis, stop" to clear the target. Voice Find requires microphone and Speech
  Recognition permission; iOS may use Apple speech services when on-device
  recognition is unavailable. It stops listening when you leave the camera
  screen. Spotify setup is on the launch screen before **Start Camera**; there
  is no music button over the camera view.
  Music volume can be ducked through Spotify, which requires a Spotify Premium
  account and a Spotify developer app. To configure it, create a Spotify app in
  the Spotify Developer Dashboard, then under **Edit Settings** add bundle ID
  `org.visionaid.depth` and redirect URI `visionaid-depth-login://callback`.
  Enter the app's Client ID on the launch screen and sign in with Spotify. The
  app uses Authorization Code with PKCE and does not need a Client Secret.
- **Android:** `android/` uses the ARCore Depth API. Open the `android/` folder in
  Android Studio, allow Gradle sync, then run the `app` configuration on a
  device listed as supporting the ARCore Depth API. Some supported Android
  devices estimate depth from camera motion; ARCore depth does not mean the phone
  has LiDAR.

The native iOS app lowers active Spotify playback only when stable object
detection reports an object and LiDAR samples within that object's bounding box
indicate 2 metres or closer. It restores the prior volume when no qualifying
object is detected, the measured distance rises above 2 metres, playback pauses
or ends, or the camera screen closes. The Android prototype can duck music
selected in the app.
The iOS app runs YOLO11n with Core ML; Android currently provides ARCore depth
only and does not identify object classes. A COCO model can still confuse walls
with known objects, including refrigerators. These are prototypes for controlled
demonstrations, not mobility aids or safe navigation systems.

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
| `proximity.js` | Rough camera-only distance estimate and music ducking curve |
| `ios/VisionAidDepth/Resources/yolo11n.mlpackage` | On-device iOS object detector |
| `server.py` | Serves the app and its voice commands |
| `language_control.py` | Gemini and the computer's microphone |
| `export_module.py` | Exports a model and writes `model.json` |

If the page needs a new file, add it to `PUBLIC_FILES` in `server.py`.

## Tests

```
pip install pytest
python -m pytest
node --test tests/voiceControls.test.js
```

The tests don't need a camera, microphone or API key.

## Safety

This is a prototype for finding objects. It can miss or misidentify things, so
don't rely on it for walking around, crossing roads or avoiding obstacles.
