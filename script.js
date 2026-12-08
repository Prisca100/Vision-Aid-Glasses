// Camera, object detection and audio feedback.
// voiceControls.js and screenControls.js load after this file and use the
// variables and functions defined here.

const CONF_THRESHOLD = 0.4;
const IOU_THRESHOLD = 0.45;
const DETECTION_INTERVAL_MS = 100;
const MAX_ERRORS_IN_A_ROW = 5;

// Beeps speed up as the target gets closer to the centre of the view.
const BEEP_INTERVAL_CENTRE_MS = 250;
const BEEP_INTERVAL_EDGE_MS = 900;

// How long the target must be out of view before "Found ..." is said again.
const LOST_AFTER_MS = 3000;

// Both come from model.json, which export_module.py writes with the model.
let CLASS_NAMES = [];
let SIZE = 320;

// Index into CLASS_NAMES, or -1 when no target is selected.
let CURRENT_TARGET_CLASS = -1;
let currentTargetDistance = null;

// True while a voice command is in progress. Beeps and "Found ..." wait for it
// so that they don't talk over the user.
let voiceBusy = false;

// Set by immersive.js while the headset's immersive view is open. It places each
// detection in the room, and works out its direction from the user's head.
let spatialView = null;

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
        const distLabel = currentTargetDistance !== null
            ? ` (${formatDistance(currentTargetDistance)} away)`
            : '';
        status.textContent = `Looking for: ${CLASS_NAMES[CURRENT_TARGET_CLASS]}${distLabel}`;
    } else if (typeof isWakeWordListening === 'function' && isWakeWordListening()) {
        status.textContent = 'Say "Hey Elvis" to find';
    } else {
        status.textContent = 'Camera Running';
    }

    // navigation.js adds where the user is going.
    const going = typeof navigationStatus === 'function' ? navigationStatus() : '';
    if (going) status.textContent += ' | ' + going;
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
        if (typeof startWakeWordListening === 'function') {
            startWakeWordListening(true);
        }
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
    if (stream) {
        // Calling stop() ourselves does not fire the 'ended' event.
        stream.getTracks().forEach(track => track.stop());
        stream = null;
    }

    video.pause();
    video.srcObject = null;
    currentTargetDistance = null;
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

    let detections = [];
    if (CURRENT_TARGET_CLASS !== -1) {
        detections = processOutput(results[session.outputNames[0]], frame)
            .filter(d => d.classId === CURRENT_TARGET_CLASS);
        for (const d of detections) {
            d.distanceMeters = estimateDistanceMeters(
                d, frame.width, frame.height
            );
        }
    }
    updateTargetDistance(detections);
    if (spatialView) spatialView.update(detections, frame);
    if (CURRENT_TARGET_CLASS !== -1) guideToTarget(detections);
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
        padY,
        // The immersive view uses this to look up where the head was.
        capturedAt: performance.now()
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

