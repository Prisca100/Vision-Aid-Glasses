const CLASS_NAMES = [
    'person', 'bicycle', 'car', 'motorcycle', 'airplane',
    'bus', 'train', 'truck', 'boat', 'traffic light',
    'fire hydrant', 'stop sign', 'parking meter', 'bench',
    'bird', 'cat', 'dog', 'horse', 'sheep', 'cow',
    'elephant', 'bear', 'zebra', 'giraffe', 'backpack',
    'umbrella', 'handbag', 'tie', 'suitcase', 'frisbee',
    'skis', 'snowboard', 'sports ball', 'kite',
    'baseball bat', 'baseball glove', 'skateboard',
    'surfboard', 'tennis racket', 'bottle', 'wine glass',
    'cup', 'fork', 'knife', 'spoon', 'bowl', 'banana',
    'apple', 'sandwich', 'orange', 'broccoli', 'carrot',
    'hot dog', 'pizza', 'donut', 'cake', 'chair',
    'couch', 'potted plant', 'bed', 'dining table',
    'toilet', 'tv', 'laptop', 'mouse', 'remote',
    'keyboard', 'cell phone', 'microwave', 'oven',
    'toaster', 'sink', 'refrigerator', 'book', 'clock',
    'vase', 'scissors', 'teddy bear', 'hair drier',
    'toothbrush'
];

let CURRENT_TARGET_CLASS = -1;
const video = document.getElementById('video');
const canvas = document.getElementById('overlay');
const ctx = canvas.getContext('2d');
const status = document.getElementById('status');

let stream = null;

const button = document.getElementById('start-button');
button.onclick = async function () {
    if (stream) {
        stopCamera();
    } else {
        await startCamera();
    }
};

const SIZE = 320;
const inputCanvas = document.createElement('canvas');
inputCanvas.width = SIZE;
inputCanvas.height = SIZE;
const inputCtx = inputCanvas.getContext('2d', {
    willReadFrequently: true
});

function preprocessFrame(){
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const scale = Math.min(SIZE / vw, SIZE / vh);
    const w = Math.round(vw * scale);
    const h = Math.round(vh * scale);
    const padX = Math.floor((SIZE - w) / 2);
    const padY = Math.floor((SIZE - h) / 2);

    inputCtx.fillStyle = 'rgb(114, 114, 114)';
    inputCtx.fillRect(0, 0, SIZE, SIZE);    
    inputCtx.drawImage(video, padX, padY, w, h);

    const pixels = inputCtx.getImageData(
        0, 0, SIZE, SIZE
    ).data;

    const data = new Float32Array(3 * SIZE * SIZE);
    const area = SIZE * SIZE;
    for (let i = 0; i < area; i++) {
        data[i] = pixels[i * 4] / 255;
        data[area + i] = pixels[i * 4 + 1] / 255;
        data[2 * area + i] = pixels[i * 4 + 2] / 255;
}
return {
    tensor: new ort.Tensor(
        'float32', data, [1, 3, SIZE, SIZE]
        ),
        scale,
        padX,
        padY
    };
}

let session = null;
async function loadModel() {
    try {
        status.textContent = 'Loading YOLO Model...';
        session = await ort.InferenceSession.create(
        './yolo11n.onnx',
        {
            executionProviders: ['wasm'],
        });
        console.log('Model Ready');
        console.log('Inputs:', session.inputNames);
        console.log('Outputs:', session.outputNames);

        status.textContent = 'YOLO model ready';
        } catch (error) {
            console.error('Error loading model:', error);
            status.textContent = 'Error loading model: ' + error.message;
        }
}

async function startCamera() {
    button.disabled = true;
    try {
        stream  = await navigator.mediaDevices.getUserMedia({
            audio:false,
            video:{
                facingMode: 'environment',
            }
        });

        video.srcObject = stream;
        await video.play();


        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;

        status.textContent = 'Camera Running';
        button.textContent = 'Stop Camera';
        if (session) {
            detecting = true;
            detectionLoop();
        } else {
            status.textContent = 'Camera running, YOLO not loaded';
            
        }

    }catch(error){
            if (stream) {
                stream.getTracks().forEach(track => track.stop());
                stream = null;
            }
            video.srcObject = null;
            status.textContent = 'Camera error: ' + error.message;
            button.textContent = 'Find item';
        } finally {
            button.disabled = false;
        }
}


function stopCamera() {
    detecting = false;
    if (stream) {
            stream.getTracks().forEach(track => track.stop());
            stream = null;
        }

    video.pause();
    video.srcObject = null;
    srcVideo.addEventListener("emptied", () => {
    rightCtx.clearRect(0, 0, rightCanvas.width, rightCanvas.height);
    });
    srcVideo.addEventListener("pause", () => {
        rightCtx.clearRect(0, 0, rightCanvas.width, rightCanvas.height);
    });

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    status.textContent = 'Camera Not Started';
    button.textContent = 'Find item';
}

