// Camera, object detection and audio feedback.
// voiceControls.js and screenControls.js load after this file and use the
// variables and functions defined here.

const CONF_THRESHOLD = 0.5;
const IOU_THRESHOLD = 0.45;
const DETECTION_INTERVAL_MS = 100;
const MAX_ERRORS_IN_A_ROW = 5;
const OBSTACLE_ALERT_CONFIDENCE = 0.65;

// Beeps speed up as the target gets closer to the centre of the view.
const BEEP_INTERVAL_CENTRE_MS = 250;
const BEEP_INTERVAL_EDGE_MS = 900;

// How long the target must be out of view before "Found ..." is said again.
const LOST_AFTER_MS = 3000;

// Both come from model.json, which export_module.py writes with the model.
let CLASS_NAMES = [];
let SIZE = 320;

// Index into CLASS_NAMES, or -1 to show every object.
let CURRENT_TARGET_CLASS = -1;

// True while a voice command is in progress. Beeps and "Found ..." wait for it
// so that they don't talk over the user.
let voiceBusy = false;

const video = document.getElementById('video');
const canvas = document.getElementById('overlay');
const ctx = canvas.getContext('2d');
const status = document.getElementById('status');

const button = document.getElementById('start-button');
const START_LABEL = button.textContent.trim();

const inputCanvas = document.createElement('canvas');
const inputCtx = inputCanvas.getContext('2d', {
    willReadFrequently: true
});

let stream = null;
let session = null;
let modelError = null;
let obstacleDetectionStability = null;
let frontObjectStability = null;
let currentFrontDetection = null;
let currentObjectDistance = null;
let musicDuckFactor = 1;
let musicSource = null;
let musicGain = null;
let musicGraphFailed = false;

const music = document.getElementById('walk-music');
const musicFile = document.getElementById('music-file');
const musicVolume = document.getElementById('music-volume');
const detectedObjectStatus = document.getElementById('detected-object-status');
const proximityStatus = document.getElementById('proximity-status');
const proximityWarning = document.getElementById('proximity-warning');
let musicObjectUrl = null;
music.volume = Number(musicVolume.value);


// ---------- Status and buttons ----------

function showStatus() {
    if (modelError) {
        status.textContent = 'Error loading model: ' + modelError.message;
    } else if (!session) {
        status.textContent = stream
            ? 'Camera running, loading YOLO model...'
            : 'Loading YOLO model...';
    } else if (!stream) {
        status.textContent = 'Camera Not Started';
    } else if (CURRENT_TARGET_CLASS !== -1) {
        status.textContent = 'Looking for: ' + CLASS_NAMES[CURRENT_TARGET_CLASS];
    } else {
        status.textContent = 'Camera Running';
    }
}

// Changes a button's text without removing its icon, if it has one.
function setButtonLabel(btn, text) {
    const label = [...btn.childNodes].find(
        node => node.nodeType === Node.TEXT_NODE && node.textContent.trim()
    );

    if (label) {
        label.textContent = text;
    } else {
        btn.append(text);
    }
}


// ---------- Model ----------

async function loadModel() {
    showStatus();
    try {
        if (typeof ort === 'undefined') {
            throw new Error('ONNX Runtime did not load. Check your internet connection.');
        }

        const response = await fetch('./model.json');
        if (!response.ok) {
            throw new Error(`could not load model.json (${response.status})`);
        }
        const modelInfo = await response.json();

        SIZE = modelInfo.inputSize;
        CLASS_NAMES = modelInfo.classes;
        inputCanvas.width = SIZE;
        inputCanvas.height = SIZE;

        // Run the model in a worker. On the main thread, each detection would
        // freeze the right-eye view while the left eye kept moving.
        ort.env.wasm.proxy = true;

        const newSession = await ort.InferenceSession.create(
            './' + modelInfo.file,
            {
                executionProviders: ['wasm'],
            }
        );
        await checkModel(newSession);
        session = newSession;
    } catch (error) {
        console.error('Error loading model:', error);
        modelError = error;
    }

    showStatus();
    startDetection(); // In case the camera was started first.
}

