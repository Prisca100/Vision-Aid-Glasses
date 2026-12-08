// Immersive view for headsets such as the Meta Quest 3 and 3S.
//
// Instead of showing the camera in a browser window, this opens a WebXR
// "immersive-ar" session. The user sees the room through the headset's own
// passthrough, with each detected object outlined and labelled where it really
// is, and beeps come from the target's direction in 3D.
//
// A menu floats in front of the user with Voice Find, Keyboard, Stop and Exit.
// Point at a button with a controller and pull the trigger, or point with a
// hand and pinch. On the controllers, A or X also starts Voice Find, and B or
// Y opens the keyboard. A yellow arrow points to the target when it's out of
// view.
//
// While navigating ("take me to LoveQuay"), a panel at the top shows an arrow
// along the route and the next turn. The headset has no GPS or compass, so it
// passes on its own tracking to navigation.js: see headsetTracking there.
//
// script.js still finds the objects in the camera video. This file only places
// them in the room: see spatialView there.

const enterButton = document.getElementById('immersive-btn');

// The camera the Quest browser gives web pages: the headset's right passthrough
// camera ("camera 51" in Android, "camera 2, facing back" in the browser). These
// numbers are from a Quest 3S, read with "adb shell dumpsys media.camera".
// Other headsets differ by a few pixels, which moves the boxes by under a degree.
const CAMERA = {
    // Focal length and image centre for the full 1728 x 1728 sensor, in pixels.
    sensorSize: 1728,
    focal: 1158.24,
    centreX: 863.57,
    centreY: 860.95,
    // Where the lens is from the headset's centre, in metres: x right, y up,
    // z backwards (Android's LENS_POSE_TRANSLATION).
    position: [0.0316, -0.0117, -0.0746],
    // Turns the headset's axes into the camera's: x right, y down, z forwards
    // (Android's LENS_POSE_ROTATION, as x, y, z, w).
    rotation: [-0.99858397, -0.00007342, 0.00187324, 0.05316523]
};

// How long before a frame reaches the page the camera took it, plus how far
// ahead the headset predicts the head's position. The box is placed where the
// head was when the photo was taken, so it stays on the object when you turn.
const POSE_DELAY_MS = 90;

// The camera can't tell how far away objects are, so boxes are drawn at this
// distance, along the right direction.
const BOX_DISTANCE = 1.5;
const BOX_LINE_WIDTH = 0.012;
const BOX_TIMEOUT_MS = 600;
const MAX_BOXES = 12;

// The arrow shows when the target is further than this from straight ahead.
const ARROW_ANGLE = 30;
const ARROW_FORGET_MS = 30000;

// The menu moves back in front of the user when they turn further than this.
const FOLLOW_ANGLE = 55;

const SUGGESTIONS = ['bottle', 'cell phone', 'cup', 'remote'];

// navigation.js, if the page has it.
const hasNavigation = typeof createHeadsetTracker === 'function';

const COLOURS = {
    panel: 'rgba(15, 18, 24, 0.82)',
    button: '#1f6feb',
    hover: '#4a90ff',
    active: '#d93f3f',
    key: '#2b313c',
    keyHover: '#47505f',
    text: '#ffffff',
    dim: '#b8c0cc'
};

let THREE = null;
let threeLoading = null;
let xrSession = null;
let renderer = null;
let scene = null;
let view = null; // Everything built for one session.

// For trying the view from the browser's developer tools:
// (await import('./immersive.js')).currentView().toggleKeyboard()
export function currentView() {
    return view;
}


// ---------- Starting and stopping ----------

if (enterButton && navigator.xr) {
    navigator.xr.isSessionSupported('immersive-ar')
        .then((supported) => {
            if (!supported) return;
            enterButton.hidden = false;
            enterButton.addEventListener('click', enterImmersive);
            // Download three.js now, so that entering is quick.
            threeLoading = import('three');
        })
        .catch(error => console.warn('Could not check for WebXR:', error));
}