// Approximate real-world size (metres) per COCO class for pinhole distance
// estimation: distance = (realSize * focalLengthPx) / boxSizePx.
const OBJECT_SIZE_HINTS_M = {
    'person': { size: 1.70, dim: 'h' },
    'bicycle': { size: 1.05, dim: 'h' },
    'car': { size: 1.50, dim: 'h' },
    'motorcycle': { size: 1.15, dim: 'h' },
    'airplane': { size: 12.0, dim: 'max' },
    'bus': { size: 3.20, dim: 'h' },
    'train': { size: 4.00, dim: 'h' },
    'truck': { size: 3.00, dim: 'h' },
    'boat': { size: 2.50, dim: 'h' },
    'traffic light': { size: 0.85, dim: 'h' },
    'fire hydrant': { size: 0.75, dim: 'h' },
    'stop sign': { size: 0.75, dim: 'h' },
    'parking meter': { size: 1.30, dim: 'h' },
    'bench': { size: 0.80, dim: 'h' },
    'bird': { size: 0.25, dim: 'max' },
    'cat': { size: 0.30, dim: 'h' },
    'dog': { size: 0.55, dim: 'h' },
    'horse': { size: 1.60, dim: 'h' },
    'sheep': { size: 0.85, dim: 'h' },
    'cow': { size: 1.45, dim: 'h' },
    'elephant': { size: 3.00, dim: 'h' },
    'bear': { size: 1.20, dim: 'h' },
    'zebra': { size: 1.40, dim: 'h' },
    'giraffe': { size: 4.50, dim: 'h' },
    'backpack': { size: 0.45, dim: 'h' },
    'umbrella': { size: 0.85, dim: 'max' },
    'handbag': { size: 0.30, dim: 'h' },
    'tie': { size: 0.50, dim: 'h' },
    'suitcase': { size: 0.65, dim: 'h' },
    'frisbee': { size: 0.27, dim: 'max' },
    'skis': { size: 1.65, dim: 'max' },
    'snowboard': { size: 1.55, dim: 'max' },
    'sports ball': { size: 0.22, dim: 'max' },
    'kite': { size: 0.80, dim: 'max' },
    'baseball bat': { size: 0.85, dim: 'max' },
    'baseball glove': { size: 0.28, dim: 'max' },
    'skateboard': { size: 0.80, dim: 'max' },
    'surfboard': { size: 1.90, dim: 'max' },
    'tennis racket': { size: 0.68, dim: 'max' },
    'bottle': { size: 0.24, dim: 'h' },
    'wine glass': { size: 0.21, dim: 'h' },
    'cup': { size: 0.11, dim: 'h' },
    'fork': { size: 0.19, dim: 'max' },
    'knife': { size: 0.21, dim: 'max' },
    'spoon': { size: 0.18, dim: 'max' },
    'bowl': { size: 0.16, dim: 'w' },
    'banana': { size: 0.18, dim: 'max' },
    'apple': { size: 0.09, dim: 'max' },
    'sandwich': { size: 0.13, dim: 'max' },
    'orange': { size: 0.08, dim: 'max' },
    'broccoli': { size: 0.15, dim: 'max' },
    'carrot': { size: 0.18, dim: 'max' },
    'hot dog': { size: 0.16, dim: 'max' },
    'pizza': { size: 0.32, dim: 'max' },
    'donut': { size: 0.10, dim: 'max' },
    'cake': { size: 0.24, dim: 'max' },
    'chair': { size: 0.85, dim: 'h' },
    'couch': { size: 0.85, dim: 'h' },
    'potted plant': { size: 0.45, dim: 'h' },
    'bed': { size: 0.65, dim: 'h' },
    'dining table': { size: 0.75, dim: 'h' },
    'toilet': { size: 0.75, dim: 'h' },
    'tv': { size: 0.65, dim: 'h' },
    'laptop': { size: 0.35, dim: 'max' },
    'mouse': { size: 0.11, dim: 'max' },
    'remote': { size: 0.18, dim: 'max' },
    'keyboard': { size: 0.44, dim: 'max' },
    'cell phone': { size: 0.15, dim: 'max' },
    'microwave': { size: 0.32, dim: 'h' },
    'oven': { size: 0.85, dim: 'h' },
    'toaster': { size: 0.20, dim: 'h' },
    'sink': { size: 0.50, dim: 'max' },
    'refrigerator': { size: 1.75, dim: 'h' },
    'book': { size: 0.24, dim: 'max' },
    'clock': { size: 0.30, dim: 'max' },
    'vase': { size: 0.28, dim: 'h' },
    'scissors': { size: 0.20, dim: 'max' },
    'teddy bear': { size: 0.35, dim: 'h' },
    'hair drier': { size: 0.22, dim: 'max' },
    'toothbrush': { size: 0.18, dim: 'max' }
};
const DEFAULT_OBJECT_SIZE_M = { size: 0.35, dim: 'h' };

