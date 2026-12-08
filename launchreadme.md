# Launch Guide

## Web app

1. Install Python 3, then from the repository root install the server dependencies:

   ```sh
   python3 -m pip install -r requirements.txt
   ```

2. Start the local server:

   ```sh
   python3 server.py
   ```

3. Open [http://localhost:8000](http://localhost:8000) in a supported browser and allow camera and microphone access.

For phone browsers, use the deployed HTTPS site so camera and microphone access are permitted. The local server can be used from an Android phone connected over USB with `adb reverse tcp:8000 tcp:8000`; GitHub Pages does not run the Python server or server-side voice commands.

For descriptive voice requests (for example, "the thing I drink from"), set `GOOGLE_API_KEY` in the same terminal before starting the server:

```sh
export GOOGLE_API_KEY="your-key"
python3 server.py
```

Simple supported object names work without it. Keep the key private and out of source control.

## iPhone app

Requirements: macOS, Xcode, XcodeGen, and an iPhone with LiDAR for depth features.

1. Install XcodeGen if needed:

   ```sh
   brew install xcodegen
   ```

2. Generate and open the Xcode project:

   ```sh
   cd ios
   xcodegen generate
   open VisionAidDepth.xcodeproj
   ```

3. In Xcode, select the `VisionAidDepth` scheme, connect and select your iPhone, and choose a development team under **Signing & Capabilities** if prompted.
4. Press **Run**. On the iPhone, approve camera, microphone, and speech-recognition permissions.
5. Spotify playback control is optional. Configure a Spotify developer app and its client ID in the app's setup screen to use it.