async function detectObjects() {
    if (!session || !stream) {
        return;
    }

    const { tensor, scale, padX, padY } =
        preprocessFrame();

    const results = await session.run({
        [session.inputNames[0]]: tensor
    });

    const output = results[session.outputNames[0]];

    const detections = processOutput(
        output.data,
        scale,
        padX,
        padY
    );

    console.log("Target class", CURRENT_TARGET_CLASS)
    let filteredDetections;
    if( CURRENT_TARGET_CLASS === -1) {
        filteredDetections = detections;
    }else {
        filteredDetections = detections.filter(
            d => d.classId === CURRENT_TARGET_CLASS
        );
    }
    if (CURRENT_TARGET_CLASS !== -1 && filteredDetections.length > 0) {
        playBeep();
        // speak(`Found item: ${CLASS_NAMES[CURRENT_TARGET_CLASS]}`);
    }
    drawDetections(filteredDetections);
}

const CONF_THRESHOLD = 0.4;
const IOU_THRESHOLD = 0.45;

function processOutput(data, scale, padX, padY) {
    const count = 2100;
    const detections = [];

    for (let i = 0; i < count; i++) {
        let score = 0;
        let classId = 0;

        for (let c = 0; c < 80; c++) {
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

        const x = (cx - w / 2 - padX) / scale;
        const y = (cy - h / 2 - padY) / scale;

        detections.push({
            x,
            y,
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

    ctx.lineWidth = 3;
    ctx.font = '18px Arial';

    for (const d of detections) {
        const color = getClassColor(d.classId);
        ctx.strokeStyle = color;
        ctx.lineWidth = 15;
        ctx.strokeRect(d.x, d.y, d.w, d.h);

        const label =
        `${CLASS_NAMES[d.classId]}: ${(d.score * 100).toFixed(1)}%`;

        const labelY = Math.max(20, d.y - 5);

        ctx.fillStyle = color;
        // ctx.fillText(label, d.x, labelY);
    }
}


let detecting = false;
async function detectionLoop() {
    while (detecting && stream) {
        try {
            await detectObjects();
        } catch (error) {
            console.error('Detection error:', error);
            status.textContent = 'Detection error: ' + error.message;
            detecting = false;
        }

        // Allow the browser to update the interface.
        await new Promise(resolve => setTimeout(resolve, 100));
    }
}

function speak(message) {
    window.speechSynthesis.cancel(); // Stops any previous speech
    const utterance = new SpeechSynthesisUtterance(message);
    utterance.rate = 1.0; // Speed (0.1 to 10)
    window.speechSynthesis.speak(utterance);
}


function playBeep() {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const oscillator = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();

    oscillator.type = "sine";      // Smooth beep tone
    oscillator.frequency.value = 580; // Pitch in Hz (580Hz = medium C5 note)
    gainNode.gain.value = 0.2;     // Volume (0.0 to 1.0)

    oscillator.connect(gainNode);
    gainNode.connect(audioCtx.destination);

    oscillator.start();
    oscillator.stop(audioCtx.currentTime + 0.2); // Beep lasts 0.2 seconds
}

function speakAsync(message) {
    return new Promise((resolve) => {
        window.speechSynthesis.cancel(); // Stop any overlapping speech
        const utterance = new SpeechSynthesisUtterance(message);
        
        // Resolve the promise only AFTER the voice finishes speaking
        utterance.onend = () => resolve();
        utterance.onerror = () => resolve(); // Prevents hanging if speech fails

        window.speechSynthesis.speak(utterance);
    });
}

const mic_btn = document.getElementById("mic")
mic_btn.onclick = async function() {
   try{
        mic_btn.disabled = true;
        mic_btn.textContent = 'Listening...';
        // console.log("Listening for your command...")
        await speakAsync("Watchu looking for?")
        const resp = await fetch("http://127.0.0.1:8000/find", {method: "GET"})
        const data = await resp.json()
        // console.log(data)
        CURRENT_TARGET_CLASS = getTargetClass(data.text)
    }
    catch(err){
        speak("Sorry, I couldn't understand your command. Please try again.")
        console.error("Error fetching data:", err);
    }
    finally {
        mic_btn.disabled = false;
        mic_btn.textContent = 'Voice Find';
    }
}


function getTargetClass(text) {
    const aliases = {
        'phone': 'cell phone',
        'mobile': 'cell phone',
        'mobile phone': 'cell phone'
    };

    const target = aliases[text] || text;

    return CLASS_NAMES.findIndex(
        name => name.toLowerCase() === target
    );
}

loadModel();