async function enterImmersive() {
    if (xrSession) return;
    unlockAudio();

    // Permission prompts can't be answered from inside the immersive view, so
    // ask for them here. Then the user has to tap again: a session can only be
    // started straight after a tap.
    if (await askForPermissions()) {
        status.textContent = 'Ready. Tap Enter Immersive again.';
        return;
    }

    // The Quest browser closes the camera when an immersive session starts, so
    // stop it first (or it reports "The camera stopped"), and start it again
    // inside the session.
    stopCamera();

    let session;
    try {
        session = await navigator.xr.requestSession('immersive-ar', {
            requiredFeatures: ['local'],
            optionalFeatures: ['hand-tracking']
        });
    } catch (error) {
        console.error('Could not start the immersive view:', error);
        status.textContent = 'Could not start the immersive view: ' + error.message;
        return;
    }

    xrSession = session;
    session.addEventListener('end', leaveImmersive);
    try {
        THREE = await threeLoading;
        await startView(session);
        await startCamera();
        if (!stream) speak('The camera did not start. Exit, and check the camera permission.');
    } catch (error) {
        console.error('Immersive view error:', error);
        status.textContent = 'Immersive view error: ' + error.message;
        session.end();
    }
}

// Returns true if it had to ask for anything.
async function askForPermissions() {
    const needed = { video: false, audio: false };
    const state = async (name) => {
        try {
            return (await navigator.permissions.query({ name })).state;
        } catch {
            return 'prompt';
        }
    };
    if (!stream && await state('camera') !== 'granted') needed.video = true;
    // Only browsers without speech recognition record the microphone here.
    if (!BrowserSpeechRecognition && await state('microphone') !== 'granted') needed.audio = true;
    if (!needed.video && !needed.audio) return false;

    try {
        const granted = await navigator.mediaDevices.getUserMedia(needed);
        granted.getTracks().forEach(track => track.stop());
    } catch (error) {
        console.warn('Permission was not given:', error);
    }
    return true;
}

function leaveImmersive() {
    spatialView = null;
    if (hasNavigation) headsetTracking = null;
    if (renderer) renderer.setAnimationLoop(null);
    if (view) {
        scene.remove(view.root);
        view.dispose();
        view = null;
    }
    xrSession = null;
    // As when entering, the browser may close the camera now. The user can
    // start it again in the browser window.
    stopCamera();
}

async function startView(session) {
    if (!renderer) {
        renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setPixelRatio(1);
        renderer.xr.enabled = true;
        renderer.xr.setReferenceSpaceType('local');
        scene = new THREE.Scene(); // No background, so the room shows through.
    }
    await renderer.xr.setSession(session);

    view = buildView();
    scene.add(view.root);
    spatialView = { update: view.update, locate: view.locate };
    if (hasNavigation) headsetTracking = createHeadsetTracker();
    renderer.setAnimationLoop(view.onFrame);
}


// ---------- Drawing text ----------

// A flat rectangle with a canvas drawn on it, for text and buttons.
function canvasPlane(width, height, pixelsPerMetre = 1600) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * pixelsPerMetre);
    canvas.height = Math.round(height * pixelsPerMetre);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(width, height),
        overlayMaterial({ map: texture })
    );
    mesh.renderOrder = 10;

    return {
        mesh,
        draw(paint) {
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            paint(ctx, canvas.width, canvas.height);
            texture.needsUpdate = true;
        },
        dispose() {
            texture.dispose();
            mesh.geometry.dispose();
            mesh.material.dispose();
        }
    };
}

// Drawn over the room without hiding anything: there are no real walls to hide.
function overlayMaterial(options) {
    return new THREE.MeshBasicMaterial({
        transparent: true,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
        ...options
    });
}

// Writes text centred at (x, y), shrinking it to fit maxWidth.
function fitText(ctx, text, x, y, maxWidth, size, weight = 'bold') {
    let fontSize = size;
    do {
        ctx.font = `${weight} ${fontSize}px Arial, sans-serif`;
        fontSize -= 2;
    } while (ctx.measureText(text).width > maxWidth && fontSize > 10);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
}

function roundedRect(ctx, x, y, w, h, r, colour) {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
}


// ---------- The scene ----------