function estimateDistanceMeters(detection, frameWidth, frameHeight) {
    if (!frameWidth || !frameHeight) return null;
    const className = CLASS_NAMES[detection.classId];
    const hint = OBJECT_SIZE_HINTS_M[className] || DEFAULT_OBJECT_SIZE_M;
    const boxSizePx = hint.dim === 'max'
        ? Math.max(detection.w, detection.h)
        : hint.dim === 'w' ? detection.w : detection.h;
    if (boxSizePx < 4) return null;

    // 0.72 * diagonal approximates a standard ~60-degree camera FOV in both
    // portrait and landscape orientations.
    const focalLengthPx = Math.hypot(frameWidth, frameHeight) * 0.72;
    const rawMeters = (hint.size * focalLengthPx) / boxSizePx;
    return Math.min(99, Math.max(0.1, rawMeters));
}

function formatDistance(meters) {
    if (!Number.isFinite(meters)) return '';
    return meters < 10
        ? `~${meters.toFixed(1)} m`
        : `~${Math.round(meters)} m`;
}

function updateTargetDistance(detections) {
    const valid = detections
        .map(d => d.distanceMeters)
        .filter(Number.isFinite);
    let next = null;
    if (valid.length > 0) {
        const nearest = Math.min(...valid);
        next = currentTargetDistance === null
            ? nearest
            : currentTargetDistance * 0.65 + nearest * 0.35;
    }
    const prevText = formatDistance(currentTargetDistance);
    currentTargetDistance = next;
    if (formatDistance(next) !== prevText) showStatus();
}

function getClassColor(classId) {
    const hue = (classId * 137.508) % 360;
    return `hsl(${hue}, 100%, 50%)`;
}

function drawDetections(detections) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (CURRENT_TARGET_CLASS === -1 || detections.length === 0) return;

    const scaleBase = Math.max(canvas.width, canvas.height);
    // 15 px on a 640 px wide video, and the same thickness on screen at any
    // other camera resolution.
    ctx.lineWidth = scaleBase * 15 / 640;

    const fontSize = Math.max(16, Math.round(scaleBase * 20 / 640));
    ctx.font = `bold ${fontSize}px Arial, sans-serif`;
    ctx.textBaseline = 'middle';

    const padX = Math.round(fontSize * 0.45);
    const pillH = Math.round(fontSize * 1.45);

    for (const d of detections) {
        const color = getClassColor(d.classId);
        ctx.strokeStyle = color;
        ctx.strokeRect(d.x, d.y, d.w, d.h);

        const name = CLASS_NAMES[d.classId] || 'object';
        const distText = formatDistance(d.distanceMeters);
        const label = distText ? `${name} • ${distText}` : name;
        const pillW = Math.ceil(ctx.measureText(label).width) + padX * 2;
        const pillX = Math.max(0, Math.min(canvas.width - pillW, d.x));
        const pillY = d.y >= pillH + 4 ? d.y - pillH - 2 : d.y + 2;

        ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
        ctx.fillRect(pillX, pillY, pillW, pillH);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, pillX + padX, pillY + pillH / 2);
    }
}


// ---------- Guiding the user to the target ----------

let lastSeenAt = -Infinity;
let lastBeepAt = -Infinity;

