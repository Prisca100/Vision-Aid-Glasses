# Vision Aid Glasses

A web app that helps people find things. Put a phone in a VR headset and it shows
the camera view to both eyes, with boxes around the objects it detects. Ask for
something, like "find my bottle", and it guides you there with sound:

- It says **"Found bottle, on your left"** when the object comes into view.
- It then beeps from the object's direction (use headphones to hear this). The
  beeps get **faster** as the object gets closer to the centre of your view.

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

If it can't look for something, it says so and keeps looking for the previous object.

Depending on the browser, speech recognition may send your voice to an online
service. The computer's microphone option sends it to Google. Gemini only gets the
text of requests that don't simply name an object.

The current model knows the 80 objects listed in `model.json`. The bundled YOLO11n
weights are still the pretrained COCO model, but are now exported at 480x480
instead of 320x320 to retain more detail for smaller objects. Both browser pages
show colored detection outlines without class names or confidence percentages.
The stable, center-view readout indicates when an object is detected, without
claiming which object it is.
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
start the camera, then play the track. A center-view detection lowers the music;
close-range status is shown visually without an automatic spoken warning. Use a
stationary, controlled setup rather than walking through an active space.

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
  Music controls and the safety note are in a sheet instead of covering the camera.
  Music volume can be ducked through Spotify, which requires a Spotify Premium
  account and a Spotify developer app. To configure it, create a Spotify app in
  the Spotify Developer Dashboard, then under **Edit Settings** add bundle ID
  `org.visionaid.depth` and redirect URI `visionaid-depth-login://callback`.
  Enter the app's Client ID in the music sheet and sign in with Spotify. The app
  uses Authorization Code with PKCE and does not need a Client Secret.
- **Android:** `android/` uses the ARCore Depth API. Open the `android/` folder in
  Android Studio, allow Gradle sync, then run the `app` configuration on a
  device listed as supporting the ARCore Depth API. Some supported Android
  devices estimate depth from camera motion; ARCore depth does not mean the phone
  has LiDAR.

The native iOS app can lower active Spotify playback to at most 2% at 2 metres
or closer, restoring the prior volume when playback pauses, ends, or the camera
screen closes. It uses ARKit camera-to-surface distance, not object detection, to
control the volume. The Android prototype can duck music selected in the app.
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