function buildView() {
    const root = new THREE.Group();
    const disposers = [];
    const interactive = []; // Things the user can point at and press.

    // ----- Head poses -----

    // Recent head poses, so a detection can be placed where the head was when
    // the camera took the frame.
    const poses = Array.from({ length: 120 }, () => ({ time: -Infinity, matrix: new THREE.Matrix4() }));
    let poseIndex = 0;
    const head = new THREE.Matrix4();       // Now
    const headInverse = new THREE.Matrix4();
    let hasPose = false;

    function rememberPose(matrixArray) {
        const entry = poses[poseIndex];
        entry.time = performance.now();
        entry.matrix.fromArray(matrixArray);
        poseIndex = (poseIndex + 1) % poses.length;
        head.copy(entry.matrix);
        headInverse.copy(head).invert();
        hasPose = true;
    }

    function poseAt(time) {
        let best = null;
        for (const entry of poses) {
            if (!best || Math.abs(entry.time - time) < Math.abs(best.time - time)) best = entry;
        }
        return best && best.time > -Infinity ? best.matrix : null;
    }

    // ----- The camera -----

    // Turns points in three.js camera axes (x right, y up, z backwards) into the
    // head's: first into Android's camera axes, then into the head's.
    const toAndroidCamera = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
    const cameraToHead = new THREE.Quaternion(...CAMERA.rotation).invert().multiply(toAndroidCamera);
    const headFromCamera = new THREE.Matrix4().compose(
        new THREE.Vector3(...CAMERA.position), cameraToHead, new THREE.Vector3(1, 1, 1)
    );

    // The browser crops the square sensor to the video's shape, then scales it.
    function intrinsics(width, height) {
        const size = CAMERA.sensorSize;
        const cropWidth = width >= height ? size : size * width / height;
        const cropHeight = width >= height ? size * height / width : size;
        const scale = width / cropWidth;
        return {
            focal: CAMERA.focal * scale,
            centreX: (CAMERA.centreX - (size - cropWidth) / 2) * scale,
            centreY: (CAMERA.centreY - (size - cropHeight) / 2) * scale
        };
    }

    // ----- Boxes around detected objects -----

    const boxes = Array.from({ length: MAX_BOXES }, () => makeBox());

    function makeBox() {
        const group = new THREE.Group();
        group.matrixAutoUpdate = false;
        group.visible = false;

        // A rectangular frame: 4 outer corners, then 4 inner ones.
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(8 * 3), 3));
        const sides = [];
        for (let i = 0; i < 4; i++) {
            const next = (i + 1) % 4;
            sides.push(i, next, 4 + next, i, 4 + next, 4 + i);
        }
        geometry.setIndex(sides);
        const frame = new THREE.Mesh(geometry, overlayMaterial({ color: 0xffffff }));
        frame.renderOrder = 1;
        frame.frustumCulled = false;

        const label = canvasPlane(0.4, 0.07, 1200);
        label.mesh.renderOrder = 2;
        group.add(frame, label.mesh);
        root.add(group);
        disposers.push(() => { geometry.dispose(); frame.material.dispose(); label.dispose(); });

        return { group, frame, label, shownAt: -Infinity, labelText: '' };
    }

    function showBox(box, detection, k, worldFromCamera, now) {
        const d = BOX_DISTANCE;
        const t = BOX_LINE_WIDTH;
        const toX = u => (u - k.centreX) / k.focal * d;
        const toY = v => -(v - k.centreY) / k.focal * d;
        const left = toX(detection.x);
        const right = toX(detection.x + detection.w);
        const top = toY(detection.y);
        const bottom = toY(detection.y + detection.h);

        const corners = [
            [left, top], [right, top], [right, bottom], [left, bottom],
            [left + t, top - t], [right - t, top - t], [right - t, bottom + t], [left + t, bottom + t]
        ];
        const position = box.frame.geometry.attributes.position;
        corners.forEach(([x, y], i) => position.setXYZ(i, x, y, -d));
        position.needsUpdate = true;
        box.frame.geometry.computeBoundingSphere();

        const colour = getClassColor(detection.classId);
        box.frame.material.color.setStyle(colour);

        const name = CLASS_NAMES[detection.classId];
        const text = `${name}  ${Math.round(detection.score * 20) * 5}%`;
        if (text !== box.labelText) {
            box.labelText = text;
            box.label.draw((ctx, w, h) => {
                roundedRect(ctx, 0, 0, w, h, h / 4, 'rgba(0, 0, 0, 0.7)');
                ctx.fillStyle = colour;
                ctx.fillRect(0, 0, h / 6, h);
                ctx.fillStyle = COLOURS.text;
                fitText(ctx, text, w / 2, h / 2, w - h, h * 0.6);
            });
        }
        box.label.mesh.position.set((left + right) / 2, top + 0.05, -d);

        box.group.matrix.copy(worldFromCamera);
        box.group.matrixWorldNeedsUpdate = true;
        box.group.visible = true;
        box.shownAt = now;

        // The middle of the box, in the room, for locate().
        detection.world = new THREE.Vector3((left + right) / 2, (top + bottom) / 2, -d)
            .applyMatrix4(worldFromCamera);
    }

    // Where the target was last seen, for the arrow.
    let lastTarget = null;
    let lastTargetClass = -1;
    let lastTargetAt = -Infinity;

    // Called by script.js with each frame's detections.
    function update(detections, frame) {
        const pose = poseAt(frame.capturedAt - POSE_DELAY_MS);
        if (!pose) return;
        const worldFromCamera = new THREE.Matrix4().multiplyMatrices(pose, headFromCamera);
        const k = intrinsics(frame.width, frame.height);
        const now = performance.now();

        detections.slice(0, MAX_BOXES).forEach((detection, i) => {
            showBox(boxes[i], detection, k, worldFromCamera, now);
        });

        if (CURRENT_TARGET_CLASS !== -1 && detections.length > 0) {
            lastTarget = detections[0].world.clone();
            lastTargetClass = CURRENT_TARGET_CLASS;
            lastTargetAt = now;
        }
    }

    // Where a detection is from the head now: offset is -1 (45 degrees or more
    // to the left) to 1 (to the right), and position is in metres.
    function locate(detection) {
        if (!detection.world || !hasPose) return { offset: 0, position: null };
        const local = detection.world.clone().applyMatrix4(headInverse);
        const angle = THREE.MathUtils.radToDeg(Math.atan2(local.x, -local.z));
        return { offset: THREE.MathUtils.clamp(angle / 45, -1, 1), position: local };
    }

    // ----- Things that stay in front of the user's eyes -----

    const headLocked = new THREE.Group();
    headLocked.matrixAutoUpdate = false;
    root.add(headLocked);

    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0.035, 0);
    arrowShape.lineTo(-0.02, 0.03);
    arrowShape.lineTo(-0.008, 0);
    arrowShape.lineTo(-0.02, -0.03);
    arrowShape.closePath();
    const arrow = new THREE.Mesh(new THREE.ShapeGeometry(arrowShape), overlayMaterial({ color: 0xffd400 }));
    arrow.renderOrder = 20;
    arrow.visible = false;
    headLocked.add(arrow);
    disposers.push(() => { arrow.geometry.dispose(); arrow.material.dispose(); });

    function updateArrow(now) {
        arrow.visible = false;
        if (!lastTarget || CURRENT_TARGET_CLASS === -1 || CURRENT_TARGET_CLASS !== lastTargetClass) return;
        if (now - lastTargetAt > ARROW_FORGET_MS) return;

        const local = lastTarget.clone().applyMatrix4(headInverse);
        const angle = THREE.MathUtils.radToDeg(local.angleTo(new THREE.Vector3(0, 0, -1)));
        if (angle < ARROW_ANGLE) return;

        // Point across the view towards the target.
        const direction = Math.atan2(local.y, local.x);
        arrow.position.set(Math.cos(direction) * 0.09, Math.sin(direction) * 0.09, -0.5);
        arrow.rotation.set(0, 0, direction);
        arrow.visible = true;
    }

    // ----- Navigation -----

    // At the top of the view: an arrow along the route (straight up is ahead)
    // and the next turn.
    const navPanel = canvasPlane(0.3, 0.16);
    navPanel.mesh.position.set(0, 0.15, -0.62);
    navPanel.mesh.visible = false;
    navPanel.mesh.renderOrder = 15;
    headLocked.add(navPanel.mesh);
    disposers.push(() => navPanel.dispose());
    let shownNav = '';
    let lastNavBeep = -Infinity;

    // Where the head is and which way it faces, for navigation.js.
    const headForward = new THREE.Vector3();
    function trackHead() {
        if (!hasNavigation || !headsetTracking) return;
        headForward.set(0, 0, -1).transformDirection(head);
        const yaw = THREE.MathUtils.radToDeg(Math.atan2(headForward.x, -headForward.z));
        headsetTracking.onPose(head.elements[12], head.elements[14], yaw);
    }

    function updateNavigation(now) {
        const arrow = hasNavigation && navigation ? navigation.guide.state.last : null;
        navPanel.mesh.visible = Boolean(arrow);
        if (!arrow) {
            shownNav = '';
            return;
        }
        const heading = currentHeading();
        const angle = arrowAngle(arrow, heading);
        const line1 = arrow.nextInstruction
            ? `${shortDistance(arrow.turnDistance)}: ${shorten(arrow.nextInstruction, 34)}`
            : `${arrow.destination} ahead`;
        const line2 = heading === null
            ? 'Walk a few steps to set the direction'
            : `${shortDistance(arrow.remaining)} to ${shorten(arrow.destination, 24)}`;
        const key = [Math.round(angle / 3), line1, line2].join('|');
        if (key !== shownNav) {
            shownNav = key;
            navPanel.draw((ctx, w, h) => {
                roundedRect(ctx, 0, 0, w, h, 26, COLOURS.panel);
                drawArrow(ctx, w / 2, h * 0.36, h * 0.24, heading === null ? 0 : angle);
                ctx.fillStyle = COLOURS.text;
                fitText(ctx, line1, w / 2, h * 0.74, w * 0.92, 36);
                ctx.fillStyle = COLOURS.dim;
                fitText(ctx, line2, w / 2, h * 0.9, w * 0.92, 28, 'normal');
            });
        }
        // A beep from the direction of the path, when facing away from it.
        if (heading !== null && Math.abs(angle) > FACING_CUE_ANGLE && !voiceBusy && now - lastNavBeep > 1500) {
            lastNavBeep = now;
            const radians = THREE.MathUtils.degToRad(angle);
            playBeep(THREE.MathUtils.clamp(angle / 90, -1, 1),
                new THREE.Vector3(Math.sin(radians) * 2, 0, -Math.cos(radians) * 2));
        }
    }

    // ----- The menu and the keyboard -----

    // Both hang in front of the user, and follow them when they turn away.
    const ui = new THREE.Group();
    root.add(ui);
    let uiPlaced = false;
    const uiTarget = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };

    function placeUi(instantly) {
        const eye = new THREE.Vector3().setFromMatrixPosition(head);
        const forward = new THREE.Vector3(0, 0, -1).transformDirection(head);
        forward.y = 0;
        if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1);
        forward.normalize();

        uiTarget.position.copy(eye).addScaledVector(forward, 0.65).add(new THREE.Vector3(0, -0.28, 0));
        uiTarget.quaternion.setFromEuler(new THREE.Euler(-0.45, Math.atan2(-forward.x, -forward.z), 0, 'YXZ'));
        if (instantly) {
            ui.position.copy(uiTarget.position);
            ui.quaternion.copy(uiTarget.quaternion);
        }
    }

    function followUser() {
        const eye = new THREE.Vector3().setFromMatrixPosition(head);
        const forward = new THREE.Vector3(0, 0, -1).transformDirection(head).setY(0).normalize();
        const toUi = ui.position.clone().sub(eye).setY(0);
        const turned = THREE.MathUtils.radToDeg(forward.angleTo(toUi.clone().normalize()));
        if (turned > FOLLOW_ANGLE || toUi.length() > 1.4) placeUi(false);

        ui.position.lerp(uiTarget.position, 0.08);
        ui.quaternion.slerp(uiTarget.quaternion, 0.08);
    }

    // A button the user can point at. paint(ctx, w, h, colour) draws it.
    function makeButton(parent, width, height, x, y, onPress, paint) {
        const plane = canvasPlane(width, height);
        plane.mesh.position.set(x, y, 0.002);
        parent.add(plane.mesh);
        disposers.push(() => plane.dispose());

        const button = {
            mesh: plane.mesh,
            hovered: false,
            flashUntil: 0,
            onPress,
            redraw() {
                const lit = performance.now() < button.flashUntil || button.hovered;
                plane.draw((ctx, w, h) => paint(ctx, w, h, lit));
            }
        };
        plane.mesh.userData.button = button;
        interactive.push(button);
        button.redraw();
        return button;
    }

    function textButton(parent, width, height, x, y, getLabel, onPress, getColour = () => COLOURS.button) {
        return makeButton(parent, width, height, x, y, onPress, (ctx, w, h, lit) => {
            roundedRect(ctx, 0, 0, w, h, h * 0.25, lit ? COLOURS.hover : getColour());
            ctx.fillStyle = COLOURS.text;
            fitText(ctx, getLabel(), w / 2, h / 2, w * 0.9, h * 0.42);
        });
    }

    // The menu: what's happening, the last thing heard and said, and buttons.
    const menu = new THREE.Group();
    ui.add(menu);

    const info = canvasPlane(0.56, 0.12);
    info.mesh.position.set(0, 0.05, 0);
    menu.add(info.mesh);
    disposers.push(() => info.dispose());

    let voiceState = 'idle';
    let heard = '';
    let said = '';
    let shownInfo = '';

    function drawInfo() {
        const text = [status.textContent, heard, said, voiceState].join('|');
        if (text === shownInfo) return;
        shownInfo = text;
        info.draw((ctx, w, h) => {
            roundedRect(ctx, 0, 0, w, h, 24, COLOURS.panel);
            ctx.fillStyle = COLOURS.text;
            fitText(ctx, status.textContent, w / 2, h * 0.24, w * 0.92, 44);
            ctx.fillStyle = COLOURS.dim;
            if (heard) fitText(ctx, `You: "${heard}"`, w / 2, h * 0.54, w * 0.92, 34, 'normal');
            if (said) fitText(ctx, said, w / 2, h * 0.8, w * 0.92, 34, 'normal');
        });
    }

    const voiceLabels = { idle: 'Voice Find', listening: 'Listening...', thinking: 'Thinking...' };
    const voiceButton = textButton(menu, 0.13, 0.065, -0.213, -0.05,
        () => voiceLabels[voiceState] || voiceLabels.idle,
        () => startVoiceFind(),
        () => voiceState === 'idle' ? COLOURS.button : COLOURS.active);
    textButton(menu, 0.13, 0.065, -0.071, -0.05, () => 'Keyboard', () => toggleKeyboard());
    // Stops navigating, or looking for an object.
    textButton(menu, 0.13, 0.065, 0.071, -0.05, () => 'Stop', () => runTypedCommand('stop'));
    textButton(menu, 0.13, 0.065, 0.213, -0.05, () => 'Exit', () => xrSession && xrSession.end(),
        () => '#5a6270');

    // ----- Keyboard -----

    const keyboard = new THREE.Group();
    keyboard.visible = false;
    keyboard.position.set(0, -0.02, 0.03);
    ui.add(keyboard);

    let typed = '';
    const KEY = 0.046;
    const GAP = 0.005;
    const PITCH = KEY + GAP;

    const field = canvasPlane(10 * PITCH, 0.055);
    field.mesh.position.set(0, 0.17, 0);
    keyboard.add(field.mesh);
    disposers.push(() => field.dispose());

    function drawField() {
        field.draw((ctx, w, h) => {
            roundedRect(ctx, 0, 0, w, h, 20, '#f4f6f8');
            ctx.fillStyle = typed ? '#111' : '#7a828e';
            ctx.font = `${h * 0.5}px Arial, sans-serif`;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            let text = typed ? typed + '|' : 'What are you looking for?';
            while (ctx.measureText(text).width > w - 40 && text.length > 1) text = text.slice(1);
            ctx.fillText(text, 20, h / 2);
        });
    }

    // Objects the model knows that match what's been typed. Pressing one looks
    // for it straight away.
    const chips = [];
    for (let i = 0; i < 4; i++) {
        const chip = { name: '', command: '' };
        chip.button = textButton(keyboard, 2.5 * PITCH - GAP, 0.042, (i - 1.5) * 2.5 * PITCH, 0.115,
            () => chip.name,
            () => {
                if (!chip.name) return;
                closeKeyboard();
                runTypedCommand(chip.command || chip.name);
            },
            () => '#146c43');
        chips.push(chip);
    }

    // Places to go to (navigation.js) come first, then objects. A place's
    // button asks for directions, and says so.
    const placeNames = hasNavigation ? KNOWN_PLACES.map(place => place.name) : [];
    const chipLabel = name => (placeNames.includes(name) ? `Go to ${name}` : name);
    const chipCommand = name => (placeNames.includes(name) ? `take me to ${name}` : name);

    function updateChips() {
        const text = removeFillerWords(typed);
        const matches = name => {
            const lower = name.toLowerCase();
            return lower.startsWith(text) || lower.split(' ').some(word => word.startsWith(text));
        };
        const names = text
            ? [...placeNames, ...CLASS_NAMES].filter(matches)
            : [...placeNames, ...SUGGESTIONS.filter(name => CLASS_NAMES.includes(name))];
        chips.forEach((chip, i) => {
            chip.name = names[i] ? chipLabel(names[i]) : '';
            chip.command = names[i] ? chipCommand(names[i]) : '';
            chip.button.mesh.visible = Boolean(chip.name);
            chip.button.redraw();
        });
    }

    const rows = ['1234567890', 'qwertyuiop', "asdfghjkl'", 'zxcvbnm,.?'];
    rows.forEach((row, r) => {
        [...row].forEach((letter, i) => {
            keyButton(letter, (i - 4.5) * PITCH, 0.06 - r * PITCH, KEY, () => typeText(letter));
        });
    });
    const bottom = 0.06 - 4 * PITCH;
    keyButton('Close', -3.75 * PITCH, bottom, 2.5 * PITCH - GAP, () => closeKeyboard(), '#5a6270');
    keyButton('space', -0.5 * PITCH, bottom, 4 * PITCH - GAP, () => typeText(' '));
    keyButton('⌫', 2.25 * PITCH, bottom, 1.5 * PITCH - GAP, () => {
        typed = typed.slice(0, -1);
        afterTyping();
    });
    keyButton('Find', 4 * PITCH, bottom, 2 * PITCH - GAP, () => submitTyped(), COLOURS.button);

    function keyButton(label, x, y, width, onPress, colour = COLOURS.key) {
        return makeButton(keyboard, width, KEY, x, y, onPress, (ctx, w, h, lit) => {
            roundedRect(ctx, 0, 0, w, h, h * 0.2, lit ? COLOURS.keyHover : colour);
            ctx.fillStyle = COLOURS.text;
            fitText(ctx, label, w / 2, h / 2, w * 0.85, h * 0.5);
        });
    }

    function typeText(text) {
        if (typed.length < 60) typed += text;
        afterTyping();
    }

    function afterTyping() {
        drawField();
        updateChips();
    }

    function submitTyped() {
        const text = typed;
        closeKeyboard();
        runTypedCommand(text);
    }

    function openKeyboard() {
        typed = '';
        afterTyping();
        keyboard.visible = true;
        menu.visible = false;
    }

    function closeKeyboard() {
        keyboard.visible = false;
        menu.visible = true;
    }

    function toggleKeyboard() {
        if (keyboard.visible) closeKeyboard(); else openKeyboard();
    }

    // ----- Pointing with controllers and hands -----

    const raycaster = new THREE.Raycaster();
    const pointers = [0, 1].map((index) => {
        const controller = renderer.xr.getController(index);
        const line = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]),
            new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthTest: false })
        );
        line.renderOrder = 30;
        const cursor = new THREE.Mesh(
            new THREE.CircleGeometry(0.006, 16),
            overlayMaterial({ color: 0xffffff })
        );
        cursor.renderOrder = 31;
        cursor.visible = false;
        controller.add(line);
        root.add(controller, cursor);
        disposers.push(() => {
            line.geometry.dispose(); line.material.dispose();
            cursor.geometry.dispose(); cursor.material.dispose();
            root.remove(controller);
        });

        const pointer = { controller, line, cursor, hovered: null, source: null };
        const onConnected = (event) => { pointer.source = event.data; };
        const onDisconnected = () => { pointer.source = null; setHover(pointer, null); };
        const onSelect = () => press(pointer.hovered);
        controller.addEventListener('connected', onConnected);
        controller.addEventListener('disconnected', onDisconnected);
        controller.addEventListener('selectstart', onSelect);
        disposers.push(() => {
            controller.removeEventListener('connected', onConnected);
            controller.removeEventListener('disconnected', onDisconnected);
            controller.removeEventListener('selectstart', onSelect);
        });
        return pointer;
    });

    function isShown(object) {
        for (let o = object; o; o = o.parent) {
            if (!o.visible) return false;
        }
        return true;
    }

    function setHover(pointer, button) {
        if (pointer.hovered === button) return;
        const old = pointer.hovered;
        pointer.hovered = button;
        for (const b of [old, button]) {
            if (!b) continue;
            b.hovered = pointers.some(p => p.hovered === b);
            b.redraw();
        }
    }

    function updatePointers() {
        const targets = interactive.filter(b => isShown(b.mesh)).map(b => b.mesh);
        for (const pointer of pointers) {
            const active = Boolean(pointer.source) && isShown(menu.parent);
            pointer.line.visible = active;
            pointer.cursor.visible = false;
            if (!active) continue;

            pointer.controller.updateMatrixWorld(true);
            raycaster.setFromXRController(pointer.controller);
            const hit = raycaster.intersectObjects(targets, false)[0];
            setHover(pointer, hit ? hit.object.userData.button : null);
            pointer.line.scale.z = hit ? hit.distance : 1.5;
            if (hit) {
                pointer.cursor.visible = true;
                pointer.cursor.position.copy(hit.point);
                pointer.cursor.quaternion.copy(ui.quaternion);
            }
        }
    }

    function press(button) {
        if (!button) return;
        button.flashUntil = performance.now() + 150;
        button.redraw();
        setTimeout(() => button.redraw(), 160);
        playClick();
        button.onPress();
    }

    // A short tick, so the user knows a key was pressed.
    function playClick() {
        try {
            const audio = getAudioContext();
            const oscillator = audio.createOscillator();
            const gain = audio.createGain();
            const start = audio.currentTime;
            oscillator.frequency.value = 1400;
            gain.gain.setValueAtTime(0.06, start);
            gain.gain.exponentialRampToValueAtTime(0.001, start + 0.03);
            oscillator.connect(gain).connect(audio.destination);
            oscillator.start(start);
            oscillator.stop(start + 0.03);
        } catch (error) {
            console.warn('Could not play a click:', error);
        }
    }

    // A or X: Voice Find. B or Y: keyboard.
    const buttonsDown = new Map();
    function checkControllerButtons() {
        for (const source of xrSession.inputSources) {
            const pads = source.gamepad && source.gamepad.buttons;
            if (!pads) continue;
            const before = buttonsDown.get(source) || [];
            const now = pads.map(b => b.pressed);
            if (now[4] && !before[4]) startVoiceFind();
            if (now[5] && !before[5]) toggleKeyboard();
            buttonsDown.set(source, now);
        }
    }

    // ----- Captions -----

    const onSpeak = (event) => { said = event.detail; };
    const onHeard = (event) => { heard = event.detail; said = ''; };
    const onVoice = (event) => {
        voiceState = event.detail;
        if (voiceState === 'listening') { heard = ''; said = ''; }
        voiceButton.redraw();
    };
    document.addEventListener('vision-aid:speak', onSpeak);
    document.addEventListener('vision-aid:heard', onHeard);
    document.addEventListener('vision-aid:voice', onVoice);
    disposers.push(() => {
        document.removeEventListener('vision-aid:speak', onSpeak);
        document.removeEventListener('vision-aid:heard', onHeard);
        document.removeEventListener('vision-aid:voice', onVoice);
    });

    // ----- Each frame -----

    const eyes = new THREE.PerspectiveCamera();

    function onFrame(time, xrFrame) {
        const pose = xrFrame && xrFrame.getViewerPose(renderer.xr.getReferenceSpace());
        if (pose) {
            rememberPose(pose.transform.matrix);
            headLocked.matrix.copy(head);
            headLocked.matrixWorldNeedsUpdate = true;
            if (!uiPlaced) {
                placeUi(true);
                uiPlaced = true;
            }
            followUser();
            trackHead();
        }

        const now = performance.now();
        for (const box of boxes) {
            box.group.visible = now - box.shownAt < BOX_TIMEOUT_MS;
        }
        updateArrow(now);
        updateNavigation(now);
        drawInfo();
        updatePointers();
        checkControllerButtons();

        // While in a session, three.js draws each eye from the headset's pose.
        renderer.render(scene, eyes);
    }

    return {
        root,
        update,
        locate,
        onFrame,
        toggleKeyboard,
        typeText,
        dispose() {
            disposers.forEach(dispose => dispose());
        }
    };
}