// Runs the model once on a blank image. This catches a model that doesn't match
// model.json, which would otherwise give objects the wrong names. It also makes
// the first real detection faster.
async function checkModel(newSession) {
    const inputShape = newSession.inputMetadata[0]?.shape;
    if (
        !inputShape ||
        inputShape.length !== 4 ||
        inputShape[1] !== 3 ||
        inputShape[2] !== SIZE ||
        inputShape[3] !== SIZE
    ) {
        throw new Error(
            `the model input [${inputShape}] doesn't match ` +
            `${SIZE}x${SIZE} RGB images in model.json`
        );
    }

    const blank = new ort.Tensor(
        'float32', new Float32Array(3 * SIZE * SIZE), [1, 3, SIZE, SIZE]
    );
    const results = await newSession.run({ [newSession.inputNames[0]]: blank });
    const { dims } = results[newSession.outputNames[0]];

    // Expected output: [1, 4 box values + one score per class, boxes]
    if (dims.length !== 3 || dims[1] !== CLASS_NAMES.length + 4) {
        throw new Error(
            `the model output [${dims}] doesn't match the ` +
            `${CLASS_NAMES.length} classes in model.json`
        );
    }
}


// ---------- Camera ----------

button.onclick = async function () {
    unlockAudio();
    if (stream) {
        stopCamera();
    } else {
        await startCamera();
    }
};

async function startCamera() {
    button.disabled = true;
    try {
        if (!navigator.mediaDevices) {
            throw new Error('the page must be opened with https:// or on localhost');
        }

        // 4:3 fills more of each eye than 16:9. The browser's default of
        // 640x480 looks blurry in a headset.
        stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
                facingMode: 'environment',
                width: { ideal: 1280 },
                height: { ideal: 960 },
            }
        });

        // Without this, losing the camera would leave the last frame on screen
        // as if it were live.
        stream.getVideoTracks()[0].addEventListener('ended', () => {
            stopCamera();
            status.textContent = 'Camera disconnected';
            speak('The camera stopped.');
        });

        video.srcObject = stream;
        await video.play();

        resizeOverlay();
        setButtonLabel(button, 'Stop Camera');
        showStatus();
        keepScreenOn();
        startDetection();
    } catch (error) {
        console.error('Camera error:', error);
        stopCamera();
        status.textContent = error.name === 'NotAllowedError'
            ? 'Camera error: please allow camera access'
            : 'Camera error: ' + error.message;
    } finally {
        button.disabled = false;
    }
}

function stopCamera() {
    stopDetection();
    currentObjectDistance = null;
    musicDuckFactor = 1;
    setMusicOutputVolume(Number(musicVolume.value));
    proximityStatus.textContent = 'Start the camera to estimate nearby objects.';
    if (stream) {
        // Calling stop() ourselves does not fire the 'ended' event.
        stream.getTracks().forEach(track => track.stop());
        stream = null;
    }

    video.pause();
    video.srcObject = null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    allowScreenOff();

    setButtonLabel(button, START_LABEL);
    showStatus();
}

// The overlay must match the video's size or the boxes are drawn in the wrong
// place. The size changes when a phone is turned, as it is in headset mode.
function resizeOverlay() {
    if (
        canvas.width !== video.videoWidth ||
        canvas.height !== video.videoHeight
    ) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
    }
}
video.addEventListener('resize', resizeOverlay);


// ---------- Keeping the screen on ----------

// Nobody touches the screen of a phone in a headset, so it would turn off.
let wakeLock = null;

async function keepScreenOn() {
    if (!navigator.wakeLock || wakeLock) return;
    try {
        const lock = await navigator.wakeLock.request('screen');
        if (!stream || wakeLock) {
            lock.release();
            return;
        }
        wakeLock = lock;
        lock.addEventListener('release', () => {
            if (wakeLock === lock) wakeLock = null;
        });
    } catch (error) {
        console.warn('Could not keep the screen on:', error);
    }
}

function allowScreenOff() {
    if (wakeLock) wakeLock.release();
    wakeLock = null;
}

// Switching apps releases the wake lock and can pause the video.
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && stream) {
        keepScreenOn();
        video.play().catch(error => console.warn('Could not resume video:', error));
    }
});


// ---------- Detection ----------