function setTarget(classId) {
    CURRENT_TARGET_CLASS = classId;
    currentTargetDistance = null;
    lastSeenAt = -Infinity;
    lastBeepAt = -Infinity;
    if (classId === -1) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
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

// Where a detection is from the user. "position" is only known in the
// immersive view: it's in metres from the head, for 3D sound.
function locate(detection) {
    return spatialView
        ? spatialView.locate(detection)
        : { offset: horizontalOffset(detection, canvas.width), position: null };
}

// Says "Found ..." when the target comes into view, then beeps from its
// direction, faster the closer it is to the centre.
function guideToTarget(detections) {
    if (detections.length === 0 || voiceBusy) return;

    // If there are several, guide the user to the most central one.
    const target = detections
        .map(locate)
        .reduce((a, b) => Math.abs(b.offset) < Math.abs(a.offset) ? b : a);
    const now = performance.now();

    if (now - lastSeenAt > LOST_AFTER_MS) {
        speak(`Found ${CLASS_NAMES[CURRENT_TARGET_CLASS]}, ${describeDirection(target.offset)}`);
    }
    lastSeenAt = now;

    if (now - lastBeepAt >= beepInterval(target.offset)) {
        lastBeepAt = now;
        playBeep(target.offset, target.position);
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
        getAudioContext();
    } catch (error) {
        console.warn('Sound is not available:', error);
    }
}

// direction: -1 = left ear, 0 = both ears, 1 = right ear.
// position: where the sound comes from, in metres from the head (x right, y up,
// z behind). With headphones or the Quest's speakers this also gives height
// and front or back, which panning between the ears can't.
function playBeep(direction = 0, position = null) {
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
        if (position && audio.createPanner) {
            const panner = audio.createPanner();
            panner.panningModel = 'HRTF';
            panner.distanceModel = 'inverse';
            panner.positionX.value = position.x;
            panner.positionY.value = position.y;
            panner.positionZ.value = position.z;
            gainNode.connect(panner);
            panner.connect(audio.destination);
        } else if (audio.createStereoPanner) {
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

// Resolves once the message has been spoken.
function speakAsync(message) {
    // The immersive view shows this as a caption.
    document.dispatchEvent(new CustomEvent('vision-aid:speak', { detail: message }));

    return window.speechSynthesis
        ? speakWithBrowser(message)
        : speakWithServer(message);
}

// Kept in a variable because Chrome can otherwise delete the utterance before
// it finishes, and then 'onend' never fires.
let currentUtterance = null;

function speakWithBrowser(message) {
    return new Promise((resolve) => {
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

// The Quest browser can't speak, so server.py makes the audio instead. Each
// message is only fetched once, as "Found cup, on your left" comes up often.
const SPEECH_CACHE_SIZE = 40;
const speechCache = new Map(); // message -> Promise of an AudioBuffer

// Changing this number stops a message that is still being fetched.
let speechId = 0;
let currentSpeech = null;

function fetchSpeech(message) {
    if (!speechCache.has(message)) {
        if (speechCache.size >= SPEECH_CACHE_SIZE) {
            speechCache.delete(speechCache.keys().next().value);
        }
        const buffer = fetch('./speak', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: message }),
            signal: AbortSignal.timeout(10000)
        })
            .then(response => {
                if (!response.ok) throw new Error(`./speak failed with status ${response.status}`);
                return response.arrayBuffer();
            })
            .then(data => getAudioContext().decodeAudioData(data));
        buffer.catch(() => speechCache.delete(message)); // Try again next time.
        speechCache.set(message, buffer);
    }
    return speechCache.get(message);
}

async function speakWithServer(message) {
    const id = ++speechId;
    if (currentSpeech) {
        currentSpeech.stop(); // Stop any overlapping speech
        currentSpeech = null;
    }

    let buffer;
    try {
        buffer = await fetchSpeech(message);
    } catch (error) {
        // On GitHub Pages there is no server, so the app can't speak.
        console.warn('Could not get speech from the server:', error);
        return;
    }

    const audio = getAudioContext();
    if (id !== speechId || audio.state !== 'running') return;

    await new Promise((resolve) => {
        const source = audio.createBufferSource();
        source.buffer = buffer;
        source.connect(audio.destination);

        // A Quest that isn't being worn stops its audio, and then 'onended'
        // never fires. Without a time limit, Voice Find would never finish.
        const timer = setTimeout(done, buffer.duration * 1000 + 1500);
        function done() {
            clearTimeout(timer);
            if (currentSpeech === source) currentSpeech = null;
            resolve();
        }
        source.onended = done;
        currentSpeech = source;
        source.start();
    });
}

loadModel();