// Changing this number tells the running loop to stop.
let detectionId = 0;
let lastLoop = Promise.resolve();

function startDetection() {
    if (!session || !stream) return;
    const id = ++detectionId;
    // Wait for the previous loop to end: the model can only run once at a time.
    lastLoop = lastLoop.then(() => detectionLoop(id));
}

function stopDetection() {
    detectionId++;
}

async function detectionLoop(id) {
    let errorsInARow = 0;

    while (id === detectionId) {
        const startedAt = performance.now();
        try {
            await detectObjects(id);
            errorsInARow = 0;
        } catch (error) {
            // One bad frame shouldn't end detection, but repeated errors should.
            console.error('Detection error:', error);
            errorsInARow++;
            if (errorsInARow >= MAX_ERRORS_IN_A_ROW && id === detectionId) {
                stopDetection();
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                status.textContent = 'Detection error: ' + error.message;
                speak('Object detection stopped. Please restart the camera.');
            }
        }

        // Always wait a little so the browser can update the interface.
        const elapsed = performance.now() - startedAt;
        await new Promise(resolve =>
            setTimeout(resolve, Math.max(10, DETECTION_INTERVAL_MS - elapsed))
        );
    }
}

async function detectObjects(id) {
    const frame = preprocessFrame();
    if (!frame) return;

    const results = await session.run({
        [session.inputNames[0]]: frame.tensor
    });

    // Drop the result if the camera was stopped or turned in the meantime.
    if (
        id !== detectionId ||
        frame.width !== video.videoWidth ||
        frame.height !== video.videoHeight
    ) {
        return;
    }

    let detections = processOutput(results[session.outputNames[0]], frame);
    updateDetectionSummary(detections);
    updateObstacleFeedback(detections, frame.height);
    if (CURRENT_TARGET_CLASS !== -1) {
        detections = detections.filter(
            d => d.classId === CURRENT_TARGET_CLASS
        );
        guideToTarget(detections);
    }
    drawDetections(detections);
}

function preprocessFrame() {
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) return null; // No video frame yet.

    const scale = Math.min(SIZE / width, SIZE / height);
    const w = Math.round(width * scale);
    const h = Math.round(height * scale);
    const padX = Math.floor((SIZE - w) / 2);
    const padY = Math.floor((SIZE - h) / 2);

    inputCtx.fillStyle = 'rgb(114, 114, 114)';
    inputCtx.fillRect(0, 0, SIZE, SIZE);
    inputCtx.drawImage(video, padX, padY, w, h);

    const pixels = inputCtx.getImageData(0, 0, SIZE, SIZE).data;
    const area = SIZE * SIZE;
    // This needs a new array each time: the worker takes ownership of it.
    const data = new Float32Array(3 * area);
    for (let i = 0; i < area; i++) {
        data[i] = pixels[i * 4] / 255;
        data[area + i] = pixels[i * 4 + 1] / 255;
        data[2 * area + i] = pixels[i * 4 + 2] / 255;
    }

    return {
        tensor: new ort.Tensor('float32', data, [1, 3, SIZE, SIZE]),
        width,
        height,
        scale,
        padX,
        padY
    };
}

function processOutput(output, { scale, padX, padY }) {
    const { data, dims } = output;
    const classCount = dims[1] - 4;
    const count = dims[2];
    const detections = [];

    for (let i = 0; i < count; i++) {
        let score = 0;
        let classId = 0;

        for (let c = 0; c < classCount; c++) {
            const confidence = data[(c + 4) * count + i];

            if (confidence > score) {
                score = confidence;
                classId = c;
            }
        }

        if (score < CONF_THRESHOLD) continue;

        const cx = data[i];
        const cy = data[count + i];
        const w = data[2 * count + i];
        const h = data[3 * count + i];

        detections.push({
            x: (cx - w / 2 - padX) / scale,
            y: (cy - h / 2 - padY) / scale,
            w: w / scale,
            h: h / scale,
            score,
            classId
        });
    }

    detections.sort((a, b) => b.score - a.score);

    return nonMaxSuppression(detections);
}

function calculateIoU(a, b) {
    const x1 = Math.max(a.x, b.x);
    const y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.w, b.x + b.w);
    const y2 = Math.min(a.y + a.h, b.y + b.h);

    const intersection =
        Math.max(0, x2 - x1) * Math.max(0, y2 - y1);

    const union =
        a.w * a.h + b.w * b.h - intersection;

    return union > 0 ? intersection / union : 0;
}

function nonMaxSuppression(detections) {
    const selected = [];

    for (const detection of detections) {
        if (selected.every(
            other => other.classId !== detection.classId ||
                    calculateIoU(other, detection) < IOU_THRESHOLD
        )) {
            selected.push(detection);
        }
    }

    return selected;
}

function getClassColor(classId) {
    const hue = (classId * 137.508) % 360;
    return `hsl(${hue}, 100%, 50%)`;
}

function drawDetections(detections) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // 15 px on a 640 px wide video, and the same thickness on screen at any
    // other camera resolution.
    ctx.lineWidth = Math.max(canvas.width, canvas.height) * 15 / 640;
    const fontSize = Math.max(16, Math.max(canvas.width, canvas.height) * 20 / 640);
    const labelHeight = fontSize * 1.5;
    ctx.font = `bold ${fontSize}px Arial`;

    for (const d of detections) {
        const color = getClassColor(d.classId);
        ctx.strokeStyle = color;
        ctx.strokeRect(d.x, d.y, d.w, d.h);

        const label = CLASS_NAMES[d.classId];
        const labelWidth = ctx.measureText(label).width + fontSize;
        const labelX = Math.max(0, Math.min(d.x, canvas.width - labelWidth));
        const labelY = Math.max(labelHeight, d.y);
        ctx.fillStyle = color;
        ctx.fillRect(labelX, labelY - labelHeight, labelWidth, labelHeight);
        ctx.fillStyle = '#000';
        ctx.fillText(label, labelX + fontSize / 2, labelY - fontSize / 4);
    }

    drawCameraHud(fontSize, labelHeight);
}

function drawCameraHud(fontSize, labelHeight) {
    ctx.save();
    ctx.font = `bold ${fontSize}px Arial`;
    ctx.textBaseline = 'middle';

    if (currentFrontDetection && frontObjectStability?.stable) {
        const label = `IN FRONT: ${CLASS_NAMES[currentFrontDetection.classId]}`;
        drawHudLabel(label, 0.08, fontSize, labelHeight, '#123d24');
    }

    if (!proximityWarning.hidden) {
        const distance = currentObjectDistance;
        const roundedDistance = Math.max(0.5, Math.round(distance * 2) / 2);
        const className = CLASS_NAMES[obstacleDetectionStability.classId];
        const label = `CLOSE: ${className}  ~${roundedDistance.toFixed(1)} m`;
        drawHudLabel(label, 0.2, fontSize, labelHeight, '#a71919');
    }

    ctx.restore();
}

function drawHudLabel(label, verticalPosition, fontSize, labelHeight, background) {
    const padding = fontSize * 0.65;
    const width = Math.min(
        canvas.width,
        ctx.measureText(label).width + padding * 2
    );
    const x = (canvas.width - width) / 2;
    const y = Math.max(labelHeight / 2, canvas.height * verticalPosition);
    const height = labelHeight * 1.5;

    ctx.fillStyle = background;
    ctx.fillRect(x, y - height / 2, width, height);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = Math.max(2, fontSize / 10);
    ctx.strokeRect(x, y - height / 2, width, height);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, x + padding, y);
}

function updateDetectionSummary(detections) {
    const frontDetections = detections
        .filter(detection =>
            detection.score >= OBSTACLE_ALERT_CONFIDENCE &&
            Math.abs(horizontalOffset(detection, canvas.width)) <= 0.7
        )
        .sort((a, b) => b.score - a.score);
    const bestDetection = frontDetections[0];
    currentFrontDetection = bestDetection ?? null;

    frontObjectStability = Proximity.updateDetectionStability(
        frontObjectStability,
        bestDetection,
        canvas.width
    );

    if (!bestDetection) {
        detectedObjectStatus.textContent = 'No clear object detected in front.';
    } else if (!frontObjectStability.stable) {
        detectedObjectStatus.textContent = 'Confirming object in front...';
    } else {
        detectedObjectStatus.textContent = `In front: ${CLASS_NAMES[bestDetection.classId]}`;
    }
}


// ---------- Guiding the user to the target ----------

let lastSeenAt = -Infinity;
let lastBeepAt = -Infinity;

function setTarget(classId) {
    CURRENT_TARGET_CLASS = classId;
    lastSeenAt = -Infinity;
    lastBeepAt = -Infinity;
    showStatus();
}

// Where a detection is across the view: -1 = left edge, 0 = centre, 1 = right edge.
function horizontalOffset(detection, frameWidth) {
    const centre = (detection.x + detection.w / 2) / frameWidth;
    return Math.min(1, Math.max(-1, centre * 2 - 1));
}

function describeDirection(offset) {
    if (offset < -1 / 3) return 'on your left';
    if (offset > 1 / 3) return 'on your right';
    return 'ahead of you';
}

function beepInterval(offset) {
    return BEEP_INTERVAL_CENTRE_MS +
        Math.abs(offset) * (BEEP_INTERVAL_EDGE_MS - BEEP_INTERVAL_CENTRE_MS);
}

function updateObstacleFeedback(detections, frameHeight) {
    const centreDetections = detections.filter(detection =>
        detection.score >= OBSTACLE_ALERT_CONFIDENCE &&
        Math.abs(horizontalOffset(detection, canvas.width)) <= 0.7
    );
    const closest = centreDetections
        .map(detection => ({
            detection,
            className: CLASS_NAMES[detection.classId],
            distance: Proximity.estimateDistance(
                detection,
                CLASS_NAMES[detection.classId],
                frameHeight
            )
        }))
        .filter(item => item.distance !== null)
        .sort((a, b) => a.distance - b.distance)[0];

    obstacleDetectionStability = Proximity.updateDetectionStability(
        obstacleDetectionStability,
        closest?.detection,
        canvas.width
    );

    currentObjectDistance = closest?.distance ?? null;
    const musicFactor = closest
        ? Proximity.musicLevelForDistance(currentObjectDistance)
        : centreDetections.length ? 0.65 : 1;
    musicDuckFactor = musicFactor;
    setMusicOutputVolume(Number(musicVolume.value) * musicDuckFactor);

    if (!closest) {
        proximityWarning.hidden = true;
        proximityWarning.textContent = '';
        proximityStatus.textContent = centreDetections.length
            ? 'Object detected; rough distance unavailable'
            : 'No object detected in the centre of view';
        return;
    }

    const roundedDistance = Math.max(0.5, Math.round(closest.distance * 2) / 2);
    const distanceLabel = `about ${roundedDistance.toFixed(1)} m`;
    const isClose =
        closest.distance <= Proximity.MUSIC_DUCK_DISTANCE_METRES &&
        obstacleDetectionStability.stable;
    proximityWarning.hidden = !isClose;
    proximityWarning.textContent = isClose
        ? `CLOSE: ${closest.className}, ${distanceLabel}.`
        : '';
    proximityStatus.textContent = isClose
        ? `Close object detected, ${distanceLabel} (rough estimate)`
        : `Object detected, ${distanceLabel} (rough estimate)`;

}

// Says "Found ..." when the target comes into view, then beeps from its
// direction, faster the closer it is to the centre.
function guideToTarget(detections) {
    if (detections.length === 0 || voiceBusy) return;

    // If there are several, guide the user to the most central one.
    const offset = detections
        .map(d => horizontalOffset(d, canvas.width))
        .reduce((a, b) => Math.abs(b) < Math.abs(a) ? b : a);
    const now = performance.now();

    if (now - lastSeenAt > LOST_AFTER_MS) {
        speak(`Found ${CLASS_NAMES[CURRENT_TARGET_CLASS]}, ${describeDirection(offset)}`);
    }
    lastSeenAt = now;

    if (now - lastBeepAt >= beepInterval(offset)) {
        lastBeepAt = now;
        playBeep(offset);
    }
}


// ---------- Sound ----------

// All beeps share one AudioContext. Browsers limit how many can be open.
let audioCtx = null;

function getAudioContext() {
    if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state !== 'running') {
        audioCtx.resume().catch(() => {});
    }
    return audioCtx;
}

// Browsers block sound until the user taps something, so the buttons call this.
function unlockAudio() {
    try {
        connectMusicAudio();
    } catch (error) {
        console.warn('Sound is not available:', error);
    }
}

function connectMusicAudio() {
    const audio = getAudioContext();
    if (!musicSource && !musicGraphFailed) {
        try {
            musicSource = audio.createMediaElementSource(music);
            musicGain = audio.createGain();
            musicSource.connect(musicGain);
            musicGain.connect(audio.destination);
            music.volume = 1;
        } catch (error) {
            musicGraphFailed = true;
            if (musicSource) {
                musicSource.connect(audio.destination);
            }
            console.warn('Music volume automation is unavailable:', error);
        }
    }
    setMusicOutputVolume(Number(musicVolume.value) * musicDuckFactor);
}

function setMusicOutputVolume(volume) {
    const level = Math.max(0, Math.min(1, volume));
    if (musicGain && audioCtx?.state !== 'closed') {
        musicGain.gain.setTargetAtTime(level, audioCtx.currentTime, 0.15);
    } else {
        music.volume = level;
    }
}

musicFile.addEventListener('change', () => {
    const file = musicFile.files?.[0];
    if (!file) return;

    if (musicObjectUrl) URL.revokeObjectURL(musicObjectUrl);
    musicObjectUrl = URL.createObjectURL(file);
    music.src = musicObjectUrl;
    music.load();
    proximityStatus.textContent = `Loaded ${file.name}. Start playback when ready.`;
});

musicVolume.addEventListener('input', () => {
    const hasUnrangedObject =
        proximityStatus.textContent.startsWith('Object seen;');
    musicDuckFactor = currentObjectDistance === null && hasUnrangedObject
        ? 0.65
        : Proximity.musicLevelForDistance(currentObjectDistance);
    setMusicOutputVolume(Number(musicVolume.value) * musicDuckFactor);
});

music.addEventListener('play', unlockAudio);

// direction: -1 = left ear, 0 = both ears, 1 = right ear.
function playBeep(direction = 0) {
    try {
        const audio = getAudioContext();
        if (audio.state !== 'running') return;

        const oscillator = audio.createOscillator();
        const gainNode = audio.createGain();
        const start = audio.currentTime;
        const end = start + 0.12;

        oscillator.type = 'sine';         // Smooth beep tone
        oscillator.frequency.value = 580; // Pitch in Hz

        // Fade in and out quickly, as a sudden start or stop makes a click.
        gainNode.gain.setValueAtTime(0, start);
        gainNode.gain.linearRampToValueAtTime(0.2, start + 0.01);
        gainNode.gain.setValueAtTime(0.2, end - 0.01);
        gainNode.gain.linearRampToValueAtTime(0, end);

        oscillator.connect(gainNode);
        if (audio.createStereoPanner) {
            const panner = audio.createStereoPanner();
            panner.pan.value = direction;
            gainNode.connect(panner);
            panner.connect(audio.destination);
        } else {
            gainNode.connect(audio.destination);
        }

        oscillator.start(start);
        oscillator.stop(end);
    } catch (error) {
        // A sound problem must never stop detection.
        console.warn('Could not play beep:', error);
    }
}

function speak(message) {
    speakAsync(message);
}

// Kept in a variable because Chrome can otherwise delete the utterance before
// it finishes, and then 'onend' never fires.
let currentUtterance = null;

// Resolves once the message has been spoken.
function speakAsync(message) {
    return new Promise((resolve) => {
        if (!window.speechSynthesis) {
            resolve();
            return;
        }

        window.speechSynthesis.cancel(); // Stop any overlapping speech
        const utterance = new SpeechSynthesisUtterance(message);
        currentUtterance = utterance;

        // Some devices never report the end of speech. Without a time limit,
        // the Voice Find button would stay disabled.
        const timer = setTimeout(resolve, 2000 + message.length * 100);
        const done = () => {
            clearTimeout(timer);
            resolve();
        };
        utterance.onend = done;
        utterance.onerror = done;

        window.speechSynthesis.speak(utterance);
    });
}

loadModel();
